import {
  keys,
  type Candidate,
  type Intent,
  type Key,
  type Question,
  type State,
} from "./contracts.js";
import { isRenewalOffer } from "./licensing.js";
import { effective } from "./requirements-state.js";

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
