"""Verify the active catalog against the independent XML pass and an optional previous run."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
from feed import DEFAULT_DB, ROOT

TABLES = ("offers","categories","vendors","currencies","attribute_values","offer_attributes","search_terms","offer_fts")
ORDER = ("seq","id","id","id","id","offer_seq,ordinal","term","rowid")


def verify(db_path, audit_path, baseline=None):
    db=sqlite3.connect(db_path.resolve().as_uri()+"?mode=ro",uri=True)
    db.execute("BEGIN")
    try:
        one=lambda sql: db.execute(sql).fetchone()[0]
        counts={t:one("SELECT count(*) FROM "+t) for t in TABLES}
        audit=json.loads(audit_path.read_text(encoding="utf-8"))["catalog"]
        integrity=[row[0] for row in db.execute("PRAGMA integrity_check")]
        sha,active_run=db.execute("SELECT r.sha256,r.id FROM catalog_state s JOIN import_runs r ON r.id=s.run_id").fetchone()
        checks={
            "integrity":integrity==["ok"],"foreign_keys":db.execute("PRAGMA foreign_key_check").fetchone() is None,
            "source_sha256":sha==audit["sha256"],"offers":counts["offers"]==audit["count"]["offer"]==audit["distinct_ids"],
            "dimensions":counts["vendors"]==audit["vendors"] and counts["categories"]==audit["categories"],
            "attributes":counts["offer_attributes"]==audit["tags"]["param"],
            "attribute_units":one("SELECT count(unit) FROM offer_attributes")==audit["child_attributes"].get("param@unit",0),
            "price_zero":one("SELECT count(*) FROM offers WHERE price_minor=0")==audit["money"].get("price_zero",0),
            "price_positive":one("SELECT count(*) FROM offers WHERE price_minor>0")==audit["money"].get("price_positive",0),
            "price_null":one("SELECT count(*) FROM offers WHERE price_minor IS NULL")==audit["money"].get("price_missing",0),
            "availability":one("SELECT count(*) FROM offers WHERE available=1")==audit["availability"].get("true",0),
            "sku_coverage":one("SELECT count(sku) FROM offers")==audit["nonempty"].get("vendorCode",0),
            "description_coverage":one("SELECT count(*) FROM offers WHERE length(json_extract(raw_fields,'$.description'))>0")==audit["nonempty"].get("description",0),
            "fts_coverage":counts["offers"]==counts["offer_fts"] and db.execute(
                "SELECT seq FROM offers EXCEPT SELECT rowid FROM offer_fts LIMIT 1").fetchone() is None,
        }
        plans={}
        for name,sql in {"offer_sku":"SELECT seq FROM offers WHERE sku_norm='x'",
                         "offer_name":"SELECT seq FROM offers WHERE name_norm='x'",
                         "attribute_lookup":"SELECT id FROM attribute_values WHERE name_norm='x' AND value_norm='y'",
                         "offer_price":"SELECT seq FROM offers WHERE currency='RUR' AND price_minor>0",
                         "VIRTUAL TABLE INDEX":"SELECT rowid FROM offer_fts WHERE offer_fts MATCH 'x'"}.items():
            plans[name]=[r[3] for r in db.execute("EXPLAIN QUERY PLAN "+sql)]
            checks["plan_"+name]=any(name in d for d in plans[name])
        # Logical rows only. Timestamps and physical B-tree layout may change.
        digests={}
        for table,order in zip(TABLES,ORDER):
            digest=hashlib.sha256()
            columns="rowid" if table=="offer_fts" else "*"
            for row in db.execute(f"SELECT {columns} FROM {table} ORDER BY {order}"):
                digest.update(json.dumps(row,ensure_ascii=False,separators=(",",":")).encode()+b"\n")
            digests[table]=digest.hexdigest()
        if baseline:
            before=json.loads(baseline.read_text(encoding="utf-8"))
            checks["new_committed_run"]=active_run>before["active_run"]
            checks["same_source"]=sha==before["source_sha256"]
            checks["identical_logical_catalog"]=digests==before["digests"] and counts==before["counts"]
        return dict(status="PASS" if all(checks.values()) else "FAIL",checks=checks,active_run=active_run,
                    integrity=integrity,source_sha256=sha,counts=counts,plans=plans,digests=digests)
    finally: db.close()


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--db",type=Path,default=DEFAULT_DB)
    cli.add_argument("--audit",type=Path,default=ROOT/"data/processed/audit.json")
    cli.add_argument("--baseline",type=Path)
    cli.add_argument("--out",type=Path,default=ROOT/"data/processed/verification.json")
    args=cli.parse_args()
    result=verify(args.db,args.audit,args.baseline)
    args.out.write_text(json.dumps(result,indent=2),encoding="utf-8")
    print(result["status"],sum(result["checks"].values()),"/",len(result["checks"]),"checks")
    raise SystemExit(0 if result["status"]=="PASS" else 1)
