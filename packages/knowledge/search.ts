import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { normalize } from "../core/input.js";

const scope = z.enum([
  "store",
  "subscriptions",
  "checkout",
  "support",
  "product",
  "reference",
]);
export const topic = z.enum([
  "payment",
  "delivery",
  "order",
  "billing",
  "activation",
  "renewal",
  "support",
  "licensing",
]);
export type Topic = z.infer<typeof topic>;
const topicTerms: Record<Topic, string> = {
  payment: "оплата",
  delivery: "доставка",
  order: "оформление заказа",
  billing: "закрывающие документы",
  activation: "активация",
  renewal: "продление",
  support: "техподдержка",
  licensing: "переоформление лицензии",
};
const allowedSource = z.url().refine((url) => {
  const p = new URL(url);
  return (
    p.protocol === "https:" &&
    ["docs.softline.com", "store.softline.ru"].includes(p.hostname) &&
    !p.username &&
    !p.password &&
    !p.port &&
    !p.search &&
    (!p.hash || p.hash === "#fetched")
  );
});
export const hit = z.strictObject({
  documentId: z.string(),
  chunkId: z.string(),
  versionId: z.string(),
  title: z.string(),
  heading: z.string(),
  text: z.string(),
  url: allowedSource,
  observedAt: z.string(),
  publishedAt: z.string().nullable(),
  bodyHash: z.string(),
  rank: z.number().finite(),
  scope,
  topic: topic.nullable(),
  origin: z.enum(["REVIEWED_NOTE", "FETCHED"]),
  claimKey: z.string().nullable(),
  claimValue: z.string().nullable(),
});
export type KnowledgeHit = z.infer<typeof hit>;
export const knowledgeOutput = z.strictObject({
  status: z.enum(["NO_VERIFIED_CORPUS", "NO_MATCH", "FOUND", "UNAVAILABLE"]),
  documents: z.array(hit).max(6),
});
export type KnowledgeResult = z.infer<typeof knowledgeOutput>;

const stop = new Set(
  "как где для что можно ли меня мне нужен через есть подскажите сколько когда какой какая какие этот это пожалуйста хочу нам можно еще получить the is how where what can do to for of a and in".split(
    " ",
  ),
);
export function queryTokens(query: string) {
  return [
    ...new Set(
      normalize(query)
        .split(" ")
        .filter((w) => w.length >= 3 && !stop.has(w)),
    ),
  ].slice(0, 16);
}
export function searchKnowledge(
  path: string | undefined,
  query: string,
): KnowledgeResult {
  if (!path || !existsSync(path))
    return { status: "NO_VERIFIED_CORPUS", documents: [] };
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    db.exec(
      "PRAGMA query_only=ON; PRAGMA busy_timeout=500; PRAGMA trusted_schema=OFF",
    );
    if (
      db.prepare("PRAGMA application_id").get()?.application_id !==
        1397506374 ||
      db.prepare("PRAGMA user_version").get()?.user_version !== 2
    )
      return { status: "UNAVAILABLE", documents: [] };
    if (!db.prepare("SELECT 1 FROM knowledge_active LIMIT 1").get())
      return { status: "NO_VERIFIED_CORPUS", documents: [] };
    const request = knowledgeRequest(query);
    const tokens = [
      ...new Set([
        ...request.topics.flatMap((t) => queryTokens(topicTerms[t])),
        ...queryTokens(query),
      ]),
    ];
    if (!tokens.length) return { status: "NO_MATCH", documents: [] };
    const match = tokens
      .map((x) => '"' + x + '"' + (x.length >= 4 ? "*" : ""))
      .join(" OR ");
    const scoped = request.topics.length > 0;
    const topicRank = scoped
      ? "CASE WHEN s.scope=? AND c.topic IN (" +
        request.topics.map(() => "?").join(",") +
        ") THEN 0 ELSE 1 END,"
      : "";
    const rows = db
      .prepare(
        "SELECT s.id AS documentId,c.id AS chunkId,v.id AS versionId,v.title,c.heading,c.body AS text,s.url,coalesce(v.observed_at,v.received_at) AS observedAt,v.published_at AS publishedAt,v.body_hash AS bodyHash,s.scope,c.topic,v.origin,c.claim_key AS claimKey,c.claim_value AS claimValue,bm25(knowledge_fts,5,1,5,3,2,2) AS rank FROM knowledge_fts JOIN knowledge_chunks c ON c.rowid=knowledge_fts.rowid JOIN knowledge_active a ON a.version_id=c.version_id JOIN knowledge_versions v ON v.id=c.version_id JOIN knowledge_sources s ON s.id=v.source_id WHERE knowledge_fts MATCH ? AND s.status='AVAILABLE'" +
          " ORDER BY " +
          topicRank +
          "rank,c.id LIMIT 24",
      )
      .all(match, ...(scoped ? [request.scope, ...request.topics] : []));
    const seen = new Set<string>(),
      documents: KnowledgeHit[] = [];
    for (const row of rows) {
      const item = hit.safeParse(row);
      if (!item.success) continue;
      const key = normalize(item.data.text);
      if (seen.has(key)) continue;
      seen.add(key);
      documents.push(item.data);
      if (documents.length === 6) break;
    }
    return { status: documents.length ? "FOUND" : "NO_MATCH", documents };
  } catch {
    return { status: "UNAVAILABLE", documents: [] };
  } finally {
    db?.close();
  }
}

const topics: Record<Topic, RegExp> = {
  payment: /оплат|оплач|платеж|сбп|банковск.{0,12}карт|payment|\bpay\b/u,
  delivery:
    /достав|самовывоз|курьер|(?:отправ|получ|придет|поступит).{0,32}(?:ключ|лицензи)|(?:ключ|лицензи).{0,32}(?:отправ|получ|придет|поступит)|shipping|delivery|pickup/u,
  order: /оформ.{0,12}заказ|корзин|checkout|place.{0,8}order/u,
  billing: /закрывающ|бухгалтерск.{0,12}документ|\bупд\b|accounting|invoice/u,
  activation: /активир|активац|activate|activation/u,
  renewal: /продл|пролонгац|renew/u,
  support: /техподдерж|техническ.{0,14}поддерж|helpdesk|technical support/u,
  licensing: /переоформ|академическ.{0,12}лиценз|license requirements/u,
};
export function knowledgeRequest(raw: string) {
  const text = normalize(raw);
  const selectedScope = /\bcheckout\b|чекаут/u.test(text)
    ? "checkout"
    : /softline подписк|софтлайн подписк/u.test(text)
      ? "subscriptions"
      : "store";
  const requested = (Object.keys(topics) as Topic[]).filter((k) =>
    topics[k].test(text),
  );
  const electronic = /электронн|цифров|electronic|digital/u.test(text);
  const physical =
    /коробочн|коробк|физическ.{0,15}достав|курьер|самовывоз|physical|pickup/u.test(
      text,
    );
  const delivery =
    electronic === physical ? null : electronic ? "electronic" : "physical";
  const modes = [
    ...(electronic ? ["electronic" as const] : []),
    ...(physical ? ["physical" as const] : []),
  ];
  const deliveryTime =
    /срок.{0,12}(?:достав|поставк)|(?:когда|как скоро|сколько ждать).{0,42}(?:придет|поступит|достав|отправ|получ)/u.test(
      text,
    );
  return {
    scope: selectedScope,
    topics: requested,
    delivery,
    modes,
    deliveryTime,
  } as const;
}

export function missingKnowledge(
  request: ReturnType<typeof knowledgeRequest>,
  facts: KnowledgeHit[],
) {
  const gaps = request.topics.flatMap((topic) => {
    if (topic === "delivery" && request.modes.length)
      return request.modes
        .filter(
          (mode) =>
            !facts.some(
              (hit) =>
                hit.topic === topic && hit.claimKey === "delivery-" + mode,
            ),
        )
        .map((mode) => ({
          topic,
          key: "knowledge:delivery:" + mode,
          label:
            mode === "electronic"
              ? "электронная доставка"
              : "физическая доставка",
        }));
    return facts.some((hit) => hit.topic === topic)
      ? []
      : [{ topic, key: "knowledge:" + topic, label: topicTerms[topic] }];
  });
  if (
    request.topics.includes("delivery") &&
    request.deliveryTime &&
    !facts.some(
      (hit) => hit.topic === "delivery" && hit.claimKey === "delivery-time",
    )
  )
    gaps.push({
      topic: "delivery",
      key: "knowledge:delivery:time",
      label: "срок доставки",
    });
  return gaps;
}

export function knowledgeReplanQuery(
  request: ReturnType<typeof knowledgeRequest>,
  gaps: ReturnType<typeof missingKnowledge>,
) {
  const scope =
    request.scope === "subscriptions"
      ? "Softline Подписки"
      : request.scope === "checkout"
        ? "checkout"
        : "Softline Store";
  return [scope, ...new Set(gaps.map(({ label }) => label))]
    .join(" ")
    .slice(0, 120);
}

export function approvedFacts(
  result: KnowledgeResult,
  raw: string,
  now = Date.now(),
) {
  const request = knowledgeRequest(raw);
  const facts = result.documents.filter((h) => {
    const age = now - Date.parse(h.observedAt);
    return (
      h.origin === "REVIEWED_NOTE" &&
      h.scope === request.scope &&
      h.topic !== null &&
      request.topics.includes(h.topic) &&
      (h.topic !== "delivery" ||
        !request.delivery ||
        h.claimKey === "delivery-time" ||
        h.claimKey === "delivery-" + request.delivery) &&
      age >= -86400000 &&
      age <= 180 * 86400000
    );
  });
  const claims = new Map<string, Set<string>>();
  for (const fact of facts) {
    if (!fact.claimKey || !fact.claimValue) continue;
    const key = fact.topic + " " + normalize(fact.claimKey);
    const variants = claims.get(key) ?? new Set();
    variants.add(normalize(fact.claimValue));
    claims.set(key, variants);
  }
  const conflicts = [...claims].filter(([, v]) => v.size > 1).map(([k]) => k);
  const approved = facts.filter(
    (f) =>
      !f.claimKey || !conflicts.includes(f.topic + " " + normalize(f.claimKey)),
  );
  const seen = new Set<string>();
  const first = approved.filter((f) => {
    const key = f.topic === "delivery" ? f.topic + ":" + f.claimKey : f.topic!;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    confirmed: [...first, ...approved.filter((f) => !first.includes(f))].slice(
      0,
      4,
    ),
    conflicts,
  };
}

export function verifyKnowledgeHit(path: string | undefined, h: KnowledgeHit) {
  if (!path || !existsSync(path)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    if (
      db.prepare("PRAGMA application_id").get()?.application_id !== 1397506374
    )
      return false;
    return Boolean(
      db
        .prepare(
          "SELECT 1 FROM knowledge_chunks c JOIN knowledge_active a ON a.version_id=c.version_id JOIN knowledge_versions v ON v.id=c.version_id JOIN knowledge_sources s ON s.id=v.source_id WHERE c.id=? AND v.id=? AND s.id=? AND s.url=? AND v.body_hash=? AND c.body=? AND coalesce(v.observed_at,v.received_at)=? AND v.origin='REVIEWED_NOTE' AND s.status='AVAILABLE'",
        )
        .get(
          h.chunkId,
          h.versionId,
          h.documentId,
          h.url,
          h.bodyHash,
          h.text,
          h.observedAt,
        ),
    );
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
