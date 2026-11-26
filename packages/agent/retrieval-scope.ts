import type { DatabaseSync } from "node:sqlite";
import { normalize } from "../core/input.js";

// Catalogue category names are used as retrieval hints. They do not establish fit.
export function retrievalScope(db: DatabaseSync, task: string, query: string) {
  const text = normalize(task + " " + query);
  let category: string;
  let broad: boolean;
  if (
    /(защит|безопас|антивирус).*(почт|exchange)|(почт|exchange).*(защит|безопас)/u.test(
      text,
    )
  ) {
    category = "%security для почтовых серверов%";
    broad = false;
  } else if (
    /(защит|безопас|антивирус).*(файл|хранилищ)|(файл|хранилищ).*(защит|безопас)/u.test(
      text,
    )
  ) {
    category = "%security для систем хранения данных%";
    broad = false;
  } else if (
    /антивирус|endpoint|(?:защит|безопас).*(устройств|компьютер|рабоч|вирус)/u.test(
      text,
    )
  ) {
    category = "антивирусы для организаций";
    broad = false;
  } else if (
    /офисн|электронн.{0,8}таблиц|(?:работ|редактир).{0,16}таблиц/u.test(text)
  ) {
    category = "офисные программы";
    broad = true;
  } else if (
    /настольн.{0,6}ос|операционн.{0,6}систем|\bwindows\s+\d+/u.test(text)
  ) {
    category = "операционные системы";
    broad = true;
  } else return [];
  return db
    .prepare(
      "SELECT id FROM categories WHERE name_norm LIKE ? ORDER BY length(name_norm), id LIMIT 2",
    )
    .all(category)
    .map((row) => ({ category: String(row.id), broad }));
}
