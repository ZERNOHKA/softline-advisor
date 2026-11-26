"""Compare source records with the active SQLite snapshot in one streaming pass."""
import argparse
import json
from pathlib import Path
import sqlite3
from feed import DEFAULT_DB, stream


def compare(source, database):
    db = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
    db.execute("BEGIN")
    try:
        offers = iter(db.execute(
            "SELECT seq,id,raw_fields,raw_xml_attributes FROM offers ORDER BY seq"
        ))
        attributes = iter(db.execute(
            "SELECT a.offer_seq,a.ordinal,v.name,v.value,a.unit FROM offer_attributes a "
            "JOIN attribute_values v ON v.id=a.value_id ORDER BY a.offer_seq,a.ordinal"
        ))
        categories = {key: (parent, name) for key, parent, name in
                      db.execute("SELECT id,parent_id,name FROM categories")}
        currencies = dict(db.execute("SELECT id,rate_raw FROM currencies"))
        digest, source_date = db.execute(
            "SELECT r.sha256,r.source_date FROM import_runs r JOIN catalog_state c ON c.run_id=r.id"
        ).fetchone()
        counts = dict(currencies=0, categories=0, offers=0, attributes=0, units=0)

        def visit(kind, record):
            if kind == "catalog":
                if record.get("date") != source_date:
                    raise ValueError("source_date_mismatch")
            elif kind == "category":
                if categories.pop(record.get("id"), None) != (record.get("parentId"), record.text):
                    raise ValueError("category_mismatch")
                counts["categories"] += 1
            elif kind == "currency":
                key = record.get("id")
                if key not in currencies or currencies.pop(key) != record.get("rate"):
                    raise ValueError("currency_mismatch")
                counts["currencies"] += 1
            else:
                stored = next(offers, None)
                if stored is None or stored[1] != record.get("id") or json.loads(stored[3]) != record.attrib:
                    raise ValueError("offer_header_mismatch")
                scalars = {}
                ordinal = 0
                for field in record:
                    if field.tag == "param":
                        expected = (stored[0], ordinal, field.get("name"), field.text, field.get("unit"))
                        if next(attributes, None) != expected:
                            raise ValueError("source_attribute_mismatch")
                        ordinal += 1
                        counts["units"] += field.get("unit") is not None
                    else:
                        if field.tag in scalars:
                            raise ValueError("repeated_scalar")
                        scalars[field.tag] = field.text
                if json.loads(stored[2]) != scalars:
                    raise ValueError("offer_fields_mismatch")
                counts["offers"] += 1
                counts["attributes"] += ordinal

        if stream(source, visit) != digest:
            raise ValueError("source_digest_mismatch")
        if categories or currencies or next(offers, None) or next(attributes, None):
            raise ValueError("extra_database_records")
        return counts
    finally:
        db.close()


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--catalog", required=True, type=Path)
    cli.add_argument("--db", type=Path, default=DEFAULT_DB)
    args = cli.parse_args()
    print("PASS", json.dumps(compare(args.catalog, args.db)))
