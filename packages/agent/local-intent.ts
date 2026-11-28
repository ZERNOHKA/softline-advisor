import { interpretation, type State, type Values } from "./contracts.js";
import { effective } from "./requirements-state.js";
import { inferAreas, subjectLabel } from "./retrieval-scope.js";
import { normalize } from "../core/input.js";
import { knowledgeRequest } from "../knowledge/search.js";

const sku =
  "(?=[A-Z0-9_-]{4,40}\\b)(?=[A-Z0-9_-]*\\d)[A-Z0-9](?:[A-Z0-9_-]*[A-Z0-9])";
const lookup = new RegExp(
  "^(?:найди(?:те)?|покажи(?:те)?)\\s+(?:(?:точный товар|по артикулу|артикул)\\s+)?(" +
    sku +
    ")(?:[.!]\\s*(?:какие предложения у этого артикула\\??|другие варианты не предлагайте\\.?))?[.!?]?$",
  "iu",
);
const availability = new RegExp(
  "^есть в наличии (?:[\\p{L}\\p{N} ._-]{1,60} )?(?:с артикулом|по артикулу)\\s+(" +
    sku +
    ")[.?]?$",
  "iu",
);
const directCompare =
  /^сравни(?:те)?\s+(?:карточки|предложения)\s+id\s+(\d{1,10})(?:\s*(?:и|,)\s*id\s+(\d{1,10})){1,2}(?:\s+по (?:цене(?: и редакции)?|редакции))?[.!?]?$/iu;
const directCard =
  /^(найди(?:те)?|покажи(?:те)?|сколько стоит)\s+(?:карточк[уа]|предложение)\s+(?:с\s+)?id[: ]+(\d{1,10})[.!?]?$/iu;

export function compatibilityQuestion(text: string) {
  return /^(?:а\s+)?(?:он|она|оно)\s+(?:поддерживает\s+|для\s+|работает\s+на\s+)(Linux|macOS|Windows(?:\s+1[01])?)[.!?]?$/iu.exec(
    text.trim(),
  )?.[1];
}

const ordinalPatterns = [
  /^перв(?:ый|ая|ое|ого|ой)$/u,
  /^втор(?:ой|ая|ое|ого|ую)$/u,
  /^трет(?:ий|ья|ье|ьего|ьей)$/u,
  /^четверт(?:ый|ая|ое|ого|ой)$/u,
  /^пят(?:ый|ая|ое|ого|ой)$/u,
];

function ordinal(word: string) {
  const numeric = /^(\d{1,2})(?:-?(?:й|я|е|го))?$/u.exec(word);
  return numeric
    ? Number(numeric[1]) - 1
    : ordinalPatterns.findIndex((pattern) => pattern.test(word));
}

export type OfferReference =
  | { kind: "offer"; position: number }
  | { kind: "price"; positions: [number, number] };

export function offerReference(text: string): OfferReference | undefined {
  const normalized = normalize(text);
  const single =
    /^(?:а )?(\S+)(?: (?:й|я|е))? (?:вариант|предложение|карточку)$/u.exec(
      normalized,
    );
  if (single) {
    const position = ordinal(single[1]!);
    return position >= 0 ? { kind: "offer", position } : undefined;
  }
  if (
    !/^(?:почему|поясни(?:те)?|чем|сравни(?:те)?) /u.test(normalized) ||
    !/(?:цен[аеуы]|дешев|дорож)/u.test(normalized)
  )
    return undefined;
  const positions = normalized
    .split(" ")
    .map(ordinal)
    .filter((index) => index >= 0);
  if (positions.length === 2 && positions[0] !== positions[1])
    return { kind: "price", positions: [positions[0]!, positions[1]!] };
}

export function localIntent(
  text: string,
  hasSku: (value: string) => boolean,
  licensingFollowUp: boolean,
) {
  const value = text.trim().replace(/\s+/g, " ");
  if (
    licensingFollowUp &&
    /^(?:нет[,]?\s+)?нужна новая лицензия[.!]?$/iu.test(value)
  )
    return interpretation.parse({
      primary: "CLARIFICATION",
      set: { licensing: "new" },
    });
  const article = lookup.exec(value)?.[1];
  const availabilityArticle = availability.exec(value)?.[1];
  if (
    availabilityArticle ||
    (article && (/артикул|точный товар/iu.test(value) || hasSku(article)))
  )
    return interpretation.parse({
      primary: availabilityArticle ? "AVAILABILITY_REQUEST" : "PRODUCT_LOOKUP",
      set: { sku: article ?? availabilityArticle },
    });
  const comparison = directCompare.test(value)
    ? [...value.matchAll(/\bid\s+(\d+)/giu)].map((match) => match[1])
    : [];
  if (comparison.length >= 2 && new Set(comparison).size === comparison.length)
    return interpretation.parse({
      primary: "PRODUCT_COMPARISON",
      clear: ["sku", "product", "needs", "alternative"],
    });
  const card = directCard.exec(value);
  return card
    ? interpretation.parse({
        primary: /^сколько/iu.test(card[1]!)
          ? "PRICE_REQUEST"
          : "PRODUCT_LOOKUP",
        clear: ["sku", "product", "needs", "alternative"],
      })
    : null;
}

export function requiresFreeProduct(text: string) {
  const words = normalize(text);
  if (
    /не обязательно бесплат|не только бесплат|кроме бесплат|желательно бесплат|было бы лучше бесплат|бесплатн\p{L}* (?:доставк|пробн|демо|период|консультац)|платн\p{L}* или бесплатн|бесплатн\p{L}* или платн/u.test(
      words,
    )
  )
    return false;
  return /(?:^| )(?:бесплатн\p{L}*|без оплаты|без платной лицензии|не хочу платить|не хочет платить|бюджет (?:ноль|0)|(?:до )?0 рублей)(?: |$)/u.test(
    words,
  );
}

export function requestsHandoff(text: string) {
  return /(?:позов|приглас|подключ|переключ|переда|соедин|перевед|свяж|хочу (?:связаться|поговорить)).{0,35}(?:специалист|человек|оператор|менеджер|консультант)|(?:нужен|позовите) (?:специалист|оператор|менеджер)/u.test(
    normalize(text),
  );
}

function namedCatalogQuery(text: string) {
  const tail =
    /^(?:ищу|интересует|нуж(?:ен|на|но)|(?:покажите|посмотрите|найдите)(?: (?:предложения|варианты))?|какие варианты)\s+(.+)$/iu.exec(
      text.trim(),
    )?.[1];
  if (!tail) return undefined;
  const quoted = /^[«"]([^»"]{2,100})[»"]/u.exec(tail)?.[1];
  const phrase =
    quoted ??
    tail
      .split(
        /[!?;,]|\.\s|\s+(?:для|на|под|без|работает|работать|совместим\p{L}*|какие|сколько)(?:\s|$)/iu,
        1,
      )[0]
      ?.trim();
  if (
    !phrase ||
    phrase.length > 100 ||
    (!quoted && !/^[a-z][a-z\d.+-]*(?:\s+[\p{L}\d.+-]+){0,5}$/iu.test(phrase))
  )
    return undefined;
  return phrase.replace(/\.$/u, "");
}

export function localRecovery(text: string, state: State) {
  const raw = normalize(text);
  const unknown = () => interpretation.parse({ primary: "UNKNOWN" });
  if (requestsHandoff(text))
    return interpretation.parse({ primary: "HUMAN_HANDOFF" });
  const purpose = effective(state.fields, "purpose");
  const product = effective(state.fields, "product");
  const needs = effective(state.fields, "needs");
  const activeAreas = needs
    ? needs.flatMap((need) => inferAreas(need.purpose, need.query, ""))
    : inferAreas(purpose ?? "", product ?? "", "");
  const areas = inferAreas("", "", text);
  const [area] = areas;
  if (
    area &&
    activeAreas.length &&
    !areas.some((item) => activeAreas.includes(item))
  )
    return unknown();
  const set: Values = {};
  const windows = /(?:^| )(?:win(?:dows)?|вин(?:довс)?) (10|11)(?: |$)/u.exec(
    raw,
  )?.[1];
  const platforms = [
    ...(windows ? ["Windows " + windows] : []),
    ...(/(?:^| )linux(?: |$)/u.test(raw) ? ["Linux"] : []),
    ...(/(?:^| )macos(?: |$)/u.test(raw) ? ["macOS"] : []),
  ];
  if (
    platforms.length &&
    !/(?:не поддерживает|без linux|исключ\S* linux|никакого linux|linux не нужен|с linux не будем|вместо(?: \S+){0,2} linux)/u.test(
      raw,
    )
  )
    set.os = platforms.join(" и ");
  const devices =
    /(?:^| )([1-9]\d{0,5}) (?:компьютер|ноутбук|устройств|пк|компов)/u.exec(
      raw,
    )?.[1];
  const employees =
    /(?:^| )([1-9]\d{0,5}) (?:сотрудник|человек)/u.exec(raw)?.[1] ??
    /(?:^| )(?:сотрудник\p{L}*|человек)(?: (?:уже|теперь|будет|стало))? ([1-9]\d{0,5})(?: |$)/u.exec(
      raw,
    )?.[1];
  if (devices) set.devices = Number(devices);
  if (employees) set.employees = Number(employees);
  if (areas.includes("mail") && /\bexchange\b/u.test(raw))
    set.infrastructure = "Exchange";
  if (
    /(?:^| )российск\p{L}*|(?:^| )из российского(?: |$)|(?:^| )в реестре(?: |$)/u.test(
      raw,
    )
  )
    set.russianRegistry = true;
  const budget =
    /(?:^| )(?:до|(?:бюджет|лимит)(?: до)?) ([1-9]\d{0,6})(?: (тысяч\p{L}*|тыс))? (?:руб\p{L}*|р)(?: |$)/u.exec(
      raw,
    ) ??
    /(?:^| )(?:до|(?:бюджет|лимит)(?: до)?) ([1-9]\d{0,4}) (тысяч\p{L}*|тыс)(?: |$)/u.exec(
      raw,
    );
  if (budget) {
    set.budgetMinor = Number(budget[1]) * (budget[2] ? 100000 : 100);
    set.currency = "RUB";
    if (/(?:^| )(?:общ\p{L}* бюджет|на весь проект|суммарно)(?: |$)/u.test(raw))
      set.budgetScope = "total";
  } else if (
    !requiresFreeProduct(text) &&
    /(?:до \d|бюджет|недорог|денег почти|до \p{L}+ тысяч)/u.test(raw)
  ) {
    return unknown();
  }
  const required = [...(effective(state.fields, "required") ?? [])];
  for (const [pattern, negative, name, value] of [
    [
      /(?:^| )офлайн|без интернета/u,
      /офлайн не нужен|не обязательно офлайн|не нужен офлайн/u,
      "Режим работы",
      "офлайн",
    ],
    [
      /(?:^| )(?:макрос\p{L}*|vba)(?: |$)/u,
      /макрос\S* не (?:нуж|важ)|без макрос/u,
      "Поддержка макросов",
      "да",
    ],
    [/(?:^| )docx(?: |$)/u, /без docx/u, "Поддерживаемый формат", "DOCX"],
    [/(?:^| )xlsx(?: |$)/u, /без xlsx/u, "Поддерживаемый формат", "XLSX"],
    [
      /(?:^| )разов\p{L}* оплат|(?:^| )подписку не хочу(?: |$)/u,
      /разов\S* оплат\S* не нуж/u,
      "Тип лицензии",
      "разовая покупка",
    ],
    [
      /одн\S* консоли|консол\S* управлен|в одном месте/u,
      /без консол/u,
      "Централизованное управление",
      "да",
    ],
  ] as const) {
    if (
      pattern.test(raw) &&
      !negative.test(raw) &&
      !required.some((entry) => entry.name === name && entry.value === value)
    ) {
      if (required.length === 8) return unknown();
      required.push({ name, value });
    }
  }
  if (required.length > (effective(state.fields, "required")?.length ?? 0))
    set.required = required;
  if (area === "dictionary" && /(?:^| )(?:lingvo|лингво)(?: |$)/u.test(raw))
    set.product = /англ/u.test(raw)
      ? "Lingvo английская"
      : (product ?? "Lingvo");
  const named = !product && !needs ? namedCatalogQuery(text) : undefined;
  if (named && areas.length < 2) {
    const term =
      /(?:^| )на (год|[1-9]\d? (?:год\p{L}*|лет|мес\p{L}*))(?: |$)/u.exec(
        raw,
      )?.[1];
    return interpretation.parse({
      primary: "PRODUCT_QUESTION",
      set: {
        ...set,
        product: named,
        ...(term ? { term: term === "год" ? "1 год" : term } : {}),
      },
    });
  }
  if (areas.length > 1 && !needs) {
    set.needs = areas.slice(0, 3).map((item) => ({
      purpose: subjectLabel(item),
      query:
        item === "mail" && set.infrastructure === "Exchange"
          ? subjectLabel(item) + " Exchange"
          : subjectLabel(item),
      required: [],
    }));
  }
  if (area && !purpose) set.purpose = areas.map(subjectLabel).join(" и ");
  if (!area && product && set.os)
    return interpretation.parse({ primary: "CLARIFICATION", set });
  if (!area && needs && Object.keys(set).length)
    return interpretation.parse({ primary: "CLARIFICATION", set });
  if (
    area ||
    (activeAreas.length &&
      (Object.keys(set).length || requiresFreeProduct(text)))
  )
    return interpretation.parse({ primary: "PRODUCT_RECOMMENDATION", set });
  const knowledge = knowledgeRequest(text);
  if (knowledge.topics.length >= 2 && /softline|софтлайн|заказ/u.test(raw))
    return interpretation.parse({ primary: "PURCHASE_CONDITIONS" });
  return unknown();
}
