import { test, after } from "node:test";
import assert from "node:assert/strict";
import { openCatalog } from "../packages/database/connection.js";
import { Agent } from "../packages/agent/core.js";
import type { Interpretation, State } from "../packages/agent/contracts.js";
import { Sessions } from "../packages/agent/store.js";
import { TestProvider } from "./agent-fixtures.js";
import type { Area } from "../packages/agent/retrieval-scope.js";

const db = openCatalog(
  process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
);
after(() => db.close());
const asTask = (purpose: string, set: Interpretation["set"] = {}) => ({
  primary: "PRODUCT_RECOMMENDATION",
  set: { purpose, ...set },
});
const trials: {
  label: string;
  message: string;
  plan: unknown;
  area: Area | Area[];
  family: RegExp;
  exclude?: RegExp;
}[] = [
  {
    label: "35-endpoint",
    message:
      "Чем защитить 35 офисных компьютеров от вирусов? Один филиал, Windows 11.",
    plan: {
      ...asTask("защита офисных компьютеров от вирусов", {
        devices: 35,
        os: "Windows 11",
        deployment: "один филиал",
      }),
      secondary: ["PRODUCT_LOOKUP", "PRICE_REQUEST"],
    },
    area: "endpoint",
    family:
      /endpoint|desktop security|рабоч.*станц|cure(?:net|it)|business antivirus|антивирус для бизнеса/i,
    exclude: /почтов.*ящик|mailbox|office 365|exchange|file server/i,
  },
  {
    label: "100-endpoint",
    message: "Нужен антивирус для 100 рабочих станций.",
    plan: asTask("антивирус для рабочих станций", { devices: 100 }),
    area: "endpoint",
    family:
      /endpoint|desktop security|рабоч.*станц|cure(?:net|it)|business antivirus|антивирус для бизнеса/i,
    exclude: /почтов.*ящик|mailbox|office 365|exchange|file server/i,
  },
  {
    label: "mailboxes",
    message: "Подберите защиту почтовых ящиков.",
    plan: asTask("защита почтовых ящиков"),
    area: "mail",
    family: /почтов|mail|spam|exchange|office 365/i,
  },
  {
    label: "exchange",
    message: "Подберите защиту Microsoft Exchange.",
    plan: asTask("защита Exchange", { infrastructure: "Microsoft Exchange" }),
    area: "mail",
    family: /exchange/i,
    exclude: /office 365/i,
  },
  {
    label: "file-server",
    message: "Нужен антивирус для файлового сервера.",
    plan: asTask("антивирус для файлового сервера"),
    area: "file",
    family: /file security|file server|файлов.*сервер/i,
    exclude: /почтов.*ящик/,
  },
  {
    label: "endpoint-and-mail",
    message: "Подберите отдельно защиту рабочих станций и почтовых ящиков.",
    plan: asTask("защита рабочих станций и почтовых ящиков"),
    area: ["endpoint", "mail"],
    family:
      /endpoint|desktop security|рабоч.*станц|cure(?:net|it)|antivirus|антивирус|почтов|mail|spam|exchange|office 365/i,
  },
  {
    label: "office-linux",
    message: "Подберите офисный пакет для таблиц и документов на Linux.",
    plan: asTask("офисный пакет для таблиц и документов", { os: "Linux" }),
    area: "office",
    family: /office|офис/i,
    exclude: /почтов.*ящик|scann?itto|ocr/i,
  },
  {
    label: "desktop-os",
    message: "Подберите настольную ОС для 5 компьютеров.",
    plan: asTask("настольная операционная система", { devices: 5 }),
    area: "os",
    family:
      /операционн.*систем|windows (?:10|11)|astra linux|ред ос|альт рабочая станция|rosa fresh|роса.*хром|ос основа|linux unix/i,
    exclude: /медиа-комплект|комплект разработчика/i,
  },
  {
    label: "archive-50",
    message: "Нужен электронный архив ЭТЛАС на 50 пользователей.",
    plan: {
      primary: "PRODUCT_LOOKUP",
      set: { product: "ЭТЛАС", purpose: "электронный архив", users: 50 },
    },
    area: "archive",
    family: /электронн.*архив/i,
    exclude: /документооборот/i,
  },
];

function fixture(script: (text: string, state: State) => unknown) {
  const sessions = new Sessions(":memory:");
  const agent = new Agent(db, sessions, new TestProvider(script));
  const { id, token } = sessions.create();
  return {
    send: (text: string) => agent.send(id, token, { text }),
    close: () => sessions.close(),
  };
}
test("a guessed product anchor cannot fill an unclassified business recommendation", async () => {
  const f = fixture(() =>
    asTask("повысить надёжность", { product: "Касперский" }),
  );
  try {
    const result = await f.send(
      "Хотим повысить надёжность ИТ. Что можете предложить?",
    );
    assert.deepEqual(result.reply.products, []);
    assert.ok(result.reply.questions.length || result.reply.handoff);
  } finally {
    f.close();
  }
});
function evidence(
  label: string,
  result: Awaited<ReturnType<ReturnType<typeof fixture>["send"]>>,
) {
  if (process.env.STAGE05_EVIDENCE === "true")
    console.log(
      JSON.stringify({
        label,
        ids: result.reply.products.map((item) => item.id),
        phase: result.reply.phase,
        verified: result.reply.evaluations.filter(
          (entry) =>
            entry.status === "MATCH" &&
            result.reply.products.some((item) => item.id === entry.product.id),
        ).length,
      }),
    );
}
for (const trial of trials)
  test("real catalogue subject: " + trial.label, async () => {
    const f = fixture(() => trial.plan);
    try {
      const result = await f.send(trial.message);
      evidence(trial.label, result);
      assert.ok(
        result.reply.products.length,
        "expected at least one relevant candidate",
      );
      const responses = new Set();
      for (const item of result.reply.products) {
        const evaluation = result.reply.evaluations.find(
          (entry) => entry.product.id === item.id,
        );
        assert.ok(evaluation?.subject);
        assert.equal(evaluation.subject.status, "RELEVANT");
        assert.ok([trial.area].flat().includes(evaluation.subject.area));
        assert.notEqual(evaluation.status, "MISMATCH");
        responses.add(evaluation.subject.area);
        const group = db
          .prepare("SELECT name FROM categories WHERE id=?")
          .get(item.groupId ?? item.categoryId ?? "")?.name;
        assert.match(String(group) + " " + item.name, trial.family);
        if (trial.exclude) assert.doesNotMatch(item.name, trial.exclude);
      }
      assert.equal(responses.size, [trial.area].flat().length);
      if (trial.label === "35-endpoint") {
        assert.equal(result.state.fields.devices?.value, 35);
        assert.ok(
          result.reply.evaluations.every((item) => item.status !== "MATCH"),
        );
        assert.equal(result.reply.nextActions.includes("select"), false);
      }
    } finally {
      f.close();
    }
  });

test("real catalogue archive keeps purpose when the quantity moves from 50 to 100", async () => {
  const f = fixture((_text, state) =>
    state.turn === 1
      ? {
          primary: "PRODUCT_LOOKUP",
          set: { product: "ЭТЛАС", purpose: "электронный архив", users: 50 },
        }
      : { primary: "CLARIFICATION", set: { users: 100 } },
  );
  try {
    const a = await f.send(
      "Найдите электронный архив ЭТЛАС на 50 пользователей.",
    );
    const b = await f.send(
      "Поправка: пользователей теперь 100. Остальное как раньше.",
    );
    evidence("archive-change-50", a);
    evidence("archive-change-100", b);
    for (const [result, count] of [
      [a, 50],
      [b, 100],
    ] as const) {
      assert.equal(result.state.fields.users?.value, count);
      assert.ok(result.reply.products.length);
      for (const item of result.reply.products) {
        assert.match(item.name, /электронный архив/i);
        assert.match(
          item.name,
          new RegExp("\\b" + count + "\\s+пользовател", "iu"),
        );
      }
    }
  } finally {
    f.close();
  }
});
test("real catalogue typo and direct comparison retain the known offers", async () => {
  const f = fixture(() => ({
    primary: "PRODUCT_LOOKUP",
    set: { product: "Micorsoft Windows 11 Pro" },
  }));
  try {
    const typo = await f.send(
      "Нужен Micorsoft Windows 11 Pro, электронный ключ.",
    );
    evidence("known-typo", typo);
    assert.equal(typo.reply.products[0]?.id, "380385");
    const compared = await f.send("Сравните карточки ID 380385 и ID 380389.");
    evidence("known-comparison", compared);
    assert.deepEqual(compared.reply.comparison?.offerIds, ["380385", "380389"]);
    assert.deepEqual(
      new Set(compared.reply.products.map((item) => item.id)),
      new Set(["380385", "380389"]),
    );
  } finally {
    f.close();
  }
});
