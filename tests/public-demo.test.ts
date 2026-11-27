import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import express from "express";
import { demoModelBudget, demoRateLimits } from "../apps/api/public-demo.js";
import {
  demoBusiness,
  demoFollowUp,
  demoModelTexts,
} from "../packages/agent/demo-scenarios.js";
import { configureProvider } from "../packages/agent/provider.js";
import { fresh, Sessions } from "../packages/agent/store.js";

test("public API limits session creation and requests across fixed windows", async () => {
  let now = 0;
  const app = express();
  app.use(
    "/api",
    demoRateLimits(() => now),
  );
  app.post("/api/agent/sessions", (_req, res) => res.sendStatus(201));
  app.get("/api/example", (_req, res) => res.sendStatus(200));
  app.get("/api/health", (_req, res) => res.sendStatus(200));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    for (let i = 0; i < 5; i++) {
      const response = await fetch(url + "/api/agent/sessions", {
        method: "POST",
      });
      assert.equal(response.status, 201);
      await response.text();
    }
    const denied = await fetch(url + "/api/agent/sessions", { method: "POST" });
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get("retry-after"), "60");
    await denied.text();
    for (let i = 0; i < 40; i++) {
      const response = await fetch(url + "/api/example");
      assert.equal(response.status, 200);
      await response.text();
    }
    const exceeded = await fetch(url + "/api/example");
    assert.equal(exceeded.status, 429);
    await exceeded.text();
    const health = await fetch(url + "/api/health");
    assert.equal(health.status, 200);
    await health.text();
    now = 60_000;
    const renewed = await fetch(url + "/api/agent/sessions", {
      method: "POST",
    });
    assert.equal(renewed.status, 201);
    await renewed.text();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("public provider sends only approved texts and bounded minimal state", async () => {
  const payloads: Array<{ messages: Array<{ content: string }> }> = [];
  const app = express();
  app.use(express.json());
  app.post("/v1/chat/completions", (req, res) => {
    payloads.push(req.body);
    res.json({
      choices: [
        { message: { content: JSON.stringify({ primary: "CLARIFICATION" }) } },
      ],
    });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base =
    "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1";
  try {
    const provider = configureProvider(
      {
        AGENT_LLM_ENABLED: "true",
        AGENT_LLM_API_KEY: "fixture",
        AGENT_LLM_MODEL: "fixture",
        AGENT_LLM_BASE_URL: base,
      },
      { texts: demoModelTexts, consume: demoModelBudget("1") },
    )!;
    const state = fresh("test");
    state.fields.purpose = {
      value: "локальное произвольное поле",
      origin: "CLIENT",
      turn: 1,
    };
    state.fields.devices = { value: 35, origin: "CLIENT", turn: 1 };
    state.history = [
      { role: "client", text: "локальная произвольная реплика" },
      { role: "client", text: demoBusiness },
    ];
    await assert.rejects(provider.interpret("Произвольная реплика", state), {
      code: "LLM_DEMO_INPUT",
      attempts: 0,
    });
    await provider.interpret(demoFollowUp, state);
    await assert.rejects(provider.interpret(demoFollowUp, state), {
      code: "LLM_DEMO_BUDGET",
      attempts: 0,
    });
    assert.equal(payloads.length, 1);
    const packet = JSON.parse(payloads[0]!.messages[1]!.content);
    assert.deepEqual(packet.history, [demoBusiness]);
    assert.equal(packet.text, demoFollowUp);
    assert.deepEqual(packet.fields, { devices: state.fields.devices });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("idle demo sessions expire while the local profile remains intact", async () => {
  const demo = new Sessions(":memory:", 30);
  const local = new Sessions(":memory:");
  try {
    const temporary = demo.create();
    const persistent = local.create();
    await setTimeout(50);
    assert.throws(() => demo.read(temporary.id, temporary.token), {
      code: "SESSION_NOT_FOUND",
    });
    assert.equal(
      local.read(persistent.id, persistent.token).state.id,
      persistent.id,
    );
  } finally {
    demo.close();
    local.close();
  }
});
