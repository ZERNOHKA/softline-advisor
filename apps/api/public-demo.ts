import type { RequestHandler } from "express";
import { z } from "zod";
import { AgentError } from "../../packages/agent/provider.js";

const windowMs = 60_000;
export const demoSessionIdleMs = 30 * 60_000;

export function demoModelBudget(value: string | undefined) {
  let left = z.coerce
    .number()
    .int()
    .min(0)
    .max(1000)
    .parse(value ?? 80);
  return () => {
    if (left === 0) throw new AgentError("LLM_DEMO_BUDGET", 429);
    left--;
  };
}

export function demoRateLimits(now = Date.now): RequestHandler {
  let start = now();
  let requests = 0;
  let sessions = 0;
  const peers = new Map<string, { requests: number; sessions: number }>();
  return (req, res, next) => {
    if (req.method === "GET" && req.path === "/health") {
      next();
      return;
    }
    const time = now();
    if (time - start >= windowMs) {
      start = time;
      requests = 0;
      sessions = 0;
      peers.clear();
    }
    const ip = req.socket.remoteAddress ?? "unknown";
    const peer = peers.get(ip) ?? { requests: 0, sessions: 0 };
    const create =
      req.method === "POST" && /^\/agent\/sessions\/?$/i.test(req.path);
    if (
      requests >= 120 ||
      peer.requests >= 45 ||
      (create && (sessions >= 20 || peer.sessions >= 5))
    ) {
      res.set(
        "Retry-After",
        String(Math.ceil((start + windowMs - time) / 1000)),
      );
      res.status(429).json({ error: "DEMO_RATE_LIMIT" });
      return;
    }
    peer.requests++;
    requests++;
    if (create) {
      peer.sessions++;
      sessions++;
    }
    peers.set(ip, peer);
    next();
  };
}
