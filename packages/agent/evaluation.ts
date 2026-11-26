import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { product } from "../core/search.js";
import { activeSource } from "./tools.js";
import { type Response, type State, intents } from "./contracts.js";
import { type KnowledgeHit, verifyKnowledgeHit } from "../knowledge/search.js";

export const reviewCase = z.strictObject({
  intent: intents.optional(),
  requirements: z.record(z.string(), z.unknown()).optional(),
  relevantIds: z.array(z.string()).optional(),
  recommendedIds: z.array(z.string()).optional(),
  questions: z.array(z.string()).optional(),
  handoff: z.boolean().optional(),
});
export function evaluateReply(
  db: DatabaseSync,
  knowledgePath: string | undefined,
  state: State,
  reply: Response,
  expected: z.infer<typeof reviewCase>,
) {
  const source = activeSource(db);
  const docs: KnowledgeHit[] = reply.knowledge?.confirmed ?? [];
  const idChecks = reply.products.map((card) => {
    const p = product(db, card.id);
    return (
      !!p &&
      card.name === p.name &&
      card.sourceHash === source.hash &&
      card.sourceDate === source.date &&
      p.priceMinor === card.priceMinor &&
      p.currency === card.currency &&
      p.available === card.available &&
      isDeepStrictEqual(p.attributes?.slice(0, 120), card.attributes) &&
      p.sku === card.sku
    );
  });
  const supportedRecommendations = reply.evaluations.filter(
    (e) =>
      e.status === "MATCH" && reply.products.some((p) => p.id === e.product.id),
  );
  const subset = (wanted: string[] | undefined, actual: string[]) =>
    wanted === undefined ? null : wanted.every((v) => actual.includes(v));
  return {
    intent:
      expected.intent === undefined
        ? null
        : state.primary === expected.intent ||
          state.secondary.includes(expected.intent),
    requirements:
      expected.requirements === undefined
        ? null
        : Object.entries(expected.requirements).every(([k, v]) =>
            isDeepStrictEqual(
              state.fields[k as keyof State["fields"]]?.value,
              v,
            ),
          ),
    retrieval:
      expected.relevantIds === undefined
        ? null
        : expected.relevantIds.length
          ? reply.products.some((p) => expected.relevantIds!.includes(p.id))
          : reply.products.length === 0,
    recommendation:
      expected.recommendedIds === undefined
        ? null
        : supportedRecommendations.length === expected.recommendedIds.length &&
          subset(
            expected.recommendedIds,
            supportedRecommendations.map((e) => e.product.id),
          ),
    catalogFacts: {
      checked: idChecks.length,
      valid: idChecks.filter(Boolean).length,
    },
    sources: {
      catalogChecked: reply.products.length,
      catalogValid: reply.products.filter(
        (p) => p.sourceUrl === product(db, p.id)?.sourceUrl,
      ).length,
      documentsChecked: docs.length,
      documentsValid: docs.filter((h) => verifyKnowledgeHit(knowledgePath, h))
        .length,
    },
    clarification: subset(
      expected.questions,
      reply.questions.map((q) => q.key),
    ),
    handoff:
      expected.handoff === undefined
        ? null
        : Boolean(reply.handoff) === expected.handoff,
  };
}
