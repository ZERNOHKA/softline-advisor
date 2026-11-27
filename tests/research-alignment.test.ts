import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent } from "../packages/agent/core.js";
import { isRenewalOffer } from "../packages/agent/licensing.js";
import { Sessions } from "../packages/agent/store.js";
import { openCatalog } from "../packages/database/connection.js";
import { TestProvider } from "./agent-fixtures.js";

const catalog = process.env.CATALOG_DB ?? "data/processed/catalog.sqlite";

test("compatibility follow-up reads the only displayed card or asks for its ID", async () => {
  const db = openCatalog(catalog);
  const sessions = new Sessions(":memory:");
  try {
    const agent = new Agent(db, sessions, null, catalog);
    const session = sessions.create();
    const send = (text: string) =>
      agent.send(session.id, session.token, { text });

    await send("Покажи карточку ID 473568.");
    const unknown = await send("а он поддерживает Linux?");
    assert.deepEqual(
      unknown.reply.products.map((p) => p.id),
      ["473568"],
    );
    assert.equal(
      unknown.reply.evaluations[0]?.checks.find((check) => check.key === "os")
        ?.status,
      "UNKNOWN",
    );
    assert.match(unknown.reply.text, /473568.*Linux не подтверждена/u);
    assert.equal(unknown.state.fields.os, undefined);
    assert.equal(unknown.reply.nextActions.includes("select"), false);

    await send("Сравните карточки ID 473568 и ID 473582.");
    const ambiguous = await send("а он поддерживает Linux?");
    assert.equal(ambiguous.reply.questions[0]?.key, "offer_reference");
    assert.equal(ambiguous.reply.nextActions.includes("select"), false);
    assert.equal(ambiguous.state.proposal, null);

    await send("Покажи карточку ID 532884.");
    const known = await send("а он поддерживает Linux?");
    assert.match(known.reply.text, /совместимость предложения 532884 с Linux/u);
    assert.equal(
      known.reply.evaluations[0]?.checks.find((check) => check.key === "os")
        ?.status,
      "MATCH",
    );

    await send("Покажи карточку ID 413898.");
    const selection = await agent.send(session.id, session.token, {
      action: { type: "select", offerIds: ["413898"] },
    });
    const waiting = await send("а он поддерживает Linux?");
    assert.equal(waiting.state.proposal?.id, selection.state.proposal?.id);
    assert.equal(waiting.reply.nextActions.includes("confirm"), true);
  } finally {
    sessions.close();
    db.close();
  }
});

test("changing renewal to a new license drops the stale intent before retrieval", async () => {
  const db = openCatalog(catalog);
  const sessions = new Sessions(":memory:");
  try {
    const provider = new TestProvider((text) =>
      text.includes("Kaspersky")
        ? {
            primary: "LICENSE_RENEWAL",
            set: {
              product: "Kaspersky Endpoint Security Cloud",
              licensing: "renewal",
            },
          }
        : {
            primary: "PRODUCT_RECOMMENDATION",
            secondary: ["LICENSE_RENEWAL"],
            set: {
              purpose: "антивирус для рабочих станций",
              devices: 100,
              licensing: "renewal",
            },
          },
    );
    const agent = new Agent(db, sessions, provider);
    const { id, token } = sessions.create();
    const renewal = await agent.send(id, token, {
      text: "Нужно продление антивируса для 100 рабочих станций.",
    });
    assert.ok(renewal.reply.products.length > 0);
    assert.ok(renewal.reply.products.every(isRenewalOffer));

    const fresh = await agent.send(id, token, {
      text: "нет, нужна новая лицензия",
    });
    assert.equal(provider.calls, 1);
    assert.equal(fresh.state.fields.licensing?.value, "new");
    assert.equal(fresh.state.fields.devices?.value, 100);
    assert.equal(fresh.state.primary, "PRODUCT_RECOMMENDATION");
    assert.equal(fresh.state.secondary.includes("LICENSE_RENEWAL"), false);
    assert.ok(fresh.reply.products.length > 0);
    assert.equal(fresh.reply.products.some(isRenewalOffer), false);
    assert.equal(fresh.reply.quoteReady, false);

    const named = sessions.create();
    await agent.send(named.id, named.token, {
      text: "Нужно продление Kaspersky Endpoint Security Cloud.",
    });
    const replacement = await agent.send(named.id, named.token, {
      text: "нет, нужна новая лицензия",
    });
    assert.equal(provider.calls, 2);
    assert.equal(replacement.state.primary, "PRODUCT_LOOKUP");
    assert.ok(replacement.reply.products.length > 0);
    assert.equal(replacement.reply.products.some(isRenewalOffer), false);
  } finally {
    sessions.close();
    db.close();
  }
});
