import { z } from "zod";
import type { Response, Trace } from "./contracts.js";

export type Tariff = {
  currency: string;
  inputPerMillion: number;
  outputPerMillion: number;
};
const rate = z.coerce.number().finite().min(0).max(1000000);
export function readTariff(env: NodeJS.ProcessEnv): Tariff | undefined {
  const input = env.AGENT_COST_INPUT_PER_MILLION,
    output = env.AGENT_COST_OUTPUT_PER_MILLION,
    currency = env.AGENT_COST_CURRENCY;
  if (!input?.trim() || !output?.trim() || !currency?.trim()) return undefined;
  const values = z
    .strictObject({
      currency: z.string().regex(/^[A-Z]{3}$/),
      inputPerMillion: rate,
      outputPerMillion: rate,
    })
    .safeParse({ currency, inputPerMillion: input, outputPerMillion: output });
  return values.success ? values.data : undefined;
}
export type TurnMetrics = {
  durationMs: number;
  llmCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  toolCalls: number;
  candidateCount: number;
  cost: { currency: string; amount: number } | null;
};
type Outcomes = NonNullable<Response["resolution"]>["status"];
export type DialogMetrics = {
  turns: number;
  failedTurns: number;
  processingMs: number;
  elapsedMs: number;
  llmCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  toolCalls: number;
  candidateCount: number;
  cost: { currency: string; amount: number } | null;
  startedAt: number;
  outcomes: Partial<Record<Outcomes, number>>;
  lastOutcome: Outcomes | null;
  specialistTurns: number;
};
export function turnMetrics(
  events: Trace[],
  durationMs: number,
  candidates: number,
  tariff?: Tariff,
): TurnMetrics {
  const calls = events.filter((e) => e.event === "llm");
  const failed = events
    .filter((e) => e.event === "turn_error")
    .reduce((s, e) => s + (e.attempts ?? 0), 0);
  const llmCalls = calls.reduce((s, e) => s + (e.attempts ?? 1), 0) + failed;
  const known =
    failed === 0 &&
    calls.every(
      (e) =>
        (e.attempts ?? 1) === 1 &&
        e.inputTokens !== undefined &&
        e.outputTokens !== undefined,
    );
  const inputTokens = known
    ? calls.reduce((n, e) => n + e.inputTokens!, 0)
    : null;
  const outputTokens = known
    ? calls.reduce((n, e) => n + e.outputTokens!, 0)
    : null;
  return {
    durationMs,
    llmCalls,
    inputTokens,
    outputTokens,
    toolCalls: events.filter(
      (e) => e.event === "tool" || (e.event === "tool_error" && e.tool),
    ).length,
    candidateCount: candidates,
    cost:
      tariff && inputTokens !== null && outputTokens !== null
        ? {
            currency: tariff.currency,
            amount:
              (inputTokens * tariff.inputPerMillion +
                outputTokens * tariff.outputPerMillion) /
              1000000,
          }
        : null,
  };
}
const sum = (a: number | null, b: number | null) =>
  a === null || b === null ? null : a + b;
export function accumulate(
  previous: DialogMetrics | undefined,
  turn: TurnMetrics,
  startedAt: number,
  reply?: Response,
): DialogMetrics {
  const last = reply?.resolution?.status,
    outcomes = { ...previous?.outcomes };
  if (last) outcomes[last] = (outcomes[last] ?? 0) + 1;
  const priorCost = previous?.cost;
  const baseline = priorCost?.amount ?? 0;
  const cost =
    turn.cost && (!previous || priorCost?.currency === turn.cost.currency)
      ? { currency: turn.cost.currency, amount: baseline + turn.cost.amount }
      : null;
  return {
    turns: (previous?.turns ?? 0) + Number(Boolean(reply)),
    failedTurns: (previous?.failedTurns ?? 0) + Number(!reply),
    processingMs: (previous?.processingMs ?? 0) + turn.durationMs,
    elapsedMs: Math.max(0, Date.now() - (previous?.startedAt ?? startedAt)),
    startedAt: previous?.startedAt ?? startedAt,
    llmCalls: (previous?.llmCalls ?? 0) + turn.llmCalls,
    inputTokens: sum(previous ? previous.inputTokens : 0, turn.inputTokens),
    outputTokens: sum(previous ? previous.outputTokens : 0, turn.outputTokens),
    toolCalls: (previous?.toolCalls ?? 0) + turn.toolCalls,
    candidateCount: (previous?.candidateCount ?? 0) + turn.candidateCount,
    outcomes,
    lastOutcome: last ?? previous?.lastOutcome ?? null,
    specialistTurns:
      (previous?.specialistTurns ?? 0) + Number(Boolean(reply?.handoff)),
    cost,
  };
}
export function estimateWorkload(input: {
  requests: number;
  fullShare: number;
  partialShare: number;
  fullMinutesSaved: number;
  partialMinutesSaved: number;
}) {
  const values = z
    .strictObject({
      requests: z.number().nonnegative(),
      fullShare: z.number().min(0).max(1),
      partialShare: z.number().min(0).max(1),
      fullMinutesSaved: z.number().nonnegative(),
      partialMinutesSaved: z.number().nonnegative(),
    })
    .refine((value) => value.fullShare + value.partialShare <= 1)
    .parse(input);
  return (
    (values.requests *
      (values.fullShare * values.fullMinutesSaved +
        values.partialShare * values.partialMinutesSaved)) /
    60
  );
}

export function summarizeDialogs(dialogs: DialogMetrics[]) {
  const evaluated = dialogs.filter((d) => d.lastOutcome !== null);
  const fraction = (test: (d: DialogMetrics) => boolean) =>
    evaluated.length ? evaluated.filter(test).length / evaluated.length : null;
  return {
    evaluated: evaluated.length,
    unevaluated: dialogs.length - evaluated.length,
    fullShare: fraction((d) => d.lastOutcome === "FULL"),
    partialShare: fraction((d) => d.lastOutcome === "PARTIAL"),
    specialistShare: fraction((d) => d.specialistTurns > 0),
  };
}
