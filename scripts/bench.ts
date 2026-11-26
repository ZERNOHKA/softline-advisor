import { performance } from "node:perf_hooks";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { openCatalog } from "../packages/database/connection.js";
import { createApp } from "../apps/api/app.js";

const db = openCatalog(
  process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
);
const server = createApp(db).listen(0, "127.0.0.1");
await once(server, "listening");
const base =
  "http://127.0.0.1:" +
  (server.address() as AddressInfo).port +
  "/api/products/search?";
const queries = {
  sku: { q: "300447985" },
  fullName: {
    q: "e-iceblue Spire.Doc (подписка), Версия Standard Edition Developer",
  },
  partial: { q: "Spire.Doc Professional" },
  russian: { q: "Касперского" },
  typo: { q: "Kaspersyk" },
  broad: { q: "Zoho" },
  budget: {
    q: "Kaspersky",
    attr: "Тип лицензии=Продление",
    currency: "RUR",
    maxPrice: "100000",
    available: "true",
  },
  missing: { q: "qzxunlistedproduct" },
};
const result: Record<string, unknown> = {};
try {
  for (const [name, params] of Object.entries(queries)) {
    const timings: number[] = [];
    const url = base + new URLSearchParams({ ...params, limit: "10" });
    let size = 0;
    for (let i = 0; i < 21; i++) {
      const start = performance.now();
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      size = json.items.length;
      if ((name === "missing") !== !size)
        throw new Error("Unexpected search result for " + name);
      if (i > 0) timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    const at = (q: number) =>
      Number(timings[Math.ceil(q * timings.length) - 1]!.toFixed(2));
    result[name] = {
      requests: timings.length,
      items: size,
      p50_ms: at(0.5),
      p95_ms: at(0.95),
      max_ms: at(1),
    };
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  await new Promise<void>((done) => server.close(() => done()));
  db.close();
}
