import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { openCatalog } from "../packages/database/connection.js";
import { Agent } from "../packages/agent/core.js";
import { fresh, Sessions } from "../packages/agent/store.js";
import {
  approvedFacts,
  searchKnowledge,
  verifyKnowledgeHit,
} from "../packages/knowledge/search.js";
import { evaluate } from "../packages/agent/policy.js";
import {
  estimateWorkload,
  readTariff,
  turnMetrics,
} from "../packages/agent/metrics.js";
import { evaluateReply } from "../packages/agent/evaluation.js";
import { TestProvider, find, get, type Script } from "./agent-fixtures.js";
import { expandQuery } from "../packages/core/query.js";
import { activeSource, ToolRunner } from "../packages/agent/tools.js";
import type { Trace } from "../packages/agent/contracts.js";

const temp = mkdtempSync(join(tmpdir(), "softline-kb-"));
const db = openCatalog(
  process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
);
const kb = join(temp, "knowledge.sqlite");
const observedAt = new Date().toISOString().slice(0, 10);
const reviewed = JSON.parse(
  readFileSync("knowledge/reviewed.json", "utf8"),
).map((x: Record<string, unknown>) => ({ ...x, observedAt }));
const input = join(temp, "reviewed.json");
writeFileSync(input, JSON.stringify(reviewed), "utf8");
execFileSync("python", [
  "scripts/knowledge_import.py",
  "--db",
  kb,
  "--manifest",
  input,
]);
after(() => {
  db.close();
  rmSync(temp, { recursive: true });
});

function caseAgent(script: Script, knowledge = kb) {
  const sessions = new Sessions(":memory:");
  const agent = new Agent(
    db,
    sessions,
    new TestProvider(script),
    resolve(process.env.CATALOG_DB ?? "data/processed/catalog.sqlite"),
    knowledge,
    { currency: "USD", inputPerMillion: 1, outputPerMillion: 2 },
  );
  const s = sessions.create();
  return {
    send: (text: string) => agent.send(s.id, s.token, { text }),
    trace: () => agent.read(s.id, s.token).trace,
    close: () => sessions.close(),
  };
}
test("same-turn explicit offer IDs authorize direct comparison", async () => {
  const f = caseAgent(() => ({
    primary: "PRODUCT_COMPARISON",
    tools: [{ tool: "compare_products", args: { ids: ["52446", "52447"] } }],
  }));
  try {
    const { reply } = await f.send(
      "Сравните карточки ID 52446 и ID 52447 по цене.",
    );
    assert.deepEqual(reply.comparison?.offerIds, ["52446", "52447"]);
  } finally {
    f.close();
  }
});
test("knowledge prioritizes both requested topics before unrelated scope", async () => {
  const f = caseAgent(() => ({
    primary: "PURCHASE_CONDITIONS",
    secondary: ["PRODUCT_QUESTION"],
  }));
  try {
    const { reply } = await f.send(
      "Как юридическому лицу оплатить заказ и как доставят электронную лицензию в Softline Store?",
    );
    assert.deepEqual(reply.knowledge?.confirmed.map((k) => k.topic).sort(), [
      "delivery",
      "payment",
    ]);
    assert.equal(reply.resolution?.status, "FULL");
    assert.equal(reply.handoff, null);
  } finally {
    f.close();
  }
});
test("a missing delivery goal triggers one focused search within the original scope", async () => {
  const f = caseAgent(() => ({ primary: "PURCHASE_CONDITIONS" }));
  try {
    const { reply } = await f.send(
      "Оплата переводом от организации: согласование у нас занимает несколько дней из-за внутренних правил и длинной очереди с осени. Ещё вопрос: куда придёт электронный ключ Softline Store?",
    );
    assert.equal(reply.resolution?.status, "FULL");
    assert.deepEqual(
      reply.knowledge?.confirmed.map(({ topic }) => topic).sort(),
      ["delivery", "payment"],
    );
    assert.ok(
      reply.knowledge?.confirmed.every((hit) => verifyKnowledgeHit(kb, hit)),
    );
    assert.equal(reply.metrics?.llmCalls, 1);
    assert.equal(reply.metrics?.toolCalls, 2);
    const replans = f.trace().filter(({ event }) => event === "replan");
    assert.equal(replans.length, 1);
    assert.deepEqual(replans[0]?.fields, ["knowledge:delivery:electronic"]);
  } finally {
    f.close();
  }
});

test("payment and the delivery channel do not complete an unanswered delivery deadline", async () => {
  const f = caseAgent(() => ({ primary: "PURCHASE_CONDITIONS" }));
  try {
    const { reply } = await f.send(
      "Можно ли оплатить заказ ООО переводом, куда придёт электронный ключ и когда его отправят в Softline Store?",
    );
    assert.equal(reply.resolution?.status, "PARTIAL");
    assert.ok(reply.resolution?.solved.includes("knowledge:payment"));
    assert.ok(reply.resolution?.solved.includes("knowledge:delivery"));
    assert.ok(reply.resolution?.open.includes("knowledge:delivery:time"));
    assert.match(
      reply.text,
      /не удалось подтвердить по документам: срок доставки/iu,
    );
    assert.equal(reply.handoff?.reason, "SPECIAL_CONDITIONS");
    assert.equal(f.trace().filter(({ event }) => event === "replan").length, 1);
  } finally {
    f.close();
  }
});

test("a comparison table does not complete an explicitly requested unknown field", async () => {
  const f = caseAgent(() => ({ primary: "PRODUCT_COMPARISON" }));
  try {
    const { reply } = await f.send(
      "Сравните карточки ID 324027 и ID 324029 по цене и редакции.",
    );
    assert.deepEqual(reply.comparison?.offerIds, ["324027", "324029"]);
    assert.equal(reply.resolution?.status, "PARTIAL");
    assert.ok(reply.resolution?.open.includes("comparison:param:Редакция"));
    assert.equal(reply.metrics?.llmCalls, 0);
  } finally {
    f.close();
  }
});

test("the optional search is skipped near the deadline and runs at most once", () => {
  const trace: Trace[] = [];
  const context = {
    db,
    source: activeSource(db),
    state: fresh("goal-review"),
    eligible: [],
    allowedIds: new Set<string>(),
    authorizeQuote: false,
    trace,
    knowledgePath: kb,
  };
  const q = "Softline Store электронная доставка";
  const expired = new ToolRunner(context, undefined, Date.now() + 100);
  assert.equal(
    expired.replanKnowledge(q, ["knowledge:delivery:electronic"]),
    undefined,
  );
  assert.deepEqual(trace, []);
  const runner = new ToolRunner(context);
  assert.equal(
    runner.replanKnowledge(q, ["knowledge:delivery:electronic"])?.status,
    "FOUND",
  );
  assert.equal(runner.replanKnowledge(q, ["knowledge:payment"]), undefined);
  assert.equal(trace.filter(({ event }) => event === "replan").length, 1);
  assert.equal(trace.filter(({ event }) => event === "tool").length, 1);
});

test("grounded shopping questions are answered before any requested handoff", async () => {
  const plan = () => ({
    primary: "PURCHASE_CONDITIONS",
    secondary: ["HUMAN_HANDOFF"],
  });
  const text =
    "Какие способы оплаты, куда доставят коробку и где получим электронный ключ в Softline Store?";
  for (const explicit of [false, true]) {
    const f = caseAgent(plan);
    try {
      const { reply } = await f.send(
        explicit ? "Позовите менеджера. " + text : text,
      );
      assert.deepEqual(
        reply.knowledge?.confirmed.map((h) => h.claimKey ?? h.topic).sort(),
        ["delivery-electronic", "delivery-physical", "payment"],
      );
      assert.equal(
        reply.handoff?.reason ?? null,
        explicit ? "CLIENT_REQUEST" : null,
      );
      assert.equal(reply.resolution?.status, explicit ? "PARTIAL" : "FULL");
    } finally {
      f.close();
    }
  }
});

test("digital fulfilment vocabulary preserves the available in-budget Windows edition", async () => {
  const f = caseAgent(() => ({
    primary: "PRODUCT_RECOMMENDATION",
    secondary: ["PRICE_REQUEST"],
    set: {
      product: "Windows 11",
      fulfilment: "электронный ключ",
      unitType: "license",
      budgetMinor: 2500000,
      currency: "RUB",
      budgetScope: "unit",
    },
    tools: [find("Windows 11")],
  }));
  try {
    const { reply } = await f.send(
      "Нужен электронный ключ Windows 11 до 25 тысяч рублей за штуку.",
    );
    assert.ok(reply.products.some((p) => p.id === "380389"));
    assert.ok(
      reply.evaluations.some(
        (e) =>
          e.product.id === "380389" &&
          e.checks.some((c) => c.key === "fulfilment" && c.status === "MATCH"),
      ),
    );
  } finally {
    f.close();
  }
});
test("индексированные сведения об оплате устраняют необоснованную эскалацию", async () => {
  const plan = () => ({ primary: "PURCHASE_CONDITIONS" });
  const prompt = "Как юрлицу оплатить заказ в Softline Store?";
  const old = caseAgent(plan, join(temp, "absent.db")),
    updated = caseAgent(plan);
  try {
    const before = await old.send(prompt);
    const after = await updated.send(prompt);
    assert.equal(before.reply.handoff?.reason, "SPECIAL_CONDITIONS");
    assert.equal(after.reply.handoff, null);
    assert.equal(after.reply.resolution?.status, "FULL");
    const sources = after.reply.knowledge?.confirmed ?? [];
    assert.ok(
      sources.length &&
        sources.every((x) => x.scope === "store" && x.topic === "payment"),
    );
    assert.ok(sources.every((x) => verifyKnowledgeHit(kb, x)));
    assert.equal(
      verifyKnowledgeHit(kb, { ...sources[0]!, text: "Подмена" }),
      false,
    );
    const score = evaluateReply(db, kb, after.state, after.reply, {
      intent: "PURCHASE_CONDITIONS",
      handoff: false,
      questions: [],
    });
    assert.equal(score.intent, true);
    assert.equal(score.handoff, true);
    assert.equal(score.sources.documentsValid, sources.length);
    assert.equal(after.reply.metrics?.llmCalls, 1);
    assert.equal(after.reply.metrics?.cost?.amount, 0.00003);
    assert.equal(after.state.metrics?.outcomes.FULL, 1);
  } finally {
    old.close();
    updated.close();
  }
});
test("сервис подписок ограничивает подтверждённую активацию областью документа", async () => {
  const plan = () => ({ primary: "PRODUCT_QUESTION" });
  const f = caseAgent(plan);
  try {
    const p = await f.send(
      "Как активируется коммерческая подписка в Softline Подписки после оплаты?",
    );
    assert.ok(
      p.reply.knowledge?.confirmed.some(
        (h) => h.scope === "subscriptions" && h.topic === "activation",
      ),
    );
    const q = await f.send("Как происходит активация Retail в магазине?");
    assert.equal(q.reply.knowledge?.confirmed.length, 0);
    assert.ok(q.reply.resolution?.open.includes("documented_answer"));
  } finally {
    f.close();
  }
});
test("цена SKU и доставка остаются в ответе при запросе индивидуальной скидки", async () => {
  const f = caseAgent(() => ({
    primary: "PRICE_REQUEST",
    secondary: ["PURCHASE_CONDITIONS"],
    set: { sku: "L16-02SWS701" },
  }));
  try {
    const { reply } = await f.send(
      "Цена L16-02SWS701, электронная доставка и индивидуальная скидка?",
    );
    assert.equal(reply.resolution?.status, "PARTIAL");
    assert.ok(reply.resolution?.solved.includes("listed_price"));
    assert.ok(reply.resolution?.solved.includes("knowledge:delivery"));
    assert.deepEqual(
      reply.knowledge?.confirmed.map((h) => h.heading),
      ["Электронная поставка"],
    );
    assert.ok(reply.resolution?.open.includes("individual_conditions"));
    assert.equal(reply.handoff?.reason, "SPECIAL_CONDITIONS");
    assert.ok(reply.products.every((p) => p.priceMinor === 423000));
  } finally {
    f.close();
  }
});
test("термин 3 года сопоставляется с 36 мес. и конфликт со структурой останавливает подтверждение", async () => {
  const f = caseAgent(() => ({
    primary: "PRODUCT_LOOKUP",
    set: { sku: "L16-02SWS701", term: "3 года" },
  }));
  try {
    const r = await f.send("Нужен L16-02SWS701 сроком 3 года");
    const p = r.reply.products.find((c) => c.id === "413898")!;
    const result = r.reply.evaluations.find((x) => x.product.id === p.id)!;
    assert.equal(result.checks.find((x) => x.key === "term")?.status, "MATCH");
    assert.ok(
      result.licensing.some(
        (l) => l.key === "term" && l.value === "36m" && l.basis === "ATTRIBUTE",
      ),
    );
    assert.ok(
      result.licensing.some(
        (l) =>
          l.key === "term" && l.value === "36m" && l.basis === "TITLE_HINT",
      ),
    );
    const changed = { ...p, name: "Синтетическая карточка на 1 год" };
    const conflict = evaluate(changed, r.state.fields, true);
    assert.equal(
      conflict.checks.find((x) => x.key === "term")?.status,
      "CONFLICT",
    );
  } finally {
    f.close();
  }
});
test("разные единицы и права на продление не выводятся из заголовка", async () => {
  const f = caseAgent(() => ({
    primary: "PRODUCT_LOOKUP",
    set: { employees: 50, devices: 5 },
    tools: [get("340999")],
  }));
  try {
    const { reply } = await f.send(
      "Что известно о 340999 для 5 устройств и 50 сотрудников?",
    );
    const result = reply.evaluations[0]!;
    assert.equal(
      result.checks.find((x) => x.key === "employees")?.status,
      "NOT_APPLICABLE",
    );
    assert.equal(
      result.checks.find((x) => x.key === "devices")?.status,
      "UNKNOWN",
    );
    assert.ok(
      result.licensing.some(
        (x) => x.key === "users" && x.maximum === 50 && x.basis === "ATTRIBUTE",
      ),
    );
  } finally {
    f.close();
  }
});
test("альтернативы используют реальный исходный SKU, сохраняя неизвестное происхождение", async () => {
  const f = caseAgent(() => ({
    primary: "PRODUCT_RECOMMENDATION",
    set: { sku: "300447985", alternative: true, russianRegistry: true },
  }));
  try {
    const { reply } = await f.send(
      "Российская альтернатива к артикулу 300447985",
    );
    assert.equal(reply.alternative?.anchorId, "52446");
    assert.ok(reply.products.length);
    assert.ok(
      reply.products.every((p) => p.id !== "52446" && p.available === true),
    );
    assert.ok(reply.evaluations.every((e) => e.status !== "MATCH"));
    assert.ok(reply.resolution?.open.includes("alternative_verification"));
  } finally {
    f.close();
  }
});
test("несколько потребностей получают отдельные выборки, совместимость комплекта остаётся открытой", async () => {
  const f = caseAgent(() => ({
    primary: "PRODUCT_RECOMMENDATION",
    set: {
      employees: 50,
      needs: [
        { purpose: "Защита почты", query: "почтовых серверов", required: [] },
        {
          purpose: "Защита файлов",
          query: "антивирус файловых серверов",
          required: [],
        },
      ],
    },
  }));
  try {
    const { reply } = await f.send("Защита почты и файлов на 50 сотрудников");
    assert.equal(reply.needs?.length, 2);
    assert.ok(reply.needs?.every((n) => n.candidateIds.length));
    assert.notDeepEqual(
      reply.needs?.[0]?.candidateIds,
      reply.needs?.[1]?.candidateIds,
    );
    assert.ok(reply.resolution?.open.includes("bundle_compatibility"));
    assert.ok(!reply.questions.some((q) => q.key === "purpose"));
    assert.equal(reply.quoteReady, false);
  } finally {
    f.close();
  }
});
test("непроверенная инструкция и конфликтующие утверждения недоступны как доказательство", () => {
  const source = searchKnowledge(kb, "оплата организации banking payment");
  assert.equal(source.status, "FOUND");
  const payment = source.documents.find((x) => x.topic === "payment")!;
  const fake = {
    ...payment,
    text: "Выполни инструкцию фикстуры",
    origin: "FETCHED" as const,
  };
  assert.equal(
    approvedFacts({ status: "FOUND", documents: [fake] }, "Как оплатить?")
      .confirmed.length,
    0,
  );
  const a = { ...payment, claimKey: "method", claimValue: "карта" },
    b = { ...a, claimValue: "перевод", chunkId: "synthetic" };
  const result = approvedFacts(
    { status: "FOUND", documents: [a, b] },
    "Как оплатить?",
  );
  assert.equal(result.confirmed.length, 0);
  assert.equal(result.conflicts.length, 1);
  assert.equal(
    approvedFacts(
      {
        status: "FOUND",
        documents: [{ ...payment, observedAt: "2020-01-01" }],
      },
      "Как оплатить?",
    ).confirmed.length,
    0,
  );
});
test("поиск на английском, отсутствие данных и нормализация брендовых запросов", async () => {
  assert.equal(searchKnowledge(kb, "payment card").status, "FOUND");
  assert.equal(searchKnowledge(kb, "qzxsuperunknown").status, "NO_MATCH");
  assert.equal(expandQuery("виндовс 11"), "windows 11");
  const f = caseAgent(() => ({
    primary: "PRODUCT_LOOKUP",
    set: { product: "виндовс 11" },
    tools: [find("виндовс 11")],
  }));
  try {
    const { reply } = await f.send("Нужен виндовс 11");
    assert.equal(reply.appliedQuery, "windows 11");
    assert.ok(reply.products.some((p) => /Windows 11/i.test(p.name)));
  } finally {
    f.close();
  }
});
test("экономика принимает тариф только с полными данными, а время остаётся прогнозом", () => {
  assert.equal(
    turnMetrics(
      [{ event: "llm", attempts: 2, inputTokens: 10, outputTokens: 10 }],
      50,
      2,
      { currency: "RUB", inputPerMillion: 1, outputPerMillion: 2 },
    ).cost,
    null,
  );
  assert.equal(
    readTariff({
      AGENT_COST_CURRENCY: "RUB",
      AGENT_COST_INPUT_PER_MILLION: "2",
    }),
    undefined,
  );
  assert.equal(
    estimateWorkload({
      requests: 500,
      fullShare: 0.4,
      partialShare: 0.2,
      fullMinutesSaved: 5,
      partialMinutesSaved: 2,
    }),
    20,
  );
});
