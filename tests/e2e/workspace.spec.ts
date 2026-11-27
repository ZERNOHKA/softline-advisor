import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const shots = process.env.STAGE04_SCREENSHOTS;
const message = (page: Page) =>
  page.getByRole("textbox", { name: "Сообщение консультанту" });
const card = (page: Page, id: string) =>
  page.getByRole("article", { name: "Предложение " + id, exact: true });
const history = (page: Page) => page.getByRole("log");
const qualifiers = (page: Page) => page.getByLabel("Уточняющие вопросы");
const sku = "L16-02SWS701";

test("download current PDF, reject another session and cancel; save a local handoff", async ({
  page,
}) => {
  await openWorkspace(page);
  await findSku(page);
  await card(page, "413898").getByRole("button", { name: "Выбрать" }).click();
  await expect(
    page.getByRole("button", { name: "Подтвердить выбор" }),
  ).toBeVisible();
  const bearer = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("softline-advisor.session") ?? "null"),
  );
  const base = new URL(page.url()).origin + "/api/agent/sessions";
  const auth = { Authorization: "Bearer " + bearer.token };
  const pending = await (
    await page.request.get(base + "/" + bearer.id, { headers: auth })
  ).json();
  const pdfUrl =
    base + "/" + bearer.id + "/quote/" + pending.state.proposal.id + "/pdf";
  const before = await page.request.post(pdfUrl, { headers: auth, data: {} });
  expect(before.status()).toBe(409);
  await page.getByRole("button", { name: "Подтвердить выбор" }).click();
  await page
    .getByRole("textbox", { name: "Заказчик (необязательно)" })
    .fill("ООО «Пример»");
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать PDF" }).click();
  const pdf = await saved;
  expect(pdf.suggestedFilename()).toMatch(/^quote-[a-f0-9-]+\.pdf$/);
  const example = process.env.STAGE05_PDF_EXAMPLE;
  if (example) {
    mkdirSync(dirname(resolve(example)), { recursive: true });
    await pdf.saveAs(resolve(example));
  }
  expect(
    readFileSync(await pdf.path())
      .subarray(0, 5)
      .toString(),
  ).toBe("%PDF-");
  const other = await (await page.request.post(base)).json();
  const refused = await page.request.post(pdfUrl, {
    headers: { Authorization: "Bearer " + other.token },
    data: {},
  });
  expect(refused.status()).toBe(404);
  await page.getByRole("button", { name: "Отменить согласование" }).click();
  await expect(page.getByRole("button", { name: "Скачать PDF" })).toHaveCount(
    0,
  );
  expect(
    (await page.request.post(pdfUrl, { headers: auth, data: {} })).status(),
  ).toBe(409);

  await page.getByRole("button", { name: "К специалисту" }).click();
  const packet = page.getByLabel("Пакет для специалиста");
  await expect(packet).toContainText("Заявка ещё не отправлена");
  const exportEvent = page.waitForEvent("download");
  await packet.getByRole("button", { name: "Сохранить пакет JSON" }).click();
  const handoff = await exportEvent;
  const body = JSON.parse(readFileSync(await handoff.path(), "utf8"));
  expect(body.status).toBe("LOCAL_ONLY");
  expect(body.candidates).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: "413898" })]),
  );
});

async function shot(page: Page, filename: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: resolve(shots, filename),
    fullPage: true,
    animations: "disabled",
  });
}
async function openWorkspace(page: Page) {
  const response = await page.goto(process.env.STAGE04_TEST_URL!);
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("button", { name: "Найти продукт" }),
  ).toBeEnabled();
}
async function findSku(page: Page) {
  await page.getByRole("button", { name: "Найти продукт" }).click();
  await expect(card(page, "413898")).toBeVisible();
  await expect(card(page, "418864")).toBeVisible();
}

test("welcome, keyboard and responsive layout at all five requested resolutions", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [390, 844],
    [360, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await openWorkspace(page);
    await expect(
      page.getByRole("heading", { name: "Чем помочь?" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    const target = page.getByRole("button", { name: "Найти продукт" });
    await target.focus();
    await expect(target).toBeFocused();
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await shot(page, "01-start-" + width + "x" + height + ".png");
  }
  expect(errors).toEqual([]);
});

test("real SKU, cards, questions, comparison, confirmation, quote, reload, changed requirements and reset", async ({
  page,
}) => {
  await openWorkspace(page);
  await findSku(page);
  await expect(history(page)).toContainText(sku);
  await expect(qualifiers(page)).toContainText("редакция");
  await shot(page, "02-dialog.png");
  await qualifiers(page)
    .getByRole("button", { name: "Ответить" })
    .first()
    .click();
  await expect(message(page)).toBeFocused();
  await shot(page, "03-clarification.png");
  await card(page, "413898").locator("summary").click();
  await expect(card(page, "413898")).toContainText("ID предложения 413898");
  await shot(page, "04-products.png");
  await card(page, "413898").locator("summary").click();

  await card(page, "413898")
    .getByRole("button", { name: "Сравнить", exact: true })
    .click();
  await card(page, "418864")
    .getByRole("button", { name: "Сравнить", exact: true })
    .click();
  await page.getByRole("button", { name: "Сравнить выбранные" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("table")).toContainText("413898");
  await expect(page.getByRole("table")).toContainText("418864");
  await expect(page.getByRole("table")).toContainText(/4\s230\s₽/);
  await shot(page, "05-comparison.png");
  await card(page, "413898")
    .getByRole("button", { name: "Выбрать", exact: true })
    .click();
  const confirm = page.getByRole("button", { name: "Подтвердить выбор" });
  await expect(confirm).toBeVisible();
  await expect(page.getByRole("heading", { name: "Черновик КП" })).toHaveCount(
    0,
  );
  await shot(page, "06-confirmation.png");
  await confirm.click();
  await expect(
    page.getByRole("heading", { name: "Черновик КП" }),
  ).toBeVisible();
  await expect(page.getByLabel("Черновик КП")).toContainText("Итоговую сумму");
  await shot(page, "07-quote.png");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Черновик КП" }),
  ).toBeVisible();
  await expect(history(page)).toContainText(sku);
  await message(page).fill("Уточнение: теперь нужно 25 устройств.");
  await message(page).press("Enter");
  await expect(page.getByRole("heading", { name: "Требования" })).toBeVisible();
  await expect(page.getByText("Устройства", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Черновик КП" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Новый диалог" }).click();
  await expect(
    page.getByRole("heading", { name: "Чем помочь?" }),
  ).toBeVisible();
  await expect(history(page)).toHaveCount(0);
});

test("provider deadline preserves text, supports retry and never displays internal code", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.getByRole("button", { name: "Подобрать решение" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Ответ занял слишком много времени");
  await expect(alert).not.toContainText("LLM_DEADLINE");
  await expect(message(page)).toHaveValue(/35 офисных компьютеров/);
  await shot(page, "08-provider-error.png");
  await alert.getByRole("button", { name: "Открыть каталог" }).click();
  await expect(
    page.getByRole("textbox", { name: "Название или артикул" }),
  ).toHaveValue(/35 офисных компьютеров/);
  await page.getByRole("button", { name: "Вернуться к консультанту" }).click();
  await page.getByRole("button", { name: "Повторить запрос" }).click();
  await expect(alert).toHaveCount(0);
  await expect(history(page).locator(".message.agent")).toContainText(
    "Назначение по каталогу — Защита рабочих станций.",
  );
  await expect(history(page).locator(".message.agent")).toContainText(
    /Не подтверждено — .*совместимость с ОС/u,
  );
  await expect(history(page).getByText(/Чем защитить 35 офисных/)).toHaveCount(
    1,
  );
  await expect(page.getByRole("heading", { name: "Требования" })).toBeVisible();
});

test("zero price, literal message rendering and same-origin document policy", async ({
  page,
}) => {
  const loaded = await page.goto(process.env.STAGE04_TEST_URL!);
  expect(loaded?.headers()["content-security-policy"]).toContain(
    "script-src 'self'",
  );
  await expect(
    page.getByRole("button", { name: "Найти продукт" }),
  ).toBeEnabled();
  await message(page).fill("Сколько стоит предложение с ID 504?");
  await message(page).press("Enter");
  await expect(card(page, "504")).toContainText("Цена по запросу");
  await expect(history(page)).toContainText("Цена по снимку не подтверждена");
  await message(page).fill("Покажите <i>пример</i>.");
  await message(page).press("Enter");
  await expect(history(page)).toContainText("Покажите <i>пример</i>.");
  await expect(history(page).locator("i")).toHaveCount(0);
});

test("lost confirmation response replays once without a duplicate agreement", async ({
  page,
}) => {
  await openWorkspace(page);
  await findSku(page);
  await card(page, "413898").getByRole("button", { name: "Выбрать" }).click();
  const confirm = page.getByRole("button", { name: "Подтвердить выбор" });
  await expect(confirm).toBeVisible();
  let requests = 0;
  let idempotencyKey = "";
  await page.route("**/api/agent/sessions/*/messages", async (route) => {
    if (route.request().postDataJSON()?.action?.type !== "confirm")
      return route.continue();
    const key = route.request().headers()["idempotency-key"] ?? "";
    requests++;
    if (requests === 1) {
      idempotencyKey = key;
      const accepted = await route.fetch();
      expect(accepted.ok()).toBeTruthy();
      await route.abort();
    } else {
      expect(key).toBe(idempotencyKey);
      await route.continue();
    }
  });
  await confirm.click();
  await expect(page.getByRole("alert")).toContainText(
    "Связь с сервером прервалась",
  );
  await page.getByRole("button", { name: "Повторить запрос" }).click();
  await expect(
    page.getByRole("heading", { name: "Черновик КП" }),
  ).toBeVisible();
  await expect(
    history(page).getByText("Подтверждение 413898", { exact: true }),
  ).toHaveCount(1);
  expect(idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
  expect(requests).toBe(2);
});

test("mobile catalogue remains independent of agent and returns to the current dialogue", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page);
  await page.getByRole("button", { name: "Найти продукт" }).click();
  await expect(page.getByRole("button", { name: /Подбор · 2/ })).toBeVisible();
  await page.getByRole("button", { name: /Подбор · 2/ }).click();
  await expect(card(page, "413898")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  const detail = card(page, "413898").locator("summary");
  expect((await detail.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await shot(page, "09-mobile-results.png");
  let agentMessages = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/messages")) agentMessages++;
  });
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Каталог" })
    .click();
  await page.getByRole("textbox", { name: "Название или артикул" }).fill(sku);
  await page.getByRole("button", { name: "Найти в каталоге" }).click();
  await expect(card(page, "413898")).toBeVisible();
  await expect(card(page, "418864")).toBeVisible();
  expect(agentMessages).toBe(0);
  await shot(page, "10-catalog.png");
  await page.getByRole("button", { name: "Вернуться к консультанту" }).click();
  await page.getByRole("button", { name: "Диалог", exact: true }).click();
  await expect(history(page)).toContainText(sku);
  await message(page).fill("Строка");
  await message(page).press("Shift+Enter");
  await message(page).press("End");
  await expect(message(page)).toHaveValue("Строка\n");
});

test("client to client session isolation, no diagnostic UI when disabled and three-way comparison", async ({
  page,
  browser,
}) => {
  await openWorkspace(page);
  await expect(page.getByRole("button", { name: "Диагностика" })).toHaveCount(
    0,
  );
  await message(page).fill(
    "Сравните карточки ID 413898, ID 418864 и ID 52446.",
  );
  await message(page).press("Enter");
  await expect(page.getByRole("table").locator("thead th")).toHaveCount(4);
  const firstSession = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("softline-advisor.session") ?? "null"),
  );
  const second = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const other = await second.newPage();
    await openWorkspace(other);
    const secondSession = await other.evaluate(() =>
      JSON.parse(sessionStorage.getItem("softline-advisor.session") ?? "null"),
    );
    expect(secondSession.id).not.toBe(firstSession.id);
    const refused = await second.request.get(
      "/api/agent/sessions/" + firstSession.id,
      { headers: { Authorization: "Bearer " + secondSession.token } },
    );
    expect(refused.status()).toBe(404);
  } finally {
    await second.close();
  }
});

test("chat explains the catalog facts and keeps them after reload", async ({
  page,
}) => {
  await openWorkspace(page);
  const replies = history(page).locator(".message.agent .bubble");
  let count = 0;
  const send = async (text: string) => {
    const next = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/messages"),
    );
    await message(page).fill(text);
    await message(page).press("Enter");
    const response = await next;
    expect(response.status()).toBe(200);
    const { reply } = await response.json();
    expect(reply.metrics.llmCalls).toBe(0);
    await expect(replies).toHaveCount(++count);
    return replies.last();
  };

  const found = await send(
    "Найдите L16-02SWS701. Какие предложения у этого артикула?",
  );
  await expect(found).toContainText("2 предложения по артикулу L16-02SWS701");
  await expect(found).toContainText("Lingvo");
  await expect(found).toContainText(/4\s230\s₽/u);

  const compared = await send(
    "Сравните карточки ID 413898, ID 418864 по цене и редакции.",
  );
  await expect(compared).toContainText(/Совпадают.*4\s230\s₽.*36 мес\./su);
  await expect(compared).toContainText(
    /Различаются.*ID 413898 — Полная версия, ID 418864 — Подписка/su,
  );
  await expect(compared).toContainText(
    "Тип организации · ID 413898 — Коммерческая, ID 418864 — Академическая",
  );
  await expect(compared).toContainText("Редакция — не подтверждено");

  const ambiguous = await send("А он поддерживает Linux?");
  await expect(ambiguous).toContainText("О каком предложении вы спрашиваете?");
  await expect(ambiguous).toContainText("второй вариант");
  await expect(ambiguous).not.toContainText(/совместимость.+указана/iu);

  const focused = await send("Второй вариант");
  await expect(focused).toContainText("ID 418864");
  const compatibility = await send("А он поддерживает Linux?");
  await expect(compatibility).toContainText(
    "совместимость предложения 418864 с Linux не подтверждена",
  );
  await expect(
    page.getByRole("button", { name: "Подтвердить выбор" }),
  ).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Черновик КП" })).toHaveCount(
    0,
  );
  const saved = await replies.allTextContents();
  await page.reload();
  await expect(replies).toHaveCount(saved.length);
  expect(await replies.allTextContents()).toEqual(saved);
});
