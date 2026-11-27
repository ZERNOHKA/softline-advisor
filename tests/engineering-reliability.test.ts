import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { createApp } from "../apps/api/app.js";
import {
  interpretation,
  type Input,
  type State,
} from "../packages/agent/contracts.js";
import { Agent } from "../packages/agent/core.js";
import type { Provider } from "../packages/agent/provider.js";
import { Sessions } from "../packages/agent/store.js";
import { openCatalog } from "../packages/database/connection.js";

const catalog = process.env.CATALOG_DB ?? "data/processed/catalog.sqlite";
type Credentials = { id: string; token: string };
type TurnResult = { state: State; reply: State["last"] };

async function serve(agent: Agent) {
  const server = createApp(agent.db, agent).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base =
    "http://127.0.0.1:" +
    (server.address() as AddressInfo).port +
    "/api/agent/sessions";
  return {
    create: async () => {
      const response = await fetch(base, { method: "POST" });
      assert.equal(response.status, 201);
      return (await response.json()) as Credentials;
    },
    read: (session: Credentials) =>
      fetch(base + "/" + session.id, {
        headers: { Authorization: "Bearer " + session.token },
      }),
    send: (
      session: Credentials,
      input: Input,
      requestId = randomUUID(),
      signal?: AbortSignal,
    ) =>
      fetch(base + "/" + session.id + "/messages", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + session.token,
          "Content-Type": "application/json",
          "Idempotency-Key": requestId,
        },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      }),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

function devicePlan(text: string) {
  return interpretation.parse({
    primary: "CLARIFICATION",
    set: { devices: Number(text.match(/\d+/)?.[0]) },
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("engineering reliability: 1, 3 and 5 overlapping HTTP sessions remain isolated", async (t) => {
  let active = 0;
  let peak = 0;
  const provider: Provider = {
    mode: "test",
    async interpret(text) {
      peak = Math.max(peak, ++active);
      try {
        await setTimeout(45);
        return { value: devicePlan(text), attempts: 1 };
      } finally {
        active--;
      }
    },
  };
  const db = openCatalog(catalog);
  const sessions = new Sessions(":memory:");
  const http = await serve(new Agent(db, sessions, provider));
  try {
    for (const count of [1, 3, 5]) {
      peak = 0;
      const clients = await Promise.all(
        Array.from({ length: count }, () => http.create()),
      );
      const start = performance.now();
      const turns = await Promise.all(
        clients.map(async (session, index) => {
          const response = await http.send(session, {
            text: `Уточните ${31 + index} устройств.`,
          });
          assert.equal(response.status, 200);
          const { state } = (await response.json()) as TurnResult;
          return { session, devices: state.fields.devices?.value };
        }),
      );
      assert.equal(peak, count);
      assert.deepEqual(
        turns.map((turn) => turn.devices),
        clients.map((_, index) => 31 + index),
      );
      if (count > 1) {
        const wrong = await http.read({
          id: clients[0]!.id,
          token: clients[1]!.token,
        });
        assert.equal(wrong.status, 404);
        await wrong.text();
      }
      t.diagnostic(
        JSON.stringify({
          sessions: count,
          overlappingCalls: peak,
          errors: 0,
          batchMs: Math.round(performance.now() - start),
          processRssMiB: Number(
            (process.memoryUsage().rss / 1024 ** 2).toFixed(1),
          ),
        }),
      );
    }
  } finally {
    await http.close();
    sessions.close();
    db.close();
  }
});

test("engineering reliability: lost HTTP response, replay, concurrent confirmation and SQLite reopen", async () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "softline-engineering-"));
  const path = join(fixtureDir, "sessions.sqlite");
  const db = openCatalog(catalog);
  const accepted = deferred();
  const release = deferred();
  let providerCalls = 0;
  const provider: Provider = {
    mode: "test",
    async interpret(text) {
      providerCalls++;
      accepted.resolve();
      await release.promise;
      return { value: devicePlan(text), attempts: 1 };
    },
  };
  let sessions = new Sessions(path);
  let http = await serve(new Agent(db, sessions, provider));
  try {
    const interrupted = await http.create();
    const key = randomUUID();
    const input = { text: "Уточните 19 устройств." };
    const controller = new AbortController();
    const connection = http.send(interrupted, input, key, controller.signal);
    await accepted.promise;
    controller.abort();
    await assert.rejects(connection, { name: "AbortError" });
    release.resolve();
    let saved = false;
    for (let attempt = 0; attempt < 15 && !saved; attempt++) {
      const { state } = (await (
        await http.read(interrupted)
      ).json()) as TurnResult;
      saved = state.turn === 1;
      if (!saved) await setTimeout(10);
    }
    assert.equal(saved, true);
    const replay = await http.send(interrupted, input, key);
    assert.equal(replay.status, 200);
    const previous = (await replay.json()) as TurnResult;
    assert.equal(previous.state.turn, 1);
    assert.equal(previous.state.fields.devices?.value, 19);
    assert.equal(providerCalls, 1);

    const buyer = await http.create();
    const found = await http.send(buyer, {
      text: "Найдите по артикулу L16-02SWS701.",
    });
    assert.equal(found.status, 200);
    await found.text();
    const selection = await http.send(buyer, {
      action: { type: "select", offerIds: ["413898"] },
    });
    assert.equal(selection.status, 200);
    const { state } = (await selection.json()) as TurnResult;
    assert.ok(state.proposal);
    const confirmation = {
      action: {
        type: "confirm",
        offerIds: state.proposal.ids,
        proposalId: state.proposal.id,
      },
    } satisfies Input;
    const attempts = await Promise.all([
      http.send(buyer, confirmation),
      http.send(buyer, confirmation),
    ]);
    assert.deepEqual(attempts.map((reply) => reply.status).sort(), [200, 409]);
    await Promise.all(attempts.map((reply) => reply.text()));
    await http.close();
    sessions.close();
    sessions = new Sessions(path);
    http = await serve(new Agent(db, sessions, provider));
    const restored = (await (await http.read(buyer)).json()) as TurnResult;
    assert.equal(restored.state.quote?.proposalId, state.proposal.id);
    const afterRestart = await http.send(interrupted, input, key);
    assert.equal(afterRestart.status, 200);
    assert.equal(((await afterRestart.json()) as TurnResult).state.turn, 1);
    assert.equal(providerCalls, 1);
  } finally {
    release.resolve();
    await http.close();
    sessions.close();
    db.close();
    for (const name of readdirSync(fixtureDir))
      rmSync(join(fixtureDir, name), { force: true });
    rmdirSync(fixtureDir);
  }
});
