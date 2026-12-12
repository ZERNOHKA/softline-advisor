import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

function offer(page: Page, id: string) {
  return page.getByRole("article", { name: "Предложение " + id, exact: true });
}

test("поиск, сравнение и PDF после повтора подтверждения", async ({
  page,
  request,
}) => {
  const status = await request.get("/api/agent/status");
  expect(await status.json()).toMatchObject({ demo: true, mode: "disabled" });
  const catalog = await request.get("/api/catalog/stats");
  expect((await catalog.json()).offers).toBe(6);

  await page.goto("/");
  await expect(page.getByText(/Синтетический каталог/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Подобрать решение" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Найти продукт" }).click();
  await expect(page.getByRole("log")).toContainText("DEMO-DOCS-01");

  for (const id of ["910001", "910002"]) {
    await offer(page, id)
      .getByRole("button", { name: "Сравнить", exact: true })
      .click();
  }
  await page.getByRole("button", { name: "Сравнить выбранные" }).click();
  const table = page.getByRole("table");
  await expect(table).toContainText(/910001.*910002/s);
  await expect(table).toContainText(/4\s200\s₽.*5\s750\s₽/s);

  await offer(page, "910001")
    .getByRole("button", { name: "Выбрать", exact: true })
    .click();
  const confirm = page.getByRole("button", { name: "Подтвердить выбор" });
  const download = page.getByRole("button", { name: "Скачать PDF" });
  await expect(confirm).toBeVisible();
  await expect(download).toHaveCount(0);

  const { id, token } = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("softline-advisor.session")!),
  );
  const session = "/api/agent/sessions/" + id;
  const headers = { Authorization: "Bearer " + token };
  const pending = await request.get(session, { headers });
  const proposal = (await pending.json()).state.proposal.id;
  const pdfUrl = session + "/quote/" + proposal + "/pdf";
  async function expectPdfUnavailable() {
    const response = await request.post(pdfUrl, { headers, data: {} });
    expect(response.status()).toBe(409);
    expect((await response.json()).error).toBe("QUOTE_NOT_CURRENT");
  }
  await expectPdfUnavailable();

  // The server commits the first request. Only its response is lost.
  const keys: string[] = [];
  await page.route("**" + session + "/messages", async (route) => {
    const req = route.request();
    if (req.postDataJSON().action?.type !== "confirm") return route.continue();
    keys.push(req.headers()["idempotency-key"] ?? "");
    if (keys.length > 1) return route.continue();
    const accepted = await route.fetch();
    expect(accepted.ok()).toBe(true);
    await route.abort();
  });
  await confirm.click();
  await expect(page.getByRole("alert")).toContainText(
    "Связь с сервером прервалась",
  );
  await page.getByRole("button", { name: "Повторить запрос" }).click();
  await expect(download).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(keys[1]).toBe(keys[0]);

  await page.reload();
  await expect(
    page.getByRole("log").getByText("Подтверждение 910001", { exact: true }),
  ).toHaveCount(1);
  await expect(page.getByLabel("Черновик КП")).toContainText(
    "Глосса Документы Стандарт",
  );
  const saved = page.waitForEvent("download");
  await download.click();
  const pdf = await saved;
  expect(pdf.suggestedFilename()).toBe("quote-" + proposal + ".pdf");
  const bytes = await readFile(await pdf.path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  expect(bytes.toString("latin1").trimEnd()).toMatch(/%%EOF$/);

  await page.getByRole("button", { name: "Отменить согласование" }).click();
  await expect(download).toHaveCount(0);
  await expectPdfUnavailable();
});

test("сравнение из стартового экрана на телефоне", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByText(/Синтетический каталог/)).toBeVisible();
  await page.getByRole("button", { name: "Сравнить продукты" }).click();
  await page.getByRole("button", { name: "Подбор · 2" }).click();
  await expect(page.getByRole("table")).toContainText(/910001.*910002/s);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
