import { useEffect, useRef, useState } from "react";
import type { Input, State } from "../../../packages/agent/contracts.js";
import {
  api,
  ApiError,
  type AgentStatus,
  type SessionKey,
  type Turn,
} from "./api";

const storageKey = "softline-advisor.session";
function loadSession(): SessionKey | null {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem(storageKey) ?? "null",
    ) as SessionKey | null;
    return saved &&
      /^[a-f0-9-]{36}$/i.test(saved.id) &&
      /^[A-Za-z0-9_-]{43}$/.test(saved.token)
      ? saved
      : null;
  } catch {
    return null;
  }
}
function saveSession(value: SessionKey | null) {
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current tab can continue in memory if storage is unavailable.
  }
}
function missingSession(error: unknown) {
  return error instanceof ApiError && error.code === "SESSION_NOT_FOUND";
}

export function useAdvisor() {
  const [session, setSession] = useState<SessionKey | null>(loadSession);
  const [state, setState] = useState<State | null>(null);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState<Turn | null>(null);
  const [busy, setBusy] = useState<"start" | "send" | "reset" | null>("start");
  const [pending, setPending] = useState<Input | null>(null);
  const running = useRef(false);

  async function start(saved: SessionKey | null) {
    if (saved !== null) {
      try {
        const current = await api.read(saved);
        setState(current.state);
        return saved;
      } catch (e) {
        if (!missingSession(e)) throw e;
        saveSession(null);
        setSession(null);
      }
    }
    const { id, token, state: fresh } = await api.create();
    const key = { id, token };
    saveSession(key);
    setSession(key);
    setState(fresh);
    return key;
  }

  useEffect(() => {
    void api.status().then(setStatus, () => setStatus(null));
    running.current = true;
    void start(loadSession())
      .catch(setError)
      .finally(() => {
        running.current = false;
        setBusy(null);
      });
  }, []);

  async function send(input: Input, previous?: Turn) {
    if (running.current) return false;
    running.current = true;
    setBusy("send");
    setPending(input);
    setError(null);
    const turn = previous ?? { input, id: crypto.randomUUID() };
    let key = session;
    try {
      key ??= await start(null);
      const result = await api.send(key, turn);
      setState(result.state);
      setRetry(null);
      return true;
    } catch (e) {
      setError(e);
      const conflict =
        e instanceof ApiError &&
        e.status === 409 &&
        e.code !== "TURN_IN_PROGRESS";
      if (missingSession(e)) {
        saveSession(null);
        setSession(null);
      } else if (key && conflict) {
        // A stale confirmation must be reviewed again rather than replayed.
        await api.read(key).then(
          ({ state: current }) => setState(current),
          () => undefined,
        );
      }
      setRetry(
        conflict || (missingSession(e) && "action" in input) ? null : turn,
      );
      return false;
    } finally {
      running.current = false;
      setBusy(null);
      setPending(null);
    }
  }

  async function reset() {
    if (running.current) return false;
    running.current = true;
    setBusy("reset");
    setError(null);
    try {
      if (!session) await start(null);
      else {
        try {
          setState((await api.reset(session)).state);
        } catch (e) {
          if (!missingSession(e)) throw e;
          await start(null);
        }
      }
      setRetry(null);
      return true;
    } catch (e) {
      setError(e);
      setRetry(null);
      return false;
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  return { session, state, status, error, retry, busy, pending, send, reset };
}
