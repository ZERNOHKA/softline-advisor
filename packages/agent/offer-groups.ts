import type { Candidate, Card } from "./contracts.js";

export function groupOffers(
  products: Card[],
  evaluations: ReadonlyMap<string, Candidate>,
): { kind: "all" | "confirmed" | "review"; items: Card[] }[] {
  if (!products.some((item) => evaluations.get(item.id)?.subject))
    return [{ kind: "all", items: products }];
  const confirmed = products.filter(
    (item) => evaluations.get(item.id)?.status === "MATCH",
  );
  const review = products.filter(
    (item) => evaluations.get(item.id)?.status !== "MATCH",
  );
  return [
    ...(confirmed.length
      ? [{ kind: "confirmed" as const, items: confirmed }]
      : []),
    ...(review.length ? [{ kind: "review" as const, items: review }] : []),
  ];
}
