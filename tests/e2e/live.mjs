import { mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "@playwright/test";

if (
  process.env.AGENT_LLM_ENABLED !== "true" ||
  process.env.AGENT_LLM_SMOKE_ALLOWED !== "true" ||
  !process.env.AGENT_LLM_API_KEY?.trim()
) {
  console.log("BLOCKED LLM_NOT_CONFIGURED_OR_NOT_OPTED_IN");
  process.exit(2);
}

const base = "http://127.0.0.1:3505";
const server = spawn(process.execPath, ["dist/apps/api/main.js"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: "3505",
    AGENT_DB: "data/processed/stage04-live.sqlite",
    AGENT_TRACE_ENABLED: "true",
  },
  stdio: "ignore",
  windowsHide: true,
});
let browser;
try {
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (server.exitCode !== null) break;
    const result = await fetch(base + "/api/agent/status")
      .then((r) => r.json())
      .catch(() => null);
    if (
      result?.status === "READY" &&
      result.mode === "openai-compatible" &&
      result.diagnostics === true
    ) {
      ready = true;
      break;
    }
    await wait(100);
  }
  if (!ready) throw new Error("WORKSPACE_NOT_READY");
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  await page.goto(base);
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/messages") && r.request().method() === "POST",
    { timeout: 45000 },
  );
  await page.getByRole("button", { name: "Подобрать решение" }).click();
  const result = await response;
  const body = await result.json();
  if (result.ok())
    await page
      .getByRole("log")
      .getByText("Консультант", { exact: true })
      .first()
      .waitFor();
  else await page.getByRole("alert").waitFor();
  if (process.env.STAGE04_SCREENSHOTS) {
    mkdirSync(process.env.STAGE04_SCREENSHOTS, { recursive: true });
    await page.screenshot({
      path: resolve(process.env.STAGE04_SCREENSHOTS, "11-live-business.png"),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "Диагностика", exact: true }).click();
  await page
    .getByRole("heading", { name: "Диагностика", exact: true })
    .waitFor();
  console.log(
    JSON.stringify({
      http: result.status(),
      error: body.error ?? null,
      phase: body.reply?.phase ?? null,
      resolution: body.reply?.resolution?.status ?? null,
      products: body.reply?.products.map((product) => product.id) ?? [],
      devices: body.state?.fields.devices?.value ?? null,
      metrics: body.reply?.metrics ?? null,
      diagnosticsVisible: true,
    }),
  );
  if (!result.ok()) process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
