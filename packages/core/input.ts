import { z } from "zod";

export function normalize(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function skuKey(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‐‑‒–—−]/gu, "-")
    .trim()
    .replace(/\s+/gu, " ");
}

function integer(max: number, fallback: number) {
  return z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(max))
    .default(fallback);
}
const page = { page: integer(1000000, 1), limit: integer(50, 20) };
const short = z.string().trim().min(1).max(120);
const money = z
  .string()
  .regex(/^\d{1,13}(\.\d{1,2})?$/)
  .transform((v) => {
    const [whole, fraction = ""] = v.split(".");
    return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  });
const attr = z
  .string()
  .max(240)
  .refine((s) => /^[^=]+=[^=]+$/.test(s))
  .transform((s) => s.split("=").map(normalize))
  .pipe(z.tuple([z.string().min(1), z.string().min(1)]));
export const searchInput = z
  .strictObject({
    ...page,
    q: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .refine((v) => Boolean(normalize(v)))
      .optional(),
    vendor: short.optional(),
    category: short.optional(),
    group: short.optional(),
    available: z.enum(["true", "false", "unknown"]).optional(),
    minPrice: money.optional(),
    maxPrice: money.optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    attr: z
      .union([z.string().transform((s) => [s]), z.array(z.string()).max(6)])
      .pipe(z.array(attr))
      .optional(),
  })
  .refine(
    (s) =>
      s.minPrice === undefined ||
      s.maxPrice === undefined ||
      s.minPrice <= s.maxPrice,
  )
  .refine(
    (s) =>
      s.currency !== undefined ||
      (s.minPrice === undefined && s.maxPrice === undefined),
  );
export const vendorsInput = z.strictObject({ ...page, q: short.optional() });
export const categoriesInput = z.strictObject({
  ...page,
  q: short.optional(),
  parent: short.optional(),
});
export type Search = z.output<typeof searchInput>;
