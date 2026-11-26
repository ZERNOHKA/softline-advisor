import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  FileCheck2,
  FileSearch,
  Info,
  Scale,
  Check,
} from "lucide-react";
import type {
  Candidate,
  Comparison,
  Handoff,
  Response,
  State,
} from "../../../packages/agent/contracts.js";
import { useState } from "react";
import { api, friendlyError, type Offer, type SessionKey } from "./api";
import { download } from "./download";
import {
  calendarDate,
  evidenceValue,
  labelFor,
  money,
  presentValue,
  safeLink,
} from "./presentation";

type ProductView = Pick<
  Offer,
  | "id"
  | "name"
  | "vendor"
  | "sku"
  | "available"
  | "priceMinor"
  | "currency"
  | "attributes"
  | "sourceUrl"
> & {
  priceStatus: string;
  sourceDate?: string | null;
};

export function SourceLink({
  url,
  children = "Открыть источник",
}: {
  url?: string | null | undefined;
  children?: string;
}) {
  const href = safeLink(url);
  return href ? (
    <a
      className="source-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <ArrowUpRight size={15} aria-hidden />
    </a>
  ) : null;
}

export function offerCount(count: number) {
  const remainder = count % 100;
  return (
    count +
    " " +
    (remainder >= 11 && remainder <= 14
      ? "предложений"
      : count % 10 === 1
        ? "предложение"
        : count % 10 >= 2 && count % 10 <= 4
          ? "предложения"
          : "предложений")
  );
}

const importantAttribute =
  /редакция|срок действия|тип лицензии|модель лицензирования|поставки|совместимая архитектура|до$/iu;
const eligibility = {
  MATCH: "Проверенные требования совпадают",
  UNKNOWN: "Требуется проверка",
  CONFLICT: "Условия противоречат друг другу",
  MISMATCH: "Не соответствует требованиям",
};
function priceText(product: ProductView) {
  return product.priceMinor !== null &&
    product.currency &&
    product.priceStatus.toUpperCase() === "LISTED"
    ? money(product.priceMinor, product.currency)
    : product.priceStatus.toUpperCase() === "SOURCE_ZERO"
      ? "Цена по запросу"
      : "Цена требует уточнения";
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
      {highlights.length > 0 && (
        <dl className="mini-specs">
          {highlights.map((attr, i) => (
            <div key={attr.name + i}>
              <dt>{attr.name}</dt>
              <dd>
                {attr.value}
                {attr.unit && " " + attr.unit}
              </dd>
            </div>
          ))}
        </dl>
      )}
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
        {attrs.length ? (
          <dl className="mini-specs">
            {attrs.slice(0, 24).map((attr, i) => (
              <div key={attr.name + i}>
                <dt>{attr.name}</dt>
                <dd>
                  {attr.value}
                  {attr.unit && " " + attr.unit}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="muted small">ID предложения {product.id}</p>
        <SourceLink url={product.sourceUrl} />
      </details>
    </article>
  );
}

function Requirements({ state }: { state: State }) {
  const fields = Object.entries(state.fields).flatMap(([key, field]) => {
    const label = labelFor(key);
    return label ? [{ key, label, field }] : [];
  });
  if (!fields.length) return null;
  return (
    <section className="result-section">
      <h3>Требования</h3>
      <dl className="requirements">
        {fields.map(({ key, label, field }) => {
          const status = {
            CLIENT: "Указано вами",
            CATALOG: "По каталогу",
            DOCUMENT: "По документу",
            ASSUMED: "Нужно подтвердить",
            UNKNOWN: "Неизвестно",
            CONFLICT: "Противоречие",
          }[field.origin];
          return (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                {field.value != null &&
                  (key === "category" && typeof field.value === "string"
                    ? (state.last?.products.find(
                        (p) => p.categoryId === field.value,
                      )?.categoryName ?? "Указана в каталоге")
                    : presentValue(
                        field.value,
                        key,
                        state.fields.currency?.value ?? undefined,
                      ))}
                <small
                  className={field.origin === "CONFLICT" ? "danger" : "muted"}
                >
                  {status}
                </small>
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function ComparisonTable({
  comparison,
  products,
  evaluations,
}: {
  comparison: Comparison;
  products: ProductView[];
  evaluations: Candidate[];
}) {
  const compared = comparison.offerIds.map((id) =>
    products.find((p) => p.id === id),
  );
  const primaryFields = [
    "price",
    "param:Редакция",
    "param:Срок действия",
    "param:Тип лицензии",
    "available",
  ];
  const rows = [
    ...primaryFields.map(
      (field) =>
        comparison.rows.find((row) => row.field === field) ?? {
          field,
          cells: [],
        },
    ),
    ...comparison.rows
      .filter(
        (row) =>
          !primaryFields.includes(row.field) &&
          row.field.startsWith("param:") &&
          importantAttribute.test(row.field) &&
          row.cells.some((cell) => cell.status === "CONFIRMED"),
      )
      .slice(0, 6),
  ];
  return (
    <section className="result-section comparison-section">
      <h3>Сравнение предложений</h3>
      <div
        className="table-scroll"
        role="region"
        aria-label="Таблица сравнения"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Параметр</th>
              {comparison.offerIds.map((id, index) => (
                <th key={id} scope="col">
                  {compared[index]?.name ?? "Предложение " + id}
                  <small>ID {id}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const cells = comparison.offerIds.map((id, index) => {
                const cell = row.cells.find((c) => c.offerId === id);
                const product = compared[index];
                if (row.field === "price" && product) return priceText(product);
                return cell?.status === "CONFIRMED"
                  ? [
                      ...new Set(
                        cell.evidence
                          .filter((item) => item.status === "CONFIRMED")
                          .map(evidenceValue),
                      ),
                    ].join(" · ") || "Не указано"
                  : "Не указано";
              });
              const different =
                new Set(
                  cells.filter(
                    (value) =>
                      ![
                        "Не указано",
                        "Цена по запросу",
                        "Цена требует уточнения",
                      ].includes(value),
                  ),
                ).size > 1;
              return (
                <tr
                  key={row.field}
                  className={different ? "difference" : undefined}
                >
                  <th scope="row">{labelFor(row.field)}</th>
                  {cells.map((value, i) => (
                    <td key={comparison.offerIds[i]}>{value}</td>
                  ))}
                </tr>
              );
            })}
            <tr>
              <th scope="row">Соответствие</th>
              {comparison.offerIds.map((id) => {
                const candidate = evaluations.find(
                  (entry) => entry.product.id === id,
                );
                return (
                  <td key={id}>
                    {candidate ? eligibility[candidate.status] : "Не проверено"}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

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

function Purchase({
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
                {money(line.unitPriceMinor, line.currency)}{" "}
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

function HandoffPanel({ state }: { state: State }) {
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

export function Results({
  state,
  session,
  picked,
  busy,
  onPick,
  compare,
  select,
  confirm,
  cancel,
  openCatalog,
}: {
  state: State | null;
  session: SessionKey | null;
  picked: string[];
  busy: boolean;
  onPick: (id: string) => void;
  compare: () => void;
  select: (id: string) => void;
  confirm: () => void;
  cancel: () => void;
  openCatalog: () => void;
}) {
  const reply: Response | null = state?.last ?? null;
  const products = reply?.products ?? [];
  const evaluation = new Map(
    reply?.evaluations.map((item) => [item.product.id, item]),
  );
  const offerGroups = products.some((item) => evaluation.get(item.id)?.subject)
    ? [
        {
          title: "Подтверждённые по требованиям",
          items: products.filter(
            (item) => evaluation.get(item.id)?.status === "MATCH",
          ),
        },
        {
          title: "Требуют проверки",
          items: products.filter(
            (item) => evaluation.get(item.id)?.status !== "MATCH",
          ),
        },
      ].filter((group) => group.items.length)
    : [{ title: "", items: products }];
  const topics = reply?.knowledge?.confirmed ?? [];
  const open = [
    ...new Set((reply?.resolution?.open ?? []).map(labelFor).filter(Boolean)),
  ];
  const hasDetails =
    products.length > 0 ||
    (!!state &&
      (Object.keys(state.fields).length > 0 ||
        !!state.proposal ||
        !!state.quote ||
        !!state.handoff ||
        topics.length > 0 ||
        open.length > 0));
  return (
    <>
      <div className="panel-heading">
        <h2>Подбор</h2>
        <p>
          {products.length
            ? offerCount(products.length)
            : "Результаты и требования"}
        </p>
      </div>
      {!hasDetails ? (
        <div className="empty-results">
          <div className="empty-card">
            <FileSearch aria-hidden size={46} strokeWidth={1.45} />
            <h3>Здесь появятся предложения</h3>
            <p>Найдите продукт или опишите задачу в диалоге.</p>
          </div>
          <div className="catalog-tip">
            <Info size={20} aria-hidden />
            <div>
              <b>Каталог работает без модели</b>
              <p>Проверьте цену и доступность по снимку.</p>
              <button className="button text-button" onClick={openCatalog}>
                Открыть каталог <ArrowUpRight size={15} aria-hidden />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="results-content">
          {state && (
            <Purchase
              key={state.proposal?.id ?? "none"}
              state={state}
              session={session}
              busy={busy}
              confirm={confirm}
              cancel={cancel}
            />
          )}
          {reply?.comparison && (
            <ComparisonTable
              comparison={reply.comparison}
              products={products}
              evaluations={reply.evaluations}
            />
          )}
          {products.length > 0 && (
            <section className="result-section offers" aria-label="Предложения">
              {picked.length > 0 && (
                <div className="compare-bar">
                  <span>Для сравнения: {picked.length} из 3</span>
                  <button
                    className="button secondary compact"
                    disabled={busy || picked.length < 2}
                    onClick={compare}
                  >
                    Сравнить выбранные
                  </button>
                </div>
              )}
              {offerGroups.map((group) => (
                <div className="offers" key={group.title}>
                  {group.title && <h3>{group.title}</h3>}
                  {group.items.map((product) => (
                    <ProductCard
                      key={product.id}
                      product={product}
                      candidate={evaluation.get(product.id)}
                      compare={() => onPick(product.id)}
                      compareDisabled={
                        picked.length === 3 && !picked.includes(product.id)
                      }
                      marked={picked.includes(product.id)}
                      select={
                        reply?.nextActions.includes("select") &&
                        evaluation.get(product.id)?.status === "MATCH"
                          ? () => select(product.id)
                          : undefined
                      }
                      disabled={busy}
                    />
                  ))}
                </div>
              ))}
            </section>
          )}
          {state && !state.handoff && <Requirements state={state} />}
          {reply?.needs?.length ? (
            <section className="result-section">
              <h3>Подбор по задачам</h3>
              <ul className="simple-list">
                {reply.needs.map((need, i) => (
                  <li key={need.purpose + i}>
                    {need.purpose}{" "}
                    <span className="muted">
                      ·{" "}
                      {need.candidateIds.length
                        ? offerCount(need.candidateIds.length)
                        : "Подходящие варианты уточняются"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {reply?.alternative && (
            <section className="result-section">
              <h3>Альтернативы</h3>
              {reply.alternative.anchorId && (
                <p className="muted small">
                  Исходное предложение {reply.alternative.anchorId}
                </p>
              )}
              <p className="muted small">Эквивалентность требует проверки.</p>
            </section>
          )}
          {open.length > 0 && (
            <section className="result-section">
              <h3>Требуется уточнить</h3>
              <ul className="simple-list">
                {open.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          )}
          {topics.length > 0 && (
            <section className="result-section">
              <h3>Источники ответа</h3>
              {topics.map((topic) => (
                <article className="knowledge" key={topic.chunkId}>
                  <b>{topic.heading}</b>
                  <p className="small">{topic.text}</p>
                  <SourceLink url={topic.url} />
                </article>
              ))}
            </section>
          )}
          {state?.handoff && <HandoffPanel state={state} />}
          {!!reply?.warnings.length && (
            <details className="details warnings">
              <summary>
                Ограничения <ChevronDown size={16} aria-hidden />
              </summary>
              <ul className="simple-list">
                {reply.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
