import { ArrowUpRight, ChevronDown, FileSearch, Info } from "lucide-react";
import type { Response, State } from "../../../packages/agent/contracts.js";
import type { SessionKey } from "./api";
import { labelFor, offerCount } from "./presentation";
import { ProductCard } from "./ProductCard";
import { Requirements } from "./Requirements";
import { ComparisonTable } from "./ComparisonTable";
import { Purchase } from "./Purchase";
import { HandoffPanel } from "./HandoffPanel";
import { SourceLink } from "./SourceLink";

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
