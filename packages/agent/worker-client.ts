import { Worker } from "node:worker_threads";
import type { Response, State, Trace } from "./contracts.js";
import type { Decision } from "./decision.js";
import { AgentError } from "./provider.js";

export type WorkerResult =
  | { type: "tool"; active: boolean }
  | { type: "result"; reply: Response; state: State; events: Trace[] }
  | { type: "error"; code: string; status: number; events: Trace[] };

export function decideInWorker(
  catalog: string,
  job: Decision,
  knowledgePath?: string,
  remainingMs = 8000,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
      workerData: { catalog, job, knowledgePath },
      env: {},
      execArgv: [],
    });
    let toolTimer: NodeJS.Timeout | undefined;
    function cleanup() {
      clearTimeout(deadline);
      clearTimeout(toolTimer);
      void worker.terminate();
    }
    function failure(code: string, status = 503) {
      cleanup();
      reject(new AgentError(code, status));
    }
    const deadline = setTimeout(
      () => failure("TURN_TIMEOUT"),
      Math.min(8000, remainingMs),
    );
    worker.on("message", (result: WorkerResult) => {
      if (result.type === "tool") {
        clearTimeout(toolTimer);
        if (result.active)
          toolTimer = setTimeout(() => failure("TOOL_TIMEOUT"), 1750);
        return;
      }
      job.events.splice(0, job.events.length, ...result.events);
      if (result.type === "error") {
        failure(result.code, result.status);
        return;
      }
      Object.assign(job.state, result.state);
      cleanup();
      resolve(result.reply);
    });
    worker.once("error", () => failure("TOOL_WORKER_ERROR", 502));
    worker.once("exit", (code) => {
      if (code !== 0) failure("TOOL_WORKER_ERROR", 502);
    });
  });
}
