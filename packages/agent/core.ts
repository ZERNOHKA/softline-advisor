import type { DatabaseSync } from "node:sqlite";
import { inputText } from "./response.js";
import {
  interpretation,
  type Input,
  type Trace,
  type Interpretation,
} from "./contracts.js";
import { activeSource } from "./tools.js";
import { decide, type Decision } from "./decision.js";
import { decideInWorker } from "./worker-client.js";
import { AgentError, redact, type Provider } from "./provider.js";
import type { Sessions } from "./store.js";
import { accumulate, turnMetrics } from "./metrics.js";

const localActions =
  /^выбираю (?:id[: ]+)?([a-z0-9_-]+(?:\s*,\s*[a-z0-9_-]+){0,2})[.!]?$/iu;
const confirmText = /^подтверждаю (?:выбор|набор)[.!]?$/iu;
export class Agent {
  private busy = new Set<string>();
  constructor(
    readonly db: DatabaseSync,
    readonly sessions: Sessions,
    readonly provider: Provider | null,
    readonly catalogPath?: string,
    readonly knowledgePath?: string,
    readonly tariff?: import("./metrics.js").Tariff,
  ) {}
  private async decide(job: Decision) {
    if (!this.catalogPath)
      return decide(this.db, job, undefined, this.knowledgePath);
    return decideInWorker(this.catalogPath, job, this.knowledgePath);
  }
  read(id: string, token: string) {
    const row = this.sessions.read(id, token);
    if (
      row.state.sourceHash &&
      row.state.sourceHash !== activeSource(this.db).hash
    ) {
      row.state = {
        ...row.state,
        phase: "UNDERSTAND",
        found: [],
        proposal: null,
        quote: null,
        handoff: null,
        last: null,
        sourceHash: null,
      };
    }
    return row;
  }
  async send(id: string, token: string, input: Input) {
    const { state: previous, trace } = this.read(id, token);
    if (this.busy.has(id)) throw new AgentError("TURN_IN_PROGRESS", 409);
    if (this.busy.size >= 6) throw new AgentError("AGENT_BUSY");
    if (previous.turn >= 50) throw new AgentError("SESSION_TURN_LIMIT", 409);
    this.busy.add(id);
    const events: Trace[] = [];
    const state = { ...previous, turn: previous.turn + 1 };
    state.phase = "UNDERSTAND";
    events.push({ event: "phase", phase: "UNDERSTAND" });
    const start = performance.now();
    const startedAt = Date.now();
    try {
      let action = "action" in input ? input.action : null;
      const text = "text" in input ? redact(input.text) : null;
      const ids = text?.match(localActions)?.[1]?.split(/\s*,\s*/);
      if (ids && new Set(ids).size === ids.length)
        action = { type: "select", offerIds: ids };
      if (text && confirmText.test(text) && state.proposal) {
        action = {
          type: "confirm",
          offerIds: state.proposal.ids,
          proposalId: state.proposal.id,
        };
      }
      let extraction: Interpretation | null = null;
      if (!action) {
        if (!this.provider) throw new AgentError("LLM_NOT_CONFIGURED");
        const result = await this.provider.interpret(text!, state);
        events.push({
          event: "llm",
          attempts: result.attempts,
          elapsedMs: Math.round(performance.now() - start),
          ...(result.inputTokens === undefined
            ? {}
            : { inputTokens: result.inputTokens }),
          ...(result.outputTokens === undefined
            ? {}
            : { outputTokens: result.outputTokens }),
        });
        extraction = interpretation.parse(result.value);
      }
      const decision = { state, events, action, extraction, text };
      const result = await this.decide(decision);
      result.metrics = turnMetrics(
        events,
        Math.round(performance.now() - start),
        result.evaluations.length || result.products.length,
        this.tariff,
      );
      state.metrics = accumulate(
        previous.metrics,
        result.metrics,
        startedAt,
        result,
      );
      state.last = result;
      if (result.quote) state.quote = result.quote;
      if (result.handoff) state.handoff = result.handoff;
      state.history = [
        ...state.history,
        { role: "client" as const, text: text ?? inputText(action!) },
        { role: "agent" as const, text: result.text },
      ].slice(-20);
      events.push({
        event: "turn",
        elapsedMs: Math.round(performance.now() - start),
        count: result.products.length,
      });
      return {
        state: this.sessions.save(state, previous.revision, [
          ...trace,
          ...events,
        ]),
        reply: result,
      };
    } catch (e) {
      const err =
        e instanceof AgentError ? e : new AgentError("AGENT_ERROR", 502);
      if (err.code !== "SESSION_CHANGED") {
        events.push({
          event: "turn_error",
          code: err.code,
          attempts: err.attempts,
          elapsedMs: Math.round(performance.now() - start),
        });
        const metrics = turnMetrics(
          events,
          Math.round(performance.now() - start),
          0,
          this.tariff,
        );
        this.sessions.save(
          {
            ...previous,
            metrics: accumulate(previous.metrics, metrics, startedAt),
          },
          previous.revision,
          [...trace, ...events],
        );
      }
      throw err;
    } finally {
      this.busy.delete(id);
    }
  }
}
