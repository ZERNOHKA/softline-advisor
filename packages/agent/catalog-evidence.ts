import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { product, search } from "../core/search.js";
import { card, type Card, type Evidence } from "./contracts.js";
import { AgentError } from "./provider-error.js";

export type Source = { date: string | null; hash: string };
export function activeSource(db: DatabaseSync): Source {
  const row = db
    .prepare(
      "SELECT r.source_date,r.sha256 FROM catalog_state s JOIN import_runs r ON s.run_id=r.id",
    )
    .get();
  if (!row || typeof row.sha256 !== "string")
    throw new AgentError("CATALOG_UNAVAILABLE");
  return {
    date: typeof row.source_date === "string" ? row.source_date : null,
    hash: row.sha256,
  };
}
function safeUrl(raw: string | null) {
  try {
    const url = new URL(raw ?? "");
    return ["https:", "http:"].includes(url.protocol) &&
      url.hostname === "store.softline.ru" &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
type Row =
  | ReturnType<typeof search>["items"][number]
  | NonNullable<ReturnType<typeof product>>;
export function fromRow(db: DatabaseSync, row: Row, src: Source): Card {
  const url = safeUrl(row.sourceUrl ?? null);
  const raw = z
    .record(z.string(), z.union([z.string(), z.null()]))
    .parse(
      JSON.parse(
        String(
          db.prepare("SELECT raw_fields FROM offers WHERE id=?").get(row.id)
            ?.raw_fields,
        ),
      ),
    );
  const evidence = (
    field: string,
    rawValue: Evidence["rawValue"],
    known = rawValue !== null,
    unit: string | null = null,
  ): Evidence => ({
    offerId: row.id,
    sourceType: "CATALOG",
    url,
    field,
    rawValue,
    unit,
    sourceDate: src.date,
    sourceHash: src.hash,
    status: known ? "CONFIRMED" : "UNKNOWN",
  });
  const attrs = (row.attributes ?? []).slice(0, 120);
  const core = [
    evidence("name", row.name),
    evidence("vendorCode", row.sku),
    evidence("vendor", row.vendor),
    evidence("categoryId", row.categoryId),
    evidence("group_id", row.groupId),
    evidence("price", raw.price ?? null, row.priceStatus === "listed"),
    evidence("available", row.available ?? null),
    evidence("currencyId", row.currency),
    evidence("url", url),
  ];
  return card.parse({
    id: row.id,
    name: row.name,
    sku: row.sku,
    vendor: row.vendor,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    groupId: row.groupId,
    currency: row.currency,
    priceMinor: row.priceMinor,
    priceStatus:
      row.priceStatus === "listed"
        ? "LISTED"
        : row.priceStatus === "source_zero"
          ? "SOURCE_ZERO"
          : "UNKNOWN",
    available: row.available ?? null,
    sourceUrl: url,
    sourceDate: src.date,
    sourceHash: src.hash,
    attributes: attrs,
    evidence: [
      ...core,
      ...attrs.map((a) =>
        evidence("param:" + a.name, a.value, a.known, a.unit),
      ),
    ],
    ...(row.rankTier === undefined ? {} : { rankTier: row.rankTier }),
  });
}
