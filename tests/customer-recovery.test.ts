import assert from "node:assert/strict";
import { test } from "node:test";
import { Agent } from "../packages/agent/core.js";
import { decodeInterpretation } from "../packages/agent/provider-contract.js";
import { AgentError, type Provider } from "../packages/agent/provider.js";
import { inferAreas } from "../packages/agent/retrieval-scope.js";
import { Sessions } from "../packages/agent/store.js";
import { search } from "../packages/core/search.js";
import { openCatalog } from "../packages/database/connection.js";
import { TestProvider } from "./agent-fixtures.js";

function catalogue() {
  return openCatalog(process.env.CATALOG_DB ?? "data/processed/catalog.sqlite");
}

test("Windows as a platform cannot turn a free document task into a paid OS recommendation", async () => {
  const db = catalogue();
  const sessions = new Sessions(":memory:");
  try {
    const provider = new TestProvider((_, state) =>
      state.turn === 1
        ? { primary: "PRODUCT_RECOMMENDATION", set: { purpose: "documents" } }
        : {
            primary: "CLARIFICATION",
            set: { product: "Windows 11", os: "Windows 11" },
          },
    );
    const agent = new Agent(db, sessions, provider);
    const { id, token } = sessions.create();
    await agent.send(id, token, {
      text: "На домашнем ноутбуке надо открыть файл Word. Какую программу искать?",
    });
    const { state, reply } = await agent.send(id, token, {
      text: "Windows 11. Только открыть и распечатать. Что подскажете тому, кто не хочет платить?",
    });
    assert.equal(state.fields.budgetMinor?.value, 0);
    assert.equal(state.fields.os?.value, "Windows 11");
    assert.notEqual(state.fields.product?.value, "Windows 11");
    assert.deepEqual(reply.products, []);
    assert.match(
      reply.text,
      /не нашлось варианта с подтверждённой бесплатной лицензией/iu,
    );
    assert.match(reply.text, /пределом бюджета/iu);
    assert.doesNotMatch(reply.text, /роса|руб\.|₽/iu);
    assert.equal(reply.quoteReady, false);
    assert.ok(!reply.nextActions.includes("select"));
  } finally {
    sessions.close();
    db.close();
  }
});

test("an OS string is environment for other tasks and zero price remains unconfirmed", async () => {
  assert.deepEqual(inferAreas("", "", "Windows 11 на ноутбуке"), []);
  assert.deepEqual(inferAreas("", "Windows 11", "Где купить Windows 11"), [
    "os",
  ]);
  assert.deepEqual(
    inferAreas("", "", "Для Windows 11 нужна программа резервного копирования"),
    ["backup"],
  );
  assert.deepEqual(inferAreas("", "", "Нужен офлайн-словарь для Windows 11"), [
    "dictionary",
  ]);
  assert.deepEqual(
    inferAreas("", "", "Антивирус для компьютеров на Windows 11"),
    ["endpoint"],
  );
  const db = catalogue();
  const sessions = new Sessions(":memory:");
  try {
    const agent = new Agent(
      db,
      sessions,
      new TestProvider(() => ({
        primary: "PRODUCT_RECOMMENDATION",
        set: { purpose: "резервное копирование", os: "Windows 11" },
      })),
    );
    const { id, token } = sessions.create();
    const { state, reply } = await agent.send(id, token, {
      text: "Резервное копирование для Windows 11, нужна программа без оплаты.",
    });
    assert.equal(state.fields.budgetMinor?.value, 0);
    assert.deepEqual(reply.products, []);
    assert.match(reply.text, /подтверждённой бесплатной лицензией/iu);
    const fresh = sessions.create();
    const optional = await agent.send(fresh.id, fresh.token, {
      text: "Программа для резервного копирования. Бесплатная доставка лицензии бывает?",
    });
    assert.equal(optional.state.fields.budgetMinor, undefined);
  } finally {
    sessions.close();
    db.close();
  }
});

test("catalogue resolves office suites and editors without changing exact SKU priority", () => {
  const db = catalogue();
  try {
    const lookup = (q: string) => search(db, { q, page: 1, limit: 10 }).items;
    const office = lookup("офисный пакет");
    assert.ok(office.length >= 2);
    assert.ok(office.every((p) => /офисн|Office/iu.test(p.categoryName ?? "")));
    assert.ok(office.some((p) => /офис|office|microsoft 365/iu.test(p.name)));
    for (const q of ["Word", "ворд", "Excel"]) {
      const rows = lookup(q);
      assert.ok(rows.length > 0);
      assert.ok(
        rows.every(
          (p) => p.categoryName === "Офисные пакеты программ Microsoft Office",
        ),
      );
      assert.ok(rows.every((p) => !/repair|восстановлен|курс/iu.test(p.name)));
    }
    const sku = lookup("L16-02SWS701");
    assert.deepEqual(
      sku
        .slice(0, 2)
        .map((p) => p.id)
        .sort(),
      ["413898", "418864"],
    );
    assert.equal(sku[0]?.rankTier, 1);
    assert.equal(lookup("Word Repair")[0]?.name.includes("Word Repair"), true);
  } finally {
    db.close();
  }
});

test("recoverable provider failure retains explicit requirements, separates needs and cannot agree offers", async () => {
  const db = catalogue();
  const sessions = new Sessions(":memory:");
  try {
    const provider: Provider = {
      mode: "openai-compatible",
      async interpret() {
        throw new AgentError("LLM_SCHEMA", 502, 1, undefined, [
          "set.needs.[].required:invalid_type",
        ]);
      },
    };
    const agent = new Agent(db, sessions, provider);
    const { id, token } = sessions.create();
    const first = await agent.send(id, token, {
      text: "Надо прикрыть почту и общие папки. У нас человек 50, почта на своём Exchange, файлы на отдельной виндовой шаре. С чего начать?",
    });
    assert.equal(first.reply.mode, "LOCAL_CATALOG");
    assert.match(first.reply.text, /ограниченная помощь по каталогу/iu);
    assert.equal(first.state.fields.employees?.value, 50);
    assert.equal(first.state.fields.infrastructure?.value, "Exchange");
    assert.equal(first.reply.needs?.length, 2);
    assert.ok(first.reply.needs?.[0]?.candidateIds.length);
    assert.ok(first.reply.needs?.[1]?.candidateIds.length);
    for (const [need, area] of first.reply.needs!.map(
      (need, index) => [need, index === 0 ? "mail" : "file"] as const,
    ))
      assert.ok(
        need.checked
          .filter((entry) => need.candidateIds.includes(entry.product.id))
          .every(
            (entry) =>
              entry.subject?.area === area &&
              entry.subject.status === "RELEVANT",
          ),
      );
    assert.notEqual(first.reply.resolution?.status, "FULL");
    assert.ok(!first.reply.nextActions.includes("select"));
    assert.equal(first.reply.metrics?.llmCalls, 1);
    assert.ok(
      agent
        .read(id, token)
        .trace.some(
          (event) =>
            event.code === "LLM_SCHEMA" &&
            event.fields?.includes("set.needs.[].required:invalid_type"),
        ),
    );
    const next = await agent.send(id, token, {
      text: "Подскажите всё-таки, как поступить?",
    });
    assert.equal(next.state.fields.employees?.value, 50);
    assert.equal(next.state.fields.infrastructure?.value, "Exchange");
    assert.equal(next.state.fields.needs?.value?.length, 2);
    assert.equal(next.state.history.length, 4);
    assert.equal(next.reply.quoteReady, false);
    const handoff = await agent.send(id, token, {
      action: { type: "handoff" },
    });
    assert.equal(handoff.reply.handoff?.status, "LOCAL_ONLY");
    assert.equal(handoff.reply.metrics?.llmCalls, 0);
  } finally {
    sessions.close();
    db.close();
  }
});

test("provider diagnostics contain known schema paths and codes only", () => {
  const response = (value: unknown) => ({
    choices: [{ message: { content: JSON.stringify(value) } }],
  });
  assert.throws(
    () =>
      decodeInterpretation(
        response({
          primary: "PRODUCT_RECOMMENDATION",
          set: {
            budgetMinor: "secret private value",
            "unrecognized-private-key": true,
          },
        }),
        true,
      ),
    (error: unknown) =>
      error instanceof AgentError &&
      error.code === "LLM_SCHEMA" &&
      error.schemaIssues?.includes("set.budgetMinor:invalid_type") === true &&
      !error.schemaIssues.join(" ").includes("private"),
  );
  const valid = decodeInterpretation(
    response({
      primary: "PRODUCT_RECOMMENDATION",
      set: { budgetMinor: 0, currency: "RUB" },
    }),
    true,
  );
  assert.equal(valid.set.budgetMinor, 0);
});

test("domestic office request stays within the catalogue branch and never asserts registry or VBA", async () => {
  const db = catalogue();
  const sessions = new Sessions(":memory:");
  try {
    const agent = new Agent(
      db,
      sessions,
      new TestProvider(() => ({
        primary: "PRODUCT_RECOMMENDATION",
        set: {
          purpose: "замена Microsoft Office российским ПО",
          russianRegistry: true,
          needs: [
            {
              purpose: "офисный пакет с docx и xlsx",
              query: "российский офисный пакет",
              required: [],
            },
            {
              purpose: "работа с таблицами и макросами",
              query: "офисный пакет с макросами",
              required: [{ name: "Поддержка макросов", value: "да" }],
            },
          ],
        },
      })),
    );
    const { id, token } = sessions.create();
    const { reply } = await agent.send(id, token, {
      text: "Нужен российский офисный пакет для Word и Excel с макросами.",
    });
    assert.deepEqual(reply.products, []);
    assert.match(
      reply.text,
      /В разделе российского офисного ПО не нашлось доступного предложения/i,
    );
    assert.match(
      reply.text,
      /Каталог не подтверждает действующую запись в реестре/i,
    );
    assert.equal(reply.quoteReady, false);
  } finally {
    sessions.close();
    db.close();
  }
});
