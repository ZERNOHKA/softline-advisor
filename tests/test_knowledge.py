from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from knowledge_import import Fetcher, MainHTML, import_document, open_db, public_addresses, record_unavailable, source_url


def example(**kwargs):
    result=dict(url="https://store.softline.ru/delivery_info/",title="Fixture",
                scope="store",kind="help",observedAt="2026-11-26",
                chunks=[dict(heading="Доставка",body="Электронная лицензия",topic="delivery")])
    result.update(kwargs)
    return result


class KnowledgeImporterTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db=open_db(Path(temp.name)/"kb.sqlite")
        self.addCleanup(self.db.close)

    def count(self,table):
        return self.db.execute("SELECT count(*) FROM "+table).fetchone()[0]

    def test_versions_idempotency_and_duplicate_chunks(self):
        a=example()
        a["chunks"]*=2
        self.assertEqual(import_document(self.db,a),"ACTIVATED")
        self.assertEqual(import_document(self.db,a),"UNCHANGED")
        self.assertEqual(self.count("knowledge_chunks"),1)
        a["chunks"]=[dict(heading="Доставка",body="Обновлённая заметка",topic="delivery")]
        self.assertEqual(import_document(self.db,a),"ACTIVATED")
        self.assertEqual(self.count("knowledge_versions"),2)
        self.assertEqual(self.count("knowledge_active"),1)
        self.assertEqual(self.count("knowledge_fts"),2)

    def test_invalid_document_is_not_activated(self):
        with self.assertRaises(ValueError):
            import_document(self.db,example(chunks=[{"heading":"x","body":None}]))
        with self.assertRaises(ValueError):
            import_document(self.db,example(scope="subscriptions"))
        self.assertEqual(self.count("knowledge_active"),0)

    def test_unavailable_url_creates_attempt_without_active_document(self):
        record_unavailable(self.db,"https://store.softline.ru/delivery_info/","robots_denied")
        self.assertEqual(self.count("knowledge_active"),0)
        self.assertEqual(self.db.execute("select status from knowledge_sources").fetchone()[0],"UNAVAILABLE")

    def test_html_mains_headings_tables_and_link_allowlist(self):
        parser=MainHTML()
        parser.feed('<nav><p>Navigation</p></nav><main><h2>Документ</h2><script>Discard</script>'
                    '<p>Лицензия <a href="https://docs.softline.com/ru-ru/">Справка</a></p>'
                    '<table><tr><td>Цена</td><td>Единица</td></tr></table></main>')
        rows=parser.rows
        self.assertEqual(len(rows),2)
        self.assertEqual(rows[1]["body"],"Цена | Единица")
        self.assertIn("https://docs.softline.com",rows[0]["body"])
        self.assertNotIn("Discard",str(rows))
        with self.assertRaisesRegex(ValueError,"unreviewed_assertion"):
            import_document(self.db,example(),"FETCHED")

    def test_allowlist_and_dns_fail_closed(self):
        for url in ("http://docs.softline.com/ru-ru","https://docs.softline.com.invalid/ru-ru",
                    "https://fixture.invalid@store.softline.ru/","https://docs.softline.com/../",
                    "https://docs.softline.com/ru-ru?redirect=1"):
            with self.subTest(url=url),self.assertRaises(ValueError):
                source_url(url)
        with patch("knowledge_import.socket.getaddrinfo",return_value=[(0,0,0,"",("127.0.0.1",443))]):
            with self.assertRaisesRegex(ValueError,"unsafe_dns"):
                public_addresses("docs.softline.com")

    def test_no_fetch_without_robots_permission(self):
        with patch.object(Fetcher,"request",return_value="User-agent: *\nDisallow: /") as request:
            with self.assertRaisesRegex(ValueError,"robots_denied"):
                Fetcher().page("https://docs.softline.com/ru-ru")
            self.assertEqual(request.call_count,1)

    def test_unrelated_sqlite_preserved(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path=Path(temp.name)/"catalog.sqlite"
        with closing(sqlite3.connect(path)) as db:
            db.execute("create table original(id)")
        with self.assertRaisesRegex(ValueError,"wrong_database"):
            open_db(path)
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("select name from sqlite_master").fetchone()[0],"original")
