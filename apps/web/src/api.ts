import type {
  Input,
  Response,
  State,
  Trace,
} from "../../../packages/agent/contracts.js";
import type { search } from "../../../packages/core/search.js";

export type SessionKey = { id: string; token: string };
export type AgentStatus = {
  status: "READY" | "LLM_NOT_CONFIGURED";
  mode: string;
  diagnostics: boolean;
  demo?: true;
};
export type Turn = { input: Input; id: string };
export type SearchResult = ReturnType<typeof search>;
export type Offer = SearchResult["items"][number];

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status = 0,
  ) {
    super(code);
  }
}

async function responseFor(path: string, init: RequestInit = {}) {
  let response: globalThis.Response;
  try {
    response = await fetch(path, {
      ...init,
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    throw new ApiError("NETWORK");
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new ApiError(
      body &&
        typeof body === "object" &&
        "error" in body &&
        typeof body.error === "string"
        ? body.error
        : "HTTP_ERROR",
      response.status,
    );
  }
  return response;
}
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await responseFor(path, init);
  const body: unknown = await response.json().catch(() => null);
  if (body === null || typeof body !== "object")
    throw new ApiError("INVALID_RESPONSE", response.status);
  return body as T;
}

function sessionPath(session: SessionKey) {
  return "/api/agent/sessions/" + encodeURIComponent(session.id);
}
function bearer(session: SessionKey) {
  return { Authorization: "Bearer " + session.token };
}

export const api = {
  status: () => request<AgentStatus>("/api/agent/status"),
  create: () =>
    request<SessionKey & { state: State }>("/api/agent/sessions", {
      method: "POST",
    }),
  read: (session: SessionKey) =>
    request<{ state: State }>(sessionPath(session), {
      headers: bearer(session),
    }),
  send: (session: SessionKey, turn: Turn) =>
    request<{ state: State; reply: Response }>(
      sessionPath(session) + "/messages",
      {
        method: "POST",
        headers: {
          ...bearer(session),
          "Content-Type": "application/json",
          "Idempotency-Key": turn.id,
        },
        body: JSON.stringify(turn.input),
      },
    ),
  reset: (session: SessionKey) =>
    request<{ state: State }>(sessionPath(session) + "/reset", {
      method: "POST",
      headers: bearer(session),
    }),
  trace: (session: SessionKey) =>
    request<{ events: Trace[] }>(sessionPath(session) + "/trace", {
      headers: bearer(session),
    }),
  quotePdf: async (
    session: SessionKey,
    proposalId: string,
    customer: string,
  ) => {
    const response = await responseFor(
      sessionPath(session) +
        "/quote/" +
        encodeURIComponent(proposalId) +
        "/pdf",
      {
        method: "POST",
        headers: { ...bearer(session), "Content-Type": "application/json" },
        body: JSON.stringify(customer ? { customer } : {}),
      },
    );
    if (
      response.headers.get("Content-Type")?.split(";")[0] !== "application/pdf"
    )
      throw new ApiError("QUOTE_EXPORT_UNAVAILABLE", response.status);
    return response.blob();
  },
  search: (q: string, page: number) =>
    request<SearchResult>(
      "/api/products/search?" +
        new URLSearchParams({ q, page: String(page), limit: "12" }),
    ),
};

export function friendlyError(error: unknown) {
  const code = error instanceof ApiError ? error.code : "";
  if (code === "LLM_DEMO_INPUT")
    return "Для подбора на демостенде используйте готовый пример и кнопку уточнения. Поиск по артикулу доступен в каталоге.";
  if (code === "LLM_DEMO_BUDGET")
    return "Бюджет модели на демостенде исчерпан. Каталог и сравнение доступны.";
  if (code === "DEMO_RATE_LIMIT")
    return "Достигнут лимит запросов демостенда. Попробуйте через минуту.";
  if (code === "NETWORK")
    return "Связь с сервером прервалась. Когда она восстановится, повторите запрос.";
  if (
    ["LLM_DEADLINE", "LLM_TIMEOUT", "TURN_TIMEOUT", "TOOL_TIMEOUT"].includes(
      code,
    )
  )
    return "Ответ занял слишком много времени. Повторите запрос или продолжите в каталоге.";
  if (code === "LLM_NOT_CONFIGURED")
    return "Консультант сейчас недоступен. Поиск по артикулу и каталог работают.";
  if (code === "QUOTE_NOT_CURRENT")
    return "Этот черновик устарел. Согласуйте позиции заново.";
  if (code === "QUOTE_EXPORT_UNAVAILABLE")
    return "Не удалось сформировать PDF. Черновик остаётся в диалоге.";
  if (
    ["LLM_RATE_LIMIT", "LLM_QUEUE_FULL", "AGENT_BUSY"].includes(code) ||
    (error instanceof ApiError && error.status === 429)
  )
    return "Сервис занят. Повторите запрос немного позже.";
  if (code === "TURN_IN_PROGRESS")
    return "Предыдущий запрос ещё обрабатывается. Повторите немного позже.";
  if (
    [
      "SESSION_CHANGED",
      "REQUEST_SUPERSEDED",
      "REQUEST_KEY_CONFLICT",
      "CONFIRMATION_REQUIRED",
      "OFFER_NOT_IN_CONTEXT",
      "OFFER_NOT_QUOTE_ELIGIBLE",
    ].includes(code)
  )
    return "Состояние диалога или выбор изменились. Проверьте актуальные предложения и повторите действие.";
  if (code === "SESSION_NOT_FOUND")
    return "Не удалось восстановить сессию. Ваш текст сохранён. Начните новый диалог.";
  if (code.startsWith("LLM_"))
    return "Консультант временно не смог ответить. Повторите запрос или откройте каталог.";
  return "Не удалось выполнить запрос. Попробуйте ещё раз.";
}
