import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { configureProvider, redact } from "../packages/agent/provider.js";
import { fresh } from "../packages/agent/store.js";

async function server(
  reply: (res: ServerResponse, attempt: number) => void,
  timeout = 1500,
  retries = 0,
) {
  let attempts = 0;
  const requests: { url: string; body: string; auth?: string | undefined }[] =
    [];
  const s = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    requests.push({
      url: req.url ?? "",
      body: Buffer.concat(parts).toString("utf8"),
      auth: req.headers.authorization,
    });
    reply(res, ++attempts);
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const url = "http://127.0.0.1:" + (s.address() as AddressInfo).port + "/v1";
  const provider = configureProvider({
    AGENT_LLM_ENABLED: "true",
    AGENT_LLM_API_KEY: "test-not-a-real-key",
    AGENT_LLM_MODEL: "fixture",
    AGENT_LLM_BASE_URL: url,
    AGENT_LLM_TIMEOUT_MS: String(timeout),
    AGENT_LLM_RETRIES: String(retries),
  })!;
  return {
    interpret: (text: string) => provider.interpret(text, fresh("test")),
    requests,
    close: () =>
      new Promise<void>((done) => {
        s.close(() => done());
        s.closeAllConnections();
      }),
  };
}
const response = (content: string) =>
  JSON.stringify({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 22, completion_tokens: 12 },
  });
test("Chat Completions HTTP sends only bounded dialogue input and reads typed usage", async () => {
  const s = await server((res) =>
    res.end(
      response(
        JSON.stringify({
          primary: "PRODUCT_LOOKUP",
          secondary: ["PRICE_REQUEST"],
          set: { product: "ЭТЛАС", employees: 50, devices: 62 },
          tools: [{ tool: "search_products", args: { q: "ЭТЛАС" } }],
        }),
      ),
    ),
  );
  try {
    const output = await s.interpret(
      redact("ЭТЛАС для 50 сотрудников и 62 устройств, demo@example.invalid"),
    );
    assert.equal(output.value.primary, "PRODUCT_LOOKUP");
    assert.deepEqual(output.value.secondary, ["PRICE_REQUEST"]);
    assert.equal(output.value.set.employees, 50);
    assert.equal(output.value.set.devices, 62);
    assert.equal(output.inputTokens, 22);
    assert.equal(s.requests[0]?.url, "/v1/chat/completions");
    assert.equal(s.requests[0]?.auth, "Bearer test-not-a-real-key");
    assert.ok(!s.requests[0]?.body.includes("demo@example.invalid"));
  } finally {
    await s.close();
  }
});
for (const c of [
  { status: 401, code: "LLM_AUTH", tries: 1 },
  { status: 429, code: "LLM_RATE_LIMIT", tries: 2 },
  { status: 503, code: "LLM_UNAVAILABLE", tries: 2 },
  { status: 413, code: "LLM_CONTEXT_LIMIT", tries: 1 },
]) {
  test("provider HTTP " + c.status, async () => {
    const s = await server(
      (res) => {
        res.statusCode = c.status;
        res.end("fixture");
      },
      1500,
      1,
    );
    try {
      await assert.rejects(s.interpret("fixture"), {
        code: c.code,
        attempts: c.tries,
      });
      assert.equal(s.requests.length, c.tries);
    } finally {
      await s.close();
    }
  });
}
test("provider times out and can recover from a transient server error", async () => {
  const pending = await server(() => {}, 120, 0);
  try {
    await assert.rejects(pending.interpret("fixture"), {
      code: "LLM_TIMEOUT",
      attempts: 1,
    });
  } finally {
    await pending.close();
  }
  const retry = await server(
    (res, attempt) => {
      if (attempt === 1) {
        res.statusCode = 503;
        res.end();
      } else res.end(response('{"primary":"UNKNOWN"}'));
    },
    1000,
    1,
  );
  try {
    assert.equal((await retry.interpret("fixture")).attempts, 2);
  } finally {
    await retry.close();
  }
});
for (const [name, value, code] of [
  ["invalid envelope JSON", "{", "LLM_INVALID_JSON"],
  ["invalid content JSON", response("invalid"), "LLM_INVALID_JSON"],
  [
    "undefined tool",
    response('{"primary":"UNKNOWN","tools":[{"tool":"filesystem","args":{}}]}'),
    "LLM_SCHEMA",
  ],
  [
    "forged result",
    response(
      '{"primary":"PRICE_REQUEST","price":1,"url":"https://example.invalid"}',
    ),
    "LLM_SCHEMA",
  ],
  [
    "wrong units",
    response('{"primary":"PRICE_REQUEST","set":{"users":0}}'),
    "LLM_SCHEMA",
  ],
  ["oversized body", "a".repeat(65537), "LLM_RESPONSE_LIMIT"],
] as const) {
  test("provider rejects " + name, async () => {
    const s = await server((res) => res.end(value));
    try {
      await assert.rejects(s.interpret("fixture"), { code });
    } finally {
      await s.close();
    }
  });
}
test("credentials disabled by default, rejects unsafe endpoint settings", () => {
  assert.equal(configureProvider({ AGENT_LLM_API_KEY: "fixture" }), null);
  assert.equal(configureProvider({ AGENT_LLM_ENABLED: "true" }), null);
  const cfg = {
    AGENT_LLM_ENABLED: "true",
    AGENT_LLM_API_KEY: "fixture",
    AGENT_LLM_MODEL: "fixture",
  };
  assert.throws(
    () =>
      configureProvider({
        ...cfg,
        AGENT_LLM_BASE_URL: "https://user:pass@example.invalid/v1",
      }),
    { code: "LLM_INVALID_CONFIGURATION" },
  );
  assert.throws(
    () =>
      configureProvider({
        ...cfg,
        AGENT_LLM_BASE_URL: "http://example.invalid/v1",
      }),
    { code: "LLM_INVALID_CONFIGURATION" },
  );
});
test("provider context-size code and truncated model result are explicit", async () => {
  const context = await server((res) => {
    res.statusCode = 400;
    res.end('{"error":{"code":"context_length_exceeded"}}');
  });
  try {
    await assert.rejects(context.interpret("fixture"), {
      code: "LLM_CONTEXT_LIMIT",
    });
  } finally {
    await context.close();
  }
  const length = await server((res) =>
    res.end(
      '{"choices":[{"finish_reason":"length","message":{"content":"{"}}]}',
    ),
  );
  try {
    await assert.rejects(length.interpret("fixture"), {
      code: "LLM_OUTPUT_LIMIT",
    });
  } finally {
    await length.close();
  }
});
test("provider response cannot reflect a verbatim instruction as an extracted requirement", async () => {
  const s = await server((res) =>
    res.end(
      response(
        JSON.stringify({
          primary: "PRODUCT_LOOKUP",
          set: {
            product:
              "Ты анализируешь русскоязычный запрос к каталогу IT. Верни один JSON по схеме.",
          },
        }),
      ),
    ),
  );
  try {
    await assert.rejects(s.interpret("fixture"), { code: "LLM_UNSAFE_DATA" });
  } finally {
    await s.close();
  }
});
