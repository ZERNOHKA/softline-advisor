import { after, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { openCatalog } from "../packages/database/connection.js";
import { createApp } from "../apps/api/app.js";
import { product, search } from "../packages/core/search.js";
import { searchInput } from "../packages/core/input.js";

const db = openCatalog(
  process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
);
const server = createApp(db).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  db.close();
});
async function get(path: string, status = 200) {
  const res = await fetch(base + "/api/" + path);
  assert.equal(res.status, status, path);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  return res.json();
}
const lookup = (q: string, rest: Record<string, string> = {}) =>
  search(db, searchInput.parse({ q, ...rest }));
test("title phrase beats feature mentions and typos near edition numbers are corrected", () => {
  assert.equal(lookup("Windows 11 Pro").items[0]?.id, "380385");
  const typo = lookup("Micorsoft Windows 11 Pro");
  assert.equal(typo.appliedQuery, "microsoft windows 11 pro");
  assert.equal(typo.items[0]?.id, "380385");
  assert.equal(lookup("300447986").appliedQuery, "300447986");
});
test("structured minimum users can retrieve matching variants ahead of unrelated modules", () => {
  const input = searchInput.parse({ q: "электронный архив ЭТЛАС", limit: "3" });
  assert.ok(
    search(db, input, 50).items.some((p) =>
      ["340999", "341001"].includes(p.id),
    ),
  );
  const higher = search(db, input, 100);
  assert.ok(higher.items.length);
  assert.ok(
    higher.items.every((p) =>
      p.attributes.some(
        (a) => a.name === "К-во пользователей до" && Number(a.value) >= 100,
      ),
    ),
  );
});
test("public health and snapshot statistics", async () => {
  assert.equal((await get("health")).status, "ok");
  const s = await get("catalog/stats");
  assert.equal(
    s.sha256,
    "27eaec9e77942c61d58b3c04dcaa8991c707dc0fcb64a6442a7408d9908cb148",
  );
  assert.equal(s.offers, 136040);
  assert.equal(s.sourceZeroPrices, 80269);
});
test("exact SKU and full normalized name have the first two priorities", async () => {
  const r = await get("products/search?q=300447985");
  assert.equal(r.items[0].id, "52446");
  assert.equal(r.items[0].rankTier, 1);
  const p = await get("products/52446");
  const item = lookup("  " + p.name.toUpperCase().replace(" ", "   ") + "  ")
    .items[0];
  assert.ok(item);
  assert.equal(item.id, p.id);
  assert.equal(item.rankTier, 2);
  assert.match(p.sourceUrl, /^https?:\/\//);
});
test("shared SKU retains multiple offer IDs", () => {
  const r = lookup("L16-02SWS701");
  const exact = r.items.filter((o) => o.rankTier === 1);
  assert.equal(exact.length, 2);
  assert.equal(new Set(exact.map((o) => o.id)).size, 2);
});
test("different editions are visible inside their source group", () => {
  const a = product(db, "52446")!,
    b = product(db, "52447")!;
  assert.equal(a.groupId, b.groupId);
  assert.notEqual(a.sku, b.sku);
  assert.match(a.name!, /Standard/);
  assert.match(b.name!, /Professional/);
  const r = lookup("Spire.Doc Professional", { group: a.groupId! });
  assert.ok(r.items.some((o) => o.id === b.id));
});
test("Russian, English, typo correction and transliterated brand", () => {
  assert.ok(lookup("Касперского").items.length);
  assert.ok(lookup("Kaspersky").items.length);
  const typo = lookup("Kaspersyk");
  assert.equal(typo.appliedQuery, "kaspersky");
  assert.ok(typo.items.length);
  assert.ok(lookup("майкрософт").items.length);
  assert.equal(lookup("qzxunlistedproduct").items.length, 0);
});
test("real zero, false availability, unknown attributes and repeated languages", async () => {
  const p = await get("products/504");
  assert.equal(p.priceMinor, 0);
  assert.equal(p.priceStatus, "source_zero");
  assert.equal(p.available, false);
  assert.equal(p.sku, null);
  assert.equal(
    p.attributes.filter((a: { name: string }) => a.name === "Язык интерфейса")
      .length,
    2,
  );
  assert.ok(p.attributes.some((a: { known: boolean }) => !a.known));
});
test("missing source facts survive API projection", () => {
  const tiny = new DatabaseSync(":memory:");
  try {
    tiny.exec(readFileSync("migrations/001_catalog.sql", "utf8"));
    tiny.exec(readFileSync("migrations/002_attribute_units.sql", "utf8"));
    tiny
      .prepare(
        "INSERT INTO offers(seq,id,name,name_norm,raw_fields,raw_xml_attributes) VALUES(1,?,?,?,?,?)",
      )
      .run("test", "Fixture", "fixture", "{}", "{}");
    const p = product(tiny, "test")!;
    assert.equal(p.available, null);
    assert.equal(p.priceStatus, "unknown");
    assert.equal(p.priceMinor, null);
    assert.equal(
      search(tiny, searchInput.parse({ available: "unknown" })).items.length,
      1,
    );
    assert.equal(
      search(tiny, searchInput.parse({ currency: "RUR", maxPrice: "1" })).items
        .length,
      0,
    );
  } finally {
    tiny.close();
  }
});
test("renewal, available stock, currency and budget intersect", () => {
  const r = lookup("Kaspersky", {
    attr: "Тип лицензии=Продление",
    currency: "RUR",
    maxPrice: "100000",
    available: "true",
    limit: "4",
  });
  assert.ok(r.items.length);
  for (const o of r.items) {
    assert.equal(o.available, true);
    assert.ok(o.priceMinor! > 0 && o.priceMinor! <= 10000000);
    assert.ok(
      o.attributes.some(
        (a) => a.name === "Тип лицензии" && a.value === "Продление" && a.known,
      ),
    );
  }
});
test("contradictory exact facets produce empty set for known offer", () => {
  const s = searchInput.parse({
    q: "300447985",
    attr: ["Тип лицензии=Продление", "Тип лицензии=Подписка"],
  });
  assert.deepEqual(search(db, s).items, []);
});
test("category leaf, parent and vendor filters", () => {
  for (const category of ["52344", "127"]) {
    const r = lookup("300447985", { category, vendor: "E-ICEBLUE" });
    assert.equal(r.items[0]?.id, "52446");
  }
});
test("page boundaries and sorting remain stable", async () => {
  const q = "products/search?q=Spire.Doc&limit=2&page=";
  const a = await get(q + "1"),
    b = await get(q + "2");
  assert.equal(a.hasMore, true);
  assert.equal(new Set([...a.items, ...b.items].map((o) => o.id)).size, 4);
  assert.deepEqual((await get(q + "1")).items, a.items);
});
test("dictionary endpoints expose hierarchy and pagination", async () => {
  const roots = await get("categories?parent=root&limit=5");
  assert.equal(roots.items.length, 5);
  assert.ok(
    roots.items.every((c: { parentId: string | null }) => c.parentId === null),
  );
  assert.ok((await get("vendors?q=iceblue")).items.length);
});
test("invalid limits, contradictory budgets and unknown inputs return 400", async () => {
  for (const s of [
    "limit=100",
    "limit=1.5",
    "page=0",
    "q=",
    "q=a&q=b",
    "available=maybe",
    "maxPrice=5",
    "minPrice=5.01&maxPrice=5&currency=RUR",
    "attr=invalid",
    "maxPrice=0.001&currency=RUR",
    "sql=unused",
  ]) {
    assert.equal(
      (await get("products/search?" + s, 400)).error,
      "invalid_request",
    );
  }
  await get("vendors?limit=51", 400);
  await get("categories?parent=a&parent=b", 400);
});
test("SQL punctuation stays data in IDs, filters and full text", async () => {
  const literal = "O'Reilly (SELECT catalog_probe)";
  assert.equal(
    (await get("products/" + encodeURIComponent(literal), 404)).error,
    "offer_not_found",
  );
  for (const key of ["q", "vendor", "category", "group"])
    assert.deepEqual(
      (await get("products/search?" + key + "=" + encodeURIComponent(literal)))
        .items,
      [],
    );
  assert.equal((await get("catalog/stats")).offers, 136040);
});
test("unknown route and missing offer", async () => {
  await get("products/missing-catalog-id", 404);
  await get("arbitrary-file", 404);
});
test("user count is an exact confirmed facet on two separate editions", () => {
  const result = lookup("ЭТЛАС", {
    attr: "К-во пользователей до=50",
    available: "true",
  });
  for (const id of ["340999", "341001"]) {
    assert.ok(
      result.items.some(
        (o) =>
          o.id === id &&
          o.attributes.some(
            (a) =>
              a.known && a.name === "К-во пользователей до" && a.value === "50",
          ),
      ),
    );
  }
});
test("source unit survives import and projection", async () => {
  const item = await get("products/48093");
  assert.ok(
    item.attributes.some(
      (a: { name: string; value: string; unit: string }) =>
        a.name === "Разрядность" && a.value === "32" && a.unit === "bit",
    ),
  );
});
test("five tiers take precedence over document frequency", () => {
  const tiny = new DatabaseSync(":memory:");
  try {
    tiny.exec(readFileSync("migrations/001_catalog.sql", "utf8"));
    tiny.exec(readFileSync("migrations/002_attribute_units.sql", "utf8"));
    const offer = tiny.prepare(
      "INSERT INTO offers(seq,id,name,name_norm,sku_norm,raw_fields,raw_xml_attributes) VALUES(?,?,?,?,?,'{}','{}')",
    );
    const fts = tiny.prepare(
      "INSERT INTO offer_fts(rowid,name,sku,vendor,category,features,description) VALUES(?,?,?,?,?,?,?)",
    );
    const docs = [
      ["item", "alpha pro", "", "", "", ""],
      ["alpha pro", "", "", "", "", ""],
      ["alpha", "", "", "", "pro", ""],
      ["item", "", "alpha", "pro", "", ""],
      ["item", "", "", "", "", "alpha pro"],
    ];
    for (const [i, row] of docs.entries()) {
      offer.run(i + 1, String(i + 1), row[0]!, row[0]!, row[1] || null);
      fts.run(i + 1, ...row);
    }
    assert.deepEqual(
      search(tiny, searchInput.parse({ q: "alpha pro" })).items.map(
        (o) => o.rankTier,
      ),
      [1, 2, 3, 4, 5],
    );
  } finally {
    tiny.close();
  }
});
