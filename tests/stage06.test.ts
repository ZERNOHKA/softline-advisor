import { test } from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../packages/agent/core.js";
import { Sessions } from "../packages/agent/store.js";
import { openCatalog } from "../packages/database/connection.js";
import { TestProvider } from "./agent-fixtures.js";

test("known Windows lookup keeps an edition extracted separately from the name", async () => {
  const db = openCatalog(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const sessions = new Sessions(":memory:");
  try {
    const agent = new Agent(
      db,
      sessions,
      new TestProvider((text) =>
        text.includes("Виндовс")
          ? {
              primary: "AVAILABILITY_REQUEST",
              set: {
                product: "Windows 11",
                edition: "Pro",
                fulfilment: "electronic key",
              },
            }
          : {
              primary: "PRODUCT_LOOKUP",
              set: {
                product: "Windows",
                vendor: "Microsoft",
                version: "11",
                edition: "Pro",
              },
            },
      ),
    );
    for (const text of [
      "Нужен Micorsoft Windows 11 Pro, электронный ключ.",
      "Есть электронный ключ Виндовс 11 Про?",
    ]) {
      const session = sessions.create();
      const result = await agent.send(session.id, session.token, { text });
      assert.equal(result.reply.products[0]?.id, "380385");
      assert.ok(
        result.reply.products.every((item) =>
          /\bWindows 11 Pro\b/i.test(item.name),
        ),
      );
    }
  } finally {
    sessions.close();
    db.close();
  }
});

test("renewal entitlement remains unknown for both exact and business paths", async () => {
  const db = openCatalog(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const sessions = new Sessions(":memory:");
  try {
    const agent = new Agent(
      db,
      sessions,
      new TestProvider(() => ({
        primary: "PRODUCT_RECOMMENDATION",
        set: { purpose: "антивирус для рабочих станций", devices: 100 },
      })),
    );
    const lookup = sessions.create();
    const exact = await agent.send(lookup.id, lookup.token, {
      text: "Покажи карточку ID 222179.",
    });
    assert.equal(exact.reply.products[0]?.id, "222179");
    assert.equal(exact.reply.nextActions.includes("select"), false);
    assert.equal(
      exact.reply.evaluations[0]?.checks.find(
        (check) => check.key === "license_entitlement",
      )?.status,
      "UNKNOWN",
    );
    await assert.rejects(
      agent.send(lookup.id, lookup.token, {
        action: { type: "select", offerIds: ["222179"] },
      }),
      { code: "OFFER_NOT_QUOTE_ELIGIBLE" },
    );
    const task = sessions.create();
    const recommendation = await agent.send(task.id, task.token, {
      text: "Нужен антивирус для 100 рабочих станций.",
    });
    assert.ok(
      recommendation.reply.questions.some((q) => q.key === "licensing"),
    );
    assert.ok(
      recommendation.reply.warnings.some((value) =>
        value.includes("право на продление"),
      ),
    );
    const legacy = sessions.create();
    sessions.save(
      {
        ...legacy.state,
        proposal: {
          id: "99d17a47-3a05-4afa-9f81-88522a23a7eb",
          ids: ["222179"],
          sourceHash: "fixture",
          confirmed: true,
        },
      },
      0,
      [],
    );
    assert.equal(agent.read(legacy.id, legacy.token).state.proposal, null);
  } finally {
    sessions.close();
    db.close();
  }
});
