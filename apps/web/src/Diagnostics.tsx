import { useEffect, useState } from "react";
import type { State, Trace } from "../../../packages/agent/contracts.js";
import { api, friendlyError, type SessionKey } from "./api";

export function Diagnostics({
  session,
  state,
}: {
  session: SessionKey;
  state: State;
}) {
  const [events, setEvents] = useState<Trace[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    void api.trace(session).then(
      (result) => {
        if (active) {
          setEvents(result.events);
          setError(null);
        }
      },
      (e: unknown) => {
        if (active) setError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [session, state.revision]);

  return (
    <section className="panel diagnostic">
      <div className="panel-heading">
        <h2>Диагностика</h2>
        <p>Локальная трассировка текущей сессии</p>
      </div>
      <div className="catalog-content">
        <dl className="requirements">
          <div>
            <dt>Намерение</dt>
            <dd>{state.primary}</dd>
          </div>
          <div>
            <dt>Состояние</dt>
            <dd>{state.phase}</dd>
          </div>
          <div>
            <dt>Кандидаты</dt>
            <dd>{state.found.join(", ") || "—"}</dd>
          </div>
          <div>
            <dt>Время обработки</dt>
            <dd>{state.metrics?.processingMs ?? "—"} мс</dd>
          </div>
          <div>
            <dt>Токены</dt>
            <dd>
              {state.metrics?.inputTokens ?? "—"} вход ·{" "}
              {state.metrics?.outputTokens ?? "—"} выход
            </dd>
          </div>
        </dl>
        {!!error && <p role="alert">{friendlyError(error)}</p>}
        <ol className="trace-list">
          {events
            .filter(
              (event) => event.tool || event.code || event.sources?.length,
            )
            .slice(-30)
            .reverse()
            .map((event, i) => (
              <li key={i}>
                <b>{event.tool ?? event.event}</b>{" "}
                {event.code && <span>{event.code}</span>}{" "}
                {event.candidate && <span>ID {event.candidate}</span>}{" "}
                {event.elapsedMs !== undefined && (
                  <span>{event.elapsedMs} мс</span>
                )}
                {event.sources?.length && (
                  <small>Источники {event.sources.join(", ")}</small>
                )}
              </li>
            ))}
        </ol>
      </div>
    </section>
  );
}
