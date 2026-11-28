import type { Candidate, Card, Comparison } from "./contracts.js";
import { normalize } from "../core/input.js";
import { kindValue, termValue } from "./licensing.js";
import { subjectLabel } from "./retrieval-scope.js";

const fields = [
  ["Цена по снимку", "price"],
  ["Срок действия", "param:Срок действия"],
  ["Тип лицензии", "param:Тип лицензии"],
  ["Редакция", "param:Редакция"],
  ["Тип организации", "param:Тип организации"],
] as const;

const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const plural = new Intl.PluralRules("ru-RU");

function fact(card: Card, field: (typeof fields)[number][1]) {
  if (field === "price") {
    if (
      card.priceStatus !== "LISTED" ||
      card.priceMinor === null ||
      !card.currency
    )
      return null;
    const currency = card.currency === "RUR" ? "RUB" : card.currency;
    return {
      key: card.priceMinor + " " + currency,
      text:
        number.format(card.priceMinor / 100) +
        " " +
        (currency === "RUB" ? "₽" : currency),
    };
  }
  const values = new Map<string, string>();
  for (const evidence of card.evidence) {
    if (
      evidence.field !== field ||
      evidence.status !== "CONFIRMED" ||
      typeof evidence.rawValue !== "string"
    )
      continue;
    const raw = evidence.rawValue.trim();
    if (!raw) continue;
    const term = field === "param:Срок действия" ? termValue(raw) : null;
    const key =
      field === "param:Тип лицензии"
        ? kindValue(raw)
        : (term ?? normalize(raw + " " + (evidence.unit ?? "")));
    const text =
      term === "perpetual"
        ? "Бессрочно"
        : term
          ? term.slice(0, -1) + " мес."
          : [raw, evidence.unit].filter(Boolean).join(" ");
    values.set(key, text);
  }
  if (values.size !== 1) return null;
  const [key, text] = values.entries().next().value!;
  return { key, text };
}

function sentence(text: string) {
  return /[.!?]$/u.test(text) ? text : text + ".";
}

function summarizeCard(card: Card) {
  const facts = fields.flatMap(([label, field]) => {
    const value = fact(card, field);
    if (value) return [label + " — " + value.text];
    return field === "price" ? ["Цена по снимку не подтверждена"] : [];
  });
  return (
    "ID " +
    card.id +
    " — " +
    sentence(card.name) +
    " " +
    sentence(facts.join(" · "))
  );
}

export function summarizeOffers(products: Card[], sku?: string) {
  const count = products.length;
  const word = plural.select(count);
  const offers =
    word === "one"
      ? "предложение"
      : word === "few"
        ? "предложения"
        : "предложений";
  const scope = sku ? " по артикулу " + sku : " по снимку каталога";
  return [
    "Показано " + count + " " + offers + scope + ".",
    ...products.slice(0, 3).map(summarizeCard),
    ...(count > 3 ? ["Остальные позиции доступны в подборе."] : []),
  ].join("\n");
}

export function summarizeComparison(comparison: Comparison, products: Card[]) {
  const shared: string[] = [];
  const differences: string[] = [];
  const incomplete: string[] = [];
  const compared = comparison.offerIds.map((id) => ({
    id,
    card: products.find((p) => p.id === id),
  }));
  for (const [label, field] of fields) {
    const values = compared.map(({ id, card }) => ({
      id,
      value: card ? fact(card, field) : null,
    }));
    const first = values[0]?.value;
    if (first && values.every(({ value }) => value?.key === first.key)) {
      shared.push(sentence(label + " — " + first.text));
      continue;
    }
    const known = values.filter(({ value }) => value !== null);
    if (!known.length) {
      incomplete.push(label + " — не подтверждено ни для одной карточки.");
      continue;
    }
    const parts = values.map(
      ({ id, value }) =>
        "ID " + id + " — " + (value?.text ?? "не подтверждено"),
    );
    (known.length === values.length ? differences : incomplete).push(
      sentence(label + " · " + parts.join(", ")),
    );
  }
  return [
    "Сравнение предложений " +
      comparison.offerIds.join(", ") +
      " по снимку каталога.",
    ...(shared.length ? ["Совпадают следующие параметры.", ...shared] : []),
    ...(differences.length
      ? ["Различаются следующие параметры.", ...differences]
      : []),
    ...(incomplete.length ? ["В данных есть пробелы.", ...incomplete] : []),
  ].join("\n");
}

const requirementLabels: Record<string, string> = {
  purpose: "точное соответствие задаче",
  os: "совместимость с ОС",
  infrastructure: "совместимость с инфраструктурой",
  licensing: "тип лицензии",
  license_entitlement: "право на продление",
  units: "количество лицензий",
  unitType: "единица лицензирования",
  users: "число пользователей",
  devices: "число устройств",
  servers: "число серверов",
  russianRegistry: "запись в российском реестре",
  budgetMinor: "соответствие бюджету",
  edition: "редакция",
  term: "срок действия",
  version: "версия",
  deployment: "способ развёртывания",
  architecture: "архитектура",
  fulfilment: "формат поставки",
  available: "доступность по снимку",
};

export function summarizeRecommendations(
  products: Card[],
  evaluations: Candidate[],
) {
  return products
    .slice(0, 3)
    .map((card) => {
      const checked = evaluations.filter(
        (candidate) => candidate.product.id === card.id,
      );
      const applicable = [
        ...new Set(
          checked.flatMap(({ subject }) =>
            subject?.status === "RELEVANT" ? [subjectLabel(subject.area)] : [],
          ),
        ),
      ];
      const open = new Set<string>();
      let otherOpen = false;
      const confirmed = new Set<string>();
      for (const { checks } of checked) {
        for (const check of checks) {
          const label = Object.hasOwn(requirementLabels, check.key)
            ? requirementLabels[check.key]
            : check.key.startsWith("required:")
              ? check.key.slice("required:".length)
              : undefined;
          if (
            check.mandatory &&
            (check.status === "UNKNOWN" || check.status === "CONFLICT")
          ) {
            if (label) open.add(label);
            else otherOpen = true;
          }
          if (
            label &&
            check.status === "MATCH" &&
            check.evidence.some((item) => item.status === "CONFIRMED")
          )
            confirmed.add(label);
        }
      }
      const verified = [...confirmed].filter((label) => !open.has(label));
      const listedPrice = fact(card, "price");
      const term = fact(card, "param:Срок действия");
      const license = fact(card, "param:Тип лицензии");
      const reason = applicable.length
        ? "Назначение по каталогу — " + applicable.join(", ") + "."
        : "Карточка из каталога для проверки по требованиям.";
      return [
        sentence("ID " + card.id + " — " + card.name),
        reason,
        listedPrice
          ? "Цена по снимку — " + listedPrice.text + "."
          : "Цена по снимку не подтверждена.",
        ...(term ? ["Срок по снимку — " + term.text + "."] : []),
        ...(license ? ["Тип лицензии по снимку — " + license.text + "."] : []),
        ...(verified.length
          ? ["По снимку подтверждено — " + verified.join(", ") + "."]
          : []),
        ...(open.size
          ? ["Не подтверждено — " + [...open].join(", ") + "."]
          : []),
        ...(otherOpen ? ["Другие обязательные условия требуют проверки."] : []),
      ].join(" ");
    })
    .join("\n");
}
