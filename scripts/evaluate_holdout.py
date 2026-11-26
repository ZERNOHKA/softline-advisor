"""Evaluate the frozen support partition locally. Emit aggregate counts only."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
import subprocess
from zipfile import ZipFile

from audit import CATEGORIES, INTENTS, ROW, normalize
from prepare_dev_eval import PUBLIC_TERMS

SKU = re.compile(r"(?:артикул|sku|код товара)\s*[:№#]?\s*([A-Z0-9][A-Z0-9_-]{4,39})(?![A-Z0-9_-])", re.I)
LOOKUP = """
import { openCatalog } from "./dist/stage06-baseline/packages/database/connection.js";
import { search, product } from "./dist/stage06-baseline/packages/core/search.js";
import { searchInput, skuKey } from "./dist/stage06-baseline/packages/core/input.js";
import { readFileSync } from "node:fs";
const { dbPath, cases } = JSON.parse(readFileSync(0, "utf8"));
const db = openCatalog(dbPath);
const results = cases.map(({q, explicit}) => {
  const cards = search(db, searchInput.parse({ q, limit: "10" })).items;
  const consistent = cards.filter((card) => {
    const ref = product(db, card.id);
    return ref && ["name","priceMinor","currency","available","sourceUrl"].every((f) => ref[f] === card[f]);
  }).length;
  return { cards: cards.map((card) => [card.id, card.groupId]), consistent,
    exactSku: explicit && cards.some((card) => card.sku && skuKey(card.sku) === skuKey(q)) };
});
console.log(JSON.stringify(results));
db.close();
"""


def evaluate(archive, split, catalog):
    partition = json.loads(split.read_text(encoding="utf8"))
    held, dev = set(partition["holdout"]), set(partition["dev"])
    if len(held) != 114 or len(dev) != 381 or held & dev:
        raise ValueError("invalid independent partition")
    seen, rows, categories, signals = set(), [], Counter(), Counter()
    with sqlite3.connect(catalog.resolve().as_uri() + "?mode=ro", uri=True) as db, ZipFile(archive) as source:
        for member in source.infolist():
            for line in source.read(member).decode("utf-8-sig").splitlines():
                match = ROW.fullmatch(line)
                if not match:
                    continue
                _, label, url, body = match.groups()
                digest = sha256(normalize(body).encode()).hexdigest()
                if digest not in held:
                    continue
                if digest in seen:
                    raise ValueError("duplicate normalized holdout")
                seen.add(digest)
                category = label if label in CATEGORIES else "other"
                categories[category] += 1
                for field, pattern in INTENTS.items():
                    signals[field] += bool(re.search(pattern, body, re.I))
                exact = next((m.group(1) for m in SKU.finditer(body) if any(x.isdigit() for x in m.group(1)) and
                              db.execute("SELECT 1 FROM offers WHERE sku_norm=? LIMIT 1", (m.group(1).lower(),)).fetchone()), None)
                term = PUBLIC_TERMS.search(body)
                if url and not url.startswith(("http://", "https://")):
                    url = "https://" + url
                refs = db.execute("SELECT id, group_id FROM offers WHERE url=? LIMIT 9", (url,)).fetchall() if url else []
                rows.append(dict(key=digest, label=category, q=exact or (normalize(term.group()) if term else None),
                                 explicit=bool(exact), refs=refs if len(refs) <= 8 else []))
    if seen != held:
        raise ValueError("holdout is incomplete")

    candidates = [row for row in rows if row["q"]]
    # Only recognized public catalogue terms enter the local Node process.
    execution = subprocess.run(["node", "--input-type=module", "-e", LOOKUP],
                               input=json.dumps(dict(dbPath=str(catalog.resolve()), cases=[
                                   dict(q=row["q"], explicit=row["explicit"]) for row in candidates])),
                               capture_output=True, encoding="utf-8", check=True)
    checks = json.loads(execution.stdout)
    stats = Counter(total=len(rows), localQueries=len(candidates), notRunSearch=len(rows)-len(candidates))
    stats["uniqueStrata"] = len(categories)
    stats["linkedRows"] = sum(bool(row["refs"]) for row in rows)
    strata = Counter()
    for row in sorted(rows, key=lambda row: row["key"]):
        if strata[row["label"]] < 3:
            strata[row["label"]] += 1
    for row, result in zip(candidates, checks, strict=True):
        stats["nonEmpty"] += bool(result["cards"])
        stats["cards"] += len(result["cards"])
        stats["consistentCards"] += result["consistent"]
        stats["explicitSku"] += row["explicit"]
        stats["exactSkuTop10"] += bool(result["exactSku"])
        if not row["refs"]:
            continue
        stats["weakReferenceEligible"] += 1
        ids = {x[0] for x in row["refs"]}
        groups = {x[1] for x in row["refs"] if x[1]}
        hit = any(x[0] in ids for x in result["cards"])
        stats["weakIdTop10"] += hit
        stats["weakIdOrGroupTop10"] += hit or any(x[1] in groups for x in result["cards"])
    return dict(totals=stats, categories=categories, signals=signals, expertStratumSizes=strata)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--support", required=True, type=Path)
    cli.add_argument("--partition", default=Path("data/processed/support-split.json"), type=Path)
    cli.add_argument("--db", default=Path("data/processed/catalog.sqlite"), type=Path)
    args = cli.parse_args()
    print(json.dumps(evaluate(args.support, args.partition, args.db), ensure_ascii=True, indent=2))
