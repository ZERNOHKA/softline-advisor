import { randomUUID } from "node:crypto";
import type { State, Response, Input } from "./contracts.js";
import { agreementBlocked, evaluate } from "./policy.js";
import { AgentError } from "./provider-error.js";
import { compose } from "./response.js";
import type { RegistryContext, ToolRunner } from "./tools.js";

export function decideAgreement(
  action: Extract<Input, { action: unknown }>["action"],
  context: RegistryContext,
  tools: ToolRunner,
  phase: (next: State["phase"]) => void,
): Response {
  const { state, source, eligible, allowedIds } = context;
  if (action.type === "handoff") {
    if (state.last) eligible.push(...state.last.products);
    phase("ESCALATE");
    return compose(state, {
      handoff: tools.run("prepare_handoff", { reason: "CLIENT_REQUEST" }),
      products: eligible,
      evaluations: state.last?.evaluations ?? [],
    });
  }
  const current = state.proposal;
  if (action.type === "cancel") {
    if (
      !current ||
      current.id !== action.proposalId ||
      current.sourceHash !== source.hash
    )
      throw new AgentError("CONFIRMATION_REQUIRED", 409);
    state.proposal = null;
    state.quote = null;
    state.handoff = null;
    phase("ANSWER");
    return compose(state, {
      products: state.last?.products ?? [],
      evaluations: state.last?.evaluations ?? [],
    });
  }
  if (
    action.type === "confirm" &&
    (!current ||
      current.confirmed ||
      current.id !== action.proposalId ||
      current.sourceHash !== source.hash ||
      JSON.stringify([...current.ids].sort()) !==
        JSON.stringify([...action.offerIds].sort()))
  )
    throw new AgentError("CONFIRMATION_REQUIRED", 409);
  if (action.offerIds.some((value) => !allowedIds.has(value)))
    throw new AgentError("OFFER_NOT_IN_CONTEXT", 422);
  for (const value of action.offerIds) {
    const item = tools.run("get_product", { id: value });
    if (!item) throw new AgentError("OFFER_NOT_FOUND", 404);
    eligible.push(item);
  }
  const evaluated = eligible.map((p) => evaluate(p, state.fields, true));
  if (
    eligible.some((p) => p.priceStatus !== "LISTED" || !p.currency) ||
    evaluated.some((e) => e.status !== "MATCH") ||
    agreementBlocked(state)
  )
    throw new AgentError("OFFER_NOT_QUOTE_ELIGIBLE", 409);
  if (action.type === "select") {
    state.quote = null;
    state.pending = state.pending.filter(
      (q) => !["term", "edition", "alternative"].includes(q.key),
    );
    state.proposal = {
      id: randomUUID(),
      ids: action.offerIds,
      sourceHash: source.hash,
      confirmed: false,
    };
    phase("AWAIT_CONFIRMATION");
    return compose(state, { products: eligible, evaluations: evaluated });
  }
  state.proposal = { ...current!, confirmed: true };
  context.authorizeQuote = true;
  const quote = tools.run("prepare_quote_draft", {
    proposalId: action.proposalId,
  });
  phase("QUOTE_READY");
  return compose(state, {
    products: eligible,
    evaluations: evaluated,
    quote,
  });
}
