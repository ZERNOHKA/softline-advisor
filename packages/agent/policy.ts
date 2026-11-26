import { normalize, skuKey } from "../core/input.js";
import {
  kindValue,
  isRenewalOffer,
  licensing,
  licenseConflict,
  termValue,
  type LicenseKey,
} from "./licensing.js";
import { expandQuery } from "../core/query.js";
import {
  keys,
  type Card,
  type Candidate,
  type Check,
  type Fields,
  type Intent,
  type Interpretation,
  type Key,
  type Question,
  type Requirements,
  type State,
} from "./contracts.js";

export function effective<K extends Key>(
  fields: Fields,
  key: K,
): Requirements[K] | undefined {
  const fact = fields[key];
  return fact?.origin === "CLIENT" && fact.value !== null
    ? fact.value
    : undefined;
}
export function merge(state: State, result: Interpretation) {
  const fields = { ...state.fields };
  const newIdentity = (["product", "sku"] as const).find(
    (key) =>
      result.set[key] !== undefined &&
      !result.assumed.includes(key) &&
      !result.conflicts.includes(key) &&
      normalize(result.set[key]!) !== normalize(effective(fields, key) ?? ""),
  );
  if (newIdentity) {
    const hadIdentity =
      effective(fields, "product") ||
      effective(fields, "sku") ||
      effective(fields, "needs") ||
      effective(fields, "alternative");
    for (const key of [
      "product",
      "sku",
      "vendor",
      "category",
      "edition",
      "version",
      "term",
      "alternative",
      "needs",
    ] as const) {
      if (hadIdentity && result.set[key] === undefined) delete fields[key];
    }
  }
  const assign = <K extends Key>(
    key: K,
    value: Requirements[K] | null,
    origin: NonNullable<Fields[K]>["origin"],
  ) => {
    const entry: Fields[K] = { value, origin, turn: state.turn } as Fields[K];
    Object.assign(fields, { [key]: entry });
  };
  for (const key of keys.options) {
    const previous = fields[key];
    if (result.clear.includes(key)) delete fields[key];
    if (result.conflicts.includes(key)) {
      assign(key, null, "CONFLICT");
      continue;
    }
    if (result.unknown.includes(key) && !effective(fields, key)) {
      assign(key, null, "UNKNOWN");
      continue;
    }
    const value = result.set[key];
    if (value === undefined) continue;
    if (result.assumed.includes(key) && previous?.origin === "CLIENT") continue;
    assign(key, value, result.assumed.includes(key) ? "ASSUMED" : "CLIENT");
  }
  return fields;
}
export function catalogCurrency(value: string | undefined) {
  return value === "RUB" ? "RUR" : value;
}
export function agreementBlocked(state: State) {
  return (
    Object.values(state.fields).some((f) => f.origin === "CONFLICT") ||
    Boolean(
      effective(state.fields, "needs") ||
      effective(state.fields, "alternative"),
    ) ||
    state.pending.some((q) =>
      [
        "purpose",
        "required",
        "licensing",
        "renewal",
        "infrastructure",
        "os",
        "units",
        "currency",
        "budgetScope",
      ].includes(q.key),
    )
  );
}
const facetNames = {
  edition: ["Редакция"],
  version: ["Версия"],
  term: ["Срок действия"],
  os: ["Операционная система", "Совместимые платформы"],
  deployment: ["Тип развёртывания", "Тип развертывания"],
  purpose: ["Назначение"],
  licensing: ["Тип лицензии"],
  users: ["К-во пользователей до"],
  devices: ["К-во устройств до"],
  servers: ["К-во серверов до"],
} as const;
export function evaluate(
  product: Card,
  fields: Fields,
  wantsAvailable: boolean,
): Candidate {
  const checks: Check[] = [];
  const derived = licensing(product);
  const facts = (...names: string[]) =>
    product.evidence.filter(
      (e) =>
        e.status === "CONFIRMED" &&
        names.some((n) => normalize(e.field) === normalize(n)),
    );
  const attrib = (...names: string[]) =>
    facts(...names.map((n) => "param:" + n));
  function add(
    key: string,
    mandatory: boolean,
    status: Check["status"],
    reason: string,
    evidence: Check["evidence"] = [],
  ) {
    checks.push({ key, mandatory, status, reason, evidence });
  }
  function exact(
    key: string,
    mandatory: boolean,
    value: string,
    evidence: Check["evidence"],
    titleHint = false,
  ) {
    const channel = (s: string) => {
      const value = normalize(s);
      if (
        /^(?:электронн\p{L}*(?: (?:ключ|лицензия|поставка|доставка|формат))?|electronic(?: key| delivery)?|digital(?: key| delivery)?)$/u.test(
          value,
        )
      )
        return "electronic";
      return value;
    };
    const normal =
      key === "term"
        ? (s: string) => termValue(s) ?? normalize(s)
        : key === "licensing"
          ? kindValue
          : key === "fulfilment"
            ? channel
            : normalize;
    const conflict = licenseConflict(
      derived,
      key === "licensing" ? "kind" : (key as LicenseKey),
    );
    if (conflict.length) {
      add(key, mandatory, "CONFLICT", "CONTRADICTING_SOURCES", conflict);
      return;
    }
    const match = evidence.filter(
      (e) =>
        typeof e.rawValue === "string" && normal(e.rawValue) === normal(value),
    );
    if (match.length) {
      add(key, mandatory, "MATCH", "CATALOG_ATTRIBUTE", match);
      return;
    }
    add(
      key,
      mandatory,
      evidence.length ? "MISMATCH" : "UNKNOWN",
      titleHint
        ? "TITLE_HINT_ONLY"
        : evidence.length
          ? "DIFFERENT_CATALOG_VALUE"
          : "MISSING_CATALOG_ATTRIBUTE",
      evidence.length ? evidence : titleHint ? facts("name") : [],
    );
  }
  const sku = effective(fields, "sku");
  if (sku)
    add(
      "sku",
      true,
      product.sku && skuKey(product.sku) === skuKey(sku) ? "MATCH" : "MISMATCH",
      "EXACT_SKU",
      facts("vendorCode"),
    );
  const vendor = effective(fields, "vendor");
  if (vendor)
    add(
      "vendor",
      true,
      !product.vendor
        ? "UNKNOWN"
        : normalize(product.vendor) === normalize(vendor)
          ? "MATCH"
          : "MISMATCH",
      "CATALOG_VENDOR",
      facts("vendor"),
    );
  const title = effective(fields, "product");
  if (title && !sku) {
    const words = (expandQuery(title) ?? normalize(title))
      .split(" ")
      .filter(Boolean);
    const hit =
      words.length > 0 &&
      words.every((w) =>
        (" " + normalize(product.name) + " ").includes(" " + w + " "),
      );
    add(
      "product",
      true,
      hit ? "MATCH" : "UNKNOWN",
      hit ? "CATALOG_TITLE" : "SEARCH_HIT_ONLY",
      facts("name"),
    );
  }
  const cat = effective(fields, "category");
  if (effective(fields, "alternative") && !effective(fields, "purpose"))
    add("purpose", true, "UNKNOWN", "ALTERNATIVE_PURPOSE_NOT_ESTABLISHED");
  if (cat)
    add(
      "category",
      true,
      cat === product.categoryId || cat === product.groupId
        ? "MATCH"
        : "UNKNOWN",
      "CATALOG_CATEGORY",
      facts("categoryId", "group_id"),
    );
  for (const key of [
    "edition",
    "version",
    "term",
    "os",
    "deployment",
    "purpose",
  ] as const) {
    const value = effective(fields, key);
    if (value)
      exact(
        key,
        true,
        value,
        attrib(...facetNames[key]),
        derived.some((d) => d.key === key && d.basis === "TITLE_HINT") ||
          normalize(product.name).includes(normalize(value)),
      );
  }
  const infrastructure = effective(fields, "infrastructure");
  for (const key of ["architecture", "fulfilment"] as const) {
    const value = effective(fields, key);
    if (value)
      exact(
        key,
        true,
        value,
        derived
          .filter((d) => d.key === key && d.basis === "ATTRIBUTE")
          .map((d) => d.source),
      );
  }
  if (effective(fields, "russianRegistry")) {
    const entries = derived.filter(
      (d) =>
        d.key === "registry" &&
        d.basis === "ATTRIBUTE" &&
        /^[0-9]{1,12}$/.test(String(d.source.rawValue)),
    );
    add(
      "russianRegistry",
      true,
      "UNKNOWN",
      entries.length ? "FEED_REGISTRY_NUMBER_UNVERIFIED" : "ORIGIN_UNVERIFIED",
      entries.map((d) => d.source),
    );
  }
  if (infrastructure)
    exact(
      "infrastructure",
      true,
      infrastructure,
      attrib("Инфраструктура", "Совместимые платформы"),
    );
  const license = effective(fields, "licensing");
  if (license) {
    const sources = attrib(...facetNames.licensing);
    const kind = {
      renewal: "Продление",
      new: "Полная версия",
      upgrade: "Обновление",
      expansion: "Расширение",
    }[license];
    if (
      license === "new" &&
      sources.length &&
      sources.every((e) => normalize(String(e.rawValue)) === "подписка")
    )
      add(
        "licensing",
        true,
        "UNKNOWN",
        "SUBSCRIPTION_PURCHASE_TYPE_UNVERIFIED",
        sources,
      );
    else exact("licensing", true, kind, sources);
  }
  if (isRenewalOffer(product))
    add(
      "license_entitlement",
      true,
      "UNKNOWN",
      "RENEWAL_ENTITLEMENT_UNVERIFIED",
      derived
        .filter((fact) => fact.key === "kind" && fact.value === "renewal")
        .map((fact) => fact.source),
    );
  for (const key of [
    "users",
    "devices",
    "servers",
    "cores",
    "objects",
  ] as const) {
    const value = effective(fields, key);
    if (value === undefined) continue;
    const limits = derived.filter(
      (f) =>
        f.key === key && f.basis === "ATTRIBUTE" && f.maximum !== undefined,
    );
    const distinct = new Set(limits.map((f) => f.maximum));
    const sources = limits.map((f) => f.source);
    const hints = derived.filter(
      (f) => f.key === key && f.basis === "TITLE_HINT",
    );
    if (distinct.size > 1) {
      add(key, true, "CONFLICT", "CONTRADICTING_CAPACITY_LIMITS", sources);
      continue;
    }
    add(
      key,
      true,
      sources.length
        ? limits.some((e) => e.maximum! >= value)
          ? "MATCH"
          : "MISMATCH"
        : "UNKNOWN",
      sources.length
        ? "CAPACITY_LIMIT"
        : hints.length
          ? "TITLE_HINT_ONLY"
          : "CAPACITY_UNVERIFIED",
      sources.length ? sources : hints.map((h) => h.source),
    );
  }
  if (effective(fields, "employees"))
    add(
      "employees",
      false,
      "NOT_APPLICABLE",
      "EMPLOYEES_ARE_NOT_LICENSE_UNITS",
    );
  if (effective(fields, "units") || effective(fields, "unitType"))
    add("units", true, "UNKNOWN", "LICENSING_RULE_UNVERIFIED");
  const budget = effective(fields, "budgetMinor");
  if (budget !== undefined) {
    const currency = catalogCurrency(effective(fields, "currency"));
    const scope = effective(fields, "budgetScope");
    const known = Boolean(
      currency &&
      product.priceStatus === "LISTED" &&
      product.currency === currency,
    );
    const state =
      known && product.priceMinor! > budget
        ? "MISMATCH"
        : known && scope === "unit"
          ? "MATCH"
          : "UNKNOWN";
    add(
      "budgetMinor",
      true,
      state,
      known
        ? scope === "unit"
          ? "UNIT_PRICE"
          : "TOTAL_UNVERIFIED"
        : "MISSING_PRICE_OR_COMPARABLE_CURRENCY",
      facts("price", "currencyId"),
    );
  }
  for (const key of ["required", "preferred"] as const) {
    for (const f of effective(fields, key) ?? []) {
      const purchaseKinds = [
        "new",
        "renewal",
        "upgrade",
        "expansion",
        "subscription",
      ];
      const catalogType = attrib(f.name);
      // The feed's purchase type does not tell us whether a licence is personal or floating.
      const purchaseTypeMismatch =
        normalize(f.name) === "тип лицензии" &&
        !purchaseKinds.includes(kindValue(f.value)) &&
        catalogType.length > 0 &&
        catalogType.every((e) =>
          purchaseKinds.includes(kindValue(String(e.rawValue))),
        );
      exact(
        key + ":" + f.name,
        key === "required",
        f.value,
        purchaseTypeMismatch
          ? attrib("Модель лицензирования", "Лицензионная программа")
          : catalogType,
        purchaseTypeMismatch &&
          normalize(product.name).includes(normalize(f.value)),
      );
    }
  }
  for (const denied of effective(fields, "excluded") ?? []) {
    const text = normalize(denied);
    if (
      text &&
      (product.id === denied ||
        product.sku === denied ||
        (" " + normalize(product.name) + " ").includes(" " + text + " "))
    )
      add(
        "excluded",
        true,
        "MISMATCH",
        "CLIENT_EXCLUSION",
        facts("name", "vendorCode"),
      );
  }
  add(
    "available",
    wantsAvailable,
    product.available === null
      ? "UNKNOWN"
      : product.available
        ? "MATCH"
        : "MISMATCH",
    "FEED_AVAILABILITY",
    facts("available"),
  );
  return {
    product,
    checks,
    licensing: derived,
    status: checks.some((c) => c.mandatory && c.status === "MISMATCH")
      ? "MISMATCH"
      : checks.some((c) => c.mandatory && c.status === "CONFLICT")
        ? "CONFLICT"
        : checks.some((c) => c.mandatory && c.status === "UNKNOWN")
          ? "UNKNOWN"
          : "MATCH",
  };
}
const questionTable: Record<string, [string, string]> = {
  product: [
    "Как называется продукт или линейка? Если есть артикул, укажите его.",
    "По одному производителю нельзя выбрать конкретное предложение.",
  ],
  purpose: [
    "Какую задачу должен решать продукт?",
    "Это определяет направление поиска.",
  ],
  os: [
    "Какая платформа или ОС используется? Если версия неизвестна, достаточно названия.",
    "От платформы зависит совместимость.",
  ],
  infrastructure: [
    "Какая почтовая система или инфраструктура используется?",
    "По её названию можно проверить совместимость.",
  ],
  required: [
    "Какие функции обязательны для вашей задачи?",
    "Обязательные функции влияют на состав решения.",
  ],
  licensing: [
    "Уточните тип покупки: новая лицензия, продление или обновление?",
    "Каждому типу могут соответствовать разные позиции.",
  ],
  renewal: [
    "Какой продукт и редакция указаны в действующей лицензии?",
    "Фид показывает тип предложения. Право на продление проверяется отдельно.",
  ],
  units: [
    "Что будет лицензироваться и в каком количестве: пользователи, устройства, серверы или другие единицы?",
    "Количество сотрудников и объём лицензий могут различаться.",
  ],
  budgetScope: [
    "Бюджет указан на одну позицию или на всю закупку?",
    "Стоимость позиции и итоговая сумма проверяются отдельно.",
  ],
  currency: [
    "В какой валюте указан бюджет?",
    "Фильтр цены применяется только в сопоставимой валюте.",
  ],
  edition: [
    "Какая редакция нужна? Можно указать ID карточки из вариантов.",
    "Редакция закрепляет конкретное предложение.",
  ],
  term: ["Какой срок лицензии нужен?", "Срок влияет на выбор варианта."],
  alternative: [
    "Можете проверить написание или прислать точный артикул?",
    "В проверенной выборке совпадений нет.",
  ],
};
export function questions(
  state: State,
  candidates: Candidate[],
  allIntents: Intent[],
): Question[] {
  const f = state.fields;
  const open = (key: Key) => !effective(f, key) && f[key]?.origin !== "UNKNOWN";
  const planned: string[] = [];
  for (const k of keys.options)
    if (f[k]?.origin === "CONFLICT") planned.push("conflict:" + k);
  const recommend = allIntents.includes("PRODUCT_RECOMMENDATION");
  const needs = effective(f, "needs");
  const alternativeMode = effective(f, "alternative");
  if (alternativeMode && open("purpose")) planned.push("purpose");
  if (recommend && !effective(f, "product") && !effective(f, "sku")) {
    if (open("purpose") && !needs) planned.push("purpose");
    else {
      if (open("os") && open("infrastructure"))
        planned.push(
          /почт/i.test(
            effective(f, "purpose") ??
              needs?.map((n) => n.purpose).join(" ") ??
              "",
          )
            ? "infrastructure"
            : "os",
        );
      if (open("required") && !needs?.every((n) => n.required.length))
        planned.push("required");
      if (
        (open("units") &&
          !effective(f, "users") &&
          !effective(f, "devices") &&
          !effective(f, "servers") &&
          effective(f, "employees")) ||
        (effective(f, "units") && open("unitType"))
      )
        planned.push("units");
    }
  }
  if (allIntents.includes("LICENSE_RENEWAL") && open("edition"))
    planned.push("renewal");
  if (
    !effective(f, "licensing") &&
    candidates.some((item) => isRenewalOffer(item.product))
  )
    planned.unshift("licensing");
  if (
    allIntents.includes("PRICE_REQUEST") &&
    open("product") &&
    !effective(f, "sku") &&
    candidates.length > 1
  )
    planned.push("product");
  if (effective(f, "budgetMinor") && open("currency")) planned.push("currency");
  if (effective(f, "budgetMinor") && open("budgetScope"))
    planned.push("budgetScope");
  if (
    (effective(f, "product") || effective(f, "sku")) &&
    candidates.length > 1 &&
    !allIntents.includes("PRODUCT_COMPARISON")
  ) {
    const termValues = new Set(
      candidates.flatMap((c) =>
        c.product.evidence
          .filter(
            (e) =>
              e.field === "param:Срок действия" && e.status === "CONFIRMED",
          )
          .map((e) => e.rawValue),
      ),
    );
    if (termValues.size > 1 && open("term")) planned.push("term");
    if (
      open("edition") &&
      new Set(candidates.map((c) => c.product.name)).size > 1
    )
      planned.push("edition");
  }
  if (
    candidates.length === 0 &&
    !recommend &&
    (effective(f, "product") || effective(f, "sku"))
  )
    planned.push("alternative");
  return [...new Set(planned)]
    .filter((k) => !state.asked.includes(k))
    .slice(0, 3)
    .map((key) => {
      const fallback: [string, string] =
        key === "conflict:licensing"
          ? questionTable.licensing!
          : [
              "В требованиях есть два несовместимых значения. Какой вариант считать действующим?",
              "До уточнения нельзя выбрать предложение уверенно.",
            ];
      const [text, reason] = questionTable[key] ?? fallback;
      return { key, text, reason };
    });
}
