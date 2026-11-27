import { interpretation } from "./contracts.js";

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
