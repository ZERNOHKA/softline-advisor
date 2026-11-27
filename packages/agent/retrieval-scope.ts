import type { DatabaseSync } from "node:sqlite";
import type { Card } from "./contracts.js";
import { normalize } from "../core/input.js";

const org = "Антивирусы для организаций";
const documents = "Программное обеспечение для работы с документами";
const definitions = {
  endpoint: {
    label: "Защита рабочих станций",
    roots: [org],
    family:
      /endpoint|desktop security|desktop protection|рабоч.{0,8}станц|для рабочих мест|business antivirus|cure(?:net|it)|антивирус для бизнеса/u,
  },
  mail: {
    label: "Защита почты",
    roots: [org, "Интернет и Сеть"],
    family:
      /почтов|mail security|email security|email protection|mailscan|anti spam|spamfighter|exchange security|security для microsoft office 365|security для microsoft exchange/u,
  },
  file: {
    label: "Защита файлового сервера",
    roots: [org],
    family: /file security|file server|файлов.{0,13}сервер/u,
  },
  storage: {
    label: "Защита хранилища",
    roots: [org, "Антивирусы для дома"],
    family:
      /систем.{0,10}хранен|защит.{0,10}хранилищ|storage security|security for storage/u,
  },
  office: {
    label: "Офисное ПО",
    roots: ["Офисные программы"],
    family:
      /офисн.{0,10}(?:по(?: |$)|пакет|программ)|(?:^| )microsoft (?:office|365)|libreoffice|onlyoffice|мой\s?офис|р7 офис|softmaker office|officesuite|mobioffice|ashampoo office|hancom office|wordperfect office/u,
  },
  dictionary: {
    label: "Словари и переводчики",
    roots: ["Словари", "Переводчики"],
    family: /словар|переводчик|lingvo|лингво|dictionary|promt/u,
  },
  os: {
    label: "Операционная система",
    roots: ["Операционные системы"],
    family:
      /операционн.{0,10}систем|windows (?:10|11)|astra linux|ред ос|альт рабочая станция|rosa fresh|роса хром|ос основа|(?:^| )linux unix/u,
  },
  archive: {
    label: "Электронный архив",
    roots: [documents],
    family: /электронн.{0,12}архив|архив электронн/u,
  },
  edms: {
    label: "Документооборот",
    roots: [documents, "Программное обеспечение для ведения дел"],
    family: /документооборот|управлен.{0,12}документ/u,
  },
  backup: {
    label: "Резервное копирование",
    roots: [
      "Программное обеспечение для резервного копирования",
      "Резервное копирование",
    ],
    family: /резервн.{0,15}копи|backup|б[эе]кап/u,
  },
  crypto: {
    label: "Криптографическая защита",
    roots: ["Антивирусы и безопасность"],
    family: /криптограф|криптозащит|криптопро|криптоарм|криптопровайдер/u,
  },
} as const;
export type Area = keyof typeof definitions;
export type SubjectStatus = "RELEVANT" | "IRRELEVANT" | "UNDETERMINED";
export type Subject = { area: Area; status: SubjectStatus; basis: string };
const areas = Object.keys(definitions) as Area[];
const security =
  /защит|прикрыть|антивирус|вирус|кибербезопас|anti virus|antivirus|security/u;
const mailObject = /почт|(?<!intelligence )\bexchange\b|mailbox/u;
const fileObject =
  /файлов.{0,13}сервер|file server|файл(?:ы|ов) на (?:\p{L}+ ){0,3}(?:сервер|шар[аеуы])|общ\p{L}* папк/u;
const mailAndFiles =
  /почт\p{L}* (?:и|а также) (?:общ\p{L}* )?файл(?:ы|ов)(?: |$)/u;
const endpointObject =
  /рабоч.{0,8}станц|офисн.{0,12}компьютер|компьютер|ноутбук|endpoint|(?:^| )пк(?: |$)/u;
const accessory =
  /media pack|медиа комплект|комплект разработчика|установочн.{0,14}комплект|техническ.{0,8}поддержк|техподдержк|обучен|пакет услуг/u;
const familyAreas = (text: string) =>
  areas.filter((area) => definitions[area].family.test(text));

export function inferAreas(task: string, named: string, raw: string): Area[] {
  const explicit = explicitAreas(raw);
  if (explicit.length) return explicit;
  const request = normalize(raw);
  if (definitions.backup.family.test(request))
    return inferAreaGroup(request, "", "", raw);
  return inferAreaGroup(
    normalize([task, named, raw].join(" ")),
    task,
    named,
    raw,
  );
}

export function explicitAreas(text: string): Area[] {
  const clauses = text.split(
    /[.!?;,\n]+|\s+(?:а?\s*также|плюс)\s+|\s+и\s+(?=(?:(?:отдельно|еще|ещё|нуж\p{L}*|делать|настро\p{L}*|организ\p{L}*|купить)\s+){0,4}(?:резервн|backup|б[эе]кап|антивирус|защит|копирован|(?:электронн\p{L}*\s+)?архив|документооборот))/iu,
  );
  if (clauses.length < 2) return [];
  const found = clauses.map((clause) =>
    inferAreaGroup(normalize(clause), "", "", clause),
  );
  const independent = found.filter((group) => group.length > 0);
  return independent.length > 1 ? [...new Set(independent.flat())] : [];
}

function inferAreaGroup(
  text: string,
  task: string,
  named: string,
  raw: string,
): Area[] {
  const backup = definitions.backup.family.test(text);
  if (backup && !security.test(text)) return ["backup"];
  if (security.test(text) || /\bexchange\b/u.test(text)) {
    const result: Area[] = [];
    if (mailObject.test(text)) result.push("mail");
    if (fileObject.test(text) || mailAndFiles.test(text)) result.push("file");
    if (/систем.{0,10}хранен|хранилищ|storage/u.test(text))
      result.push("storage");
    if (
      endpointObject.test(text) ||
      (!result.length && /антивирус|endpoint/u.test(text))
    )
      result.unshift("endpoint");
    if (result.length) return backup ? [...result, "backup"] : result;
  }
  if (/электронн.{0,14}архив|архив.{0,18}пользовател/u.test(text))
    return ["archive"];
  if (/документооборот/u.test(text)) return ["edms"];
  if (backup) return ["backup"];
  if (/криптограф|криптозащит|шифрован|криптопро/u.test(text))
    return ["crypto"];
  if (
    /словар|переводчик|lingvo|лингво|переводить слова|перевод слова/u.test(text)
  )
    return ["dictionary"];
  if (
    definitions.office.family.test(text) ||
    /(?:^| )(?:word|ворд\p{L}*|excel|docx?|xlsx?|documents)(?: |$)|таблиц|(?:откры|печат|распечат|редактир).{0,40}(?:документ|текстов.{0,8}файл)/u.test(
      text,
    ) ||
    /^(?:документы|работа с документами)$/u.test(normalize(task))
  )
    return ["office"];
  const target = normalize([task, named].join(" "));
  if (
    definitions.os.family.test(target) ||
    /^(?:microsoft )?windows$/u.test(normalize(named)) ||
    /настольн.{0,6}ос|операционн.{0,10}систем|(?:купить|нужна лицензия на|подберите) windows (?:10|11)/u.test(
      normalize(raw),
    )
  )
    return ["os"];
  return [];
}

export function subjectLabel(area: Area) {
  return definitions[area].label;
}

export type Scope = { area: Area; groups: Set<string>; roots: Set<string> };
export function retrievalScope(db: DatabaseSync, area: Area): Scope {
  const definition = definitions[area];
  const roots = definition.roots.map(normalize);
  const rows = db
    .prepare(
      "WITH RECURSIVE tree(id,parent_id,name_norm,depth) AS (" +
        "SELECT id,parent_id,name_norm,0 FROM categories WHERE name_norm IN (" +
        roots.map(() => "?").join(",") +
        ") " +
        "UNION SELECT c.id,c.parent_id,c.name_norm,t.depth+1 FROM categories c JOIN tree t ON c.parent_id=t.id WHERE t.depth < 12) " +
        "SELECT id,name_norm,depth FROM tree ORDER BY depth,id",
    )
    .all(...roots);
  return {
    area,
    roots: new Set(
      rows.filter((row) => row.depth === 0).map((row) => String(row.id)),
    ),
    groups: new Set(
      rows
        .filter(
          (row) =>
            definition.family.test(String(row.name_norm)) ||
            (area === "file" &&
              /endpoint security cloud|server security suite|small office security/u.test(
                String(row.name_norm),
              )),
        )
        .map((row) => String(row.id))
        .slice(0, 100),
    ),
  };
}

export function classifySubject(
  db: DatabaseSync,
  scope: Scope,
  product: Card,
  exchange = false,
): Subject {
  const title = normalize(product.name);
  const structured = product.attributes
    .filter(
      (entry) =>
        entry.known &&
        /назначен|количеств|тип лиценз|устройств|защищаем|совместим/iu.test(
          entry.name,
        ),
    )
    .map((entry) => entry.name + " " + entry.value)
    .join(" ");
  const lexical = familyAreas(title);
  const kind = scope.area;
  const inFamily =
    (product.groupId && scope.groups.has(product.groupId)) ||
    (product.categoryId && scope.groups.has(product.categoryId));
  const inRoot = Boolean(
    product.categoryId && scope.roots.has(product.categoryId),
  );
  const exclusiveMail =
    /почтов.{0,12}ящик|mailbox/u.test(title) ||
    (lexical.includes("mail") && !lexical.includes("endpoint"));
  const conflicting =
    accessory.test(title) ||
    (kind === "endpoint" &&
      (exclusiveMail ||
        (!lexical.includes("endpoint") &&
          (lexical.includes("file") || lexical.includes("storage"))))) ||
    (kind === "office" &&
      (exclusiveMail ||
        /сканирован|ocr|microsoft (?:project|visio|visual studio|exchange)|audit and control|advanced security|восстановлен|file recovery|word repair/u.test(
          title,
        ))) ||
    (kind === "mail" && exchange && !/\bexchange\b/u.test(title)) ||
    (kind === "archive" &&
      ((lexical.includes("edms") && !lexical.includes("archive")) ||
        /дополнительн.{0,12}модул|плагин|компонент.{0,8}архив/u.test(title))) ||
    (kind === "file" &&
      lexical.includes("storage") &&
      !lexical.includes("file"));
  if (conflicting)
    return {
      area: kind,
      status: "IRRELEVANT",
      basis: "CATALOG_PURPOSE_CONFLICT",
    };
  if (kind === "file" && inFamily && !lexical.includes("file")) {
    const role = definitions.file.family.test(normalize(structured));
    return {
      area: kind,
      status: role ? "RELEVANT" : "UNDETERMINED",
      basis: role
        ? "CATALOG_BRANCH_AND_METADATA"
        : "FILE_SERVER_ROLE_NOT_ESTABLISHED",
    };
  }
  if (inFamily && (kind !== "office" || lexical.includes("office")))
    return {
      area: kind,
      status: "RELEVANT",
      basis: "CATALOG_BRANCH_AND_FAMILY",
    };
  if (inRoot && lexical.includes(kind)) {
    const description = db
      .prepare(
        "SELECT substr(json_extract(raw_fields,'$.description'),1,1000) AS content FROM offers WHERE id=?",
      )
      .get(product.id)?.content;
    if (
      definitions[kind].family.test(
        normalize(structured + " " + String(description ?? "")),
      )
    )
      return {
        area: kind,
        status: "RELEVANT",
        basis: "CATALOG_BRANCH_AND_METADATA",
      };
  }
  return {
    area: kind,
    status:
      lexical.length && !lexical.includes(kind) ? "IRRELEVANT" : "UNDETERMINED",
    basis: "PURPOSE_NOT_ESTABLISHED",
  };
}
