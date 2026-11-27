import { CircleAlert } from "lucide-react";
import type { Handoff, State } from "../../../packages/agent/contracts.js";
import { download } from "./download";
import { labelFor } from "./presentation";
import { eligibility } from "./product-presentation";
import { Requirements } from "./Requirements";

const handoffLabels: Record<Handoff["reason"], string> = {
  CLIENT_REQUEST: "По вашему запросу",
  INSUFFICIENT_INFORMATION: "Нужно уточнить требования",
  COMPLEX_CONFIGURATION: "Нужно проверить конфигурацию",
  LICENSING_UNVERIFIED: "Нужно уточнить условия лицензирования",
  INDIVIDUAL_PRICE: "Нужно уточнить цену",
  COMPATIBILITY_UNVERIFIED: "Нужно проверить совместимость",
  SPECIAL_CONDITIONS: "Нужно уточнить условия покупки",
  OUT_OF_SCOPE: "Вопрос вне возможностей консультанта",
};

export function HandoffPanel({ state }: { state: State }) {
  const packet = state.handoff!;
  const products = packet.candidateIds.map((id) => ({
    id,
    name: state.last?.products.find((item) => item.id === id)?.name ?? null,
    status:
      state.last?.evaluations.find((item) => item.product.id === id)?.status ??
      "UNKNOWN",
    selected: packet.selectedIds.includes(id),
  }));
  const questions = [
    ...new Set([
      ...packet.pending.map((item) => item.text),
      ...(state.last?.resolution?.open ?? []).flatMap(
        (key) => labelFor(key) ?? [],
      ),
    ]),
  ];
  function save() {
    download(
      new Blob(
        [
          JSON.stringify(
            { ...packet, candidates: products, openQuestions: questions },
            null,
            2,
          ),
        ],
        { type: "application/json;charset=utf-8" },
      ),
      "softline-handoff.json",
    );
  }
  return (
    <section
      className="result-section purchase"
      aria-label="Пакет для специалиста"
    >
      <div className="section-title">
        <CircleAlert size={20} aria-hidden />
        <h3>Пакет для специалиста</h3>
      </div>
      <p>
        <strong>{packet.summary}</strong>
      </p>
      <p className="muted small">
        {handoffLabels[packet.reason]}. Заявка ещё не отправлена.
      </p>
      <Requirements state={state} />
      {products.length > 0 && (
        <>
          <h4>Предложения</h4>
          <ul className="simple-list">
            {products.map((item) => (
              <li key={item.id}>
                {item.name ?? "Предложение " + item.id} ·{" "}
                {item.selected ? "Выбрано" : eligibility[item.status]}
              </li>
            ))}
          </ul>
        </>
      )}
      {questions.length > 0 && (
        <>
          <h4>Нерешённые вопросы</h4>
          <ul className="simple-list">
            {questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
        </>
      )}
      <button className="button secondary" onClick={save}>
        Сохранить пакет JSON
      </button>
    </section>
  );
}
