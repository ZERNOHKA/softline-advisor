import { Check, ChevronDown, Scale } from "lucide-react";
import type { Candidate } from "../../../packages/agent/contracts.js";
import { calendarDate, labelFor } from "./presentation";
import {
  eligibility,
  importantAttribute,
  priceText,
  type ProductView,
} from "./product-presentation";
import { SourceLink } from "./SourceLink";

function Attributes({ rows }: { rows: ProductView["attributes"] }) {
  return (
    <dl className="mini-specs">
      {rows.map((attr, i) => (
        <div key={attr.name + i}>
          <dt>{attr.name}</dt>
          <dd>
            {attr.value}
            {attr.unit && " " + attr.unit}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ProductCard({
  product,
  candidate,
  compare,
  compareDisabled,
  marked,
  select,
  disabled,
}: {
  product: ProductView;
  candidate?: Candidate | undefined;
  compare?: (() => void) | undefined;
  compareDisabled?: boolean;
  marked?: boolean;
  select?: (() => void) | undefined;
  disabled: boolean;
}) {
  const attrs = product.attributes.filter((attr) => attr.known && attr.value);
  const highlights = attrs
    .filter((attr) => importantAttribute.test(attr.name))
    .slice(0, 3);
  const good = candidate?.checks
    .filter((check) => check.status === "MATCH" && labelFor(check.key))
    .slice(0, 4);
  const open = candidate?.checks
    .filter(
      (check) =>
        check.mandatory && check.status !== "MATCH" && labelFor(check.key),
    )
    .slice(0, 6);
  const date = calendarDate(product.sourceDate);
  return (
    <article className="product-card" aria-label={"Предложение " + product.id}>
      {product.vendor && <p className="muted small vendor">{product.vendor}</p>}
      <h3>{product.name}</h3>
      {product.sku && <p className="muted small sku">Артикул {product.sku}</p>}
      <div className="price-block">
        <strong className="price">{priceText(product)}</strong>
        <span className="muted small">
          {product.available === true
            ? "Доступно по снимку"
            : product.available === false
              ? "Недоступно по снимку"
              : "Доступность уточняется"}
          {date ? " · " + date : ""}
        </span>
      </div>
      {highlights.length > 0 && <Attributes rows={highlights} />}
      {candidate && (
        <p
          className={
            "fit small " + (candidate.status === "MATCH" ? "positive" : "muted")
          }
        >
          {candidate.subject?.status === "RELEVANT" &&
          candidate.status === "UNKNOWN"
            ? "Подходит по назначению · требуется проверка условий"
            : eligibility[candidate.status]}
        </p>
      )}
      {(compare || select) && (
        <div className="card-actions">
          {compare && (
            <button
              className="button secondary compact"
              disabled={disabled || compareDisabled}
              aria-pressed={Boolean(marked)}
              onClick={compare}
            >
              {marked ? (
                <Check size={16} aria-hidden />
              ) : (
                <Scale size={16} aria-hidden />
              )}
              {marked ? "В сравнении" : "Сравнить"}
            </button>
          )}
          {select && (
            <button
              className="button primary compact"
              disabled={disabled}
              onClick={select}
            >
              Выбрать
            </button>
          )}
        </div>
      )}
      <details className="details">
        <summary>
          Подробнее <ChevronDown size={16} aria-hidden />
        </summary>
        {good?.length ? (
          <p className="small">
            <b>Подтверждено</b> ·{" "}
            {good.map((entry) => labelFor(entry.key)).join(", ")}
          </p>
        ) : null}
        {open?.length ? (
          <p className="small">
            <b>Требует проверки</b> ·{" "}
            {open.map((entry) => labelFor(entry.key)).join(", ")}
          </p>
        ) : null}
        {attrs.length ? <Attributes rows={attrs.slice(0, 24)} /> : null}
        <p className="muted small">ID предложения {product.id}</p>
        <SourceLink url={product.sourceUrl} />
      </details>
    </article>
  );
}
