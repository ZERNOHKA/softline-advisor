import {
  ArrowRight,
  CircleAlert,
  Grid2X2,
  MessageCircle,
  Plus,
  RotateCcw,
  Terminal,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { Input } from "../../../packages/agent/contracts.js";
import { demoFollowUp } from "../../../packages/agent/demo-scenarios.js";
import { friendlyError, type Turn } from "./api";
import { useAdvisor } from "./useAdvisor";
import { Catalog } from "./Catalog";
import { Diagnostics } from "./Diagnostics";
import { labelFor, offerCount } from "./presentation";
import { Results } from "./Results";
import { Welcome } from "./Welcome";
import { ChatComposer } from "./ChatComposer";

export function App() {
  const advisor = useAdvisor();
  const { state, pending, busy, error, retry, status } = advisor;
  const [view, setView] = useState<"advisor" | "catalog" | "diagnostics">(
    "advisor",
  );
  const [mobilePanel, setMobilePanel] = useState<"chat" | "results">("chat");
  const [draft, setDraft] = useState("");
  const [catalogSeed, setCatalogSeed] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const history = state?.history;
  const reply = state?.last;
  const hasMessages = Boolean(history?.length || pending || error);
  const productCount = reply?.products.length ?? 0;
  const chosen = picked.filter((id) =>
    reply?.products.some((product) => product.id === id),
  );
  const active = Boolean(busy);
  useEffect(() => {
    const scroller = list.current;
    if (scroller && mobilePanel === "chat")
      scroller.scrollTop = scroller.scrollHeight;
  }, [history, pending, error, mobilePanel, view]);

  function updateDraft(value: string) {
    setDraft(value);
  }
  async function dispatch(command: Input, reuse?: Turn) {
    const sent = "text" in command ? command.text : null;
    if (sent) setDraft(sent);
    if (await advisor.send(command, reuse)) {
      if (sent) setDraft("");
      setPicked([]);
    } else {
      setMobilePanel("chat");
    }
  }
  function sendText(text: string) {
    if (active || !text.trim()) return;
    const reuse =
      retry && "text" in retry.input && retry.input.text === text.trim()
        ? retry
        : undefined;
    void dispatch({ text: text.trim() }, reuse);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendText(draft);
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      sendText(draft);
    }
  }
  function onPick(id: string) {
    setPicked((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : current.filter((item) =>
              reply?.products.some((product) => product.id === item),
            ).length < 3
          ? [
              ...current.filter((item) =>
                reply?.products.some((product) => product.id === item),
              ),
              id,
            ]
          : current,
    );
  }
  function compare() {
    if (chosen.length < 2) return;
    sendText(
      "Сравните карточки " +
        chosen.map((id) => "ID " + id).join(", ") +
        " по цене и редакции.",
    );
  }
  function select(id: string) {
    void dispatch({ action: { type: "select", offerIds: [id] } });
  }
  function confirm() {
    const selection = state?.proposal;
    if (selection)
      void dispatch({
        action: {
          type: "confirm",
          offerIds: selection.ids,
          proposalId: selection.id,
        },
      });
  }
  async function reset() {
    if (!(await advisor.reset())) return;
    updateDraft("");
    setPicked([]);
    setMobilePanel("chat");
    setView("advisor");
  }
  function openCatalog(fromError = false) {
    if (fromError) setCatalogSeed(draft.slice(0, 256));
    setView("catalog");
  }
  const statusText =
    busy === "start"
      ? "Подключаем сессию"
      : status?.status === "READY"
        ? "Готов к запросам"
        : status?.status === "LLM_NOT_CONFIGURED"
          ? "Доступен поиск по каталогу"
          : "Статус сервиса недоступен";

  return (
    <>
      <a className="skip-link" href="#workspace">
        К рабочей области
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-icon">
              <MessageCircle size={24} strokeWidth={1.8} aria-hidden />
            </span>
            <div>
              <h1>Softline Advisor</h1>
              <p>Помощник по выбору IT-решений</p>
            </div>
          </div>
          <nav aria-label="Разделы приложения">
            <button
              className="nav-button"
              aria-current={view === "advisor" ? "page" : undefined}
              onClick={() => setView("advisor")}
            >
              <MessageCircle size={17} aria-hidden />
              Консультант
            </button>
            <button
              className="nav-button"
              aria-current={view === "catalog" ? "page" : undefined}
              onClick={() => openCatalog()}
            >
              <Grid2X2 size={16} aria-hidden />
              Каталог
            </button>
          </nav>
          <button
            className="button new-dialog"
            disabled={active}
            onClick={() => void reset()}
          >
            <Plus size={19} aria-hidden />
            <span>Новый диалог</span>
          </button>
        </div>
      </header>
      <main id="workspace" className={"workspace view-" + view}>
        {view === "advisor" && (
          <div className="mobile-switch" aria-label="Панели консультанта">
            <button
              aria-pressed={mobilePanel === "chat"}
              onClick={() => setMobilePanel("chat")}
            >
              Диалог
            </button>
            <button
              aria-pressed={mobilePanel === "results"}
              onClick={() => setMobilePanel("results")}
            >
              Подбор{productCount > 0 ? " · " + productCount : ""}
            </button>
          </div>
        )}
        <div
          className="advisor-grid"
          hidden={view !== "advisor"}
          data-mobile={mobilePanel}
        >
          <section className="panel chat" aria-label="Диалог">
            <div className="panel-heading">
              <h2>Диалог</h2>
              <p>
                <span
                  className={
                    "status-dot " + (status?.status === "READY" ? "ready" : "")
                  }
                />
                {statusText}
              </p>
            </div>
            <div
              className={"chat-body " + (hasMessages ? "" : "welcome-body")}
              ref={list}
            >
              {!hasMessages ? (
                <Welcome
                  disabled={active || !status}
                  modelReady={status?.status === "READY"}
                  send={sendText}
                  demo={status?.demo === true}
                />
              ) : (
                <>
                  <div
                    className="transcript"
                    aria-label="История сообщений"
                    role="log"
                  >
                    {history?.map((message, index) => (
                      <article
                        key={state!.turn + ":" + index}
                        className={"message " + message.role}
                      >
                        {message.role === "agent" && (
                          <span className="avatar">
                            <MessageCircle size={17} aria-hidden />
                          </span>
                        )}
                        <div>
                          <p className="message-label">
                            {message.role === "client" ? "Вы" : "Консультант"}
                          </p>
                          <p className="bubble">{message.text}</p>
                        </div>
                      </article>
                    ))}
                    {pending && "text" in pending && (
                      <article className="message client">
                        <div>
                          <p className="message-label">Вы</p>
                          <p className="bubble">{pending.text}</p>
                        </div>
                      </article>
                    )}
                  </div>
                  {busy === "send" && (
                    <div className="loading" role="status">
                      <span className="spinner" aria-hidden />
                      Обрабатываем запрос…
                    </div>
                  )}
                  {!active && productCount > 0 && (
                    <button
                      className="result-jump"
                      onClick={() => {
                        setMobilePanel("results");
                        requestAnimationFrame(() =>
                          document.getElementById("results-title")?.focus(),
                        );
                      }}
                    >
                      <Grid2X2 size={17} aria-hidden />
                      <span className="result-jump-copy">
                        <strong>{offerCount(productCount)} в подборе</strong>
                        <small>{reply?.products[0]?.name}</small>
                      </span>
                      <ArrowRight size={17} aria-hidden />
                    </button>
                  )}
                  {!active && !!reply?.questions.length && (
                    <div className="questions" aria-label="Уточняющие вопросы">
                      {reply.questions.map((question) => (
                        <div key={question.key} className="question">
                          <strong>{question.text}</strong>
                          <p className="muted small">{question.reason}</p>
                          <div>
                            <button
                              className="button secondary compact"
                              onClick={() => {
                                input.current?.focus();
                              }}
                            >
                              Ответить
                            </button>
                            <button
                              className="button text-button compact"
                              onClick={() =>
                                sendText(
                                  "Не знаю: " +
                                    (labelFor(question.key) ?? question.text),
                                )
                              }
                            >
                              Не знаю
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {!!error && !active && (
                    <div className="provider-error" role="alert">
                      <CircleAlert size={20} aria-hidden />
                      <div>
                        <strong>Запрос не завершился</strong>
                        <p>{friendlyError(error)}</p>
                        <div className="error-actions">
                          {retry && (
                            <button
                              className="button secondary compact"
                              onClick={() => void dispatch(retry.input, retry)}
                            >
                              <RotateCcw size={16} aria-hidden />
                              Повторить запрос
                            </button>
                          )}
                          <button
                            className="button text-button compact"
                            onClick={() => openCatalog(true)}
                          >
                            Открыть каталог
                            <ArrowRight size={16} aria-hidden />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
            <ChatComposer
              demo={status?.demo === true}
              allowDemoFollowUp={
                status?.status === "READY" &&
                state?.primary === "PRODUCT_RECOMMENDATION"
              }
              allowHandoff={Boolean(
                reply?.nextActions.includes("handoff") &&
                state?.turn &&
                !state.handoff,
              )}
              active={active}
              draft={draft}
              inputRef={input}
              submit={submit}
              onKey={onKey}
              onChange={updateDraft}
              onDemoFollowUp={() => sendText(demoFollowUp)}
              onHandoff={() => void dispatch({ action: { type: "handoff" } })}
            />
          </section>
          <section
            className="panel results"
            id="results-title"
            tabIndex={-1}
            aria-label="Результаты подбора"
          >
            <Results
              state={state}
              session={advisor.session}
              picked={chosen}
              busy={active}
              onPick={onPick}
              compare={compare}
              select={select}
              confirm={confirm}
              cancel={() => {
                if (state?.proposal)
                  void dispatch({
                    action: { type: "cancel", proposalId: state.proposal.id },
                  });
              }}
              openCatalog={() => openCatalog()}
            />
          </section>
        </div>
        <div hidden={view !== "catalog"}>
          <Catalog
            key={catalogSeed}
            initialQuery={catalogSeed}
            back={() => setView("advisor")}
          />
        </div>
        {view === "diagnostics" &&
          status?.diagnostics &&
          state &&
          advisor.session && (
            <Diagnostics session={advisor.session} state={state} />
          )}
      </main>
      <footer className="footer">
        <span>Конкурсный прототип</span>
        {status?.diagnostics && advisor.session && state ? (
          <button
            className="button text-button"
            onClick={() =>
              setView(view === "diagnostics" ? "advisor" : "diagnostics")
            }
          >
            <Terminal size={15} aria-hidden />
            {view === "diagnostics"
              ? "Вернуться к консультанту"
              : "Диагностика"}
          </button>
        ) : null}
      </footer>
    </>
  );
}
