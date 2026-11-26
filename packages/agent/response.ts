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
export function inputText(value: z.infer<typeof action>) {
  if (value.type === "handoff") return "Запрос передачи специалисту";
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
  knowledge?: boolean;
  appliedQuery?: string | null | undefined;
  costStatus?: string | undefined;
  helpful?: boolean;
};
export function compose(state: State, content: Content): Response {
  const products = content.products ?? [];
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
  if (content.knowledge)
    warnings.push(
      "Для этого вопроса пока нет подтверждённого документального источника.",
    );
  if (
    content.costStatus === "LICENSING_UNVERIFIED" ||
    state.primary === "LICENSE_RENEWAL" ||
    state.secondary.includes("LICENSE_RENEWAL")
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
  const intro = content.quote
    ? "Подготовлен локальный черновик по согласованным позициям."
    : content.handoff
      ? "Подготовлена локальная запись для передачи специалисту. Отправка ещё не выполнена."
      : state.phase === "AWAIT_CONFIRMATION"
        ? "Проверьте выбранные позиции и подтвердите набор."
        : products.length
          ? content.helpful
            ? "Вот варианты и данные, которые удалось проверить по каталогу."
            : "Найдены предложения в каталоге."
          : state.pending.length
            ? "Для подбора нужно уточнение."
            : "В проверенной выдаче нет подтверждённых подходящих предложений.";
  const correction =
    content.appliedQuery &&
    !state.fields.sku &&
    !products.some((p) => p.rankTier === 1)
      ? " Поисковый запрос указан в appliedQuery."
      : "";
  const canSelect =
    products.some(
      (p) =>
        p.available === true &&
        p.priceStatus === "LISTED" &&
        p.currency &&
        content.evaluations?.some(
          (e) => e.product.id === p.id && e.status === "MATCH",
        ),
    ) && !agreementBlocked(state);
  return {
    text: intro + correction,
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
  };
}
