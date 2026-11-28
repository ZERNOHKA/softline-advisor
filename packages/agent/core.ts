import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { compose, inputText } from "./response.js";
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
import {
  compatibilityQuestion,
  localIntent,
  localRecovery,
  offerReference,
} from "./local-intent.js";
import { skuKey } from "../core/input.js";
import { product } from "../core/search.js";
import { isRenewalOffer } from "./licensing.js";

const localActions =
  /^выбираю (?:id[: ]+)?([a-z0-9_-]+(?:\s*,\s*[a-z0-9_-]+){0,2})[.!]?$/iu;
const confirmText = /^подтверждаю (?:выбор|набор)[.!]?$/iu;
const turnBudgetMs = 35000;
const recoverable = new Set([
  "LLM_DEADLINE",
  "LLM_TIMEOUT",
  "LLM_UNAVAILABLE",
  "LLM_NETWORK",
  "LLM_RATE_LIMIT",
  "LLM_SCHEMA",
  "LLM_INVALID_JSON",
  "LLM_INVALID_RESPONSE",
  "LLM_EMPTY_CONTENT",
  "LLM_OUTPUT_LIMIT",
  "LLM_UNEXPECTED_TOOL_CALL",
  "LLM_RESPONSE_LIMIT",
]);
export class Agent {
  private busy = new Set<string>();
  constructor(
    readonly db: DatabaseSync,
    readonly sessions: Sessions,
    readonly provider: Provider | null,
    readonly catalogPath?: string,
    readonly knowledgePath?: string,
    readonly tariff?: import("./metrics.js").Tariff,
    readonly publicDemo = false,
  ) {}
  private async decide(job: Decision, remainingMs: number) {
    if (remainingMs <= 0) throw new AgentError("TURN_TIMEOUT");
    job.deadlineAt = Date.now() + Math.min(8000, remainingMs);
    if (!this.catalogPath)
      return decide(this.db, job, undefined, this.knowledgePath);
    return decideInWorker(
      this.catalogPath,
      job,
      this.knowledgePath,
      remainingMs,
    );
  }
  read(id: string, token: string) {
    const row = this.sessions.read(id, token);
    if (
      (row.state.sourceHash &&
        row.state.sourceHash !== activeSource(this.db).hash) ||
      row.state.proposal?.ids.some((offerId) => {
        const item = product(this.db, offerId);
        return !item || isRenewalOffer(item);
      })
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
  async send(id: string, token: string, input: Input, requestId?: string) {
    const { state: previous, trace } = this.read(id, token);
    const receipt = requestId
      ? {
          id: requestId,
          fingerprint: createHash("sha256")
            .update(JSON.stringify(input))
            .digest("hex"),
        }
      : undefined;
    const replay = receipt && this.sessions.replay(previous, receipt);
    if (replay) return replay;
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
    const recordError = (err: AgentError) =>
      events.push({
        event: "turn_error",
        code: err.code,
        attempts: err.attempts,
        elapsedMs: Math.round(performance.now() - start),
        ...(err.timing ? { providerTiming: err.timing } : {}),
        ...(err.schemaIssues ? { fields: err.schemaIssues } : {}),
      });
    try {
      let recovery = false;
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
      const compatibility =
        text && !action ? compatibilityQuestion(text) : undefined;
      const reference = text && !action ? offerReference(text) : undefined;
      let extraction: Interpretation | null =
        action || compatibility || reference
          ? null
          : localIntent(
              text!,
              (sku) =>
                Boolean(
                  this.db
                    .prepare("SELECT 1 FROM offers WHERE sku_norm=? LIMIT 1")
                    .get(skuKey(sku)),
                ),
              state.fields.licensing?.origin === "CLIENT" ||
                state.pending.some(
                  (q) => q.key === "licensing" || q.key === "renewal",
                ),
            );
      if (!action && !extraction && !compatibility && !reference) {
        if (!this.provider) throw new AgentError("LLM_NOT_CONFIGURED");
        try {
          const result = await this.provider.interpret(
            text!,
            state,
            turnBudgetMs - 2500 - (performance.now() - start),
          );
          events.push({
            event: "llm",
            attempts: result.attempts,
            elapsedMs: Math.round(performance.now() - start),
            ...(result.timing ? { providerTiming: result.timing } : {}),
            ...(result.inputTokens === undefined
              ? {}
              : { inputTokens: result.inputTokens }),
            ...(result.outputTokens === undefined
              ? {}
              : { outputTokens: result.outputTokens }),
          });
          extraction = interpretation.parse(result.value);
        } catch (error) {
          if (
            this.publicDemo ||
            this.provider.mode !== "openai-compatible" ||
            !(error instanceof AgentError) ||
            !recoverable.has(error.code)
          )
            throw error;
          recordError(error);
          extraction = localRecovery(text!, state);
          recovery = true;
          // A failed interpretation cannot authorize an earlier proposal against new input.
          state.proposal = null;
          state.quote = null;
        }
      }
      const decision = {
        state,
        events,
        action,
        extraction,
        text,
        compatibility,
        reference,
      };
      let result;
      if (recovery && extraction?.primary === "UNKNOWN") {
        state.phase = "CLARIFY";
        result = compose(state, { readOnly: true });
        const pending = previous.pending[0]?.text;
        const clarification = /бюджет|недорог|денег|тысяч/iu.test(text ?? "")
          ? "Какой максимальный бюджет в рублях и на сколько устройств или пользователей?"
          : "Уточните название товара, артикул или одну основную задачу. Для сложного подбора можно подготовить локальную запись для специалиста.";
        result.text = pending ?? clarification;
      } else {
        result = await this.decide(
          decision,
          turnBudgetMs - (performance.now() - start),
        );
      }
      if (recovery) {
        state.pending = [
          ...state.pending.filter(
            (question) => question.key !== "recovery_review",
          ),
          {
            key: "recovery_review",
            text: "Для согласования специалист должен подтвердить требования.",
            reason: "MODEL_INTERPRETATION_UNAVAILABLE",
          },
        ];
        result.nextActions = result.nextActions.filter(
          (action) => action !== "select" && action !== "confirm",
        );
      }
      if (recovery || !this.provider) {
        result.mode = "LOCAL_CATALOG";
        result.text = recovery
          ? "Модель сейчас не смогла обработать запрос. Доступна ограниченная помощь по каталогу. " +
            result.text
          : "Доступен ограниченный режим каталога. " + result.text;
      }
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
        state: this.sessions.save(
          state,
          previous.revision,
          [...trace, ...events],
          receipt,
        ),
        reply: result,
      };
    } catch (e) {
      const err =
        e instanceof AgentError ? e : new AgentError("AGENT_ERROR", 502);
      if (err.code !== "SESSION_CHANGED") {
        recordError(err);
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
