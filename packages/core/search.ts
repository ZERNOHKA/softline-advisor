import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { normalize, skuKey, type Search } from "./input.js";

type Bind = SQLInputValue[];
interface Offer {
  seq: number;
  id: string;
  name: string;
  sku: string | null;
  groupId: string | null;
  vendor: string | null;
  categoryId: string | null;
  categoryName: string | null;
  priceMinor: number | null;
  oldPriceMinor: number | null;
  currency: string | null;
  flag: number | null;
  sourceUrl: string | null;
  rankTier?: number;
}
const columns =
  "o.seq,o.id,o.name,o.sku,o.group_id AS groupId,v.name AS vendor,o.category_id AS categoryId,c.name AS categoryName,o.price_minor AS priceMinor,o.oldprice_minor AS oldPriceMinor,o.currency,o.available AS flag,o.url AS sourceUrl";
const joins =
  " LEFT JOIN vendors v ON v.id=o.vendor_id LEFT JOIN categories c ON c.id=o.category_id ";
function present(db: DatabaseSync, rows: Offer[]) {
  if (!rows.length) return [];
  const placeholders = rows.map(() => "?").join(",");
  const attributes = db
    .prepare(
      "SELECT a.offer_seq,k.name,k.value,a.unit,k.value_norm IS NOT NULL AS known FROM offer_attributes a JOIN attribute_values k ON k.id=a.value_id WHERE a.offer_seq IN (" +
        placeholders +
        ") ORDER BY a.offer_seq,a.ordinal",
    )
    .all(...rows.map((r) => r.seq));
  const grouped = new Map<
    number,
    {
      name: string;
      value: string | null;
      unit: string | null;
      known: boolean;
    }[]
  >();
  for (const a of attributes) {
    const id = Number(a.offer_seq);
    const list = grouped.get(id) ?? [];
    list.push({
      name: String(a.name),
      value: a.value as string | null,
      unit: a.unit as string | null,
      known: Boolean(a.known),
    });
    grouped.set(id, list);
  }
  return rows.map(({ seq, flag, ...o }) => ({
    ...o,
    sourceUrl: /^https?:\/\//i.test(o.sourceUrl ?? "") ? o.sourceUrl : null,
    available: flag === null ? null : Boolean(flag),
    priceStatus:
      o.priceMinor === null
        ? "unknown"
        : o.priceMinor === 0
          ? "source_zero"
          : "listed",
    attributes: grouped.get(seq) ?? [],
  }));
}
export function product(db: DatabaseSync, id: string) {
  const row = db
    .prepare("SELECT " + columns + " FROM offers o " + joins + " WHERE o.id=?")
    .get(id) as unknown as Offer | undefined;
  if (!row) return null;
  const raw = db
    .prepare("SELECT raw_fields FROM offers WHERE seq=?")
    .get(row.seq);
  const f = JSON.parse(String(raw?.raw_fields));
  return {
    ...present(db, [row])[0]!,
    description: f.description ?? null,
    deliveryRaw: f.delivery ?? null,
    pickupRaw: f.pickup ?? null,
    salesNotes: f.sales_notes ?? null,
  };
}
function filters(
  s: Search,
  bind: Bind,
  minUsers?: number,
  families?: string[],
) {
  const where: string[] = [];
  function add(sql: string, ...args: Bind) {
    where.push(sql);
    bind.push(...args);
  }
  if (s.vendor)
    add(
      "o.vendor_id IN (SELECT id FROM vendors WHERE name_norm=?)",
      normalize(s.vendor),
    );
  if (s.category)
    add(
      "(o.category_id IN (WITH RECURSIVE tree(id) AS (SELECT id FROM categories WHERE id=? UNION SELECT c.id FROM categories c JOIN tree t ON c.parent_id=t.id) SELECT id FROM tree) OR (o.group_id=? AND EXISTS (SELECT 1 FROM categories leaf WHERE leaf.id=o.group_id AND leaf.parent_id=o.category_id)))",
      s.category,
      s.category,
    );
  if (s.group) add("o.group_id=?", s.group);
  if (families?.length) {
    const list = families.map(() => "?").join(",");
    add(
      "(o.group_id IN (" + list + ") OR o.category_id IN (" + list + "))",
      ...families,
      ...families,
    );
  }
  if (s.currency) add("o.currency=?", s.currency);
  if (s.available === "unknown") add("o.available IS NULL");
  else if (s.available) add("o.available=?", Number(s.available === "true"));
  if (s.minPrice !== undefined || s.maxPrice !== undefined)
    add("o.price_minor>0");
  if (s.minPrice !== undefined) add("o.price_minor>=?", s.minPrice);
  if (s.maxPrice !== undefined) add("o.price_minor<=?", s.maxPrice);
  if (minUsers !== undefined)
    add(
      "o.seq IN (SELECT a.offer_seq FROM attribute_values k JOIN offer_attributes a ON a.value_id=k.id WHERE k.name_norm=? AND k.value_norm GLOB '[0-9]*' AND k.value_norm NOT GLOB '*[^0-9]*' AND CAST(k.value_norm AS INTEGER)>=? AND (a.unit IS NULL OR a.unit IN ('шт','шт.')))",
      "к во пользователей до",
      minUsers,
    );
  for (const [key, value] of s.attr ?? [])
    add(
      "o.seq IN (SELECT a.offer_seq FROM attribute_values k JOIN offer_attributes a ON a.value_id=k.id WHERE k.name_norm=? AND k.value_norm=?)",
      key,
      value,
    );
  return where.length ? " WHERE " + where.join(" AND ") : "";
}
function find(
  db: DatabaseSync,
  s: Search,
  query: string | undefined,
  minUsers?: number,
  families?: string[],
) {
  const bind: Bind = [];
  let cte = "",
    hits = "",
    order = "o.id",
    tier = "";
  const sortParams: Bind = [];
  if (query) {
    const normalized = normalize(query);
    const words = [...new Set(normalized.split(" "))].map(
      (w) => '"' + w + '"*',
    );
    const all = words.join(" AND "),
      any = words.join(" OR ");
    // MATCH uses only quoted tokens produced by normalize. All values are bound.
    cte =
      "WITH hits(seq,tier,score) AS MATERIALIZED (" +
      "SELECT seq,1,0 FROM offers WHERE sku_norm=? UNION ALL SELECT seq,2,0 FROM offers WHERE name_norm=? " +
      "UNION ALL SELECT rowid,3,rank FROM offer_fts WHERE offer_fts MATCH ? " +
      "UNION ALL SELECT rowid,4,rank FROM offer_fts WHERE offer_fts MATCH ? " +
      "UNION ALL SELECT rowid,5,rank FROM offer_fts WHERE offer_fts MATCH ?), " +
      "best AS (SELECT seq,min(tier) AS tier,min(score) AS score FROM hits GROUP BY seq) ";
    bind.push(
      skuKey(query),
      normalized,
      "{name features}:(" + all + ") AND name:(" + any + ")",
      "{vendor category}:(" + all + ")",
      all,
    );
    hits = " JOIN best b ON b.seq=o.seq ";
    order =
      "b.tier,CASE WHEN instr(' '||o.name_norm||' ',?)>0 THEN 0 ELSE 1 END,b.score,o.id";
    sortParams.push(" " + normalized + " ");
    tier = ",b.tier AS rankTier";
    const officeTopic = /^(?:microsoft )?(word|ворд|excel|эксель)$/u.exec(
      normalized,
    );
    const officePackage =
      /^офисн\p{L}* (?:пакет\p{L}*|программ\p{L}*)$|^пакет офисн\p{L}* программ$/u.test(
        normalized,
      );
    if (officePackage || officeTopic) {
      // The catalogue group identifies applications and suites, independently of mentions in courses.
      const family = officePackage
        ? "(g.name_norm LIKE 'microsoft office %' OR g.name_norm LIKE 'microsoft 365 %' OR g.name_norm LIKE '%р7 офис%' OR g.name_norm LIKE '%мойофис%' OR g.name_norm LIKE '%officesuite%' OR g.name_norm LIKE '%mobioffice%') AND g.name_norm NOT LIKE '% word %' AND g.name_norm NOT LIKE '% excel %' AND g.name_norm NOT LIKE '%access %' AND g.name_norm NOT LIKE '%publisher %' AND g.name_norm NOT LIKE '%powerpoint %'"
        : "(' '||g.name_norm||' ') LIKE ?";
      cte =
        "WITH hits(seq,tier) AS (" +
        "SELECT seq,1 FROM offers WHERE sku_norm=? UNION ALL SELECT o.seq,3 FROM offers o " +
        "JOIN categories c ON c.id=o.category_id JOIN categories p ON p.id=c.parent_id JOIN categories g ON g.id=o.group_id " +
        "WHERE p.name_norm='офисные программы' AND " +
        family +
        " AND g.name_norm NOT LIKE '%security%' AND g.name_norm NOT LIKE '%audit and control%' AND g.name_norm NOT LIKE '%repair%'), " +
        "best AS (SELECT seq,min(tier) AS tier FROM hits GROUP BY seq) ";
      bind.splice(1);
      if (officeTopic)
        bind.push(
          /^(?:word|ворд)$/u.test(officeTopic[1]!) ? "% word %" : "% excel %",
        );
      order =
        "b.tier,CASE WHEN o.available=1 THEN 0 ELSE 1 END,o.group_id,o.id";
      sortParams.length = 0;
    }
  }
  const sql =
    cte +
    "SELECT " +
    columns +
    tier +
    " FROM offers o " +
    hits +
    joins +
    filters(s, bind, minUsers, families) +
    " ORDER BY " +
    order +
    " LIMIT ? OFFSET ?";
  return db
    .prepare(sql)
    .all(
      ...bind,
      ...sortParams,
      s.limit + 1,
      (s.page - 1) * s.limit,
    ) as unknown as Offer[];
}

function oneEdit(a: string, b: string) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length)
    return (
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] &&
        a[i + 1] === b[i] &&
        a.slice(i + 2) === b.slice(i + 2))
    );
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  return a.slice(i) === b.slice(i + 1);
}
function corrected(db: DatabaseSync, query: string) {
  const words = normalize(query).split(" ");
  const aliases: Record<string, string> = {
    майкрософт: "microsoft",
    касперский: "kaspersky",
    адоб: "adobe",
    адоби: "adobe",
  };
  const expanded = words.map((w) =>
    Object.hasOwn(aliases, w) ? aliases[w]! : w,
  );
  if (expanded.join(" ") !== words.join(" ")) return expanded.join(" ");
  // Keep single-token identifier-like queries strict. Digits in product names are editions.
  if (words.length > 8 || (/\d/u.test(query) && !/\s/u.test(query.trim())))
    return null;
  const known = db.prepare("SELECT 1 FROM search_terms WHERE term=?");
  for (const [i, word] of words.entries()) {
    if (!/^\p{L}{4,40}$/u.test(word) || known.get(word)) continue;
    const prefix = word.slice(0, 2);
    const choices = db
      .prepare(
        "SELECT term FROM search_terms WHERE term>=? AND term<? AND length(term) BETWEEN ? AND ? ORDER BY frequency DESC,term LIMIT 500",
      )
      .all(prefix, prefix + "\uffff", word.length - 1, word.length + 1);
    const candidate = choices.find((r) => oneEdit(word, String(r.term)));
    if (candidate) {
      words[i] = String(candidate.term);
      return words.join(" ");
    }
  }
  return null;
}
export function search(
  db: DatabaseSync,
  s: Search,
  minUsers?: number,
  families?: string[],
) {
  let appliedQuery = s.q,
    rows = find(db, s, s.q, minUsers, families);
  if (
    s.q &&
    !rows.length &&
    (s.page === 1 ||
      !find(db, { ...s, page: 1, limit: 1 }, s.q, minUsers, families).length)
  ) {
    const candidate = corrected(db, s.q);
    if (candidate) {
      const retry = find(db, s, candidate, minUsers, families);
      if (
        retry.length ||
        (s.page > 1 &&
          find(db, { ...s, page: 1, limit: 1 }, candidate, minUsers, families)
            .length)
      ) {
        rows = retry;
        appliedQuery = candidate;
      }
    }
  }
  return {
    items: present(db, rows.slice(0, s.limit)),
    page: s.page,
    limit: s.limit,
    hasMore: rows.length > s.limit,
    query: s.q ?? null,
    appliedQuery: appliedQuery ?? null,
  };
}
