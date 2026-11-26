import { parentPort, workerData } from "node:worker_threads";
import { openCatalog } from "../database/connection.js";
import { decide, type Decision } from "./decision.js";
import { AgentError } from "./provider.js";
import type { WorkerResult } from "./worker-client.js";

const { catalog, job, knowledgePath } = workerData as {
  catalog: string;
  job: Decision;
  knowledgePath?: string;
};
const send = (value: WorkerResult) => parentPort!.postMessage(value);
try {
  const db = openCatalog(catalog);
  try {
    const reply = decide(
      db,
      job,
      (active) => send({ type: "tool", active }),
      knowledgePath,
    );
    send({ type: "result", reply, state: job.state, events: job.events });
  } finally {
    db.close();
  }
} catch (e) {
  const error =
    e instanceof AgentError ? e : new AgentError("TOOL_WORKER_ERROR", 502);
  send({
    type: "error",
    code: error.code,
    status: error.status,
    events: job.events,
  });
}
