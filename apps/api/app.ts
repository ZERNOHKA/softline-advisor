import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  categoriesInput,
  normalize,
  searchInput,
  vendorsInput,
} from "../../packages/core/input.js";
import { product, search } from "../../packages/core/search.js";
import { snapshot } from "../../packages/database/connection.js";
import type { Agent } from "../../packages/agent/core.js";
import { agentRoutes } from "./agent.js";
import { demoRateLimits } from "./public-demo.js";

export function createApp(
  db: DatabaseSync,
  agent?: Agent,
  localDiagnostics = false,
  frontendPath?: string,
  publicDemo = false,
) {
  const app = express();
  app.disable("x-powered-by");
  app.set("query parser", "simple");
  if (publicDemo) app.use("/api", demoRateLimits());
  app.get("/api/health", (_req, res) => {
    const row = db.prepare("SELECT run_id FROM catalog_state").get();
    res
      .status(row ? 200 : 503)
      .json({ status: row ? "ok" : "unavailable", runId: row?.run_id ?? null });
  });
  app.get("/api/catalog/stats", (_req, res) =>
    res.json(
      db
        .prepare(
          "SELECT r.id AS runId,r.source_date AS sourceDate,r.finished_at AS importedAt,r.sha256,r.offers_seen AS offers," +
            "(SELECT count(*) FROM categories) AS categories,(SELECT count(*) FROM vendors) AS vendors," +
            "(SELECT count(*) FROM offers WHERE price_minor=0) AS sourceZeroPrices,(SELECT count(*) FROM offers WHERE price_minor IS NULL) AS unknownPrices " +
            "FROM import_runs r JOIN catalog_state s ON s.run_id=r.id",
        )
        .get(),
    ),
  );
  app.get("/api/products/search", (req, res) => {
    const input = searchInput.parse(req.query);
    res.json(snapshot(db, () => search(db, input)));
  });
  app.get("/api/products/:id", (req, res) => {
    const id = z.string().min(1).max(128).parse(req.params.id);
    const result = snapshot(db, () => product(db, id));
    if (result) res.json(result);
    else res.status(404).json({ error: "offer_not_found" });
  });
  for (const table of ["categories", "vendors"] as const) {
    app.get("/api/" + table, (req, res) => {
      const s =
        table === "categories"
          ? categoriesInput.parse(req.query)
          : vendorsInput.parse(req.query);
      const cond: string[] = [],
        args: SQLInputValue[] = [];
      if (s.q) {
        cond.push("instr(name_norm,?)>0");
        args.push(normalize(s.q));
      }
      if ("parent" in s && typeof s.parent === "string") {
        if (s.parent === "root") cond.push("parent_id IS NULL");
        else {
          cond.push("parent_id=?");
          args.push(s.parent);
        }
      }
      const where = cond.length ? " WHERE " + cond.join(" AND ") : "";
      const fields =
        table === "categories" ? "id,name,parent_id AS parentId" : "id,name";
      const rows = db
        .prepare(
          "SELECT " +
            fields +
            " FROM " +
            table +
            where +
            " ORDER BY name_norm,id LIMIT ? OFFSET ?",
        )
        .all(...args, s.limit + 1, (s.page - 1) * s.limit);
      res.json({
        items: rows.slice(0, s.limit),
        page: s.page,
        limit: s.limit,
        hasMore: rows.length > s.limit,
      });
    });
  }
  if (agent)
    app.use(
      "/api/agent",
      agentRoutes(agent, !publicDemo && localDiagnostics, publicDemo),
    );
  if (frontendPath) {
    app.use((_req, res, next) => {
      res.set({
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
      next();
    }, express.static(frontendPath));
  }
  app.use((_req, res) => res.status(404).json({ error: "route_not_found" }));
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) {
      _next(err);
      return;
    }
    if (err instanceof z.ZodError || err instanceof URIError) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    res.status(500).json({ error: "catalog_error" });
  };
  app.use(errors);
  return app;
}
