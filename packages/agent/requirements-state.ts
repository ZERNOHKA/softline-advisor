import { normalize } from "../core/input.js";
import {
  keys,
  type Fields,
  type Interpretation,
  type Key,
  type Requirements,
  type State,
} from "./contracts.js";

export function effective<K extends Key>(
  fields: Fields,
  key: K,
): Requirements[K] | undefined {
  const fact = fields[key];
  return fact?.origin === "CLIENT" && fact.value !== null
    ? fact.value
    : undefined;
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
      "needs",
    ] as const) {
      if (hadIdentity && result.set[key] === undefined) delete fields[key];
    }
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
