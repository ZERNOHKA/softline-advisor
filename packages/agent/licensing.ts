import { normalize } from "../core/input.js";
import type { Card, Evidence } from "./contracts.js";

export type LicenseKey =
  | "edition"
  | "version"
  | "term"
  | "kind"
  | "model"
  | "users"
  | "devices"
  | "servers"
  | "cores"
  | "objects"
  | "minimum"
  | "deployment"
  | "os"
  | "architecture"
  | "fulfilment"
  | "registry";
export type LicenseFact = {
  key: LicenseKey;
  value: string;
  basis: "ATTRIBUTE" | "TITLE_HINT";
  source: Evidence;
  minimum?: number;
  maximum?: number;
  unit?: string;
};
const attributes: Partial<Record<string, LicenseKey>> = {
  редакция: "edition",
  версия: "version",
  "срок действия": "term",
  "тип лицензии": "kind",
  "модель лицензирования": "model",
  "к во пользователей до": "users",
  "к во устройств до": "devices",
  "к во серверов до": "servers",
  "к во узлов": "objects",
  "количество ядер": "cores",
  "операционная система": "os",
  "совместимые платформы": "os",
  "совместимая архитектура платформа": "architecture",
  "тип поставки": "fulfilment",
  "способ доставки": "fulfilment",
  "тип развертывания": "deployment",
  "номер записи в реестре отечественного по": "registry",
};
export function termValue(raw: string) {
  const s = normalize(raw);
  if (/^(?:бессрочн\p{L}*|perpetual)$/u.test(s)) return "perpetual";
  const m = s.match(
    /^(\d{1,3})\s*(мес\p{L}*|month\p{L}*|год\p{L}*|лет|year\p{L}*)$/u,
  );
  if (!m || !Number(m[1])) return null;
  return (
    String(Number(m[1]) * (/^(?:год|лет|year)/u.test(m[2]!) ? 12 : 1)) + "m"
  );
}
export function kindValue(raw: string) {
  const s = normalize(raw);
  if (/^(?:продление|renewal)(?: лицензии)?$/u.test(s)) return "renewal";
  if (/^(?:обновление|upgrade)$/u.test(s)) return "upgrade";
  if (/^(?:расширение|expansion)$/u.test(s)) return "expansion";
  if (/^(?:полная версия|новая лицензия|full|new license)$/u.test(s))
    return "new";
  if (/^(?:подписка|subscription)$/u.test(s)) return "subscription";
  return s;
}
const renewalTitle = /продлени|\brenewal\b/iu;
export function isRenewalOffer(product: Pick<Card, "name" | "attributes">) {
  return (
    renewalTitle.test(product.name) ||
    product.attributes.some(
      (attr) =>
        attr.known &&
        normalize(attr.name) === "тип лицензии" &&
        kindValue(attr.value ?? "") === "renewal",
    )
  );
}
export function licensing(product: Card): LicenseFact[] {
  const result: LicenseFact[] = [];
  for (const e of product.evidence) {
    if (
      e.status !== "CONFIRMED" ||
      !e.field.startsWith("param:") ||
      typeof e.rawValue !== "string"
    )
      continue;
    const key = attributes[normalize(e.field.slice(6))];
    if (!key) continue;
    const value =
      key === "term"
        ? (termValue(e.rawValue) ?? normalize(e.rawValue))
        : key === "kind"
          ? kindValue(e.rawValue)
          : normalize(e.rawValue);
    if (!value) continue;
    const fact: LicenseFact = { key, value, basis: "ATTRIBUTE", source: e };
    if (
      ["users", "devices", "servers"].includes(key) &&
      /^\d+$/.test(e.rawValue) &&
      (!e.unit || normalize(e.unit) === "шт")
    ) {
      fact.maximum = Number(e.rawValue);
      fact.unit = key;
    }
    result.push(fact);
  }
  const title = product.evidence.find((e) => e.field === "name");
  if (!title) return result;
  const raw = product.name.normalize("NFKC");
  const hint = (
    key: LicenseKey,
    value: string,
    extra: Partial<LicenseFact> = {},
  ) =>
    result.push({ key, value, basis: "TITLE_HINT", source: title, ...extra });
  const duration = raw.match(
    /(?:^|[\s,(])(?:на\s+)?(\d{1,3}\s*(?:мес(?:яц\p{L}*)?|год\p{L}*|лет|months?|years?))(?=$|[\s,).])/iu,
  );
  if (duration && termValue(duration[1]!))
    hint("term", termValue(duration[1]!)!);
  if (/бессрочн\p{L}*|\bperpetual\b/iu.test(raw)) hint("term", "perpetual");
  const edition = raw.match(
    /\b(Standard|Professional|Enterprise|Business|Ultimate)\b/iu,
  );
  if (edition) hint("edition", normalize(edition[1]!));
  const version = raw.match(
    /(?:версия|\bversion)\s+([0-9]{1,4}(?:\.[0-9]+){0,3})(?=$|[\s,).])/iu,
  );
  if (version) hint("version", normalize(version[1]!));
  if (renewalTitle.test(raw)) hint("kind", "renewal");
  if (/подписк|subscription/iu.test(raw)) hint("kind", "subscription");
  if (/расширени|expansion/iu.test(raw)) hint("kind", "expansion");
  if (/обновлени|upgrade/iu.test(raw)) hint("kind", "upgrade");
  const units = {
    users: /^пользовател|^users?$/u,
    devices: /^устройств|^рабоч|^devices?$/u,
    servers: /^сервер|^servers?$/u,
    cores: /^ядер|^ядр|^cores?$/u,
    objects: /^объект|^узл|^почтов|^mailboxes?$/u,
  } as const;
  for (const m of raw.matchAll(
    /(?<![\p{L}\d])(?:(от|до|from|up to)\s+)?(\d{1,7})(?:\s*[-–—]\s*(\d{1,7}))?\s+(пользовател\p{L}*|устройств\p{L}*|рабочих станций|сервер\p{L}*|ядер|ядра|объект\p{L}*|узлов|почтовых адресов|users?|devices?|servers?|cores?|mailboxes?)(?!\p{L})/giu,
  )) {
    const key = (Object.keys(units) as (keyof typeof units)[]).find((k) =>
      units[k].test(normalize(m[4]!)),
    );
    if (!key) continue;
    const lower = Number(m[2]),
      upper = m[3] ? Number(m[3]) : undefined;
    if (upper !== undefined && upper < lower) continue;
    const edge = normalize(m[1] ?? "");
    hint(key, m[0].trim(), {
      unit: key,
      ...(edge === "до" || edge === "up to"
        ? { maximum: lower }
        : upper !== undefined
          ? { minimum: lower, maximum: upper }
          : edge === "от" || edge === "from"
            ? { minimum: lower }
            : { minimum: lower, maximum: lower }),
    });
  }
  const minimum = raw.match(
    /(?:мин(?:имальная)?\.?\s+партия|minimum order)\s*[: ]\s*(\d{1,7})/iu,
  );
  if (minimum) hint("minimum", minimum[1]!, { minimum: Number(minimum[1]) });
  if (/\bon[- ]premises?\b|локальн\p{L}* развертыван/iu.test(raw))
    hint("deployment", "on premises");
  if (/\bsaas\b|облачн\p{L}* (?:решение|сервис)/iu.test(raw))
    hint("deployment", "saas");
  const platform = raw.match(
    /\b(?:Windows(?: Server)?|Linux|macOS|Android|iOS)\b/iu,
  );
  if (platform) hint("os", normalize(platform[0]));
  const cpu = raw.match(/\b(?:x86[_-]64|x64|arm64|aarch64|x86)\b/iu);
  if (cpu) hint("architecture", normalize(cpu[0]));
  return result;
}

export function licenseConflict(list: LicenseFact[], key: LicenseKey) {
  const exact = list.filter((f) => f.key === key && f.basis === "ATTRIBUTE");
  if (key === "term" || key === "edition" || key === "version") {
    const known = exact.filter(
      (f) =>
        key !== "term" || f.value === "perpetual" || /^\d+m$/.test(f.value),
    );
    const hints = list.filter((f) => f.key === key && f.basis === "TITLE_HINT");
    if (
      new Set(known.map((f) => f.value)).size > 1 ||
      (known.length &&
        hints.some((h) => !known.some((f) => f.value === h.value)))
    )
      return [...known, ...hints].map((f) => f.source);
  }
  if (key === "kind" && new Set(exact.map((f) => f.value)).size > 1)
    return exact.map((f) => f.source);
  return [];
}
