"""Atomic, batched full replacement of the catalog, including the search index."""
import argparse
from collections import Counter
from datetime import datetime, timezone
from functools import lru_cache
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from xml.parsers.expat import ExpatError
from feed import DEFAULT_DB, ROOT, UNKNOWN, fields, json_text, minor, normalize, plain, stream

APP_ID = 1397506372
BATCH = 500
NORM = lru_cache(maxsize=48000)(normalize)
UNKNOWNS = {UNKNOWN, "не определено"}
DASH = str.maketrans("‐‑‒–—−", "------")


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def connection(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=15, isolation_level=None)
    try:
        db.execute("PRAGMA foreign_keys=ON")
        version = db.execute("PRAGMA user_version").fetchone()[0]
        identity = db.execute("PRAGMA application_id").fetchone()[0]
        if version == 0 and identity == 0 and not db.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone():
            db.executescript((ROOT/"migrations/001_catalog.sql").read_text(encoding="utf-8"))
        elif identity != APP_ID or version not in (1, 2):
            raise ValueError("unknown_database")
        db.execute("PRAGMA journal_mode=WAL")
        return db
    except BaseException:
        db.close()
        raise


def import_feed(source, destination, progress=True):
    start, started = time.perf_counter(), utc()
    db = connection(destination)
    cats, paths, vendors, attributes, words = {}, {}, {}, {}, Counter()
    offers, links, search = [], [], []
    count, source_date, sha = 0, None, None
    elapsed = lambda: round((time.perf_counter()-start)*1000)

    def category_path(key):
        if key is None:
            return ""
        if key not in paths:
            chain, seen = [], set()
            current = key
            while current:
                if current in seen or current not in cats:
                    raise ValueError("invalid_category_tree")
                seen.add(current)
                current, name = cats[current]
                chain.append(name)
            paths[key] = " ".join(reversed(chain))
        return paths[key]

    def flush():
        db.executemany("INSERT INTO offers VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", offers)
        db.executemany("INSERT INTO offer_attributes VALUES(?,?,?,?)", links)
        db.executemany("INSERT INTO offer_fts(rowid,name,sku,vendor,category,features,description) VALUES(?,?,?,?,?,?,?)",search)
        offers.clear()
        links.clear()
        search.clear()

    def reference(kind, element):
        if kind == "category":
            key, parent, name = element.get("id"), element.get("parentId") or None, element.text
            if not key or not name:
                raise ValueError("incomplete_category")
            cats[key] = parent, name
            db.execute("INSERT INTO categories VALUES(?,?,?,?)", (key, parent, name, NORM(name)))
        elif kind == "currency":
            db.execute("INSERT INTO currencies VALUES(?,?)", (element.get("id"),element.get("rate")))

    def visit(kind, element):
        nonlocal count, source_date
        if kind == "catalog":
            source_date = element.get("date")
            return
        if kind != "offer":
            reference(kind,element)
            return
        count += 1
        f = fields(element)
        if len(f) != sum(c.tag != "param" for c in element) or any(len(c) for c in element):
            raise ValueError("unsupported_nested_or_repeated_field")
        if any(set(c.attrib) - {"name","unit"} if c.tag == "param" else c.attrib for c in element):
            raise ValueError("unsupported_field_attributes")
        key, name = element.get("id"), f.get("name")
        if not key or not key.strip() or not name or not name.strip():
            raise ValueError("missing_offer_id_or_name")
        raw_flag = element.get("available")
        if raw_flag not in (None,"","true","false","1","0"):
            raise ValueError("invalid_availability")
        flag = None if not raw_flag else int(raw_flag in ("true","1"))
        vendor, cat = f.get("vendor") or None, f.get("categoryId") or None
        if vendor and vendor not in vendors:
            vendors[vendor] = db.execute("INSERT INTO vendors(name,name_norm) VALUES(?,?)",
                                          (vendor,NORM(vendor))).lastrowid
        g1, g2 = element.get("group_id") or None, f.get("group_id") or None
        if g1 and g2 and g1 != g2:
            raise ValueError("conflicting_group")
        group = g1 or g2
        path = category_path(cat)
        if group in cats and cats[group][0] == cat:
            path += " " + cats[group][1]
        sku = f.get("vendorCode") or None
        sku_key = None if not sku else normalize_sku(sku)
        name_key = NORM(name)
        offers.append((count,key,name,name_key,sku,sku_key,vendors.get(vendor),cat,group,minor(f.get("price")),
                       minor(f.get("oldprice")),f.get("currencyId") or None,flag,f.get("url") or None,
                       json_text(f),json_text(element.attrib)))
        known = []
        for ordinal, child in enumerate(element.iterfind("param")):
            k, v = pair = child.get("name",""), child.text
            unit = child.get("unit")
            if not k.strip():
                raise ValueError("missing_attribute_name")
            if pair not in attributes:
                nv = NORM(v) or None
                if nv in UNKNOWNS: nv = None
                row = db.execute("INSERT INTO attribute_values(name,value,name_norm,value_norm) VALUES(?,?,?,?)",
                                 (k,v,NORM(k),nv))
                attributes[pair] = row.lastrowid, nv
            value_id, norm = attributes[pair]
            links.append((count,ordinal,value_id,unit))
            if norm:
                known.extend((NORM(k),norm))
                if unit: known.append(NORM(unit))
        nv = NORM(vendor)
        words.update({w for w in (name_key+" "+nv).split() if 4 <= len(w) <= 40})
        search.append((count,name_key,NORM(sku),nv,NORM(path)," ".join(known),normalize(plain(f.get("description")))))
        if len(offers) >= BATCH: flush()
        if progress and count % 20000 == 0: print(f"Read {count} offers",flush=True)

    try:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("PRAGMA user_version").fetchone()[0] == 1:
            db.execute((ROOT/"migrations/002_attribute_units.sql").read_text(encoding="utf-8"))
            db.execute("PRAGMA user_version=2")
        for table in ("catalog_state","offer_attributes","offers","attribute_values","vendors","categories","currencies","search_terms"):
            db.execute(f"DELETE FROM {table}")
        db.execute("INSERT INTO offer_fts(offer_fts) VALUES('delete-all')")
        sha = stream(source,visit)
        if not count:
            raise ValueError("empty_catalog")
        for key in cats: category_path(key)
        flush()
        db.executemany("INSERT INTO search_terms VALUES(?,?)", words.items())
        db.execute("INSERT INTO offer_fts(offer_fts) VALUES('optimize')")
        db.execute("INSERT INTO offer_fts(offer_fts) VALUES('integrity-check')")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("foreign_key_violation")
        run_id = db.execute("INSERT INTO import_runs VALUES(NULL,?,?,?,?,?,?,?,?,NULL)",
                            (started,utc(),"PASS",source.name,sha,source_date,count,elapsed())).lastrowid
        db.execute("INSERT INTO catalog_state VALUES(1,?)",(run_id,))
        db.commit()
    except (OSError, sqlite3.Error, ValueError, ExpatError) as err:
        db.rollback()
        code = error_code(err)
        db.execute("INSERT INTO import_runs VALUES(NULL,?,?,?,?,?,?,?,?,?)",
                   (started,utc(),"FAIL",source.name,sha,source_date,count,elapsed(),code))
        raise ValueError(f"{code}; offers_seen={count}") from None
    finally:
        db.close()
    return {"offers":count,"sha256":sha,"elapsed_ms":elapsed(),"db_bytes":destination.stat().st_size}


def normalize_sku(value):
    import unicodedata
    return " ".join(unicodedata.normalize("NFKC",value).lower().translate(DASH).split())


def error_code(err):
    if isinstance(err, sqlite3.Error): return getattr(err,"sqlite_errorname","SQLITE_ERROR")
    if isinstance(err, ExpatError): return f"xml_parse_line_{err.lineno}"
    if isinstance(err, ValueError) and re.fullmatch(r"[a-z_]+",str(err)): return str(err)
    return type(err).__name__


if __name__ == "__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--catalog",required=True,type=Path)
    cli.add_argument("--db",type=Path,default=Path(os.environ.get("CATALOG_DB",DEFAULT_DB)))
    args=cli.parse_args()
    try: print(json_text(import_feed(args.catalog,args.db)))
    except (ValueError,sqlite3.Error,OSError) as exc:
        print(f"FAIL: {exc}",file=sys.stderr)
        sys.exit(1)
