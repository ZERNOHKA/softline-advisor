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
  const provider = new TestProvider((text) => ({
    primary: "PRODUCT_RECOMMENDATION",
    set: text.includes("российский")
      ? { alternative: true, russianRegistry: true }
      : {
          purpose: "защита почты и файлов",
          employees: 50,
          ...(text.includes("Exchange")
            ? {
                infrastructure:
                  "Microsoft Exchange и отдельный файловый сервер",
              }
            : {}),
        },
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

    const third = await agent.send(id, token, {
      text: "Есть ли российский аналог для обеих задач?",
    });
    for (const { reply, state } of [first, second, third]) {
      assert.equal(state.fields.employees?.value, 50);
      assert.equal(state.fields.units, undefined);
      assert.equal(state.fields.users, undefined);
      assert.equal(state.fields.devices, undefined);
      assert.equal(state.fields.servers, undefined);
      assert.equal(reply.needs?.length, 2);
      assert.match(reply.needs?.[0]?.purpose ?? "", /почт/iu);
      assert.match(reply.needs?.[1]?.purpose ?? "", /файлов/iu);
      const [mail, file] = reply.needs!;
      for (const [need, area, title] of [
        [
          mail!,
          "mail",
          /Microsoft Office 365|почтовых серверов|SPAMfighter Exchange/iu,
        ],
        [file!, "file", /файловых серверов|file server/iu],
      ] as const) {
        assert.ok(need.candidateIds.length > 0, area);
        assert.ok(need.checked.length > 0, area);
        for (const candidate of need.checked) {
          assert.equal(candidate.subject?.area, area);
          assert.equal(candidate.subject?.status, "RELEVANT");
          assert.match(candidate.product.name, title);
        }
        for (const candidateId of need.candidateIds)
          assert.ok(
            need.checked.some(
              ({ product, status }) =>
                product.id === candidateId && status !== "MISMATCH",
            ),
          );
        const displayed = reply.products.find(({ id }) =>
          need.candidateIds.includes(id),
        );
        assert.ok(displayed?.sourceUrl && displayed.sourceDate);
        assert.ok(
          reply.sources.some(
            (source) =>
              source.offerId === displayed.id && source.status === "CONFIRMED",
          ),
        );
      }
      assert.equal(reply.resolution?.solved.includes("catalog_fit"), false);
      assert.ok(reply.resolution?.open.includes("bundle_compatibility"));
      assert.notEqual(reply.resolution?.status, "FULL");
      assert.equal(reply.proposal, null);
      assert.equal(reply.quoteReady, false);
    }
    assert.ok(
      second.reply.needs?.[0]?.checked.every((candidate) =>
        /\bExchange\b/iu.test(candidate.product.name),
      ),
    );
    for (const candidate of third.reply.evaluations) {
      assert.equal(
        candidate.checks.find((check) => check.key === "russianRegistry")
          ?.status,
        "UNKNOWN",
      );
      assert.ok(
        candidate.checks
          .filter(
            (check) =>
              check.key === "infrastructure" || check.key === "licensing",
          )
          .every((check) => check.status !== "MATCH"),
      );
    }
    assert.equal(provider.calls, 3);
  } finally {
    sessions.close();
    db.close();
  }
});

test("engineering identifies the unmet part of a two-need request", async () => {
  const db = openCatalog(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const sessions = new Sessions(":memory:");
  const provider = new TestProvider(() => ({
    primary: "PRODUCT_RECOMMENDATION",
    set: {
      purpose: "защита почты и файлов",
      employees: 50,
      vendor: "SPAMfighter",
    },
  }));
  const agent = new Agent(db, sessions, provider);
  const { id, token } = sessions.create();
  try {
    const { reply } = await agent.send(id, token, {
      text: "Нужна защита почты и файлов для 50 сотрудников. Рассматриваем только SPAMfighter.",
    });
    assert.equal(reply.needs?.length, 2);
    const [mail, file] = reply.needs!;
    assert.ok(mail?.candidateIds.length);
    assert.ok(
      mail.checked.every(
        (candidate) =>
          candidate.subject?.area === "mail" &&
          candidate.subject.status === "RELEVANT",
      ),
    );
    assert.deepEqual(file?.candidateIds, []);
    assert.deepEqual(file?.checked, []);
    assert.match(
      reply.text,
      /защита файлового сервера[^.!?]*подходящие предложения в проверенной выдаче не найдены/iu,
    );
    assert.ok(reply.resolution?.open.includes("bundle_compatibility"));
    assert.notEqual(reply.resolution?.status, "FULL");
    assert.equal(reply.resolution?.solved.includes("catalog_fit"), false);
    assert.equal(reply.proposal, null);
    assert.equal(reply.quoteReady, false);
  } finally {
    sessions.close();
    db.close();
  }
});

test("engineering keeps the second offer for a read-only Linux follow-up", async () => {
  const db = openCatalog(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const sessions = new Sessions(":memory:");
  const agent = new Agent(db, sessions, null);
  const { id, token } = sessions.create();
  try {
    const listed = await agent.send(id, token, {
      text: "Найдите по артикулу L16-02SWS701.",
    });
    assert.deepEqual(
      listed.reply.products.map((product) => product.id),
      ["413898", "418864"],
    );
    const focused = await agent.send(id, token, { text: "второй вариант" });
    assert.match(focused.reply.text, /418864/u);
    const result = await agent.send(id, token, {
      text: "а он поддерживает Linux?",
    });
    assert.deepEqual(
      result.reply.products.map((product) => product.id),
      ["418864"],
    );
    assert.match(result.reply.text, /418864.*Linux.*не подтверждена/iu);
    assert.notEqual(
      result.reply.evaluations[0]?.checks.find((check) => check.key === "os")
        ?.status,
      "MATCH",
    );
    for (const { state, reply } of [focused, result]) {
      assert.equal(state.proposal, null);
      assert.equal(reply.proposal, null);
      assert.equal(reply.quoteReady, false);
      assert.equal(reply.nextActions.includes("select"), false);
      assert.equal(reply.nextActions.includes("confirm"), false);
    }
  } finally {
    sessions.close();
    db.close();
  }
});

test("engineering comparison explains a verified price without comparing it to an unknown price", async () => {
  const db = openCatalog(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const sessions = new Sessions(":memory:");
  const agent = new Agent(db, sessions, null);
  const { id, token } = sessions.create();
  try {
    const { reply } = await agent.send(id, token, {
      text: "Сравните карточки ID 504, ID 413898 по цене.",
    });
    const price =
      reply.text
        .split("\n")
        .find((line) => line.startsWith("Цена по снимку")) ?? "";
    assert.match(price, /ID 504 — не подтверждено/u);
    assert.match(price, /ID 413898 — 4\s230\s₽/u);
    assert.doesNotMatch(reply.text, /\b0\s₽|дешевле|дороже/u);
    assert.equal(reply.metrics?.llmCalls, 0);
    assert.equal(reply.proposal, null);
    assert.equal(reply.quoteReady, false);
  } finally {
    sessions.close();
    db.close();
  }
});
