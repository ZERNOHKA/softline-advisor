import { resolve } from "node:path";
import { once } from "node:events";
import { createApp } from "../../dist/apps/api/app.js";
import { Agent } from "../../dist/packages/agent/core.js";
import { AgentError } from "../../dist/packages/agent/provider.js";
import { Sessions } from "../../dist/packages/agent/store.js";
import { openCatalog } from "../../dist/packages/database/connection.js";
import { TestProvider } from "../../dist/tests/agent-fixtures.js";

export default async function setup() {
  const catalogPath = resolve(
    process.env.CATALOG_DB ?? "data/processed/catalog.sqlite",
  );
  const db = openCatalog(catalogPath);
  const sessions = new Sessions(":memory:");
  const failures = new Set();
  const provider = new TestProvider((text, state) => {
    if (text === "Покажите <i>пример</i>.") return { primary: "OUT_OF_SCOPE" };
    if (text === "Уточнение: теперь нужно 25 устройств.")
      return { primary: "CLARIFICATION", set: { devices: 25 } };
    if (
      text ===
      "Чем защитить 35 офисных компьютеров от вирусов? Один филиал, Windows 11."
    ) {
      if (!failures.has(state.id)) {
        failures.add(state.id);
        throw new AgentError("LLM_DEADLINE", 503, 1);
      }
      return {
        primary: "PRODUCT_RECOMMENDATION",
        set: {
          purpose: "защита рабочих станций",
          devices: 35,
          os: "Windows 11",
        },
      };
    }
    throw new AgentError("LLM_UNAVAILABLE", 503, 1);
  });
  const agent = new Agent(db, sessions, provider, catalogPath);
  const server = createApp(db, agent, false, resolve("dist/web")).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  process.env.STAGE04_TEST_URL = "http://127.0.0.1:" + server.address().port;
  return async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    sessions.close();
    db.close();
  };
}
