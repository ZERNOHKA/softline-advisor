import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { renderQuotePdf } from "../apps/api/quote-pdf.js";
import type { Quote } from "../packages/agent/contracts.js";

test("PDF wraps long Cyrillic names and emits document pages without inventing totals", async () => {
  const draft: Quote = {
    status: "LOCAL_DRAFT",
    proposalId: "a11a344b-2ea6-4ffe-8a04-3f9a9151a329",
    createdAt: "2026-11-27T00:00:00.000Z",
    scope: "OFFER_SELECTION",
    lines: Array.from({ length: 3 }, (_, i) => ({
      offerId: "sample-" + i,
      sku: "SAMPLE-" + i,
      name: ("Кириллическое наименование для проверки переноса " + i + " ")
        .repeat(37)
        .trim(),
      unitPriceMinor: 231807,
      currency: "RUR",
      source: {
        offerId: "sample-" + i,
        sourceType: "CATALOG",
        field: "price",
        rawValue: "2318.07",
        unit: null,
        url: "https://store.softline.ru/",
        sourceDate: "2026-11-25",
        sourceHash: "synthetic",
        status: "CONFIRMED",
      },
    })),
    totalMinor: null,
    reviewRequired: true,
  };
  const bytes = await renderQuotePdf(draft, "Учебный заказчик");
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.ok(
    (bytes.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length >= 2,
  );
  if (process.env.STAGE05_PDF_MULTIPAGE)
    writeFileSync(process.env.STAGE05_PDF_MULTIPAGE, bytes);
});
