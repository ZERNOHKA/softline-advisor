import { randomUUID } from "node:crypto";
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
import {
  agreementBlocked,
  catalogCurrency,
  effective,
  evaluate,
  merge,
  questions,
} from "./policy.js";
import { AgentError } from "./provider.js";
import { compose } from "./response.js";
import { activeSource, ToolRunner } from "./tools.js";
import {
  approvedFacts,
  knowledgeRequest,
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
};
export function decide(
  db: DatabaseSync,
  { state, events, action, extraction, text, compatibility }: Decision,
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
    const tools = new ToolRunner(context, onTool);
    if (action) {
      if (action.type === "handoff") {
        if (state.last) eligible.push(...state.last.products);
        phase("ESCALATE");
        return compose(state, {
          handoff: tools.run("prepare_handoff", { reason: "CLIENT_REQUEST" }),
          products: eligible,
          evaluations: state.last?.evaluations ?? [],
        });
      }
      const current = state.proposal;
      if (action.type === "cancel") {
        if (
          !current ||
          current.id !== action.proposalId ||
          current.sourceHash !== source.hash
        )
          throw new AgentError("CONFIRMATION_REQUIRED", 409);
        state.proposal = null;
        state.quote = null;
        state.handoff = null;
        phase("ANSWER");
        return compose(state, {
          products: state.last?.products ?? [],
          evaluations: state.last?.evaluations ?? [],
        });
      }
      if (
        action.type === "confirm" &&
        (!current ||
          current.confirmed ||
          current.id !== action.proposalId ||
          current.sourceHash !== source.hash ||
          JSON.stringify([...current.ids].sort()) !==
            JSON.stringify([...action.offerIds].sort()))
      )
        throw new AgentError("CONFIRMATION_REQUIRED", 409);
      if (action.offerIds.some((value) => !allowedIds.has(value)))
        throw new AgentError("OFFER_NOT_IN_CONTEXT", 422);
      for (const value of action.offerIds) {
        const item = tools.run("get_product", { id: value });
        if (!item) throw new AgentError("OFFER_NOT_FOUND", 404);
        eligible.push(item);
      }
      const evaluated = eligible.map((p) => evaluate(p, state.fields, true));
      if (
        eligible.some((p) => p.priceStatus !== "LISTED" || !p.currency) ||
        evaluated.some((e) => e.status !== "MATCH") ||
        agreementBlocked(state)
      )
        throw new AgentError("OFFER_NOT_QUOTE_ELIGIBLE", 409);
      if (action.type === "select") {
        state.quote = null;
        state.pending = state.pending.filter(
          (q) => !["term", "edition", "alternative"].includes(q.key),
        );
        state.proposal = {
          id: randomUUID(),
          ids: action.offerIds,
          sourceHash: source.hash,
          confirmed: false,
        };
        phase("AWAIT_CONFIRMATION");
        return compose(state, { products: eligible, evaluations: evaluated });
      }
      state.proposal = { ...current!, confirmed: true };
      context.authorizeQuote = true;
      const quote = tools.run("prepare_quote_draft", {
        proposalId: action.proposalId,
      });
      phase("QUOTE_READY");
      return compose(state, {
        products: eligible,
        evaluations: evaluated,
        quote,
      });
    }
    if (compatibility) {
      phase("RETRIEVE");
      const prior =
        state.last?.products.filter((p) => allowedIds.has(p.id)) ?? [];
      const card =
        prior.length === 1
          ? tools.run("get_product", { id: prior[0]!.id })
          : null;
      if (!card) {
        phase("CLARIFY");
        return compose(
          {
            ...state,
            pending: [
              {
                key: "offer_reference",
                text: "Какое предложение проверить? Напишите «Покажи карточку ID …» и повторите вопрос.",
                reason:
                  "В диалоге нет единственной карточки для этого вопроса.",
              },
            ],
          },
          {
            products: prior,
            evaluations: state.last?.evaluations ?? [],
            readOnly: true,
          },
        );
      }
      const evaluation = evaluate(
        card,
        { os: { value: compatibility, origin: "CLIENT", turn: state.turn } },
        false,
      );
      phase(
        state.proposal?.confirmed
          ? "QUOTE_READY"
          : state.proposal
            ? "AWAIT_CONFIRMATION"
            : "ANSWER",
      );
      return compose(
        { ...state, pending: [] },
        {
          products: [card],
          evaluations: [evaluation],
          readOnly: true,
          compatibility: {
            offerId: card.id,
            os: compatibility,
            confirmed: evaluation.checks.some(
              (check) => check.key === "os" && check.status === "MATCH",
            ),
          },
        },
      );
    }
    const extracted = extraction!;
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
    const plan =
      vendorNames.length === 1 &&
      typeof listing === "string" &&
      listing.length <= 120
        ? { ...extracted, set: { ...extracted.set, vendor: listing } }
        : extracted;
    const before = state.fields;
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
    if (changed.length) {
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
    let reason: HandoffReason | undefined = intents.includes("HUMAN_HANDOFF")
      ? "CLIENT_REQUEST"
      : intents.includes("OUT_OF_SCOPE")
        ? "OUT_OF_SCOPE"
        : undefined;
    if (reason) {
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
    const rawText = text ?? "";
    const knowledgeQuery = rawText.trim().slice(0, 120);
    const requested = knowledgeRequest(rawText);
    const independentQuestions =
      /индивидуальн.{0,18}(?:скидк|цен|услов)|спецуслов|персональн.{0,14}скидк/u.test(
        normalize(rawText),
      );
    const extractedNeeds = effective(state.fields, "needs");
    const areas = inferAreas(purpose ?? "", product ?? "", rawText);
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
    const domainSearch =
      wantsProducts &&
      !sku &&
      !alternativeMode &&
      !explicitIds.size &&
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
      if (q && !accepted.length && allowFallback)
        accepted = accept(tools.run("search_products", filters).products);
      else if (q && accepted.length) appliedQuery = result.appliedQuery;
      return accepted;
    };
    if (requestedNeeds) {
      for (const need of requestedNeeds) {
        const area = inferAreas(need.purpose, need.query, "")[0];
        const scopedCandidates = area ? scoped(area, need.query, true) : [];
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
      const categoryId = category ?? reference?.categoryId ?? undefined;
      const result = tools.run("search_products", {
        q: purpose,
        category: categoryId,
        limit: 12,
        availableOnly: true,
        ...licenseFilter,
        ...(budget && currency ? { currency, maxPriceMinor: budget } : {}),
      });
      const excluded = new Set(original.map((p) => p.id));
      result.products
        .filter(
          (p) =>
            !excluded.has(p.id) && (!reference?.sku || p.sku !== reference.sku),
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
        intents.includes("PRODUCT_QUESTION"))
    ) {
      knowledge = tools.run("search_knowledge", {
        q: knowledgeQuery || "Условия покупки или документация продукта",
      });
    }
    const { confirmed, conflicts: knowledgeConflicts } = knowledge
      ? approvedFacts(knowledge, rawText)
      : { confirmed: [], conflicts: [] };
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
        requested.topics.some((t) => !confirmed.some((h) => h.topic === t)));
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
      .filter((e) => e.status !== "MISMATCH")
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
      else if (intents.includes("PURCHASE_CONDITIONS") && missingDocumentation)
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
      appliedQuery,
      costStatus,
      needs,
      alternative,
      specialConditions: independentQuestions,
      helpful: plan.wording === "helpful",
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
