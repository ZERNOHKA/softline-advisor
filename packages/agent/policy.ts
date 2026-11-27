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
import type { Card, Candidate, Check, Fields, State } from "./contracts.js";
import { effective } from "./requirements-state.js";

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
        "free_offer",
        "recovery_review",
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
