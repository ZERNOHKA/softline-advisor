import { z } from "zod";
import type { KnowledgeHit, KnowledgeResult } from "../knowledge/search.js";
import type { LicenseFact } from "./licensing.js";
import type { DialogMetrics, TurnMetrics } from "./metrics.js";
export const intents = z.enum([
  "PRODUCT_LOOKUP",
  "PRODUCT_RECOMMENDATION",
  "PRODUCT_COMPARISON",
  "PRODUCT_QUESTION",
  "PRICE_REQUEST",
  "AVAILABILITY_REQUEST",
  "LICENSE_RENEWAL",
  "LICENSE_UPGRADE",
  "PURCHASE_CONDITIONS",
  "QUOTE_REQUEST",
  "HUMAN_HANDOFF",
  "CLARIFICATION",
  "OUT_OF_SCOPE",
  "UNKNOWN",
]);
export type Intent = z.infer<typeof intents>;
export const short = z.string().trim().min(1).max(120);
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const quantity = z.number().int().min(1).max(1000000);
export const money = z.number().int().min(1).max(999999999999999);
export const currency = z.string().regex(/^[A-Z]{3}$/);
const facet = z.strictObject({ name: short, value: short });
const strings = z.array(short).max(8);
export const requirements = z.strictObject({
  product: short,
  vendor: short,
  sku: short,
  category: id,
  edition: short,
  version: short,
  purpose: short,
  licensing: z.enum(["new", "renewal", "upgrade", "expansion"]),
  term: short,
  users: quantity,
  employees: quantity,
  devices: quantity,
  servers: quantity,
  cores: quantity,
  objects: quantity,
  architecture: short,
  fulfilment: short,
  russianRegistry: z.literal(true),
  alternative: z.literal(true),
  needs: z
    .array(
      z.strictObject({
        purpose: short,
        query: short,
        required: z.array(facet).max(4),
      }),
    )
    .min(2)
    .max(3),
  units: quantity,
  unitType: z.enum(["user", "device", "server", "license", "item", "other"]),
  os: short,
  infrastructure: short,
  deployment: short,
  budgetMinor: z.number().int().nonnegative().max(999999999999999),
  currency,
  budgetScope: z.enum(["unit", "total"]),
  required: z.array(facet).max(8),
  preferred: z.array(facet).max(8),
  excluded: strings,
});
export type Requirements = z.infer<typeof requirements>;
export type Key = keyof Requirements;
export const keys = requirements.keyof();
export type Values = Partial<Requirements>;
export type Origin =
  "CLIENT" | "CATALOG" | "DOCUMENT" | "ASSUMED" | "UNKNOWN" | "CONFLICT";
export type Fields = Partial<{
  [K in Key]: { value: Requirements[K] | null; origin: Origin; turn: number };
}>;
export const evidenceSchema = z.strictObject({
  offerId: id,
  sourceType: z.enum(["CATALOG", "DOCUMENT"]),
  url: z.string().max(2048).nullable(),
  field: z.string().max(180),
  rawValue: z.union([z.string().max(2000), z.boolean(), z.number(), z.null()]),
  unit: z.string().max(120).nullable(),
  sourceDate: z.string().nullable(),
  sourceHash: z.string(),
  status: z.enum(["CONFIRMED", "UNKNOWN"]),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export const attribute = z.strictObject({
  name: short,
  value: z.string().max(2000).nullable(),
  unit: short.nullable(),
  known: z.boolean(),
});
export const card = z.strictObject({
  id,
  name: z.string().min(1).max(2000),
  sku: z.string().max(120).nullable(),
  vendor: z.string().max(500).nullable(),
  categoryId: id.nullable(),
  categoryName: z.string().max(500).nullable(),
  groupId: id.nullable(),
  currency: currency.nullable(),
  priceMinor: z.number().int().nonnegative().nullable(),
  priceStatus: z.enum(["LISTED", "SOURCE_ZERO", "UNKNOWN"]),
  available: z.boolean().nullable(),
  sourceUrl: z.string().max(2048).nullable(),
  sourceDate: z.string().nullable(),
  sourceHash: z.string(),
  attributes: z.array(attribute).max(120),
  evidence: z.array(evidenceSchema).max(132),
  rankTier: z.number().int().min(1).max(5).optional(),
});
export type Card = z.infer<typeof card>;
export type Check = {
  key: string;
  mandatory: boolean;
  status: "MATCH" | "MISMATCH" | "UNKNOWN" | "CONFLICT" | "NOT_APPLICABLE";
  reason: string;
  evidence: Evidence[];
};
export type Candidate = {
  product: Card;
  subject?: import("./retrieval-scope.js").Subject;
  status: "MATCH" | "MISMATCH" | "UNKNOWN" | "CONFLICT";
  checks: Check[];
  licensing: LicenseFact[];
};
export const ids = z
  .array(id)
  .min(1)
  .max(3)
  .refine((a) => new Set(a).size === a.length);
export const action = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("select"), offerIds: ids }),
  z.strictObject({
    type: z.literal("confirm"),
    offerIds: ids,
    proposalId: z.uuid(),
  }),
  z.strictObject({ type: z.literal("handoff") }),
  z.strictObject({ type: z.literal("cancel"), proposalId: z.uuid() }),
]);
export const messageInput = z.union([
  z.strictObject({ text: z.string().trim().min(1).max(2000) }),
  z.strictObject({ action }),
]);
export type Input = z.infer<typeof messageInput>;
// Some models serialize numeric catalogue IDs as JSON numbers.
function modelOfferId(value: unknown): unknown {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : value;
}
const toolOfferId = z.preprocess(modelOfferId, id);
export const toolPlan = z.discriminatedUnion("tool", [
  z.strictObject({
    tool: z.literal("search_products"),
    args: z.strictObject({ q: short.optional() }),
  }),
  z.strictObject({
    tool: z.literal("get_product"),
    args: z.strictObject({ id: toolOfferId }),
  }),
  z.strictObject({
    tool: z.literal("get_product_variants"),
    args: z.strictObject({ id: toolOfferId }),
  }),
  z.strictObject({
    tool: z.literal("compare_products"),
    args: z.strictObject({
      ids: z.preprocess(
        (value) => (Array.isArray(value) ? value.map(modelOfferId) : value),
        ids,
      ),
    }),
  }),
  z.strictObject({
    tool: z.literal("search_categories"),
    args: z.strictObject({ q: short }),
  }),
  z.strictObject({
    tool: z.literal("search_vendors"),
    args: z.strictObject({ q: short }),
  }),
  z.strictObject({
    tool: z.literal("search_knowledge"),
    args: z.strictObject({ q: short }),
  }),
]);
export const interpretation = z.strictObject({
  primary: intents,
  secondary: z.array(intents).max(5).default([]),
  set: requirements.partial().default({}),
  clear: z.array(keys).max(12).default([]),
  conflicts: z.array(keys).max(8).default([]),
  assumed: z.array(keys).max(12).default([]),
  unknown: z.array(keys).max(12).default([]),
  tools: z.array(toolPlan).max(4).default([]),
  wording: z.enum(["direct", "helpful"]).default("direct"),
});
export type Interpretation = z.output<typeof interpretation>;
export type Phase =
  | "UNDERSTAND"
  | "CLARIFY"
  | "RETRIEVE"
  | "EVALUATE"
  | "RECOMMEND"
  | "ANSWER"
  | "AWAIT_CONFIRMATION"
  | "QUOTE_READY"
  | "ESCALATE"
  | "COMPLETE";
export type Question = { key: string; text: string; reason: string };
export type Proposal = {
  id: string;
  ids: string[];
  sourceHash: string;
  confirmed: boolean;
};
export type Trace = {
  event: string;
  phase?: Phase;
  tool?: string;
  elapsedMs?: number;
  count?: number;
  code?: string;
  fields?: string[];
  intent?: Intent;
  candidate?: string;
  sources?: string[];
  attempts?: number;
  inputTokens?: number;
  outputTokens?: number;
  providerTiming?: import("./provider.js").ProviderTiming;
};
export const handoffReasons = z.enum([
  "CLIENT_REQUEST",
  "INSUFFICIENT_INFORMATION",
  "COMPLEX_CONFIGURATION",
  "LICENSING_UNVERIFIED",
  "INDIVIDUAL_PRICE",
  "COMPATIBILITY_UNVERIFIED",
  "SPECIAL_CONDITIONS",
  "OUT_OF_SCOPE",
]);
export type HandoffReason = z.infer<typeof handoffReasons>;
export const quote = z.strictObject({
  status: z.literal("LOCAL_DRAFT"),
  proposalId: z.uuid(),
  createdAt: z.iso.datetime().optional(),
  scope: z.literal("OFFER_SELECTION"),
  lines: z
    .array(
      z.strictObject({
        offerId: id,
        sku: z.string().max(120).nullable().optional(),
        name: z.string(),
        unitPriceMinor: money,
        currency,
        source: evidenceSchema,
      }),
    )
    .min(1)
    .max(3),
  totalMinor: z.null(),
  reviewRequired: z.literal(true),
});
export type Quote = z.infer<typeof quote>;
export type Handoff = {
  status: "LOCAL_ONLY";
  summary: string;
  reason: HandoffReason;
  requirements: Fields;
  candidateIds: string[];
  selectedIds: string[];
  pending: Question[];
  sources: Evidence[];
  confirmed: boolean;
};
export type Response = {
  mode?: "LOCAL_CATALOG";
  focusedOfferId?: string;
  knowledge?: KnowledgeResult & {
    confirmed: KnowledgeHit[];
    conflicts?: string[];
  };
  resolution?: {
    status: "FULL" | "PARTIAL" | "CLARIFICATION" | "SPECIALIST" | "UNRESOLVED";
    solved: string[];
    open: string[];
  };
  needs?: { purpose: string; candidateIds: string[]; checked: Candidate[] }[];
  alternative?: { anchorId: string | null; candidateIds: string[] } | null;
  metrics?: TurnMetrics;
  text: string;
  type:
    | "CLARIFICATION"
    | "RESULTS"
    | "ANSWER"
    | "CONFIRMATION"
    | "QUOTE_DRAFT"
    | "HANDOFF"
    | "ERROR";
  phase: Phase;
  questions: Question[];
  products: Card[];
  evaluations: Candidate[];
  comparison: Comparison | null;
  sources: Evidence[];
  warnings: string[];
  nextActions: string[];
  handoff: Handoff | null;
  quote: Quote | null;
  quoteReady: boolean;
  proposal: Proposal | null;
  appliedQuery: string | null;
};
export type Comparison = {
  offerIds: string[];
  rows: {
    field: string;
    cells: {
      offerId: string;
      status: "CONFIRMED" | "UNKNOWN";
      evidence: Evidence[];
    }[];
  }[];
};
export type State = {
  metrics?: DialogMetrics;
  id: string;
  revision: number;
  turn: number;
  phase: Phase;
  primary: Intent;
  secondary: Intent[];
  fields: Fields;
  found: string[];
  pending: Question[];
  asked: string[];
  proposal: Proposal | null;
  sourceHash: string | null;
  quote: Quote | null;
  handoff: Handoff | null;
  last: Response | null;
  history: { role: "client" | "agent"; text: string }[];
};
