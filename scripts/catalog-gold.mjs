const build = process.argv.includes("--next")
  ? "../dist/live-next/"
  : "../dist/";
const { openCatalog } = await import(build + "packages/database/connection.js");
const { search } = await import(build + "packages/core/search.js");
const { searchInput } = await import(build + "packages/core/input.js");
const { expandQuery } = await import(build + "packages/core/query.js");

const db = openCatalog(
  process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
);
const cases = [
  {
    name: "duplicate-sku",
    group: "known",
    query: "L16-02SWS701",
    ids: ["413898", "418864"],
    all: true,
  },
  {
    name: "known-pro",
    group: "known",
    query: "Windows 11 Pro",
    ids: ["380385"],
  },
  {
    name: "known-os-family",
    group: "known",
    query: "Windows 11",
    ids: ["380385", "380389"],
  },
  {
    name: "known-cyrillic",
    group: "known",
    query: "виндовс 11 про",
    ids: ["380385"],
  },
  {
    name: "known-typo",
    group: "known",
    query: "Micorsoft Windows 11 Pro",
    ids: ["380385"],
  },
  {
    name: "known-archive",
    group: "known",
    query: "ЭТЛАС архив 50 пользователей",
    ids: ["340999", "341001"],
  },
  {
    name: "known-spire-sku",
    group: "known",
    query: "300447985",
    ids: ["52446"],
  },
  {
    name: "budget-os",
    group: "business",
    query: "Windows 11",
    ids: ["380389"],
    filters: { available: "true", currency: "RUR", maxPrice: "25000" },
  },
  {
    name: "mail-security",
    group: "business",
    query: "почтовых серверов",
    groups: ["3707"],
    filters: { available: "true" },
  },
  {
    name: "endpoint-security",
    group: "business",
    query: "антивирус файловых серверов",
    groups: ["4052"],
    filters: { available: "true" },
  },
  {
    name: "license-capacity",
    group: "business",
    query: "электронный архив ЭТЛАС",
    groups: ["68439"],
    filters: { available: "true", attr: "К-во пользователей до=50" },
  },
];
try {
  for (const c of cases) {
    for (const id of c.ids ?? []) {
      if (!db.prepare("SELECT 1 FROM offers WHERE id=?").get(id))
        throw new Error("Missing verified reference " + id);
    }
    for (const id of c.groups ?? []) {
      if (!db.prepare("SELECT 1 FROM offers WHERE group_id=? LIMIT 1").get(id))
        throw new Error("Missing verified group " + id);
    }
  }
  const out = cases.map((c) => {
    const input = searchInput.parse({ q: c.query, limit: "10", ...c.filters });
    const expanded = expandQuery(c.query);
    const attempt = expanded ? search(db, { ...input, q: expanded }) : null;
    const results = attempt?.items.length ? attempt : search(db, input);
    const match = (items) =>
      c.all
        ? c.ids.every((id) => items.some((p) => p.id === id))
        : items.some(
            (p) => c.ids?.includes(p.id) || c.groups?.includes(p.groupId),
          );
    return {
      case: c.name,
      group: c.group,
      top1: match(results.items.slice(0, 1)),
      top3: match(results.items.slice(0, 3)),
      top10: match(results.items),
      appliedQuery: results.appliedQuery,
      ids: results.items.map((p) => p.id),
    };
  });
  console.log(JSON.stringify(out, null, 2));
} finally {
  db.close();
}
