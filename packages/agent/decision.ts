import { requestsHandoff, requiresFreeProduct } from "./local-intent.js";
import type { DatabaseSync } from "node:sqlite";
import { snapshot } from "../database/connection.js";
import type {
  Card,
  State,
  Trace,
  Interpretation,
  Response,
  HandoffReason,
  action,
} from "./contracts.js";
import type { z } from "zod";
import { catalogCurrency, evaluate } from "./policy.js";
import {
  changesTopic,
  effective,
  merge,
  retainNeeds,
} from "./requirements-state.js";
import { questions } from "./questions.js";
import { decideAgreement } from "./agreement.js";
import {
  answerCompatibility,
  answerOfferReference,
} from "./offer-questions.js";
import type { OfferReference } from "./local-intent.js";
import { compose } from "./response.js";
import { activeSource, ToolRunner } from "./tools.js";
import {
  approvedFacts,
  knowledgeReplanQuery,
  knowledgeRequest,
  missingKnowledge,
  type KnowledgeResult,
} from "../knowledge/search.js";
import { normalize } from "../core/input.js";
import {
  classifySubject,
  inferAreas,
  retrievalScope,
  subjectLabel,
  type Area,
  type Subject,
} from "./retrieval-scope.js";

const retrievalIntents = [
  "PRODUCT_LOOKUP",
  "PRODUCT_RECOMMENDATION",
  "PRODUCT_COMPARISON",
  "PRODUCT_QUESTION",
  "PRICE_REQUEST",
  "AVAILABILITY_REQUEST",
  "LICENSE_RENEWAL",
  "LICENSE_UPGRADE",
  "QUOTE_REQUEST",
];
export type Decision = {
  state: State;
  events: Trace[];
  action: z.infer<typeof action> | null;
  extraction: Interpretation | null;
  text: string | null;
  compatibility?: string | undefined;
  reference?: OfferReference | undefined;
  deadlineAt?: number;
};
export function decide(
  db: DatabaseSync,
  {
    state,
    events,
    action,
    extraction,
    text,
    compatibility,
    reference,
    deadlineAt,
  }: Decision,
  onTool?: (active: boolean) => void,
  knowledgePath?: string,
): Response {
  const phase = (next: State["phase"]) => {
    state.phase = next;
    events.push({ event: "phase", phase: next });
  };
  return snapshot(db, () => {
    const source = activeSource(db);
    if (state.sourceHash && state.sourceHash !== source.hash) {
      state.found = [];
      state.pending = [];
      state.asked = [];
      state.proposal = null;
      state.quote = null;
      state.handoff = null;
      state.last = null;
    }
    state.sourceHash = source.hash;
    const eligible: Card[] = [];
    const allowedIds = new Set([
      ...state.found,
      ...(state.proposal?.ids ?? []),
    ]);
    const context = {
      db: db,
      source,
      state,
      eligible,
      allowedIds,
      authorizeQuote: false,
      trace: events,
      knowledgePath,
    };
    const tools = new ToolRunner(context, onTool, deadlineAt);
    if (action) return decideAgreement(action, context, tools, phase);
    if (compatibility)
      return answerCompatibility(compatibility, context, tools, phase);
    if (reference)
      return answerOfferReference(reference, context, tools, phase);
    let extracted = extraction!;
    const rawText = text ?? "";
    const normalizedText = normalize(rawText);
    const compatibilityAsked =
      /совместим|поддержива|работа(?:ет|ют|ть)|запуст|установ|пойдет|требован.{0,15}систем/u.test(
        normalizedText,
      );
    const rawAreas = inferAreas(
      extracted.set.purpose ?? effective(state.fields, "purpose") ?? "",
      "",
      text ?? "",
    );
    const rawProduct = normalize(extracted.set.product ?? "");
    if (
      rawAreas.length &&
      !rawAreas.includes("os") &&
      /^(?:windows|win) (?:10|11)$|^(?:linux|macos)$/u.test(rawProduct)
    ) {
      const { product: platform, ...set } = extracted.set;
      extracted = {
        ...extracted,
        set: { ...set, os: set.os ?? platform! },
        clear: [
          ...new Set([...extracted.clear, "product" as const, "sku" as const]),
        ],
      };
    }
    if (
      compatibilityAsked &&
      (extracted.set.product || effective(state.fields, "product")) &&
      !extracted.set.os &&
      ![extracted.clear, extracted.unknown, extracted.conflicts].some((keys) =>
        keys.includes("os"),
      )
    ) {
      const platforms = new Set(
        rawText.match(/\b(?:Linux|macOS|Windows(?:\s+1[01])?)\b/giu) ?? [],
      );
      const [os] = platforms;
      if (platforms.size === 1 && os)
        extracted = { ...extracted, set: { ...extracted.set, os } };
    }
    const needsFree =
      text !== null &&
      requiresFreeProduct(text) &&
      [extracted.primary, ...extracted.secondary, state.primary].some(
        (intent) =>
          intent === "PRODUCT_RECOMMENDATION" ||
          intent === "PRODUCT_LOOKUP" ||
          intent === "PRICE_REQUEST",
      );
    if (needsFree) {
      extracted = {
        ...extracted,
        set: {
          ...extracted.set,
          budgetMinor: 0,
          currency: "RUB",
          budgetScope: "total",
        },
        assumed: extracted.assumed.filter(
          (key) => !["budgetMinor", "currency", "budgetScope"].includes(key),
        ),
      };
    }
    const requestedVendor = extracted.set.vendor;
    const vendorNames = requestedVendor
      ? db
          .prepare(
            "SELECT name FROM vendors WHERE name_norm=? OR instr(' '||name_norm||' ',' '||?||' ')>0 ORDER BY name_norm<>?,id LIMIT 2",
          )
          .all(
            normalize(requestedVendor),
            normalize(requestedVendor),
            normalize(requestedVendor),
          )
      : [];
    const listing = vendorNames[0]?.name;
    const normalizedPlan =
      vendorNames.length === 1 &&
      typeof listing === "string" &&
      listing.length <= 120
        ? { ...extracted, set: { ...extracted.set, vendor: listing } }
        : extracted;
    const before = state.fields;
    const topicChanged = changesTopic(before, normalizedPlan, text ?? "");
    if (topicChanged) {
      state.fields = {};
      state.pending = [];
      state.asked = [];
    }
    const plan = retainNeeds(state.fields, normalizedPlan, text ?? "");
    state.fields = merge(state, plan);
    const changed = Object.keys({ ...before, ...state.fields }).filter(
      (key) => {
        const k = key as keyof typeof before;
        return (
          JSON.stringify([before[k]?.value, before[k]?.origin]) !==
          JSON.stringify([state.fields[k]?.value, state.fields[k]?.origin])
        );
      },
    );
    if (changed.length || topicChanged) {
      state.proposal = null;
      state.quote = null;
      state.handoff = null;
      state.found = [];
      state.asked = state.asked.filter(
        (k) =>
          !changed.includes(k) &&
          !changed.includes(k.replace(/^conflict:/, "")),
      );
      allowedIds.clear();
    }
    if (plan.primary !== "CLARIFICATION" || state.primary === "UNKNOWN")
      state.primary = plan.primary;
    const license = effective(state.fields, "licensing");
    const previousLicenseIntent = (intent: State["primary"]) =>
      intent === "LICENSE_RENEWAL" || intent === "LICENSE_UPGRADE";
    if (license === "new" && previousLicenseIntent(state.primary))
      state.primary = effective(state.fields, "purpose")
        ? "PRODUCT_RECOMMENDATION"
        : "PRODUCT_LOOKUP";
    state.secondary = [
      ...new Set([
        ...plan.secondary,
        ...(plan.primary === "CLARIFICATION" ? state.secondary : []),
      ]),
    ]
      .filter(
        (i) =>
          i !== state.primary &&
          !(license === "new" && previousLicenseIntent(i)),
      )
      .slice(0, 5);
    events.push({ event: "intent", intent: state.primary, fields: changed });
    const intents = [state.primary, ...state.secondary];
    const requested = knowledgeRequest(rawText);
    const compoundKnowledge =
      intents.includes("PURCHASE_CONDITIONS") && requested.topics.length >= 2;
    let reason: HandoffReason | undefined = intents.includes("HUMAN_HANDOFF")
      ? "CLIENT_REQUEST"
      : intents.includes("OUT_OF_SCOPE")
        ? "OUT_OF_SCOPE"
        : undefined;
    if (
      reason === "CLIENT_REQUEST" &&
      compoundKnowledge &&
      state.primary !== "HUMAN_HANDOFF" &&
      !requestsHandoff(rawText)
    )
      reason = undefined;
    if (reason && !(reason === "CLIENT_REQUEST" && compoundKnowledge)) {
      eligible.push(
        ...(state.last?.products.filter((item) =>
          state.found.includes(item.id),
        ) ?? []),
      );
      phase("ESCALATE");
      return compose(state, {
        handoff: tools.run("prepare_handoff", { reason }),
      });
    }
    phase("RETRIEVE");
    const sku = effective(state.fields, "sku"),
      product = effective(state.fields, "product");
    const purpose = effective(state.fields, "purpose");
    const users = effective(state.fields, "users");
    const category = effective(state.fields, "category"),
      vendor = effective(state.fields, "vendor");
    const budget = effective(state.fields, "budgetMinor"),
      currency = catalogCurrency(effective(state.fields, "currency"));
    const recommend = intents.includes("PRODUCT_RECOMMENDATION");
    const licenseFilter =
      license === "new" ||
      (recommend && (license === "renewal" || license === "upgrade"))
        ? { licensing: license }
        : {};
    const comparable = intents.includes("PRODUCT_COMPARISON");
    const foundCategories: string[] = [];
    let appliedQuery: string | null = null;
    let searched = false;
    const queryRank = new Map<string, number>();
    let comparison: Response["comparison"] = null;
    let knowledge: KnowledgeResult | undefined;
    const knowledgeQuery = rawText.trim().slice(0, 120);
    const namedQuestion =
      !comparable &&
      Boolean(
        product &&
        ((compatibilityAsked && product === effective(before, "product")) ||
          ((recommend ||
            intents.includes("PRODUCT_QUESTION") ||
            compatibilityAsked) &&
            (" " + normalizedText + " ").includes(
              " " + normalize(product) + " ",
            ))),
      );
    const namedOs =
      namedQuestion && compatibilityAsked
        ? effective(state.fields, "os")
        : undefined;
    const independentQuestions =
      /индивидуальн.{0,18}(?:скидк|цен|услов)|спецуслов|персональн.{0,14}скидк/u.test(
        normalize(rawText),
      );
    const extractedNeeds = effective(state.fields, "needs");
    const areas = inferAreas(purpose ?? "", product ?? "", rawText);
    if (
      budget === 0 &&
      intents.some((intent) => retrievalIntents.includes(intent))
    ) {
      state.found = [];
      state.pending = [
        {
          key: "free_offer",
          text: "В каталоге не нашлось варианта с подтверждённой бесплатной лицензией. Бесплатный вариант обязателен или можно рассмотреть платный с указанным пределом бюджета?",
          reason: "FREE_PRICE_NOT_CONFIRMED",
        },
      ];
      phase("CLARIFY");
      return compose(state, {});
    }
    const version = effective(state.fields, "version");
    const edition = effective(state.fields, "edition");
    const namedWindowsEdition =
      product &&
      edition &&
      /\bwindows\b/u.test(normalize(product)) &&
      areas[0] === "os" &&
      (intents.includes("PRODUCT_LOOKUP") ||
        intents.includes("AVAILABILITY_REQUEST"))
        ? normalize(edition)
        : null;
    const requestedNeeds =
      extractedNeeds ??
      (recommend && areas.length > 1
        ? areas.slice(0, 3).map((area) => ({
            purpose: subjectLabel(area),
            query: subjectLabel(area),
            required: [],
          }))
        : undefined);
    const alternativeMode = effective(state.fields, "alternative");
    const domesticOffice =
      effective(state.fields, "russianRegistry") &&
      (areas.includes("office") ||
        requestedNeeds?.some((need) =>
          inferAreas(need.purpose, need.query, "").includes("office"),
        ))
        ? db
            .prepare("SELECT id FROM categories WHERE name_norm=? LIMIT 1")
            .get(normalize("Российское офисное ПО (Импортозамещение)"))?.id
        : undefined;
    const needs: NonNullable<Response["needs"]> = [];
    let alternative: Response["alternative"] = null;
    const subjects = new Map<string, Subject>();
    const add = (p: Card) => {
      allowedIds.add(p.id);
      if (!eligible.some((x) => x.id === p.id) && eligible.length < 12)
        eligible.push(p);
    };
    const lookup = (q: string | undefined, cap = 8, categoryId = category) => {
      const result = tools.run("search_products", {
        q,
        sku,
        minUsers: users,
        vendor,
        category: categoryId,
        limit: cap,
        availableOnly: recommend,
        ...licenseFilter,
        ...(budget && currency && !sku
          ? { currency, maxPriceMinor: budget }
          : {}),
      });
      searched = true;
      if (result.products.length || appliedQuery === null)
        appliedQuery = result.appliedQuery;
      result.products.forEach((item, i) => {
        if (!queryRank.has(item.id)) queryRank.set(item.id, i);
        add(item);
      });
    };
    const wantsProducts = intents.some((i) => retrievalIntents.includes(i));
    const explicitIds = new Set<string>();
    if (wantsProducts && !sku && !alternativeMode && !requestedNeeds) {
      const references = [
        ...new Set(
          [
            ...rawText.matchAll(
              /(?:\bid|идентификатор|предложени[ея]|карточк[аиу])\s*(?:с\s+)?(?:id\s*)?[:№#]?\s*(\d{1,10})(?!\d)/giu,
            ),
          ].map((m) => m[1]!),
        ),
      ].slice(0, 3);
      for (const id of references) {
        allowedIds.add(id);
        const p = tools.run("get_product", { id });
        if (p) {
          explicitIds.add(id);
          add(p);
        }
      }
    }
    if (sku && wantsProducts && !alternativeMode && !requestedNeeds)
      lookup(undefined, 12);
    if (
      product &&
      namedQuestion &&
      !sku &&
      !requestedNeeds &&
      !alternativeMode &&
      !explicitIds.size
    ) {
      const editionQuery =
        edition && !normalize(product).includes(normalize(edition))
          ? (product + " " + edition).slice(0, 120)
          : product;
      lookup(editionQuery, 12);
      if (!eligible.length && editionQuery !== product) lookup(product, 12);
    }
    const domainSearch =
      wantsProducts &&
      !sku &&
      !alternativeMode &&
      !explicitIds.size &&
      !namedQuestion &&
      !comparable &&
      ((recommend &&
        (areas.length > 0 ||
          !product ||
          (license !== "renewal" && license !== "upgrade"))) ||
        namedWindowsEdition ||
        areas.some((area) => area === "archive" || area === "edms"));
    const scoped = (
      area: Area,
      q: string | undefined,
      allowFallback: boolean,
    ) => {
      const scope = retrievalScope(db, area);
      if (!scope.groups.size) return [];
      const exchange =
        area === "mail" &&
        /\bexchange\b/iu.test(
          [q, rawText, effective(state.fields, "infrastructure")].join(" "),
        );
      if (exchange) q = "Exchange";
      const filters = {
        limit: 12,
        availableOnly: recommend || Boolean(requestedNeeds),
        vendor,
        minUsers: users,
        families: [...scope.groups],
        ...(area === "office" && typeof domesticOffice === "string"
          ? { category: domesticOffice }
          : {}),
        ...licenseFilter,
        ...(budget && currency ? { currency, maxPriceMinor: budget } : {}),
      } as const;
      const accept = (items: Card[]) =>
        items.flatMap((item) => {
          const subject = classifySubject(db, scope, item, exchange);
          events.push({
            event: "subject",
            candidate: item.id,
            code: subject.status,
            fields: [area, subject.basis],
          });
          return subject.status === "RELEVANT" ? [{ item, subject }] : [];
        });
      const result = tools.run("search_products", { ...filters, q });
      let accepted = accept(result.products);
      if (q && !accepted.length && allowFallback) {
        events.push({
          event: "scoped_retry",
          tool: "search_products",
          fields: [area],
        });
        accepted = accept(
          tools.run(
            "search_products",
            area === "office" ? { ...filters, q: "офисный пакет" } : filters,
          ).products,
        );
      } else if (q && accepted.length) appliedQuery = result.appliedQuery;
      return accepted;
    };
    if (requestedNeeds) {
      for (const need of requestedNeeds) {
        const area =
          inferAreas(need.purpose, "", "")[0] ??
          inferAreas("", need.query, "")[0];
        const fields = {
          ...state.fields,
          purpose: {
            value: need.purpose,
            origin: "CLIENT" as const,
            turn: state.turn,
          },
        };
        delete fields.sku;
        delete fields.product;
        if (need.required.length)
          fields.required = {
            value: [
              ...(effective(state.fields, "required") ?? []),
              ...need.required,
            ],
            origin: "CLIENT",
            turn: state.turn,
          };
        const scopedCandidates = area ? scoped(area, need.query, true) : [];
        const checked = scopedCandidates
          .map(({ item, subject }) => ({
            ...evaluate(item, fields, true),
            subject,
          }))
          .slice(0, 8);
        const screened = checked
          .filter((c) => c.status !== "MISMATCH")
          .sort(
            (a, b) =>
              Number(b.status === "MATCH") - Number(a.status === "MATCH"),
          );
        needs.push({
          purpose: need.purpose,
          candidateIds: screened.map((x) => x.product.id),
          checked,
        });
        screened.slice(0, 1).forEach((x) => add(x.product));
      }
      searched = true;
    } else if (alternativeMode && wantsProducts) {
      const original =
        sku || product
          ? tools.run("search_products", { sku, q: product, limit: 3 }).products
          : [];
      const exact = original.find((p) => sku || p.rankTier === 2);
      const reference =
        exact ??
        (original.length &&
        original.every((p) => p.categoryId === original[0]?.categoryId)
          ? original[0]
          : undefined);
      const officeCategory =
        typeof domesticOffice === "string" ? domesticOffice : undefined;
      const categoryId =
        officeCategory ?? category ?? reference?.categoryId ?? undefined;
      const officeScope = officeCategory
        ? retrievalScope(db, "office")
        : undefined;
      const result = tools.run("search_products", {
        q: purpose,
        category: categoryId,
        ...(officeScope ? { families: [...officeScope.groups] } : {}),
        limit: 12,
        availableOnly: true,
        ...licenseFilter,
        ...(budget && currency ? { currency, maxPriceMinor: budget } : {}),
      });
      const excluded = new Set(original.map((p) => p.id));
      result.products
        .filter(
          (p) =>
            !excluded.has(p.id) &&
            (!reference?.sku || p.sku !== reference.sku) &&
            (!officeScope ||
              classifySubject(db, officeScope, p).status === "RELEVANT"),
        )
        .forEach(add);
      alternative = { anchorId: reference?.id ?? null, candidateIds: [] };
      appliedQuery = result.appliedQuery;
      searched = true;
    }
    if (domainSearch && !searched) {
      searched = true;
      const area = areas[0];
      if (area) {
        const archive = area === "archive" || area === "edms";
        const family = [
          ...new Set(
            normalize(
              [
                product,
                purpose,
                archive ? subjectLabel(area) : "",
                ...(namedWindowsEdition ? [version, edition] : []),
              ]
                .filter(Boolean)
                .join(" "),
            ).split(" "),
          ),
        ].join(" ");
        const withCapacity =
          archive && users
            ? (family.slice(0, 105).trim() + " " + users).trim()
            : undefined;
        const q =
          (
            withCapacity ??
            (archive || namedWindowsEdition ? family : (product ?? purpose))
          )
            ?.slice(0, 120)
            .trim() || undefined;
        let matches = scoped(area, q, !product);
        if (!matches.length && withCapacity && product)
          matches = scoped(
            area,
            (product + " " + subjectLabel(area)).slice(0, 120),
            false,
          );
        matches.forEach(({ item, subject }, index) => {
          if (
            namedWindowsEdition &&
            !(" " + normalize(item.name) + " ").includes(
              " " + namedWindowsEdition + " ",
            )
          )
            return;
          queryRank.set(item.id, index);
          subjects.set(item.id, subject);
          add(item);
        });
      }
    }
    if (
      wantsProducts &&
      !searched &&
      !explicitIds.size &&
      !category &&
      product &&
      users
    ) {
      const family = [
        ...new Set(normalize(product + " " + (purpose ?? "")).split(" ")),
      ]
        .join(" ")
        .slice(0, 105)
        .trim();
      const capacityQuery = family + " " + users;
      lookup(capacityQuery, 6);
      if (!eligible.length) lookup(product);
    }
    for (const call of plan.tools) {
      switch (call.tool) {
        case "search_products":
          if (
            !sku &&
            wantsProducts &&
            !(namedQuestion && searched) &&
            !requestedNeeds &&
            !alternativeMode &&
            !domainSearch &&
            !(product && users && searched) &&
            !explicitIds.size
          )
            lookup(
              call.args.q ?? product ?? effective(state.fields, "purpose"),
              comparable ? 3 : recommend ? 3 : 8,
            );
          break;
        case "search_categories": {
          const matches = tools.run(call.tool, call.args);
          if (matches[0]) foundCategories.push(matches[0].id);
          break;
        }
        case "search_vendors":
          tools.run(call.tool, call.args);
          break;
        case "search_knowledge":
          if (!knowledge)
            knowledge = tools.run("search_knowledge", {
              q:
                requested.topics.length && knowledgeQuery
                  ? knowledgeQuery
                  : call.args.q,
            });
          break;
        case "get_product":
        case "get_product_variants": {
          if (sku || requestedNeeds || alternativeMode || domainSearch) break;
          if (text?.split(/[\s,.;:!?]+/).includes(call.args.id))
            allowedIds.add(call.args.id);
          if (!allowedIds.has(call.args.id)) {
            events.push({
              event: "tool_error",
              tool: call.tool,
              code: "OFFER_NOT_IN_CONTEXT",
            });
            break;
          }
          if (call.tool === "get_product") {
            if (eligible.some((p) => p.id === call.args.id)) break;
            const result = tools.run("get_product", call.args);
            if (result) add(result);
          } else
            for (const item of tools.run("get_product_variants", call.args))
              add(item.product);
          break;
        }
        case "compare_products":
          if (domainSearch || requestedNeeds) break;
          if (
            !sku &&
            call.args.ids.length >= 2 &&
            call.args.ids.every((k) => allowedIds.has(k))
          ) {
            comparison = tools.run("compare_products", call.args);
            for (const id of call.args.ids) {
              if (eligible.some((p) => p.id === id)) continue;
              const p = tools.run("get_product", { id });
              if (p) add(p);
            }
          } else
            events.push({
              event: "tool_error",
              tool: call.tool,
              code: "OFFER_NOT_IN_CONTEXT",
            });
          break;
      }
    }
    if (
      wantsProducts &&
      !searched &&
      !eligible.length &&
      (product || category || vendor || effective(state.fields, "purpose"))
    ) {
      lookup(product ?? effective(state.fields, "purpose"));
    }
    if (
      wantsProducts &&
      searched &&
      !eligible.length &&
      !sku &&
      !alternativeMode &&
      !requestedNeeds &&
      !domainSearch &&
      product &&
      normalize(product) !== normalize(appliedQuery ?? "")
    )
      lookup(product);
    if (
      recommend &&
      !domainSearch &&
      !eligible.length &&
      !category &&
      !sku &&
      !alternativeMode &&
      !requestedNeeds
    ) {
      for (const target of [...new Set(foundCategories)].slice(0, 2))
        lookup(undefined, 3, target);
    }
    if (
      !knowledge &&
      (intents.includes("PURCHASE_CONDITIONS") ||
        intents.includes("PRODUCT_QUESTION") ||
        requested.topics.length >= 2)
    ) {
      knowledge = tools.run("search_knowledge", {
        q: knowledgeQuery || "Условия покупки или документация продукта",
      });
    }
    let approval = knowledge
      ? approvedFacts(knowledge, rawText)
      : { confirmed: [], conflicts: [] };
    let knowledgeGaps = knowledge
      ? missingKnowledge(requested, approval.confirmed)
      : [];
    if (
      knowledgeGaps.length &&
      knowledge &&
      (knowledge.status === "FOUND" || knowledge.status === "NO_MATCH") &&
      !approval.conflicts.length
    ) {
      const q = knowledgeReplanQuery(requested, knowledgeGaps);
      if (normalize(q) !== normalize(knowledgeQuery)) {
        const rerun = tools.replanKnowledge(
          q,
          knowledgeGaps.map(({ key }) => key),
        );
        if (rerun?.documents.length) {
          const documents = [
            ...new Map(
              [...knowledge.documents, ...rerun.documents].map((hit) => [
                hit.chunkId,
                hit,
              ]),
            ).values(),
          ];
          approval = approvedFacts({ status: "FOUND", documents }, rawText);
          knowledgeGaps = missingKnowledge(requested, approval.confirmed);
          knowledge = {
            status: "FOUND",
            documents: [
              ...approval.confirmed,
              ...documents.filter((hit) => !approval.confirmed.includes(hit)),
            ].slice(0, 6),
          };
        }
      }
    }
    const { confirmed, conflicts: knowledgeConflicts } = approval;
    if (confirmed.length)
      events.push({
        event: "knowledge_evidence",
        sources: confirmed.map((h) => h.bodyHash),
        count: confirmed.length,
      });
    const missingDocumentation =
      Boolean(knowledge) &&
      (knowledgeConflicts.length > 0 ||
        !confirmed.length ||
        knowledgeGaps.length > 0);
    phase("EVALUATE");
    const matchFields = { ...state.fields };
    if (alternativeMode) {
      delete matchFields.sku;
      delete matchFields.product;
      delete matchFields.vendor;
    }
    const all = requestedNeeds
      ? needs.flatMap((n) => n.checked)
      : eligible.map((p) => ({
          ...evaluate(p, matchFields, recommend || Boolean(alternativeMode)),
          ...(subjects.get(p.id) ? { subject: subjects.get(p.id)! } : {}),
        }));
    for (const entry of all)
      events.push({
        event: "evaluation",
        candidate: entry.product.id,
        code: entry.status,
        fields: entry.checks.map(
          (c) => c.status + ":" + c.key.split(":")[0] + ":" + c.reason,
        ),
        sources: [source.hash],
      });
    const ordered = all
      .filter((e) =>
        namedQuestion &&
        !sku &&
        !requestedNeeds &&
        !alternativeMode &&
        !explicitIds.size
          ? e.checks.some(
              (check) => check.key === "product" && check.status === "MATCH",
            ) &&
            (e.status !== "MISMATCH" ||
              e.checks.every(
                (check) =>
                  check.status !== "MISMATCH" ||
                  check.key === "os" ||
                  check.key === "purpose",
              ))
          : e.status !== "MISMATCH",
      )
      .sort(
        (a, b) =>
          Number(b.status === "MATCH") - Number(a.status === "MATCH") ||
          Number(
            b.checks.some(
              (c) => c.reason === "FEED_REGISTRY_NUMBER_UNVERIFIED",
            ),
          ) -
            Number(
              a.checks.some(
                (c) => c.reason === "FEED_REGISTRY_NUMBER_UNVERIFIED",
              ),
            ) ||
          b.checks.filter((c) => !c.mandatory && c.status === "MATCH").length -
            a.checks.filter((c) => !c.mandatory && c.status === "MATCH")
              .length ||
          (recommend
            ? (queryRank.get(a.product.id) ?? 0) -
              (queryRank.get(b.product.id) ?? 0)
            : 0),
      );
    const displayed = requestedNeeds
      ? eligible.flatMap((p) => all.find((e) => e.product.id === p.id) ?? [])
      : sku && !alternativeMode
        ? ordered
        : ordered.slice(0, 3);
    const products = [
      ...new Map(displayed.map((e) => [e.product.id, e.product])).values(),
    ];
    if (alternative) alternative.candidateIds = products.map((p) => p.id);
    if (searched || eligible.length || wantsProducts)
      state.found = products.map((p) => p.id);
    if (comparable && !comparison && products.length >= 2)
      comparison = tools.run("compare_products", {
        ids: products.map((p) => p.id).slice(0, 3),
      });
    state.pending = questions(state, displayed, intents);
    if (comparable && !comparison && !state.pending.length)
      state.pending.push({
        key: "comparison_targets",
        text: "Какие два предложения сравнить? Укажите их названия, артикулы или ID карточек.",
        reason: "Для сравнения нужны две позиции из каталога.",
      });
    state.asked = [
      ...new Set([...state.asked, ...state.pending.map((q) => q.key)]),
    ].slice(-24);
    let costStatus: string | undefined;
    if (
      displayed.length === 1 &&
      (effective(state.fields, "units") || intents.includes("QUOTE_REQUEST"))
    ) {
      const cost = tools.run("calculate_cost", {
        id: displayed[0]!.product.id,
        units: effective(state.fields, "units"),
        unitType: effective(state.fields, "unitType"),
      });
      costStatus = cost.status;
    }
    if (independentQuestions) reason = "SPECIAL_CONDITIONS";
    if (!state.pending.length && !reason) {
      if (Object.values(state.fields).some((f) => f.origin === "CONFLICT"))
        reason = "INSUFFICIENT_INFORMATION";
      else if (
        intents.includes("LICENSE_RENEWAL") ||
        intents.includes("LICENSE_UPGRADE")
      )
        reason = "LICENSING_UNVERIFIED";
      else if (
        (intents.includes("PURCHASE_CONDITIONS") || knowledgeGaps.length > 0) &&
        missingDocumentation
      )
        reason = "SPECIAL_CONDITIONS";
      else if (
        intents.includes("QUOTE_REQUEST") &&
        products.length > 0 &&
        products.every((p) => p.priceStatus !== "LISTED")
      )
        reason = "INDIVIDUAL_PRICE";
      else if (recommend && domainSearch && !products.length)
        reason = "INSUFFICIENT_INFORMATION";
      else if (
        recommend &&
        (!namedQuestion || requestedNeeds) &&
        (products.length > 0 || requestedNeeds) &&
        ordered.every((e) => e.status !== "MATCH")
      )
        reason = "COMPATIBILITY_UNVERIFIED";
    }
    const contextReply = {
      products,
      evaluations: all,
      comparison,
      knowledge,
      confirmed,
      knowledgeConflicts,
      missingDocumentation,
      knowledgeGaps,
      comparisonQuestion: comparable ? rawText : undefined,
      namedOs,
      namedQuestion,
      appliedQuery,
      costStatus,
      needs,
      alternative,
      specialConditions: independentQuestions,
      domesticOfficeUnavailable: Boolean(domesticOffice) && !products.length,
    };
    if (reason) {
      phase("ESCALATE");
      return compose(state, {
        ...contextReply,
        handoff: tools.run("prepare_handoff", { reason }),
      });
    }
    phase(
      state.pending.length
        ? "CLARIFY"
        : products.length
          ? recommend
            ? "RECOMMEND"
            : "ANSWER"
          : confirmed.length
            ? "ANSWER"
            : "COMPLETE",
    );
    return compose(state, contextReply);
  });
}
