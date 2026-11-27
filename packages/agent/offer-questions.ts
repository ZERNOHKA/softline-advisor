import type { State, Response } from "./contracts.js";
import { evaluate } from "./policy.js";
import { compose } from "./response.js";
import type { RegistryContext, ToolRunner } from "./tools.js";

export function answerCompatibility(
  compatibility: string,
  { state, allowedIds }: RegistryContext,
  tools: ToolRunner,
  phase: (next: State["phase"]) => void,
): Response {
  phase("RETRIEVE");
  const prior = state.last?.products.filter((p) => allowedIds.has(p.id)) ?? [];
  const card =
    prior.length === 1 ? tools.run("get_product", { id: prior[0]!.id }) : null;
  if (!card) {
    phase("CLARIFY");
    return compose(
      {
        ...state,
        pending: [
          {
            key: "offer_reference",
            text: "Какое предложение проверить? Напишите «Покажи карточку ID …» и повторите вопрос.",
            reason: "В диалоге нет единственной карточки для этого вопроса.",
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
