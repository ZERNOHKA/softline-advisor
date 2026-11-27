import express, {
  type Response,
  type Request,
  type ErrorRequestHandler,
} from "express";
import { z } from "zod";
import type { Agent } from "../../packages/agent/core.js";
import { messageInput } from "../../packages/agent/contracts.js";
import { AgentError } from "../../packages/agent/provider.js";
import { renderQuotePdf } from "./quote-pdf.js";

const sessionId = z.uuid();
function credentials(req: Request) {
  const token = req
    .get("authorization")
    ?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) throw new AgentError("SESSION_NOT_FOUND", 404);
  return [sessionId.parse(req.params.id), token] as const;
}
function body(res: Response, state: unknown) {
  res.json({ state });
}

export function agentRoutes(
  agent: Agent,
  traceEnabled: boolean,
  publicDemo = false,
) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(express.json({ limit: "20kb", strict: true }));
  router.get("/status", (_req, res) =>
    res.json({
      status: agent.provider ? "READY" : "LLM_NOT_CONFIGURED",
      mode: agent.provider?.mode ?? "disabled",
      diagnostics: traceEnabled,
      ...(publicDemo ? { demo: true } : {}),
    }),
  );
  router.post("/sessions", (_req, res) => {
    res.status(201).json(agent.sessions.create());
  });
  router.get("/sessions/:id", (req, res) =>
    body(res, agent.read(...credentials(req)).state),
  );
  router.post("/sessions/:id/messages", async (req, res) => {
    const input = messageInput.parse(req.body);
    const requestId = req.get("Idempotency-Key");
    res.json(
      await agent.send(
        ...credentials(req),
        input,
        requestId === undefined ? undefined : z.uuid().parse(requestId),
      ),
    );
  });
  router.post("/sessions/:id/quote/:proposalId/pdf", async (req, res) => {
    const key = credentials(req);
    const proposalId = z.uuid().parse(req.params.proposalId);
    const { customer } = z
      .strictObject({ customer: z.string().trim().min(1).max(150).optional() })
      .parse(req.body ?? {});
    function currentDraft() {
      const { state } = agent.read(...key);
      if (
        !state.proposal?.confirmed ||
        state.proposal.id !== proposalId ||
        !state.quote ||
        state.quote.proposalId !== proposalId
      )
        throw new AgentError("QUOTE_NOT_CURRENT", 409);
      return state.quote;
    }
    const quote = currentDraft();
    const bytes = await renderQuotePdf(
      quote,
      publicDemo ? undefined : customer,
    ).catch(() => {
      throw new AgentError("QUOTE_EXPORT_UNAVAILABLE", 503);
    });
    currentDraft();
    res
      .set({
        "Content-Type": "application/pdf",
        "Content-Disposition":
          'attachment; filename="quote-' + proposalId + '.pdf"',
        "X-Content-Type-Options": "nosniff",
      })
      .send(bytes);
  });
  router.get("/sessions/:id/trace", (req, res) => {
    if (!traceEnabled) {
      res.status(404).json({ error: "route_not_found" });
      return;
    }
    const { trace } = agent.sessions.read(...credentials(req));
    res.json({ events: trace });
  });
  router.post("/sessions/:id/reset", (req, res) =>
    body(res, agent.sessions.reset(...credentials(req))),
  );
  const errors: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof AgentError) {
      const message =
        err.code === "LLM_NOT_CONFIGURED"
          ? "Доступен ограниченный поиск по артикулу или ID. Для подбора нужна подключённая модель."
          : err.code === "LLM_RATE_LIMIT" || err.code === "LLM_QUEUE_FULL"
            ? "Сервис модели занят. Повторите запрос позже."
            : err.code === "LLM_DEADLINE" || err.code === "LLM_TIMEOUT"
              ? "Модель не ответила за отведённое время. Повторите запрос."
              : err.code === "TURN_TIMEOUT" || err.code === "TOOL_TIMEOUT"
                ? "Поиск не завершился за отведённое время. Повторите запрос."
                : err.code.startsWith("LLM_")
                  ? "Сервис модели не смог обработать запрос. Повторите запрос позже."
                  : undefined;
      res
        .status(err.status)
        .json({ error: err.code, ...(message ? { message } : {}) });
      return;
    }
    if (
      err instanceof z.ZodError ||
      err instanceof URIError ||
      (err instanceof SyntaxError && "status" in err)
    ) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    if (err?.status === 413) {
      res.status(413).json({ error: "request_too_large" });
      return;
    }
    res.status(500).json({ error: "agent_error" });
  };
  router.use(errors);
  return router;
}
