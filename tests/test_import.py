import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement, tostring
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from feed import minor
from import_catalog import import_feed


def fixture(ids=("a",),price=None,flag=None,cat="root"):
    root=Element("yml_catalog",date="fixture")
    shop=SubElement(root,"shop")
    SubElement(SubElement(shop,"categories"),"category",id="root").text="Категория"
    offers=SubElement(shop,"offers")
    for key in ids:
        el=SubElement(offers,"offer",id=key)
        if flag is not None:el.set("available",flag)
        SubElement(el,"name").text="Редакция "+key
        if price is not None:SubElement(el,"price").text=price
        SubElement(el,"categoryId").text=cat
        for v in ["Русский","English","не определено"]:
            SubElement(el,"param",name="Язык").text=v
    return tostring(root,encoding="utf-8")


class ImportTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.xml=Path(self.tmp.name)/"fixture.xml"
        self.path=Path(self.tmp.name)/"catalog.sqlite"
        self.run_feed(fixture())
    def run_feed(self,data):
        self.xml.write_bytes(data)
        return import_feed(self.xml,self.path,False)
    def rows(self,sql):
        db=sqlite3.connect(self.path)
        try:return db.execute(sql).fetchall()
        finally:db.close()
    def failed(self,data):
        with self.assertRaises(ValueError):self.run_feed(data)
        self.assertEqual(self.rows("select id from offers"),[("a",)])
        self.assertEqual(self.rows("select run_id from catalog_state"),[(1,)])
        self.assertEqual(self.rows("select status from import_runs order by id desc limit 1"),[("FAIL",)])
    def test_missing_values_and_multivalues(self):
        self.assertEqual(self.rows("select sku,price_minor,available from offers"),[(None,None,None)])
        self.assertEqual(self.rows("select value,value_norm from attribute_values order by id"),
                         [("Русский","русский"),("English","english"),("не определено",None)])
    def test_exact_money(self):
        self.assertEqual(minor("1000000000000.09"),100000000000009)
        self.assertEqual(minor("0.01"),1)
        self.assertEqual(minor("0.00"),0)
        self.assertIsNone(minor(""))
        for raw in ("NaN","-1.00","1.001","1e3"):
            with self.subTest(raw=raw),self.assertRaises(ValueError): minor(raw)
    def test_duplicate_rolls_back_written_batch(self):
        ids=[f"new-{i}" for i in range(501)]+["new-0"]
        self.failed(fixture(ids))
        self.assertEqual(self.rows("select count(*) from offer_fts"),[(1,)])
    def test_replacement_visible_atomically(self):
        reader=sqlite3.connect(self.path)
        try:
            reader.execute("BEGIN")
            self.assertEqual(reader.execute("select id from offers").fetchone(),("a",))
            self.run_feed(fixture(["b"],"0.00","false"))
            self.assertEqual(reader.execute("select id from offers").fetchone(),("a",))
            reader.commit()
            self.assertEqual(reader.execute("select id,price_minor,available from offers").fetchone(),("b",0,0))
        finally:reader.close()
    def test_repeat(self):
        self.run_feed(fixture())
        self.assertEqual(self.rows("select count(*) from offer_attributes"),[(3,)])
        self.assertEqual(self.rows("select count(*) from offer_fts"),[(1,)])
    def test_external_dtd_is_ignored(self):
        self.run_feed(b'<!DOCTYPE yml_catalog SYSTEM "never-present.dtd">'+fixture())
    def test_internal_subset_is_rejected(self):
        self.failed(b'<!DOCTYPE yml_catalog [<!ENTITY label "fixture">]>'+fixture())
    def test_truncated_xml(self): self.failed(fixture()[:-25])
    def test_empty_catalog(self): self.failed(fixture([]))
    def test_missing_key(self): self.failed(fixture([""]))
    def test_invalid_flag(self): self.failed(fixture(flag="sometimes"))
    def test_unknown_parent(self): self.failed(fixture(cat="absent"))
    def test_invalid_money(self): self.failed(fixture(price="12.345"))
    def test_foreign_database_preserved(self):
        other=Path(self.tmp.name)/"unrelated.db"
        db=sqlite3.connect(other)
        db.execute("create table existing(x)")
        db.close()
        with self.assertRaisesRegex(ValueError,"unknown_database"): import_feed(self.xml,other,False)
        db=sqlite3.connect(other)
        self.assertEqual(db.execute("select name from sqlite_master").fetchall(),[("existing",)])
        db.close()
