import type { Offer } from "./api";
import { formatMoney } from "./presentation";

export type ProductView = Pick<
  Offer,
  | "id"
  | "name"
  | "vendor"
  | "sku"
  | "available"
  | "priceMinor"
  | "currency"
  | "attributes"
  | "sourceUrl"
> & {
  priceStatus: string;
  sourceDate?: string | null;
};

export const importantAttribute =
  /редакция|срок действия|тип лицензии|модель лицензирования|поставки|совместимая архитектура|до$/iu;
export const eligibility = {
  MATCH: "Проверенные требования совпадают",
  UNKNOWN: "Требуется проверка",
  CONFLICT: "Условия противоречат друг другу",
  MISMATCH: "Не соответствует требованиям",
};
export function priceText(product: ProductView) {
  return product.priceMinor !== null &&
    product.currency &&
    product.priceStatus.toUpperCase() === "LISTED"
    ? formatMoney(product.priceMinor, product.currency)
    : product.priceStatus.toUpperCase() === "SOURCE_ZERO"
      ? "Цена по запросу"
      : "Цена требует уточнения";
}
