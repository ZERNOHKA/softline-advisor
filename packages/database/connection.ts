import { DatabaseSync } from "node:sqlite";

export function openCatalog(file: string) {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=3000");
    if (
      db.prepare("PRAGMA application_id").get()?.application_id !==
        1397506372 ||
      db.prepare("PRAGMA user_version").get()?.user_version !== 2
    )
      throw new Error("catalog_schema");
    db.prepare(
      "SELECT rowid FROM offer_fts WHERE offer_fts MATCH ? LIMIT 1",
    ).get("probe");
    if (!db.prepare("SELECT 1 FROM catalog_state").get())
      throw new Error("catalog_unavailable");
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

export function snapshot<T>(db: DatabaseSync, read: () => T): T {
  db.exec("BEGIN");
  try {
    const result = read();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
