import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { State, Trace } from "./contracts.js";
import { AgentError } from "./provider.js";

const digest = (secret: string) =>
  createHash("sha256").update(secret).digest("hex");
type Receipt = { id: string; fingerprint: string };
export function fresh(id: string, revision = 0): State {
  return {
    id,
    revision,
    turn: 0,
    phase: "UNDERSTAND",
    primary: "UNKNOWN",
    secondary: [],
    fields: {},
    found: [],
    pending: [],
    asked: [],
    proposal: null,
    sourceHash: null,
    quote: null,
    handoff: null,
    last: null,
    history: [],
  };
}
export class Sessions {
  private db: DatabaseSync;
  private cleanup?: ReturnType<typeof setInterval>;
  constructor(
    path: string,
    private readonly idleTtlMs?: number,
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      const app = this.db
        .prepare("PRAGMA application_id")
        .get()?.application_id;
      if (
        app !== 1397506373 &&
        (app !== 0 ||
          this.db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get())
      )
        throw new Error("wrong_agent_database");
      this.db.exec(
        "PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;",
      );
      this.db.exec(
        "BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS agent_sessions (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, trace TEXT NOT NULL, updated_at TEXT NOT NULL); PRAGMA application_id=1397506373; COMMIT;",
      );
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS agent_turn_receipts (session_id TEXT NOT NULL REFERENCES agent_sessions(id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(session_id,request_id));",
      );
    } catch (e) {
      this.db.close();
      throw e;
    }
    if (idleTtlMs !== undefined)
      this.cleanup = setInterval(() => this.removeExpired(), 60_000).unref();
  }
  private cutoff() {
    return this.idleTtlMs === undefined
      ? null
      : new Date(Date.now() - this.idleTtlMs).toISOString();
  }
  private removeExpired() {
    const cutoff = this.cutoff();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          "DELETE FROM agent_turn_receipts WHERE session_id IN (SELECT id FROM agent_sessions WHERE updated_at <= ?)",
        )
        .run(cutoff);
      this.db
        .prepare("DELETE FROM agent_sessions WHERE updated_at <= ?")
        .run(cutoff);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    if (this.cleanup) clearInterval(this.cleanup);
    this.db.close();
  }
  create() {
    const id = randomUUID(),
      token = randomBytes(32).toString("base64url"),
      state = fresh(id);
    this.db
      .prepare("INSERT INTO agent_sessions VALUES(?,?,0,?,'[]',?)")
      .run(id, digest(token), JSON.stringify(state), new Date().toISOString());
    return { id, token, state };
  }
  read(id: string, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new AgentError("SESSION_NOT_FOUND", 404);
    const cutoff = this.cutoff();
    const row = this.db
      .prepare(
        "SELECT token_hash,state,trace FROM agent_sessions WHERE id=? AND (? IS NULL OR updated_at > ?)",
      )
      .get(id, cutoff, cutoff);
    if (
      !row ||
      !timingSafeEqual(
        Buffer.from(String(row.token_hash), "hex"),
        Buffer.from(digest(token), "hex"),
      )
    )
      throw new AgentError("SESSION_NOT_FOUND", 404);
    return {
      state: { ...fresh(id), ...(JSON.parse(String(row.state)) as State) },
      trace: JSON.parse(String(row.trace)) as Trace[],
    };
  }
  replay(state: State, receipt: Receipt) {
    const accepted = this.db
      .prepare(
        "SELECT fingerprint,revision FROM agent_turn_receipts WHERE session_id=? AND request_id=?",
      )
      .get(state.id, receipt.id);
    if (!accepted) return null;
    if (accepted.fingerprint !== receipt.fingerprint)
      throw new AgentError("REQUEST_KEY_CONFLICT", 409);
    if (accepted.revision !== state.revision || !state.last)
      throw new AgentError("REQUEST_SUPERSEDED", 409);
    return { state, reply: state.last };
  }
  save(state: State, expected: number, trace: Trace[], receipt?: Receipt) {
    const next = { ...state, revision: expected + 1 };
    if (receipt) this.db.exec("BEGIN IMMEDIATE");
    try {
      const cutoff = this.cutoff();
      const result = this.db
        .prepare(
          "UPDATE agent_sessions SET revision=?,state=?,trace=?,updated_at=? WHERE id=? AND revision=? AND (? IS NULL OR updated_at > ?)",
        )
        .run(
          next.revision,
          JSON.stringify(next),
          JSON.stringify(trace.slice(-160)),
          new Date().toISOString(),
          state.id,
          expected,
          cutoff,
          cutoff,
        );
      if (result.changes !== 1) throw new AgentError("SESSION_CHANGED", 409);
      if (receipt) {
        this.db
          .prepare("INSERT INTO agent_turn_receipts VALUES(?,?,?,?)")
          .run(state.id, receipt.id, receipt.fingerprint, next.revision);
        this.db.exec("COMMIT");
      }
      return next;
    } catch (e) {
      if (receipt) this.db.exec("ROLLBACK");
      throw e;
    }
  }
  reset(id: string, token: string) {
    const { state } = this.read(id, token);
    return this.save(fresh(id), state.revision, []);
  }
}
