import type { Evidence, Key } from "../../../packages/agent/contracts.js";

const fieldLabels: Record<Key, string> = {
  product: "Продукт",
  vendor: "Производитель",
  sku: "Артикул",
  category: "Категория",
  edition: "Редакция",
  version: "Версия",
  purpose: "Задача",
  licensing: "Вариант лицензирования",
  term: "Срок лицензии",
  users: "Пользователи",
  employees: "Сотрудники",
  devices: "Устройства",
  servers: "Серверы",
  cores: "Ядра",
  objects: "Объекты",
  architecture: "Архитектура",
  fulfilment: "Формат поставки",
  russianRegistry: "Российский реестр",
  alternative: "Аналоги",
  needs: "Отдельные задачи",
  units: "Количество",
  unitType: "Единица лицензирования",
  os: "Операционная система",
  infrastructure: "Инфраструктура",
  deployment: "Развёртывание",
  budgetMinor: "Бюджет",
  currency: "Валюта",
  budgetScope: "Бюджет на",
  required: "Обязательные функции",
  preferred: "Желательные функции",
  excluded: "Исключения",
};
const labels: Record<string, string> = {
  ...fieldLabels,
  name: "Наименование",
  vendorCode: "Артикул",
  price: "Цена",
  available: "Доступность по снимку",
  currencyId: "Валюта",
  categoryId: "Категория",
  availability: "Доступность",
  listed_price: "Цена в каталоге",
  feed_availability: "Доступность в снимке",
  license_entitlement: "Право на продление",
  price_confirmation: "Подтверждение цены",
  catalog_fit: "Пригодность решения",
  bundle_compatibility: "Совместимость комплекта",
  alternative_verification: "Проверка аналога",
  documented_answer: "Документальное подтверждение",
  individual_conditions: "Индивидуальные условия",
  renewal: "Право на продление",
  selection_confirmed: "Выбор подтверждён",
  catalog_comparison: "Сравнение предложений",
  "knowledge:payment": "Оплата",
  "knowledge:delivery": "Доставка",
};
const values: Record<string, string> = {
  new: "Новая лицензия",
  renewal: "Продление",
  upgrade: "Обновление",
  expansion: "Расширение",
  unit: "Одну позицию",
  total: "Всю закупку",
  user: "Пользователь",
  device: "Устройство",
  server: "Сервер",
  license: "Лицензия",
  item: "Позиция",
  other: "Другая единица",
  RUR: "RUB",
  electronic: "Электронная поставка",
  electronic_key: "Электронный ключ",
};
const trustedHosts = new Set(["store.softline.ru", "docs.softline.com"]);

export function safeLink(raw: string | null | undefined) {
  if (!raw) return null;
  try {
    const link = new URL(raw);
    return link.protocol === "https:" &&
      trustedHosts.has(link.hostname) &&
      !link.username &&
      !link.password &&
      !link.port
      ? link.href
      : null;
  } catch {
    return null;
  }
}
export function formatMoney(minor: number, currency: string) {
  const code = currency === "RUR" ? "RUB" : currency;
  try {
    return new Intl.NumberFormat("ru-RU", {
      style: "currency",
      currency: code,
      minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
    }).format(minor / 100);
  } catch {
    return new Intl.NumberFormat("ru-RU").format(minor / 100) + " " + code;
  }
}
export function calendarDate(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = new Date(value.slice(0, 10) + "T00:00:00Z");
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC" }).format(date)
    : null;
}
export function labelFor(key: string) {
  return (
    (Object.hasOwn(labels, key) ? labels[key] : undefined) ??
    (/^(?:param|required|preferred):.+/.test(key)
      ? key.slice(key.indexOf(":") + 1)
      : null)
  );
}
export function presentValue(value: unknown, key?: string, currency?: string) {
  if (value == null) return "Не указано";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "number")
    return key === "budgetMinor" && currency
      ? formatMoney(value, currency)
      : String(key === "budgetMinor" ? value / 100 : value);
  if (typeof value === "string")
    return (Object.hasOwn(values, value) ? values[value] : undefined) ?? value;
  if (Array.isArray(value))
    return value
      .map((item: unknown) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          if ("purpose" in item && typeof item.purpose === "string")
            return item.purpose;
          if ("name" in item && "value" in item)
            return String(item.name) + " · " + String(item.value);
        }
        return "";
      })
      .filter(Boolean)
      .join(", ");
  return "Требует уточнения";
}
export function evidenceValue(e: Evidence) {
  if (e.status !== "CONFIRMED" || e.rawValue == null) return "Не указано";
  return presentValue(e.rawValue) + (e.unit ? " " + e.unit : "");
}

export function offerCount(count: number) {
  const remainder = count % 100;
  return (
    count +
    " " +
    (remainder >= 11 && remainder <= 14
      ? "предложений"
      : count % 10 === 1
        ? "предложение"
        : count % 10 >= 2 && count % 10 <= 4
          ? "предложения"
          : "предложений")
  );
}
