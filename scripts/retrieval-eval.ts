import { readFileSync } from "node:fs";
import { z } from "zod";
import { searchInput } from "../packages/core/input.js";
import { expandQuery } from "../packages/core/query.js";
import { search } from "../packages/core/search.js";
import { openCatalog } from "../packages/database/connection.js";
const data = z
  .object({
    devRecords: z.number().int(),
    cases: z.array(
      z.strictObject({
        query: z.string().max(120),
        expectedIds: z.array(z.string()),
        expectedGroups: z.array(z.string()),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(
        process.argv[2] ?? "data/processed/retrieval-dev.json",
        "utf8",
      ),
    ),
  );
const catalog = openCatalog(
  process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
);
const metrics = {
  baseline: { idTop10: 0, groupTop10: 0, nonEmpty: 0 },
  updated: { idTop10: 0, groupTop10: 0, nonEmpty: 0 },
};
let applied = 0;
try {
  for (const c of data.cases) {
    const input = searchInput.parse({ q: c.query, limit: "10" });
    const baseline = search(catalog, input).items;
    const expanded = expandQuery(c.query);
    const alternate = expanded
      ? search(catalog, { ...input, q: expanded }).items
      : [];
    applied += Number(alternate.length > 0);
    for (const [key, items] of [
      ["baseline", baseline],
      ["updated", alternate.length ? alternate : baseline],
    ] as const) {
      metrics[key].idTop10 += Number(
        items.some((p) => c.expectedIds.includes(p.id)),
      );
      metrics[key].groupTop10 += Number(
        items.some(
          (p) =>
            c.expectedIds.includes(p.id) ||
            (p.groupId && c.expectedGroups.includes(p.groupId)),
        ),
      );
      metrics[key].nonEmpty += Number(items.length > 0);
    }
  }
  console.log(
    JSON.stringify(
      {
        developmentRecords: data.devRecords,
        measurableCases: data.cases.length,
        expanded: applied,
        ...metrics,
      },
      null,
      2,
    ),
  );
} finally {
  catalog.close();
}
