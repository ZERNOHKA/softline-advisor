import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { openCatalog } from "../../packages/database/connection.js";
import { z } from "zod";
import { Agent } from "../../packages/agent/core.js";
import {
  AgentError,
  configureProvider,
} from "../../packages/agent/provider.js";
import { Sessions } from "../../packages/agent/store.js";
import { readTariff } from "../../packages/agent/metrics.js";
import { demoModelTexts } from "../../packages/agent/demo-scenarios.js";
import { activeSource } from "../../packages/agent/tools.js";
import { demoModelBudget, demoSessionIdleMs } from "./public-demo.js";
const port = z.coerce
  .number()
  .int()
  .min(0)
  .max(65535)
  .parse(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
try {
  const demo = process.env.DEMO_PUBLIC === "true";
  const catalogPath = resolve(
    demo
      ? "data/processed/demo/catalog.sqlite"
      : (process.env.CATALOG_DB ?? "data/processed/catalog.sqlite"),
  );
  const knowledgePath = resolve(
    demo
      ? "data/processed/demo/knowledge-disabled.sqlite"
      : (process.env.KNOWLEDGE_DB ?? "data/processed/knowledge.sqlite"),
  );
  const provider = configureProvider(
    process.env,
    demo
      ? {
          texts: demoModelTexts,
          consume: demoModelBudget(process.env.DEMO_LLM_MAX_CALLS),
        }
      : undefined,
  );
  const db = openCatalog(catalogPath);
  if (
    demo &&
    (activeSource(db).hash !==
      "f0de52aab765c4c46e92b824fb2fa0c501ec684b11e2aa1f116f5b2233a75d26" ||
      existsSync(knowledgePath))
  ) {
    db.close();
    throw new AgentError("DEMO_DATA_CONFIGURATION");
  }
  const sessions = new Sessions(
    demo
      ? ":memory:"
      : resolve(process.env.AGENT_DB ?? "data/processed/agent.sqlite"),
    demo ? demoSessionIdleMs : undefined,
  );
  const agent = new Agent(
    db,
    sessions,
    provider,
    catalogPath,
    knowledgePath,
    readTariff(process.env),
    demo,
  );
  const diagnostics =
    process.env.AGENT_TRACE_ENABLED === "true" &&
    ["127.0.0.1", "::1"].includes(host);
  const server = createServer(
    createApp(
      db,
      agent,
      diagnostics,
      resolve(import.meta.dirname, "../../web"),
      demo,
    ),
  );
  server.once("error", (e: NodeJS.ErrnoException) => {
    console.error("Listen failed", e.code ?? "network_error");
    db.close();
    sessions.close();
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const address = server.address() as AddressInfo;
    console.log("Softline Advisor http://" + host + ":" + address.port);
    console.log(
      agent.provider ? "Agent LLM configured" : "Agent LLM_NOT_CONFIGURED",
    );
  });
  const stop = () =>
    server.close(() => {
      db.close();
      sessions.close();
    });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (e) {
  console.error(
    e instanceof AgentError
      ? e.code
      : "Startup failed. Check the catalog, agent database and SQLite FTS5 support in Node 24.12+.",
  );
  process.exitCode = 1;
}
