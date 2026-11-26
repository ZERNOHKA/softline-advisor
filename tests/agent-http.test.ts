import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import type {
  Response as Reply,
  State,
  Trace,
} from "../packages/agent/contracts.js";
import { Agent } from "../packages/agent/core.js";
import { openCatalog } from "../packages/database/connection.js";
import { Sessions } from "../packages/agent/store.js";
import { configureProvider } from "../packages/agent/provider.js";
import { createApp } from "../apps/api/app.js";
import { plans } from "./agent-fixtures.js";

async function exerciseCli(base: string) {
  const cli = spawn(process.execPath, ["dist/scripts/agent-cli.js"], {
    env: { ...process.env, AGENT_CLI_URL: base },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const exited = once(cli, "close");
  const inputs = [
    "Покажите L16-02SWS701",
    "/sources",
    "/trace",
    "/reset",
    "/new",
    "/quit",
  ];
  let output = "",
    cursor = 0,
    next = 0,
    error = "";
  cli.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
    for (
      let marker = output.indexOf("> ", cursor);
      marker >= 0;
      marker = output.indexOf("> ", cursor)
    ) {
      cursor = marker + 2;
      const input = inputs[next++];
      if (input !== undefined) cli.stdin.write(input + "\n");
    }
  });
  cli.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    error += chunk;
  });
  const timer = setTimeout(() => cli.kill(), 10000);
  try {
    const [code] = await exited;
    assert.equal(code, 0, error);
    assert.equal(next, inputs.length);
    assert.match(output, /413898/);
    assert.match(output, /sourceHash/);
    assert.match(output, /search_products/);
    assert.match(output, /Диалог сброшен/);
  } finally {
    clearTimeout(timer);
  }
}

test("HTTP → локальный Chat Completions fixture → worker → реальный каталог → подтверждение", async () => {
  const llm = createServer(async (req, res) => {
    req.resume();
    await once(req, "end");
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(plans.A02) } }],
      }),
    );
  });
  llm.listen(0, "127.0.0.1");
  await once(llm, "listening");
  const baseUrl =
    "http://127.0.0.1:" + (llm.address() as AddressInfo).port + "/v1";
  const provider = configureProvider({
    AGENT_LLM_ENABLED: "true",
    AGENT_LLM_BASE_URL: baseUrl,
    AGENT_LLM_MODEL: "test-only",
    AGENT_LLM_API_KEY: "fixture",
  });
  const path = resolve(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const db = openCatalog(path),
    sessions = new Sessions(":memory:");
  const app = createApp(db, new Agent(db, sessions, provider, path), true);
  const api = app.listen(0, "127.0.0.1");
  await once(api, "listening");
  const base =
    "http://127.0.0.1:" + (api.address() as AddressInfo).port + "/api/agent";
  let auth = "";
  const request = async <T>(endpoint: string, payload?: unknown) => {
    const res = await fetch(base + endpoint, {
      headers: {
        Authorization: "Bearer " + auth,
        "Content-Type": "application/json",
      },
      ...(payload === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(payload) }),
    });
    assert.ok(res.ok, endpoint + " " + res.status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return (await res.json()) as T;
  };
  try {
    assert.equal(
      (await request<{ status: string }>("/status")).status,
      "READY",
    );
    const session = await request<{ id: string; token: string }>(
      "/sessions",
      {},
    );
    auth = session.token;
    const root = "/sessions/" + session.id;
    const reply = await request<{ state: State; reply: Reply }>(
      root + "/messages",
      { text: "Покажите L16-02SWS701, demo@example.invalid" },
    );
    assert.deepEqual(reply.state.found, ["413898", "418864"]);
    assert.ok(!JSON.stringify(reply.state.history).includes("example.invalid"));
    assert.deepEqual(
      reply.reply.products.map((p) => p.id),
      reply.state.found,
    );
    assert.ok(
      reply.reply.sources.some(
        (e) =>
          e.offerId === "413898" &&
          e.field === "price" &&
          e.rawValue === "4230",
      ),
    );
    const selected = await request<{ reply: Reply }>(root + "/messages", {
      action: { type: "select", offerIds: ["413898"] },
    });
    const result = await request<{ state: State; reply: Reply }>(
      root + "/messages",
      {
        action: {
          type: "confirm",
          offerIds: ["413898"],
          proposalId: selected.reply.proposal?.id,
        },
      },
    );
    assert.equal(result.reply.quote?.status, "LOCAL_DRAFT");
    assert.equal(result.reply.quote?.lines[0]?.unitPriceMinor, 423000);
    const saved = await request<{ state: State }>(root);
    assert.equal(saved.state.phase, "QUOTE_READY");
    const trace = await request<{ events: Trace[] }>(root + "/trace");
    assert.ok(trace.events.some((e) => e.tool === "prepare_quote_draft"));
    assert.ok(trace.events.some((e) => e.event === "llm" && e.attempts === 1));
    assert.doesNotMatch(
      JSON.stringify(trace),
      /L16-02SWS701|example\.invalid|Bearer/,
    );
    assert.equal(
      (await request<{ state: State }>(root + "/reset", {})).state.turn,
      0,
    );
    await exerciseCli(base);
  } finally {
    await new Promise<void>((done) => api.close(() => done()));
    await new Promise<void>((done) => llm.close(() => done()));
    sessions.close();
    db.close();
  }
});
