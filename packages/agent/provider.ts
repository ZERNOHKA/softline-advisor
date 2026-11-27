import { z } from "zod";
import { RequestSlots, retryAfter, waitForRetry } from "./request-budget.js";

import type { Interpretation, State } from "./contracts.js";
import { AgentError, type ProviderTiming } from "./provider-error.js";
import {
  contentReply,
  decodeInterpretation,
  parseJson,
  prepareInterpretation,
} from "./provider-contract.js";
export { AgentError, type ProviderTiming } from "./provider-error.js";
export { redact } from "./provider-contract.js";

export type ProviderResult = {
  value: Interpretation;
  attempts: number;
  inputTokens?: number;
  outputTokens?: number;
  timing?: ProviderTiming;
};
export interface Provider {
  readonly mode: "openai-compatible" | "test";
  interpret(
    text: string,
    state: State,
    budgetMs?: number,
  ): Promise<ProviderResult>;
}
const usageReply = z.object({
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative(),
      completion_tokens: z.number().int().nonnegative(),
    })
    .optional(),
});
const config = z.object({
  AGENT_LLM_BASE_URL: z.url().default("https://api.openai.com/v1"),
  AGENT_LLM_API_KEY: z.string().trim().min(1),
  AGENT_LLM_MODEL: z.string().trim().min(1).max(160),
  AGENT_LLM_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(15000),
  AGENT_LLM_MAX_TOKENS: z.coerce
    .number()
    .int()
    .min(200)
    .max(4096)
    .default(1400),
  AGENT_LLM_RETRIES: z.coerce.number().int().min(0).max(2).default(1),
  AGENT_LLM_CONCURRENCY: z.coerce.number().int().min(1).max(5).default(5),
  AGENT_LLM_TOTAL_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(90000)
    .default(35000),
  AGENT_LLM_JSON_MODE: z.enum(["plain", "json"]).default("plain"),
  AGENT_LLM_CONTRACT: z.enum(["full", "compact"]).default("compact"),
  AGENT_LLM_THINKING: z
    .enum(["default", "enabled", "disabled"])
    .default("default"),
  AGENT_LLM_TOKEN_FIELD: z
    .enum(["max_tokens", "max_completion_tokens"])
    .default("max_tokens"),
});
type Config = z.output<typeof config>;

async function boundedJson(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) throw new AgentError("LLM_INVALID_JSON", 502);
  const decoder = new TextDecoder();
  let values = "",
    size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 65536) throw new AgentError("LLM_RESPONSE_LIMIT", 502);
      values += decoder.decode(part.value, { stream: true });
    }
    try {
      return JSON.parse(values + decoder.decode()) as unknown;
    } catch {
      throw new AgentError("LLM_INVALID_JSON", 502);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export class ChatCompletions implements Provider {
  readonly mode = "openai-compatible";
  readonly endpoint: URL;
  private readonly slots: RequestSlots;
  constructor(
    private settings: Config,
    private request = fetch,
    private demo?: { texts: ReadonlySet<string>; consume: () => void },
  ) {
    this.endpoint = new URL(settings.AGENT_LLM_BASE_URL);
    this.slots = new RequestSlots(settings.AGENT_LLM_CONCURRENCY);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(
      this.endpoint.hostname,
    );
    if (
      (this.endpoint.protocol !== "https:" &&
        !(loopback && this.endpoint.protocol === "http:")) ||
      this.endpoint.username ||
      this.endpoint.password ||
      this.endpoint.search ||
      this.endpoint.hash
    )
      throw new AgentError("LLM_INVALID_CONFIGURATION");
    this.endpoint.pathname =
      this.endpoint.pathname.replace(/\/+$/, "") + "/chat/completions";
  }
  async interpret(
    text: string,
    state: State,
    budgetMs?: number,
  ): Promise<ProviderResult & { elapsedMs: number }> {
    if (this.demo && !this.demo.texts.has(text))
      throw new AgentError("LLM_DEMO_INPUT", 422);
    const compact = this.settings.AGENT_LLM_CONTRACT === "compact";
    const messages = prepareInterpretation(
      text,
      state,
      compact,
      this.demo?.texts,
    );
    const result = await this.complete(
      {
        messages,
        ...(this.settings.AGENT_LLM_JSON_MODE === "json"
          ? { response_format: { type: "json_object" } }
          : {}),
      },
      (body) => decodeInterpretation(body, compact),
      budgetMs,
    );
    return result;
  }

  async probe(mode: "plain" | "json" | "tools") {
    const sku = "L16-02SWS701";
    const prompts = {
      plain: "Ответь одним словом на русском: ГОТОВО.",
      json: "Верни JSON-объект только с числовым полем users = 25.",
      tools: "Вызови probe_catalog с полем sku " + sku + ".",
    };
    const probeTool = {
      name: "probe_catalog",
      description:
        "Проверка формата запроса по артикулу без выполнения инструмента.",
      parameters: {
        type: "object",
        properties: { sku: { type: "string" } },
        required: ["sku"],
        additionalProperties: false,
      },
    };
    const flags =
      mode === "json"
        ? { response_format: { type: "json_object" } }
        : mode === "tools"
          ? {
              tools: [{ type: "function", function: probeTool }],
              tool_choice: {
                type: "function",
                function: { name: probeTool.name },
              },
            }
          : {};
    return this.complete(
      { messages: [{ role: "user", content: prompts[mode] }], ...flags },
      (body) => {
        if (mode === "plain") {
          if (!/^готово[.!]?$/iu.test(contentReply(body).trim()))
            throw new AgentError("LLM_PROBE_CONTRACT", 502);
        } else if (mode === "json") {
          if (
            !z
              .strictObject({ users: z.literal(25) })
              .safeParse(parseJson(contentReply(body))).success
          )
            throw new AgentError("LLM_PROBE_CONTRACT", 502);
        } else {
          const result = z
            .object({
              choices: z
                .array(
                  z.object({
                    finish_reason: z.literal("tool_calls"),
                    message: z.object({
                      tool_calls: z.tuple([
                        z.object({
                          id: z.string().min(1),
                          type: z.literal("function"),
                          function: z.object({
                            name: z.literal(probeTool.name),
                            arguments: z.string(),
                          }),
                        }),
                      ]),
                    }),
                  }),
                )
                .min(1),
            })
            .safeParse(body);
          if (
            !result.success ||
            !z
              .strictObject({ sku: z.literal(sku) })
              .safeParse(
                parseJson(
                  result.data.choices[0]!.message.tool_calls[0].function
                    .arguments,
                ),
              ).success
          )
            throw new AgentError("LLM_PROBE_CONTRACT", 502);
        }
        return mode;
      },
    );
  }

  private async complete<T>(
    payload: object,
    decode: (body: unknown) => T,
    budgetMs?: number,
  ) {
    const s = this.settings;
    const started = performance.now();
    const totalMs = Math.max(
      1,
      Math.floor(Math.min(s.AGENT_LLM_TOTAL_TIMEOUT_MS, budgetMs ?? Infinity)),
    );
    const timing = {
      queueMs: 0,
      headersMs: 0,
      bodyMs: 0,
      decodeMs: 0,
      backoffMs: 0,
    };
    const deadline = AbortSignal.timeout(totalMs);
    const remaining = () => totalMs - (performance.now() - started);
    let attempts = 0;
    while (attempts <= s.AGENT_LLM_RETRIES) {
      const queued = performance.now();
      const acquired = await this.slots.acquire(deadline);
      timing.queueMs += Math.round(performance.now() - queued);
      if (!acquired)
        throw new AgentError(
          deadline.aborted ? "LLM_DEADLINE" : "LLM_QUEUE_FULL",
          503,
          attempts,
          timing,
        );
      if (remaining() <= 0) {
        this.slots.release();
        throw new AgentError("LLM_DEADLINE", 503, attempts, timing);
      }
      const timeout = AbortSignal.timeout(
        Math.max(1, Math.ceil(Math.min(s.AGENT_LLM_TIMEOUT_MS, remaining()))),
      );
      const signal = AbortSignal.any([deadline, timeout]);
      let failure: AgentError;
      let retryMs = 0;
      try {
        this.demo?.consume();
        attempts++;
        const headersStarted = performance.now();
        const res = await this.request(this.endpoint, {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + s.AGENT_LLM_API_KEY,
          },
          body: JSON.stringify({
            model: s.AGENT_LLM_MODEL,
            stream: false,
            [s.AGENT_LLM_TOKEN_FIELD]: s.AGENT_LLM_MAX_TOKENS,
            ...(s.AGENT_LLM_THINKING === "default"
              ? {}
              : { thinking: { type: s.AGENT_LLM_THINKING } }),
            ...payload,
          }),
        }).finally(() => {
          timing.headersMs += Math.round(performance.now() - headersStarted);
        });
        if (!res.ok) {
          retryMs = retryAfter(res.headers.get("retry-after"));
          if (res.status === 400) {
            const body = await boundedJson(res).catch(() => null);
            if (
              z
                .object({
                  error: z.object({
                    code: z.literal("context_length_exceeded"),
                  }),
                })
                .safeParse(body).success
            )
              throw new AgentError("LLM_CONTEXT_LIMIT", 422);
          } else await res.body?.cancel().catch(() => {});
          if (res.status === 401 || res.status === 403)
            throw new AgentError("LLM_AUTH");
          if (res.status === 429) throw new AgentError("LLM_RATE_LIMIT");
          if (res.status >= 500) throw new AgentError("LLM_UNAVAILABLE");
          if (res.status === 413)
            throw new AgentError("LLM_CONTEXT_LIMIT", 422);
          throw new AgentError("LLM_REQUEST_REJECTED", 502);
        }
        const bodyStarted = performance.now();
        const body = await boundedJson(res).finally(() => {
          timing.bodyMs += Math.round(performance.now() - bodyStarted);
        });
        if (deadline.aborted || remaining() <= 0)
          throw new AgentError("LLM_DEADLINE");
        const decodeStarted = performance.now();
        let value: T;
        try {
          value = decode(body);
        } finally {
          timing.decodeMs += Math.round(performance.now() - decodeStarted);
        }
        const usage = usageReply.safeParse(body);
        return {
          value,
          attempts,
          timing,
          elapsedMs: Math.round(performance.now() - started),
          ...(usage.success && usage.data.usage
            ? {
                inputTokens: usage.data.usage.prompt_tokens,
                outputTokens: usage.data.usage.completion_tokens,
              }
            : {}),
        };
      } catch (e) {
        failure =
          deadline.aborted || remaining() <= 0
            ? new AgentError("LLM_DEADLINE")
            : timeout.aborted
              ? new AgentError("LLM_TIMEOUT")
              : e instanceof AgentError
                ? e
                : new AgentError("LLM_NETWORK");
      } finally {
        this.slots.release();
      }
      const delay = Math.max(retryMs, 250 * 2 ** (attempts - 1));
      if (
        attempts > s.AGENT_LLM_RETRIES ||
        delay >= remaining() ||
        ![
          "LLM_TIMEOUT",
          "LLM_NETWORK",
          "LLM_RATE_LIMIT",
          "LLM_UNAVAILABLE",
        ].includes(failure.code)
      )
        throw new AgentError(
          failure.code,
          failure.status,
          attempts,
          timing,
          failure.schemaIssues,
        );
      const retryStarted = performance.now();
      const ready = await waitForRetry(delay, deadline);
      timing.backoffMs += Math.round(performance.now() - retryStarted);
      if (!ready) throw new AgentError("LLM_DEADLINE", 503, attempts, timing);
    }
    throw new AgentError("LLM_UNAVAILABLE", 503, attempts, timing);
  }
}
export function configureProvider(
  env: NodeJS.ProcessEnv,
  demo?: { texts: ReadonlySet<string>; consume: () => void },
) {
  if (env.AGENT_LLM_ENABLED !== "true" || !env.AGENT_LLM_API_KEY?.trim())
    return null;
  const parsed = config.safeParse(
    demo
      ? {
          ...env,
          AGENT_LLM_RETRIES: "0",
          AGENT_LLM_MAX_TOKENS: "640",
          AGENT_LLM_CONCURRENCY: "2",
        }
      : env,
  );
  if (!parsed.success) throw new AgentError("LLM_INVALID_CONFIGURATION");
  return new ChatCompletions(parsed.data, fetch, demo);
}
