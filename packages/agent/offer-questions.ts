import type { Card, State, Response } from "./contracts.js";
import type { OfferReference } from "./local-intent.js";
import { groupOffers } from "./offer-groups.js";
import { evaluate } from "./policy.js";
import { compose } from "./response.js";
import type { RegistryContext, ToolRunner } from "./tools.js";

function answerPhase(state: State) {
  return state.proposal?.confirmed
    ? "QUOTE_READY"
    : state.proposal
      ? "AWAIT_CONFIRMATION"
      : "ANSWER";
}

export function answerOfferReference(
  reference: OfferReference,
  { state, allowedIds }: RegistryContext,
  tools: ToolRunner,
  phase: (next: State["phase"]) => void,
): Response {
  const products = state.last?.products ?? [];
  const evaluations = state.last?.evaluations ?? [];
  const currentIds =
    state.last?.comparison?.offerIds ??
    groupOffers(
      products,
      new Map(evaluations.map((item) => [item.product.id, item])),
    ).flatMap((group) => group.items.map((item) => item.id));
  const getAt = (position: number) => {
    const id = currentIds[position];
    return id && allowedIds.has(id) ? tools.run("get_product", { id }) : null;
  };
  phase("RETRIEVE");
  if (reference.kind === "offer") {
    const card = getAt(reference.position);
    if (card) {
      phase(answerPhase(state));
      return compose(state, {
        products,
        evaluations,
        comparison: state.last?.comparison ?? null,
        readOnly: true,
        focusedOfferId: card.id,
        reference: {
          text: `Вариант ${reference.position + 1} — ${card.name}, ID ${card.id}.`,
          solved: "offer_reference",
        },
      });
    }
  } else {
    const first = getAt(reference.positions[0]);
    const second = getAt(reference.positions[1]);
    if (first && second) {
      const comparison = tools.run("compare_products", {
        ids: [first.id, second.id],
      });
      const priced = (offer: Card) =>
        offer.priceStatus === "LISTED" && offer.priceMinor !== null;
      const comparable =
        priced(first) &&
        priced(second) &&
        !!first.currency &&
        first.currency === second.currency;
      const format = (offer: Card) =>
        new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(
          offer.priceMinor! / 100,
        ) +
        " " +
        (offer.currency === "RUR" ? "₽" : offer.currency);
      let text =
        "Для этих карточек нет двух сопоставимых подтверждённых цен по снимку. Причину разницы нужно уточнить.";
      if (comparable) {
        const relation =
          first.priceMinor === second.priceMinor
            ? "Цены одинаковые."
            : (first.priceMinor! < second.priceMinor! ? first.id : second.id) +
              " дешевле по снимку.";
        text = `Цены по снимку: ID ${first.id} — ${format(first)}, ID ${second.id} — ${format(second)}. ${relation} Причина ценообразования в карточках не указана. В таблице видны подтверждённые различия.`;
      }
      phase(answerPhase(state));
      return compose(state, {
        products,
        evaluations,
        comparison,
        readOnly: true,
        reference: { text, solved: comparable ? "catalog_comparison" : null },
      });
    }
  }
  phase("CLARIFY");
  return compose(
    {
      ...state,
      pending: [
        {
          key: "offer_reference",
          text: "Какое предложение вы имеете в виду? Укажите ID из каталога.",
          reason: "В текущей выдаче нет подходящей порядковой ссылки.",
        },
      ],
    },
    {
      products,
      evaluations,
      comparison: state.last?.comparison ?? null,
      readOnly: true,
    },
  );
}

export function answerCompatibility(
  compatibility: string,
  { state, allowedIds }: RegistryContext,
  tools: ToolRunner,
  phase: (next: State["phase"]) => void,
): Response {
  phase("RETRIEVE");
  const prior = state.last?.products.filter((p) => allowedIds.has(p.id)) ?? [];
  const focused = prior.find((p) => p.id === state.last?.focusedOfferId);
  const target = focused ?? (prior.length === 1 ? prior[0] : undefined);
  const card = target ? tools.run("get_product", { id: target.id }) : null;
  if (!card) {
    phase("CLARIFY");
    return compose(
      {
        ...state,
        pending: [
          {
            key: "offer_reference",
            text:
              prior.length > 1
                ? `О каком предложении вы спрашиваете? Например, напишите «второй вариант» или «Покажи карточку ID ${prior[0]!.id}», затем повторите вопрос про ${compatibility}.`
                : `Какое предложение проверить на совместимость с ${compatibility}? Укажите ID карточки.`,
            reason: "В диалоге нет единственной карточки для этого вопроса.",
          },
        ],
      },
      {
        products: prior,
        evaluations: state.last?.evaluations ?? [],
        comparison: state.last?.comparison ?? null,
        readOnly: true,
      },
    );
  }
  const evaluation = evaluate(
    card,
    { os: { value: compatibility, origin: "CLIENT", turn: state.turn } },
    false,
  );
  phase(answerPhase(state));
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
