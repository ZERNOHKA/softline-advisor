import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Input, State } from "../packages/agent/contracts.js";
import { Agent } from "../packages/agent/core.js";
import { isRenewalOffer } from "../packages/agent/licensing.js";
import { Sessions } from "../packages/agent/store.js";
import { openCatalog } from "../packages/database/connection.js";
import { TestProvider } from "./agent-fixtures.js";

type Expected = {
  fields?: Record<string, unknown>;
  absent?: string[];
  ids?: string[];
  firstId?: string;
  focusedId?: string;
  comparison?: string[];
  explainPrice?: boolean;
  proposal?: boolean;
  quote?: boolean;
  needs?: number;
  questions?: boolean;
  handoff?: string;
  noClaim?: string;
  noRenewal?: boolean;
  nonEmpty?: boolean;
};
type Step = {
  text?: string;
  plan?: unknown;
  action?: "select" | "confirm";
  ids?: string[];
  expect?: Expected;
};
type Journey = {
  id: string;
  mode: "local" | "fixture" | "mixed";
  start?: string;
  turns: Step[];
};

const journeys = JSON.parse(
  readFileSync("tests/fixtures/stage07-1-journeys.json", "utf8"),
) as Journey[];

for (const journey of journeys) {
  test("engineering journey " + journey.id + " · " + journey.mode, async () => {
    const db = openCatalog(
      process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
    );
    const sessions = new Sessions(":memory:");
    try {
      const seed = journeys.find((entry) => entry.id === journey.start);
      const turns = [...(seed?.turns ?? []), ...journey.turns];
      const provider = new TestProvider((text) => {
        const plan = turns.find((turn) => turn.text === text)?.plan;
        assert.ok(plan, "unexpected model call");
        return plan;
      });
      const agent = new Agent(
        db,
        sessions,
        journey.mode === "local" ? null : provider,
        undefined,
        process.env.KNOWLEDGE_DB ?? "data/processed/knowledge.sqlite",
      );
      const { id, token } = sessions.create();
      let state: State | undefined;
      for (const step of turns) {
        let input: Input;
        if (step.action === "confirm") {
          assert.ok(state?.proposal);
          input = {
            action: {
              type: "confirm",
              proposalId: state.proposal.id,
              offerIds: state.proposal.ids,
            },
          };
        } else if (step.action === "select") {
          assert.ok(step.ids);
          input = { action: { type: "select", offerIds: step.ids } };
        } else {
          assert.ok(step.text);
          input = { text: step.text };
        }
        const result = await agent.send(id, token, input);
        state = result.state;
        const { reply } = result;
        const expectation = step.expect;
        if (!expectation) continue;
        const ids = reply.products.map((product) => product.id);
        for (const [key, value] of Object.entries(expectation.fields ?? {}))
          assert.equal(
            state.fields[key as keyof State["fields"]]?.value,
            value,
          );
        for (const key of expectation.absent ?? [])
          assert.equal(state.fields[key as keyof State["fields"]], undefined);
        if (expectation.ids) assert.deepEqual(ids, expectation.ids);
        if (expectation.firstId) assert.equal(ids[0], expectation.firstId);
        if (expectation.focusedId)
          assert.ok(reply.text.includes(expectation.focusedId));
        if (expectation.comparison)
          assert.deepEqual(reply.comparison?.offerIds, expectation.comparison);
        if (expectation.explainPrice) {
          assert.match(reply.text, /по снимку/iu);
          assert.match(reply.text, /причин/iu);
          assert.ok(
            reply.comparison?.rows.some((row) => row.field === "price"),
          );
        }
        if (expectation.proposal !== undefined)
          assert.equal(Boolean(state.proposal), expectation.proposal);
        if (expectation.quote !== undefined)
          assert.equal(reply.quoteReady, expectation.quote);
        if (expectation.needs !== undefined)
          assert.equal(reply.needs?.length, expectation.needs);
        if (expectation.questions) assert.ok(reply.questions.length);
        if (expectation.handoff)
          assert.equal(reply.handoff?.reason, expectation.handoff);
        if (expectation.noClaim)
          assert.ok(
            reply.evaluations.every((item) =>
              item.checks.every(
                (check) =>
                  check.key !== expectation.noClaim || check.status !== "MATCH",
              ),
            ),
          );
        if (expectation.nonEmpty) assert.ok(ids.length);
        if (expectation.noRenewal)
          assert.equal(reply.products.some(isRenewalOffer), false);
      }
      assert.equal(provider.calls, turns.filter((turn) => turn.plan).length);
    } finally {
      sessions.close();
      db.close();
    }
  });
}

test("engineering joins mail and files when the plan omits needs", async () => {
  const db = openCatalog(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const sessions = new Sessions(":memory:");
  const provider = new TestProvider(() => ({
    primary: "PRODUCT_RECOMMENDATION",
    set: { purpose: "защита почты и файлов", employees: 50 },
  }));
  const agent = new Agent(
    db,
    sessions,
    provider,
    undefined,
    process.env.KNOWLEDGE_DB ?? "data/processed/knowledge.sqlite",
  );
  const { id, token } = sessions.create();
  try {
    const first = await agent.send(id, token, {
      text: "Ищем защиту корпоративной почты и общих файлов для 50 сотрудников.",
    });
    const second = await agent.send(id, token, {
      text: "Почта на Exchange, файлы на отдельном сервере. Какие есть варианты?",
    });
    for (const { reply, state } of [first, second]) {
      assert.equal(state.fields.employees?.value, 50);
      assert.equal(reply.needs?.length, 2);
      assert.match(reply.needs?.[0]?.purpose ?? "", /почт/iu);
      assert.match(reply.needs?.[1]?.purpose ?? "", /файлов/iu);
      assert.equal(reply.quoteReady, false);
    }
    assert.equal(provider.calls, 2);
  } finally {
    sessions.close();
    db.close();
  }
});
