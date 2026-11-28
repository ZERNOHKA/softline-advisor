import type {
  Card,
  Candidate,
  Comparison,
  Handoff,
  Quote,
  Response,
  State,
  action,
} from "./contracts.js";
import type { z } from "zod";
import { agreementBlocked } from "./policy.js";
import {
  summarizeComparison,
  summarizeOffers,
  summarizeRecommendations,
} from "./response-summary.js";
import type { KnowledgeHit, KnowledgeResult } from "../knowledge/search.js";
import { normalize } from "../core/input.js";
export function inputText(value: z.infer<typeof action>) {
  if (value.type === "handoff") return "Запрос передачи специалисту";
  if (value.type === "cancel") return "Отмена согласования";
  return (
    (value.type === "select" ? "Выбор " : "Подтверждение ") +
    value.offerIds.join(", ")
  );
}
type Content = {
  products?: Card[];
  evaluations?: Candidate[];
  comparison?: Comparison | null;
  handoff?: Handoff;
  quote?: Quote;
  knowledge?: KnowledgeResult | undefined;
  confirmed?: KnowledgeHit[];
  knowledgeConflicts?: string[];
  missingDocumentation?: boolean;
  knowledgeGaps?: { key: string; label: string }[];
  comparisonQuestion?: string | undefined;
  needs?: Response["needs"];
  alternative?: Response["alternative"];
  specialConditions?: boolean;
  domesticOfficeUnavailable?: boolean;
  appliedQuery?: string | null | undefined;
  costStatus?: string | undefined;
  namedOs?: string | undefined;
  namedQuestion?: boolean;

  readOnly?: boolean;
  focusedOfferId?: string;
  compatibility?: { offerId: string; os: string; confirmed: boolean };
  reference?: {
    text: string;
    solved: "catalog_comparison" | "offer_reference" | null;
  };
};
const comparisonGoals = [
  [/цен[аеуы]|стоимост/u, "price", "цена"],
  [/редакци/u, "param:Редакция", "редакция"],
  [/срок|период/u, "param:Срок действия", "срок действия"],
  [/тип лиценз|подписк/u, "param:Тип лицензии", "тип лицензии"],
  [/наличи|доступност/u, "available", "наличие"],
] as const;

function comparisonGaps(content: Content) {
  const query = normalize(content.comparisonQuestion ?? "");
  return comparisonGoals.flatMap(([pattern, field, label]) => {
    if (!pattern.test(query)) return [];
    const row = content.comparison?.rows.find((item) => item.field === field);
    return row?.cells.every((cell) => cell.status === "CONFIRMED")
      ? []
      : [{ key: "comparison:" + field, label }];
  });
}

function resolution(
  state: State,
  c: Content,
  gaps: { key: string }[],
): NonNullable<Response["resolution"]> {
  if (c.compatibility)
    return c.compatibility.confirmed
      ? { status: "FULL", solved: ["catalog_compatibility"], open: [] }
      : { status: "UNRESOLVED", solved: [], open: ["os"] };
  if (c.reference)
    return c.reference.solved
      ? { status: "FULL", solved: [c.reference.solved], open: [] }
      : { status: "UNRESOLVED", solved: [], open: ["price_confirmation"] };
  if (c.readOnly)
    return { status: "CLARIFICATION", solved: [], open: ["offer_reference"] };
  const solved = new Set<string>(),
    open = new Set<string>();
  const products = c.products ?? [];
  for (const h of c.confirmed ?? [])
    if (h.topic) solved.add("knowledge:" + h.topic);
  const intents = [state.primary, ...state.secondary];
  const match = (c.evaluations ?? []).some(
    (e) => e.status === "MATCH" && products.some((p) => p.id === e.product.id),
  );
  if (intents.includes("PRODUCT_LOOKUP") && match) solved.add("product");
  if (
    intents.includes("PRODUCT_LOOKUP") &&
    !match &&
    c.comparisonQuestion === undefined &&
    !c.quote
  )
    open.add("product");
  if (intents.includes("PRICE_REQUEST")) {
    if (products.some((p) => p.priceStatus === "LISTED" && p.currency))
      solved.add("listed_price");
    if (
      !products.length ||
      products.some((p) => p.priceStatus !== "LISTED" || !p.currency)
    )
      open.add("price_confirmation");
  }
  if (intents.includes("AVAILABILITY_REQUEST")) {
    if (products.some((p) => p.available !== null))
      solved.add("feed_availability");
    if (!products.length || products.some((p) => p.available === null))
      open.add("availability");
  }
  if (c.comparison) solved.add("catalog_comparison");
  else if (c.comparisonQuestion !== undefined) open.add("catalog_comparison");
  if (c.quote) solved.add("selection_confirmed");
  else if (intents.includes("QUOTE_REQUEST")) open.add("selection_required");
  if (intents.includes("PRODUCT_RECOMMENDATION")) {
    if (match && !c.alternative && !c.needs?.length) solved.add("catalog_fit");
    else open.add("catalog_fit");
  }
  if (
    intents.includes("LICENSE_RENEWAL") ||
    intents.includes("LICENSE_UPGRADE") ||
    c.costStatus === "LICENSING_UNVERIFIED"
  )
    open.add("license_entitlement");
  if (c.needs?.length) {
    for (const [index, need] of c.needs.entries()) {
      const key = "need:" + (index + 1);
      if (
        need.checked.some(
          (item) =>
            need.candidateIds.includes(item.product.id) &&
            item.subject?.status === "RELEVANT" &&
            item.status === "MATCH",
        )
      )
        solved.add(key);
      else open.add(key);
    }
    open.add("bundle_compatibility");
  }
  if (c.alternative) open.add("alternative_verification");
  if (c.missingDocumentation) open.add("documented_answer");
  if (c.specialConditions) open.add("individual_conditions");
  if (c.handoff) open.add(c.handoff.reason);
  for (const gap of gaps) open.add(gap.key);
  for (const q of state.pending) open.add(q.key);
  for (const e of c.evaluations ?? []) {
    if (!products.some((p) => p.id === e.product.id)) continue;
    for (const x of e.checks)
      if (x.mandatory && x.status !== "MATCH") open.add(x.key);
  }
  return {
    status: solved.size
      ? open.size
        ? "PARTIAL"
        : "FULL"
      : c.handoff
        ? "SPECIALIST"
        : state.pending.length
          ? "CLARIFICATION"
          : "UNRESOLVED",
    solved: [...solved],
    open: [...open],
  };
}
export function compose(state: State, content: Content): Response {
  const products = content.products ?? [];
  const comparisonMissing = comparisonGaps(content);
  const knowledgeMissing = content.knowledgeGaps ?? [];
  const warnings: string[] = [];
  if (products.some((p) => p.priceStatus !== "LISTED"))
    warnings.push("Цена не подтверждена. Требуется уточнение.");
  if (products.length)
    warnings.push(
      "Доступность относится к снимку каталога. Текущее наличие уточняется перед покупкой.",
    );
  if (products.some((p) => p.available === false))
    warnings.push("Некоторые показанные предложения недоступны по фиду.");
  if (content.evaluations?.some((e) => e.status === "UNKNOWN"))
    warnings.push(
      "По части обязательных требований подтверждений недостаточно.",
    );
  if (content.missingDocumentation)
    warnings.push(
      "Для этого вопроса пока нет подтверждённого документального источника.",
    );
  if (
    content.evaluations?.some((e) => e.status === "CONFLICT") ||
    content.knowledgeConflicts?.length
  )
    warnings.push(
      "Источники противоречат друг другу. Условие требует проверки.",
    );
  if (content.needs?.length)
    warnings.push(
      "Подбор разбит на задачи. Совместимость компонентов и итоговая спецификация требуют проверки.",
    );
  if (content.alternative)
    warnings.push(
      "Кандидаты для сравнения. Эквивалентность исходному продукту требует проверки.",
    );
  if (state.fields.russianRegistry?.value)
    warnings.push(
      "Происхождение или действующую запись в реестре нужно проверять по официальному реестру.",
    );
  if (
    content.costStatus === "LICENSING_UNVERIFIED" ||
    state.primary === "LICENSE_RENEWAL" ||
    state.secondary.includes("LICENSE_RENEWAL") ||
    content.evaluations?.some(
      (entry) =>
        products.some((p) => p.id === entry.product.id) &&
        entry.checks.some((check) => check.key === "license_entitlement"),
    )
  )
    warnings.push(
      "Итог и право на продление требуют проверки правил лицензирования.",
    );
  if (content.quote)
    warnings.push(
      "В черновике зафиксированы выбранные позиции и цены из фида. Количество, итог и коммерческие условия требуют проверки.",
    );
  const type = content.quote
    ? "QUOTE_DRAFT"
    : content.handoff
      ? "HANDOFF"
      : state.phase === "AWAIT_CONFIRMATION"
        ? "CONFIRMATION"
        : state.pending.length
          ? "CLARIFICATION"
          : products.length
            ? "RESULTS"
            : "ANSWER";
  const recommend = [state.primary, ...state.secondary].includes(
    "PRODUCT_RECOMMENDATION",
  );
  let intro = "";
  if (content.quote) {
    intro = "Подготовлен локальный черновик по согласованным позициям.";
  } else if (state.phase === "AWAIT_CONFIRMATION" && !content.handoff) {
    intro = "Проверьте выбранные позиции и подтвердите набор.";
  } else if (!content.readOnly) {
    if (content.comparison) {
      intro = summarizeComparison(content.comparison, products);
    } else if (products.length) {
      const sku =
        state.fields.sku?.origin === "CLIENT" && state.fields.sku.value
          ? state.fields.sku.value
          : undefined;
      intro = recommend
        ? summarizeRecommendations(products, content.evaluations ?? [])
        : summarizeOffers(products, sku);
    } else if (
      !state.pending.length &&
      !content.confirmed?.length &&
      !content.handoff &&
      !content.missingDocumentation
    ) {
      intro = "В проверенной выдаче нет подтверждённых подходящих предложений.";
    }
  }
  const compatibility = content.compatibility;
  const namedOs = content.namedOs;
  const platformAnswers = namedOs
    ? (content.evaluations ?? []).flatMap(({ product, checks }) => {
        if (!products.some((card) => card.id === product.id)) return [];
        const status = checks.find((check) => check.key === "os")?.status;
        if (!status) return [];
        return [
          status === "MATCH"
            ? `ID ${product.id} — совместимость с ${namedOs} подтверждена по снимку.`
            : status === "MISMATCH"
              ? `ID ${product.id} — в снимке указана другая ОС. Совместимость с ${namedOs} не подтверждена.`
              : `ID ${product.id} — совместимость с ${namedOs} по снимку не подтверждена.`,
        ];
      })
    : [];
  const purposeUnverified =
    content.namedQuestion &&
    content.evaluations?.some(
      ({ product, checks }) =>
        products.some((card) => card.id === product.id) &&
        checks.some(
          (check) => check.key === "purpose" && check.status === "MISMATCH",
        ),
    );
  const answer = compatibility
    ? compatibility.confirmed
      ? `Снимок каталога указывает совместимость предложения ${compatibility.offerId} с ${compatibility.os}.`
      : `В снимке каталога совместимость предложения ${compatibility.offerId} с ${compatibility.os} не подтверждена.`
    : intro;
  const canSelect =
    !content.readOnly &&
    products.some(
      (p) =>
        p.available === true &&
        p.priceStatus === "LISTED" &&
        p.currency &&
        content.evaluations?.some(
          (e) => e.product.id === p.id && e.status === "MATCH",
        ),
    ) &&
    !agreementBlocked(state);
  const missingNeeds = (content.needs ?? [])
    .filter((need) => !need.candidateIds.length)
    .map(
      (need) =>
        `${need.purpose} — подходящие предложения в проверенной выдаче не найдены.`,
    );
  return {
    text: [
      content.reference?.text ?? answer,
      ...platformAnswers,
      ...(purposeUnverified
        ? [
            "Снимок каталога не подтверждает, что показанные позиции выполняют все указанные задачи.",
          ]
        : []),
      ...missingNeeds,
      ...(content.domesticOfficeUnavailable
        ? [
            "В разделе российского офисного ПО не нашлось доступного предложения, соответствие которому можно подтвердить по снимку. Каталог не подтверждает действующую запись в реестре.",
          ]
        : []),
      ...(!content.reference && !compatibility
        ? state.pending.map((question) => question.text)
        : []),
      ...(knowledgeMissing.length
        ? [
            "Не удалось подтвердить по документам: " +
              knowledgeMissing.map(({ label }) => label).join(", ") +
              ".",
          ]
        : content.missingDocumentation
          ? [
              "Не удалось подтвердить ответ на этот вопрос по доступным документам.",
            ]
          : []),
      ...(content.confirmed ?? []).map((hit) => hit.text),
      ...(comparisonMissing.length && !content.comparison
        ? [
            "Не удалось сравнить запрошенные параметры: " +
              comparisonMissing.map(({ label }) => label).join(", ") +
              ".",
          ]
        : []),
      ...(content.handoff
        ? [
            "Подготовлена локальная запись для передачи специалисту. Отправка ещё не выполнена.",
          ]
        : []),
    ]
      .filter(Boolean)
      .join("\n\n"),
    type,
    phase: state.phase,
    questions: state.pending,
    products,
    evaluations: content.evaluations ?? [],
    comparison: content.comparison ?? null,
    sources: products.flatMap((p) => p.evidence),
    warnings,
    nextActions: [
      ...(state.pending.length ? ["reply"] : []),
      ...(state.phase === "AWAIT_CONFIRMATION" ? ["confirm"] : []),
      ...(state.proposal ? ["cancel"] : []),
      ...(canSelect &&
      state.phase !== "AWAIT_CONFIRMATION" &&
      state.phase !== "QUOTE_READY"
        ? ["select"]
        : []),
      "handoff",
      "reset",
    ],
    handoff: content.handoff ?? null,
    quote: content.quote ?? state.quote,
    quoteReady: !!(content.quote ?? state.quote),
    proposal: state.proposal,
    appliedQuery: content.appliedQuery ?? null,
    ...(content.focusedOfferId
      ? { focusedOfferId: content.focusedOfferId }
      : {}),
    ...(content.knowledge
      ? {
          knowledge: {
            ...content.knowledge,
            confirmed: content.confirmed ?? [],
            conflicts: content.knowledgeConflicts ?? [],
          },
        }
      : {}),
    ...(content.needs?.length ? { needs: content.needs } : {}),
    ...(content.alternative ? { alternative: content.alternative } : {}),
    resolution: resolution(state, content, [
      ...comparisonMissing,
      ...knowledgeMissing,
    ]),
  };
}
