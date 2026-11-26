"""Generate private retrieval cases from the registered development partition only."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
from zipfile import ZipFile
from audit import CATEGORIES, ROW, normalize
from feed import DEFAULT_DB, ROOT

PUBLIC_TERMS = re.compile(
    r"(?<!\w)(?:майкрософт(?: офис| оффис)?|microsoft office|microsoft 365|ms office|windows"
    r"|виндовс|виндоус|касперский|касперского|kaspersky|доктор веб|dr web|докторвеб"
    r"|абби|abbyy|corel|корел|корэл|адобе|адоби|adobe|фотошоп|photoshop|winrar|винрар)"
    r"(?:\s+(?:365|20[1-3][0-9]|10|11|standard|professional))?(?!\w)",
    re.I,
)
SIGNALS = {
    "analogue": r"аналог|альтернатив|замен",
    "pricelist": r"прайс|бюджет|цен[ауые]|стоимость|сколько стоит",
    "edition": r"редакци|верси|edition",
    "abbreviation": r"\b(?:m365|мс|ms|кп|сбп)\b",
    "cyrillic_alias": r"касперск|виндовс|виндоус|майкрософт|корел|корэл|адоби|абби",
    "multiple_products": r"\b(?:windows|office)\b.{0,35}\b(?:windows|office|visio|project)\b",
    "purpose": r"защит|архив|резервн|почтов|антивирус",
    "russian": r"российск|отечествен|реестр",
}


def run(archive_path, partition_path, db_path):
    partition = json.loads(partition_path.read_text("utf8"))
    dev = set(partition["dev"])
    holdout = set(partition["holdout"])
    if len(dev) != 381 or len(holdout) != 114 or dev & holdout:
        raise ValueError("unexpected_support_partition")
    db = sqlite3.connect(db_path.resolve().as_uri()+"?mode=ro", uri=True)
    observed, categories, signals, skips, cases = set(), Counter(), Counter(), Counter(), []
    with db, ZipFile(archive_path) as archive:
        for member in archive.infolist():
            for line in archive.read(member).decode("utf-8-sig").splitlines():
                match = ROW.fullmatch(line)
                if not match:
                    continue
                _, label, url, body = match.groups()
                key = sha256(normalize(body).encode()).hexdigest()
                if key not in dev or key in observed:
                    continue
                observed.add(key)
                categories[label if label in CATEGORIES else "other"] += 1
                for name, pattern in SIGNALS.items():
                    signals[name] += bool(re.search(pattern, body, re.I))
                terms = [normalize(x.group()) for x in PUBLIC_TERMS.finditer(body)]
                if not terms:
                    skips["no_recognized_product_term"] += 1
                    continue
                # Ticket URL is a weak reference for retrieval, not an answer or a recommendation.
                if not url.startswith(("http://", "https://")):
                    url="https://"+url
                refs = db.execute("SELECT id,group_id FROM offers WHERE url=? ORDER BY id LIMIT 9", (url,)).fetchall()
                if not refs:
                    skips["no_exact_catalog_url"] += 1
                    continue
                if len(refs)>8:
                    skips["ambiguous_reference"] += 1
                    continue
                cases.append({"query":terms[0],"expectedIds":[r[0] for r in refs],"expectedGroups":sorted({r[1] for r in refs if r[1]})})
    db.close()
    if observed != dev:
        raise ValueError("development_partition_incomplete")
    return dict(devRecords=len(observed), categories=categories, signals=signals, skipped=skips, cases=cases)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--support",type=Path,required=True)
    parser.add_argument("--partition",type=Path,default=ROOT/"data/processed/support-split.json")
    parser.add_argument("--db",type=Path,default=DEFAULT_DB)
    parser.add_argument("--out",type=Path,default=ROOT/"data/processed/retrieval-dev.json")
    args = parser.parse_args()
    results = run(args.support,args.partition,args.db)
    args.out.write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding="utf8")
    print(json.dumps(dict(devRecords=results["devRecords"], cases=len(results["cases"]), skips=results["skipped"],signals=results["signals"]),ensure_ascii=True))
