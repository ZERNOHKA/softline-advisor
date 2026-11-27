import { Check, FileCheck2, Info } from "lucide-react";
import { useState } from "react";
import type { State } from "../../../packages/agent/contracts.js";
import { api, friendlyError, type SessionKey } from "./api";
import { download } from "./download";
import { formatMoney } from "./presentation";
import { SourceLink } from "./SourceLink";

export function Purchase({
  state,
  session,
  busy,
  confirm,
  cancel,
}: {
  state: State;
  session: SessionKey | null;
  busy: boolean;
  confirm: () => void;
  cancel: () => void;
}) {
  const { proposal, quote } = state;
  const [customer, setCustomer] = useState("");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  async function exportPdf() {
    if (!session || !quote || exporting) return;
    setExporting(true);
    setError("");
    try {
      const pdf = await api.quotePdf(
        session,
        quote.proposalId,
        customer.trim(),
      );
      download(pdf, "quote-" + quote.proposalId + ".pdf");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setExporting(false);
    }
  }
  if (quote)
    return (
      <section className="result-section purchase" aria-label="Черновик КП">
        <div className="section-title">
          <FileCheck2 size={19} aria-hidden />
          <h3>Черновик КП</h3>
        </div>
        <p className="muted small">
          Локальный черновик. Итоговую сумму и условия проверяет специалист.
        </p>
        <ul className="quote-lines">
          {quote.lines.map((line) => (
            <li key={line.offerId}>
              <strong>{line.name}</strong>
              <span>
                {formatMoney(line.unitPriceMinor, line.currency)}{" "}
                <small className="muted">за позицию по каталогу</small>
              </span>
              <SourceLink url={line.source.url} children="Источник цены" />
            </li>
          ))}
        </ul>
        <div className="note">
          <Info size={16} aria-hidden />
          <span>
            Количество лицензий, итоговая стоимость и условия поставки требуют
            подтверждения.
          </span>
        </div>
        <label className="quote-customer">
          Заказчик (необязательно)
          <input
            value={customer}
            onChange={(event) => setCustomer(event.target.value)}
            maxLength={150}
          />
        </label>
        <div className="card-actions">
          <button
            className="button primary"
            disabled={busy || exporting || !session}
            onClick={() => void exportPdf()}
          >
            {exporting ? "Готовим PDF…" : "Скачать PDF"}
          </button>
          <button
            className="button secondary"
            disabled={busy || exporting}
            onClick={cancel}
          >
            Отменить согласование
          </button>
        </div>
        {error && (
          <p className="muted small" role="alert">
            {error}
          </p>
        )}
      </section>
    );
  if (
    !proposal ||
    proposal.confirmed ||
    !state.last?.nextActions.includes("confirm")
  )
    return null;
  return (
    <section
      className="result-section purchase"
      aria-label="Подтверждение выбора"
    >
      <h3>Подтверждение выбора</h3>
      <ul className="quote-lines">
        {proposal.ids.map((id) => (
          <li key={id}>
            {state.last?.products.find((p) => p.id === id)?.name ??
              "Предложение " + id}
          </li>
        ))}
      </ul>
      <p className="muted small">
        После подтверждения появится локальный черновик КП.
      </p>
      <div className="card-actions">
        <button className="button primary" disabled={busy} onClick={confirm}>
          <Check size={17} aria-hidden />
          Подтвердить выбор
        </button>
        <button className="button secondary" disabled={busy} onClick={cancel}>
          Отменить согласование
        </button>
      </div>
    </section>
  );
}
