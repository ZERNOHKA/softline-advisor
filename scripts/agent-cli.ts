import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type {
  Response as AgentResponse,
  State,
  Trace,
} from "../packages/agent/contracts.js";

const port = process.env.PORT ?? "3000";
const base = new URL(process.env.AGENT_CLI_URL ?? "http://127.0.0.1:" + port);
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
  !["http:", "https:"].includes(base.protocol)
)
  throw new Error("CLI connects to loopback only");
let session: { id: string; token: string } | null = null;
async function call<T>(path: string, body?: unknown) {
  const res = await fetch(new URL("/api/agent" + path, base), {
    redirect: "error",
    signal: AbortSignal.timeout(190000),
    ...(body === undefined
      ? {}
      : { method: "POST", body: JSON.stringify(body) }),
    headers: {
      "Content-Type": "application/json",
      ...(session ? { Authorization: "Bearer " + session.token } : {}),
    },
  });
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error ?? "HTTP " + res.status);
  return payload as T;
}
const formatPrice = (price: number) =>
  new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2 }).format(
    price / 100,
  );
function print(reply: AgentResponse) {
  console.log(reply.phase + " · " + reply.text);
  for (const source of reply.knowledge?.confirmed ?? [])
    console.log(
      "  " + source.heading + " · " + source.url + " · " + source.observedAt,
    );
  for (const p of reply.products) {
    console.log(
      p.id,
      p.name,
      p.priceStatus === "LISTED" && p.priceMinor !== null
        ? formatPrice(p.priceMinor) + " " + p.currency
        : "Цена требует уточнения",
      p.available === null
        ? "Доступность неизвестна"
        : p.available
          ? "Доступно по фиду"
          : "Недоступно по фиду",
    );
    if (p.sourceUrl) console.log("  " + p.sourceUrl + " · " + p.sourceDate);
  }
  for (const q of reply.questions) console.log(q.text + " " + q.reason);
  for (const w of reply.warnings) console.log(w);
  if (reply.comparison)
    for (const row of reply.comparison.rows) {
      if (
        !row.cells.some((c) => c.evidence.some((e) => e.status === "CONFIRMED"))
      )
        continue;
      console.log(
        row.field,
        row.cells
          .map(
            (c) =>
              c.offerId +
              " " +
              (c.evidence
                .filter((e) => e.status === "CONFIRMED")
                .map((e) => String(e.rawValue) + (e.unit ? " " + e.unit : ""))
                .join(", ") || "неизвестно"),
          )
          .join(" | "),
      );
    }
  if (reply.quote) console.log(JSON.stringify(reply.quote, null, 2));
}
const terminal = createInterface({ input: stdin, output: stdout });
try {
  const status = await call<{ status: string; diagnostics: boolean }>(
    "/status",
  );
  console.log(status.status, "· /new /trace /reset /sources /quit");
  session = await call("/sessions", {});
  while (session) {
    const text = (await terminal.question("> ")).trim();
    if (text === "/quit") break;
    try {
      const path = "/sessions/" + session.id;
      if (text === "/new") session = await call("/sessions", {});
      else if (text === "/trace")
        console.log(
          JSON.stringify(
            (await call<{ events: Trace[] }>(path + "/trace")).events,
            null,
            2,
          ),
        );
      else if (text === "/reset") {
        await call(path + "/reset", {});
        console.log("Диалог сброшен.");
      } else if (text === "/sources")
        console.log(
          JSON.stringify(
            (await call<{ state: State }>(path)).state.last?.sources ?? [],
            null,
            2,
          ),
        );
      else if (text)
        print(
          (await call<{ reply: AgentResponse }>(path + "/messages", { text }))
            .reply,
        );
    } catch (e) {
      console.error(e instanceof Error ? e.message : "Ошибка запроса");
    }
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : "Ошибка подключения");
  process.exitCode = 1;
} finally {
  terminal.close();
}
