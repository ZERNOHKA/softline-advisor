import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { normalize, searchInput, skuKey } from "../core/input.js";
import { product, search } from "../core/search.js";
import {
  card,
  currency,
  evidenceSchema,
  handoffReasons,
  id,
  ids,
  money,
  quantity,
  quote,
  short,
  type Card,
  type Evidence,
  type Handoff,
  type Quote,
  type State,
  type Trace,
} from "./contracts.js";
import { AgentError } from "./provider.js";
import { knowledgeOutput, searchKnowledge } from "../knowledge/search.js";
import { expandQuery } from "../core/query.js";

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
function fromRow(db: DatabaseSync, row: Row, src: Source): Card {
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
type RegistryContext = {
  knowledgePath?: string | undefined;
  licensingRules?: readonly z.infer<typeof licensingRule>[];
  db: DatabaseSync;
  source: Source;
  state: State;
  eligible: Card[];
  allowedIds: Set<string>;
  authorizeQuote: boolean;
  trace: Trace[];
};
function define<I, O>(
  input: z.ZodType<I>,
  output: z.ZodType<O>,
  run: (args: I, c: RegistryContext) => O,
  count?: (result: O) => number,
) {
  return { input, output, run, count };
}
const limit = z.number().int().min(1).max(12).default(8);
const searchArgs = z.strictObject({
  q: short.optional(),
  minUsers: quantity.optional(),
  sku: short.optional(),
  vendor: short.optional(),
  category: id.optional(),
  families: z.array(id).min(1).max(100).optional(),
  maxPriceMinor: money.optional(),
  currency: currency.optional(),
  availableOnly: z.boolean().default(false),
  limit,
  licensing: z.enum(["new", "renewal", "upgrade"]).optional(),
});
const dollars = (n: number) =>
  Math.floor(n / 100) + "." + String(n % 100).padStart(2, "0");
const evidenceRows = z.strictObject({
  field: z.string(),
  cells: z
    .array(
      z.strictObject({
        offerId: id,
        status: z.enum(["CONFIRMED", "UNKNOWN"]),
        evidence: z.array(evidenceSchema).max(120),
      }),
    )
    .max(3),
});
const hitList = z.strictObject({
  products: z.array(card).max(12),
  appliedQuery: short.nullable(),
});
const dictionaries = z
  .array(
    z.strictObject({
      id,
      name: z.string().max(500),
      sourceType: z.literal("CATALOG"),
      sourceHash: z.string(),
      sourceDate: z.string().nullable(),
    }),
  )
  .max(8);
const handoffSchema = z.strictObject({
  status: z.literal("LOCAL_ONLY"),
  summary: short,
  reason: handoffReasons,
  requirements: z.record(
    z.string(),
    z.strictObject({
      value: z.unknown(),
      origin: z.enum([
        "CLIENT",
        "CATALOG",
        "DOCUMENT",
        "ASSUMED",
        "UNKNOWN",
        "CONFLICT",
      ]),
      turn: z.number().int(),
    }),
  ),
  candidateIds: z.array(id).max(12),
  selectedIds: z.array(id).max(3),
  pending: z
    .array(
      z.strictObject({ key: z.string(), text: z.string(), reason: z.string() }),
    )
    .max(3),
  sources: z.array(evidenceSchema).max(150),
  confirmed: z.boolean(),
});
const lookupArgs = z.strictObject({ id });
function get(ctx: RegistryContext, key: string) {
  if (!ctx.allowedIds.has(key))
    throw new AgentError("OFFER_NOT_IN_CONTEXT", 422);
  const row = product(ctx.db, key);
  return row ? fromRow(ctx.db, row, ctx.source) : null;
}
function dict(ctx: RegistryContext, kind: "categories" | "vendors", q: string) {
  return ctx.db
    .prepare(
      "SELECT CAST(id AS TEXT) AS id,name FROM " +
        kind +
        " WHERE ?<>'' AND instr(name_norm,?)>0 ORDER BY CASE WHEN name_norm=? THEN 0 ELSE 1 END,length(name_norm),id LIMIT 8",
    )
    .all(normalize(q), normalize(q), normalize(q))
    .map((r) => ({
      id: String(r.id),
      name: String(r.name),
      sourceType: "CATALOG" as const,
      sourceHash: ctx.source.hash,
      sourceDate: ctx.source.date,
    }));
}
function compare(ctx: RegistryContext, list: string[]) {
  const cards = list.map((key) => get(ctx, key));
  if (cards.some((p) => !p)) throw new AgentError("OFFER_NOT_FOUND", 404);
  const fields = [
    ...new Set(cards.flatMap((p) => p!.evidence.map((e) => e.field))),
  ].slice(0, 32);
  return {
    offerIds: list,
    rows: fields.map((field) => ({
      field,
      cells: cards.map((p) => {
        const evidence = p!.evidence.filter((e) => e.field === field);
        return {
          offerId: p!.id,
          status: evidence.some((e) => e.status === "CONFIRMED")
            ? ("CONFIRMED" as const)
            : ("UNKNOWN" as const),
          evidence,
        };
      }),
    })),
  };
}
const licensingRule = z.strictObject({
  offerId: id,
  sourceHash: z.string(),
  billableUnit: z.enum([
    "user",
    "device",
    "server",
    "license",
    "item",
    "other",
  ]),
  unitsPerOffer: quantity,
  evidence: evidenceSchema,
});
const costOutput = z.strictObject({
  status: z.enum([
    "LICENSING_UNVERIFIED",
    "PRICE_UNCONFIRMED",
    "UNITS_UNCONFIRMED",
    "CONFIRMED",
  ]),
  totalMinor: money.nullable(),
  currency: currency.nullable(),
  evidence: z.array(evidenceSchema).max(2),
});

const registry = {
  search_products: define(
    searchArgs,
    hitList,
    (a, c) => {
      if (a.maxPriceMinor !== undefined && !a.currency)
        throw new AgentError("BUDGET_CURRENCY_REQUIRED", 422);
      if (a.sku) {
        const rows = c.db
          .prepare("SELECT id FROM offers WHERE sku_norm=? ORDER BY id LIMIT ?")
          .all(skuKey(a.sku), a.limit);
        return {
          products: rows.map((r) =>
            fromRow(c.db, product(c.db, String(r.id))!, c.source),
          ),
          appliedQuery: a.sku,
        };
      }
      if (!a.q && !a.category && !a.vendor && !a.families)
        return { products: [], appliedQuery: null };
      const licenseLabel = a.licensing
        ? { new: "Полная версия", renewal: "Продление", upgrade: "Обновление" }[
            a.licensing
          ]
        : undefined;
      const parsed = searchInput.parse({
        q: a.q,
        vendor: a.vendor,
        category: a.category,
        limit: String(a.limit),
        ...(a.availableOnly ? { available: "true" } : {}),
        ...(licenseLabel ? { attr: "Тип лицензии=" + licenseLabel } : {}),
        ...(a.maxPriceMinor === undefined
          ? {}
          : { maxPrice: dollars(a.maxPriceMinor), currency: a.currency }),
      });
      const expanded = a.q && expandQuery(a.q);
      const query = expanded ? { ...parsed, q: expanded } : parsed;
      const lookup = (input: typeof parsed, minUsers?: number) => {
        const result = search(c.db, input, minUsers, a.families);
        return a.licensing === "new" && !result.items.length
          ? search(
              c.db,
              { ...input, attr: [["тип лицензии", "full"]] },
              minUsers,
              a.families,
            )
          : result;
      };
      const capacity =
        a.minUsers === undefined ? null : lookup(query, a.minUsers);
      const result = capacity?.items.length
        ? capacity
        : (() => {
            const alternative = expanded ? lookup(query) : null;
            return alternative?.items.length ? alternative : lookup(parsed);
          })();
      return {
        products: result.items.map((p) => fromRow(c.db, p, c.source)),
        appliedQuery: result.appliedQuery,
      };
    },
    (r) => r.products.length,
  ),
  get_product: define(
    lookupArgs,
    card.nullable(),
    (a, c) => get(c, a.id),
    (r) => Number(Boolean(r)),
  ),
  get_product_variants: define(
    lookupArgs,
    z
      .array(
        z.strictObject({
          relation: z.enum(["SAME_SKU", "SAME_FEED_GROUP"]),
          product: card,
        }),
      )
      .max(12),
    (a, c) => {
      const p = get(c, a.id);
      if (!p) return [];
      return c.db
        .prepare(
          "SELECT id,CASE WHEN sku_norm=? THEN 'SAME_SKU' ELSE 'SAME_FEED_GROUP' END AS relation FROM offers WHERE id<>? AND (sku_norm=? OR group_id=?) ORDER BY relation DESC,id LIMIT 12",
        )
        .all(
          p.sku ? skuKey(p.sku) : null,
          p.id,
          p.sku ? skuKey(p.sku) : null,
          p.groupId,
        )
        .map((r) => ({
          relation: r.relation === "SAME_SKU" ? "SAME_SKU" : "SAME_FEED_GROUP",
          product: fromRow(c.db, product(c.db, String(r.id))!, c.source),
        }));
    },
    (r) => r.length,
  ),
  compare_products: define(
    z.strictObject({ ids: ids.refine((v) => v.length >= 2) }),
    z.strictObject({ offerIds: ids, rows: z.array(evidenceRows).max(32) }),
    (a, c) => compare(c, a.ids),
    (r) => r.offerIds.length,
  ),
  search_categories: define(
    z.strictObject({ q: short }),
    dictionaries,
    (a, c) => dict(c, "categories", a.q),
    (r) => r.length,
  ),
  search_vendors: define(
    z.strictObject({ q: short }),
    dictionaries,
    (a, c) => dict(c, "vendors", a.q),
    (r) => r.length,
  ),
  search_knowledge: define(
    z.strictObject({ q: short }),
    knowledgeOutput,
    (a, c) => searchKnowledge(c.knowledgePath, a.q),
    (r) => r.documents.length,
  ),
  calculate_cost: define(
    z.strictObject({
      id,
      units: quantity.optional(),
      unitType: z
        .enum(["user", "device", "server", "license", "item", "other"])
        .optional(),
    }),
    costOutput,
    (a, c): z.output<typeof costOutput> => {
      const p = get(c, a.id);
      const source = p?.evidence.find((e) => e.field === "price");
      const candidate = c.licensingRules?.find(
        (r) => r.offerId === a.id && r.sourceHash === c.source.hash,
      );
      const rule = candidate && licensingRule.parse(candidate);
      if (!p || !p.priceMinor || !p.currency)
        return {
          status: "PRICE_UNCONFIRMED",
          totalMinor: null,
          currency: p?.currency ?? null,
          evidence: source ? [source] : [],
        };
      if (
        !rule ||
        rule.evidence.sourceType !== "DOCUMENT" ||
        rule.evidence.offerId !== a.id ||
        rule.evidence.status !== "CONFIRMED"
      )
        return {
          status: "LICENSING_UNVERIFIED",
          totalMinor: null,
          currency: p.currency,
          evidence: source ? [source] : [],
        };
      if (!a.units || a.unitType !== rule.billableUnit)
        return {
          status: "UNITS_UNCONFIRMED",
          totalMinor: null,
          currency: p.currency,
          evidence: [rule.evidence],
        };
      const block = BigInt(rule.unitsPerOffer);
      const total =
        ((BigInt(a.units) + block - 1n) / block) * BigInt(p.priceMinor);
      if (total > 999999999999999n) throw new AgentError("COST_LIMIT", 422);
      return {
        status: "CONFIRMED",
        totalMinor: Number(total),
        currency: p.currency,
        evidence: [source!, rule.evidence],
      };
    },
  ),
  prepare_handoff: define(
    z.strictObject({ reason: handoffReasons }),
    handoffSchema,
    (a, c): Handoff => {
      const missing =
        a.reason === "COMPATIBILITY_UNVERIFIED"
          ? "Совместимость и обязательные функции"
          : a.reason === "LICENSING_UNVERIFIED"
            ? "Действующая лицензия и правила поставщика"
            : a.reason === "SPECIAL_CONDITIONS"
              ? "Документальные условия покупки"
              : a.reason === "INDIVIDUAL_PRICE"
                ? "Актуальная стоимость"
                : null;
      const pending =
        c.state.pending.length || !missing
          ? c.state.pending
          : [
              {
                key: "manager_verification",
                text: "Проверить: " + missing,
                reason: "В текущих источниках подтверждения отсутствуют.",
              },
            ];
      return {
        status: "LOCAL_ONLY",
        summary:
          [
            c.state.fields.purpose,
            c.state.fields.product,
            c.state.fields.sku,
          ].find((field) => field?.origin === "CLIENT" && field.value)?.value ??
          "Запрос по каталогу программного обеспечения",
        reason: a.reason,
        requirements: c.state.fields,
        candidateIds: c.state.found,
        selectedIds: c.state.proposal?.ids ?? [],
        pending,
        sources: c.eligible.flatMap((p) =>
          p.evidence.filter((e) => ["name", "url"].includes(e.field)),
        ),
        confirmed: c.state.proposal?.confirmed ?? false,
      };
    },
  ),
  prepare_quote_draft: define(
    z.strictObject({ proposalId: z.uuid() }),
    quote,
    (a, c): Quote => {
      const proposal = c.state.proposal;
      if (
        !c.authorizeQuote ||
        !proposal?.confirmed ||
        proposal.id !== a.proposalId ||
        proposal.sourceHash !== c.source.hash
      )
        throw new AgentError("CONFIRMATION_REQUIRED", 409);
      return {
        status: "LOCAL_DRAFT",
        proposalId: proposal.id,
        createdAt: new Date().toISOString(),
        scope: "OFFER_SELECTION",
        totalMinor: null,
        reviewRequired: true,
        lines: proposal.ids.map((offerId) => {
          const p = get(c, offerId);
          const source = p?.evidence.find(
            (e) => e.field === "price" && e.status === "CONFIRMED",
          );
          if (!p?.priceMinor || !p.currency || p.available !== true || !source)
            throw new AgentError("OFFER_NOT_QUOTE_ELIGIBLE", 409);
          return {
            offerId,
            sku: p.sku,
            name: p.name,
            unitPriceMinor: p.priceMinor,
            currency: p.currency,
            source,
          };
        }),
      };
    },
  ),
};
type Tools = typeof registry;
export type ToolName = keyof Tools;
type Args<K extends ToolName> = z.input<Tools[K]["input"]>;
type Result<K extends ToolName> = z.output<Tools[K]["output"]>;
export class ToolRunner {
  private calls = 0;
  constructor(
    private context: RegistryContext,
    private onTool?: (active: boolean) => void,
  ) {}
  run<K extends ToolName>(name: K, args: Args<K>): Result<K> {
    return this.execute(name, args) as Result<K>;
  }
  execute(name: string, args: unknown): unknown {
    if (++this.calls > 12) throw new AgentError("TOOL_BUDGET", 422);
    if (!Object.hasOwn(registry, name)) {
      this.context.trace.push({ event: "tool_error", code: "UNKNOWN_TOOL" });
      throw new AgentError("UNKNOWN_TOOL", 422);
    }
    const target = name as ToolName;
    const tool = registry[target] as unknown as ReturnType<
      typeof define<unknown, unknown>
    >;
    const parsed = tool.input.safeParse(args);
    if (!parsed.success) {
      this.context.trace.push({
        event: "tool_error",
        tool: target,
        code: "INVALID_TOOL_ARGS",
      });
      throw new AgentError("INVALID_TOOL_ARGS", 422);
    }
    const start = performance.now();
    this.onTool?.(true);
    try {
      const value = tool.output.parse(tool.run(parsed.data, this.context));
      const elapsed = Math.round(performance.now() - start);
      if (elapsed > 1500) throw new AgentError("TOOL_TIMEOUT", 503);
      this.context.trace.push({
        event: "tool",
        tool: target,
        elapsedMs: elapsed,
        ...(tool.count ? { count: tool.count(value) } : {}),
        ...(args && typeof args === "object"
          ? { fields: Object.keys(args).slice(0, 12) }
          : {}),
        sources: [this.context.source.hash],
      });
      return value;
    } catch (e) {
      const error =
        e instanceof AgentError ? e : new AgentError("TOOL_FAILED", 502);
      this.context.trace.push({
        event: "tool_error",
        tool: target,
        code: error.code,
        elapsedMs: Math.round(performance.now() - start),
      });
      throw error;
    } finally {
      this.onTool?.(false);
    }
  }
}
