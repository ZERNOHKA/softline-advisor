import { normalize } from "../core/input.js";
import { explicitAreas, inferAreas, subjectLabel } from "./retrieval-scope.js";
import {
  keys,
  type Fields,
  type Interpretation,
  type Key,
  type Requirements,
  type State,
} from "./contracts.js";

export function changesTopic(
  fields: Fields,
  result: Interpretation,
  text: string,
) {
  if (
    result.set.alternative ||
    (result.primary !== "PRODUCT_LOOKUP" &&
      result.primary !== "PRODUCT_RECOMMENDATION")
  )
    return false;
  const stated = (key: "purpose" | "product" | "sku") =>
    result.assumed.includes(key) || result.conflicts.includes(key)
      ? undefined
      : result.set[key];
  if (!stated("purpose") && !stated("product") && !stated("sku")) return false;
  if (
    /^(?:теперь )?(?:это )?(?:другая|новая|отдельная) задача(?: |$)/u.test(
      normalize(text),
    )
  )
    return true;
  const saved = effective(fields, "needs");
  const previous = saved
    ? saved.flatMap((need) => inferAreas(need.purpose, need.query, ""))
    : inferAreas(
        effective(fields, "purpose") ?? "",
        effective(fields, "product") ?? "",
        "",
      );
  const next = inferAreas(stated("purpose") ?? "", stated("product") ?? "", "");
  return (
    previous.length > 0 &&
    next.length > 0 &&
    !next.some((area) => previous.includes(area))
  );
}

export function effective<K extends Key>(
  fields: Fields,
  key: K,
): Requirements[K] | undefined {
  const fact = fields[key];
  return fact?.origin === "CLIENT" && fact.value !== null
    ? fact.value
    : undefined;
}
type Need = Requirements["needs"][number];
const areaOf = (need: Need) =>
  inferAreas(need.purpose, "", "")[0] ?? inferAreas("", need.query, "")[0];

export function retainNeeds(
  fields: Fields,
  plan: Interpretation,
  text: string,
): Interpretation {
  if (
    !["PRODUCT_RECOMMENDATION", "PRODUCT_LOOKUP", "CLARIFICATION"].includes(
      plan.primary,
    ) ||
    [plan.clear, plan.conflicts, plan.unknown, plan.assumed].some((keys) =>
      keys.includes("needs"),
    )
  )
    return plan;
  const previous = effective(fields, "needs") ?? [];
  const reported = plan.set.needs ?? [];
  const explicit = (
    plan.primary === "PRODUCT_RECOMMENDATION" &&
    !reported.length &&
    !previous.length
      ? inferAreas("", "", text)
      : explicitAreas(text)
  ).slice(0, 3);
  if (explicit.length > 1) {
    const needs = explicit.map((area) => {
      const label = subjectLabel(area);
      return (
        reported.find((need) => areaOf(need) === area) ??
        previous.find((need) => areaOf(need) === area) ?? {
          purpose: label,
          query: label,
          required: [],
        }
      );
    });
    const purpose = plan.set.purpose;
    const parsedPurpose = purpose ? inferAreas(purpose, "", "") : [];
    return {
      ...plan,
      set: {
        ...plan.set,
        ...(parsedPurpose.some((area) => !explicit.includes(area))
          ? { purpose: explicit.map(subjectLabel).join(" и ") }
          : {}),
        needs,
      },
    };
  }
  if (!previous.length || !reported.length) return plan;
  const needs = [...previous];
  for (const need of reported) {
    const exact = needs.findIndex(
      (item) => normalize(item.purpose) === normalize(need.purpose),
    );
    const area = areaOf(need);
    const sameArea = area ? needs.filter((item) => areaOf(item) === area) : [];
    const index =
      exact >= 0
        ? exact
        : sameArea.length === 1
          ? needs.indexOf(sameArea[0]!)
          : -1;
    if (index >= 0) needs[index] = need;
    else if (needs.length < 3) needs.push(need);
  }
  return { ...plan, set: { ...plan.set, needs } };
}

export function merge(state: State, result: Interpretation) {
  const fields = { ...state.fields };
  const newIdentity = (["product", "sku"] as const).find(
    (key) =>
      result.set[key] !== undefined &&
      !result.assumed.includes(key) &&
      !result.conflicts.includes(key) &&
      normalize(result.set[key]!) !== normalize(effective(fields, key) ?? ""),
  );
  if (newIdentity) {
    const hadIdentity =
      effective(fields, "product") ||
      effective(fields, "sku") ||
      effective(fields, "needs") ||
      effective(fields, "alternative");
    for (const key of [
      "product",
      "sku",
      "vendor",
      "category",
      "edition",
      "version",
      "term",
      "alternative",
    ] as const) {
      if (hadIdentity && result.set[key] === undefined) delete fields[key];
    }
    if (
      hadIdentity &&
      result.primary !== "CLARIFICATION" &&
      result.set.needs === undefined
    )
      delete fields.needs;
  }
  const assign = <K extends Key>(
    key: K,
    value: Requirements[K] | null,
    origin: NonNullable<Fields[K]>["origin"],
  ) => {
    const entry: Fields[K] = { value, origin, turn: state.turn } as Fields[K];
    Object.assign(fields, { [key]: entry });
  };
  for (const key of keys.options) {
    const previous = fields[key];
    if (result.clear.includes(key)) delete fields[key];
    if (result.conflicts.includes(key)) {
      assign(key, null, "CONFLICT");
      continue;
    }
    if (result.unknown.includes(key) && !effective(fields, key)) {
      assign(key, null, "UNKNOWN");
      continue;
    }
    const value = result.set[key];
    if (value === undefined) continue;
    if (result.assumed.includes(key) && previous?.origin === "CLIENT") continue;
    assign(key, value, result.assumed.includes(key) ? "ASSUMED" : "CLIENT");
  }
  return fields;
}
