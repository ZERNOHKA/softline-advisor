import { normalize } from "./input.js";

// Product names and plural search terms. Each expansion is used for retrieval only.
const aliases: [RegExp, string][] = [
  [/^м[аэ]йкрософт(?: |$)/u, "microsoft "],
  [/^микрософт(?: |$)/u, "microsoft "],
  [/(^| )(?:виндовс|виндоус|виндоуз)( |$)/gu, "$1windows$2"],
  [
    /(^| )(?:офис|оффис)(?= (?:20\d{2}|365|майкрософт|microsoft)|$)/gu,
    "$1office",
  ],
  [/(^| )(?:касперский|касперского)( |$)/gu, "$1kaspersky$2"],
  [/(^| )(?:доктор веб|докторвеб|др веб)( |$)/gu, "$1dr web$2"],
  [/(^| )абби( |$)/gu, "$1abbyy$2"],
  [/(^| )(?:адобе|адоби|адоб)( |$)/gu, "$1adobe$2"],
  [/(^| )(?:корел|корэл)( |$)/gu, "$1corel$2"],
  [/(^| )(?:фотошоп)( |$)/gu, "$1photoshop$2"],
  [/(^| )(?:винрар)( |$)/gu, "$1winrar$2"],
];
export function expandQuery(query: string) {
  const normalized = normalize(query);
  let expanded = normalized;
  for (const [pattern, replacement] of aliases)
    expanded = expanded.replace(pattern, replacement);
  expanded = expanded.replace(
    /(\bwindows\s+\d+\s+)(про|профессиональн\p{L}*|домашн\p{L}*|хоум)(?= |$)/gu,
    (_whole, prefix: string, edition: string) =>
      prefix + (/^(?:домашн|хоум)/u.test(edition) ? "home" : "pro"),
  );
  return expanded === normalized ? null : expanded.trim();
}
