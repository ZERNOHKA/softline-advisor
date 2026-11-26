"""Import reviewed notes or a small list of official HTTPS pages."""
import argparse
from contextlib import closing
from datetime import date, datetime, timezone
from hashlib import sha256
from html.parser import HTMLParser
from http.client import HTTPSConnection
import ipaddress
import json
from pathlib import Path
import re
import socket
import sqlite3
import time
from urllib.parse import urlsplit
from urllib.robotparser import RobotFileParser

ROOT = Path(__file__).resolve().parents[1]
HOSTS = {"docs.softline.com", "store.softline.ru"}
SCOPES = {"store", "subscriptions", "checkout", "support", "product", "reference"}
TOPICS = {"payment", "delivery", "order", "billing", "activation", "renewal", "support", "licensing"}
USER_AGENT = "SoftlineAdvisorDocs/1.0"
MAX_BYTES = 1024 * 1024
IDENTITY = 1397506374


def digest(value):
    return sha256(value.encode("utf-8")).hexdigest()


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def source_url(url):
    if not isinstance(url, str) or len(url) > 500 or not re.fullmatch(r"https://(?:store\.softline\.ru|docs\.softline\.com)/[a-zA-Z0-9_./-]*", url):
        raise ValueError("source_url_not_allowed")
    p = urlsplit(url)
    if p.hostname not in HOSTS or any(part in (".", "..") for part in p.path.split("/")) or "//" in p.path:
        raise ValueError("source_url_not_allowed")
    return url


def public_addresses(host):
    infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    ips = list(dict.fromkeys(ipaddress.ip_address(i[4][0]) for i in infos))
    if not ips or any(not ip.is_global or ip.is_multicast or getattr(ip, "ipv4_mapped", None) for ip in ips):
        raise ValueError("unsafe_dns")
    return ips


class PinnedHTTPS(HTTPSConnection):
    def connect(self):
        raw = socket.create_connection((str(public_addresses(self.host)[0]), 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


class Fetcher:
    def __init__(self):
        self.rules = {}
        self.last_call = 0.0

    def request(self, url, accepted, delay=1.0):
        p = urlsplit(source_url(url))
        time.sleep(max(0, delay - (time.monotonic() - self.last_call)))
        self.last_call = time.monotonic()
        deadline = self.last_call + 9
        with closing(PinnedHTTPS(p.hostname, timeout=4)) as client:
            client.request("GET", p.path, headers={"User-Agent": USER_AGENT, "Accept": accepted, "Accept-Encoding": "identity"})
            with closing(client.getresponse()) as reply:
                if reply.status != 200:
                    raise ValueError("http_" + str(reply.status))
                if reply.headers.get_content_type() != accepted or reply.getheader("Content-Encoding", "identity").lower() != "identity":
                    raise ValueError("unsupported_content_type")
                declared = reply.getheader("Content-Length")
                if declared and int(declared) > MAX_BYTES:
                    raise ValueError("response_too_large")
                body = bytearray()
                while block := reply.read1(16384):
                    body.extend(block)
                    if len(body) > MAX_BYTES or time.monotonic() > deadline:
                        raise ValueError("response_limit")
                return body.decode(reply.headers.get_content_charset() or "utf-8", errors="strict")

    def page(self, url):
        host = urlsplit(source_url(url)).hostname
        if host not in self.rules:
            rule = RobotFileParser()
            rule.parse(self.request(f"https://{host}/robots.txt", "text/plain").splitlines())
            self.rules[host] = rule
        rule = self.rules[host]
        if not rule.can_fetch(USER_AGENT, url):
            raise ValueError("robots_denied")
        rate = rule.request_rate(USER_AGENT)
        delay = max(1, rule.crawl_delay(USER_AGENT) or 1, rate.seconds / rate.requests if rate and rate.requests else 1)
        if delay > 15:
            raise ValueError("robots_rate_exceeds_budget")
        return self.request(url, "text/html", delay)


class MainHTML(HTMLParser):
    skip_tags = {"script", "style", "nav", "header", "footer", "aside", "noscript", "form", "svg", "template"}
    blocks = {"h1", "h2", "h3", "h4", "p", "li", "dt", "dd", "tr"}
    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = []
        self.main = []
        self.heading = ""
        self.parts = []
        self.rows = []
        self.links = set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if self.skip:
            if tag not in self.void_tags:
                self.skip.append(tag)
            return
        if tag in self.skip_tags or "hidden" in attrs or attrs.get("aria-hidden") == "true":
            if tag not in self.void_tags:
                self.skip.append(tag)
            return
        if tag in {"main", "article"} or attrs.get("role") == "main":
            self.main.append(tag)
        if not self.main:
            return
        if tag in self.blocks:
            self.parts.clear()
            self.links.clear()
        if tag in {"td", "th"} and self.parts:
            self.parts.append(" | ")
        if tag == "a" and attrs.get("href", "").startswith("https://"):
            try:
                self.links.add(source_url(attrs["href"]))
            except ValueError:
                pass

    def handle_data(self, data):
        if self.main and not self.skip:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if self.skip:
            if tag in self.skip:
                while self.skip.pop() != tag:
                    pass
            return
        if self.main and tag in self.blocks:
            body = " ".join("".join(self.parts).split())
            if tag in {"h1", "h2", "h3", "h4"}:
                self.heading = body[:180]
            elif body:
                links = " ".join(sorted(self.links))[:260]
                self.rows.append({"heading": self.heading or "Раздел", "body": (body[:900] + ("\n" + links if links else ""))[:1200]})
            self.parts.clear()
            self.links.clear()
        if self.main and self.main[-1] == tag:
            self.main.pop()


def clean_text(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("invalid_text")
    # Exclude contact values from document text and diagnostics.
    if re.search(r"[\w.+-]+@[\w.-]+\.[a-z]{2,}|\+7[\d ()-]{10,}", value, re.I):
        raise ValueError("contact_in_document")
    return " ".join(value.split())


def validate(doc, origin):
    if not isinstance(doc, dict) or set(doc) - {"url","title","scope","kind","publishedAt","observedAt","chunks"}:
        raise ValueError("invalid_document")
    url = source_url(doc.get("url"))
    scope = doc.get("scope")
    if scope not in SCOPES:
        raise ValueError("invalid_scope")
    if scope in {"subscriptions","checkout"} and not url.startswith(f"https://docs.softline.com/ru-ru/{scope}/"):
        raise ValueError("scope_source_mismatch")
    if scope == "store" and not url.startswith("https://store.softline.ru/"):
        raise ValueError("scope_source_mismatch")
    published = doc.get("publishedAt")
    observed = doc.get("observedAt")
    for value in (published, observed):
        if value is not None:
            date.fromisoformat(value)
    chunks = doc.get("chunks")
    if not isinstance(chunks, list) or not 0 < len(chunks) <= 150:
        raise ValueError("invalid_chunk_count")
    output, seen = [], set()
    for c in chunks:
        if not isinstance(c, dict) or set(c) - {"heading","body","topic","aliases","product","vendor","category","claim"}:
            raise ValueError("invalid_chunk")
        heading, body = clean_text(c.get("heading"),180), clean_text(c.get("body"),1200)
        topic = c.get("topic")
        if topic is not None and (topic not in TOPICS or origin != "REVIEWED_NOTE" or not observed or scope in {"reference", "product"}):
            raise ValueError("unreviewed_assertion")
        claim = c.get("claim")
        if claim is not None and (not topic or not isinstance(claim,dict) or set(claim)!={"key","value"}):
            raise ValueError("invalid_claim")
        claim_key = clean_text(claim["key"],80) if claim else None
        claim_value = clean_text(claim["value"],120) if claim else None
        identity = (heading,body,topic,claim_key,claim_value)
        if identity in seen:
            continue
        seen.add(identity)
        extras = [clean_text(c[k],240) if c.get(k) else None for k in ("aliases","product","vendor","category")]
        output.append((heading,body,topic,*extras,claim_key,claim_value))
    return url,clean_text(doc.get("title"),180),scope,clean_text(doc.get("kind"),60),published,observed,output


def open_db(path):
    db = sqlite3.connect(path, timeout=5)
    try:
        app = db.execute("PRAGMA application_id").fetchone()[0]
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if app == version == 0 and not db.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone():
            db.executescript("BEGIN IMMEDIATE;" + (ROOT/"migrations/knowledge/001.sql").read_text("utf8") + "COMMIT;")
            version = 1
        elif app != IDENTITY or version not in (1, 2):
            raise ValueError("wrong_database")
        if version == 1:
            db.executescript("BEGIN IMMEDIATE;" + (ROOT/"migrations/knowledge/002.sql").read_text("utf8") + "COMMIT;")
        db.execute("PRAGMA foreign_keys=ON")
        return db
    except BaseException:
        db.close()
        raise


def import_document(db, doc, origin="REVIEWED_NOTE"):
    url,title,scope,kind,published,observed,rows = validate(doc, origin)
    now = timestamp()
    sid = digest(url)
    content_hash = digest(json.dumps([title,scope,kind,published,observed,origin,rows],ensure_ascii=False))
    version = digest(sid + content_hash)
    with db:
        # Separate raw fetches and reviewed notes so an automated fetch cannot replace reviewed evidence.
        if origin == "FETCHED":
            sid = digest(url + "#fetched")
            version = digest(sid + content_hash)
        canonical = url if origin != "FETCHED" else url + "#fetched"
        db.execute("INSERT INTO knowledge_sources VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status='AVAILABLE',checked_at=excluded.checked_at",
                   (sid,canonical,scope,kind,"AVAILABLE",now))
        active = db.execute("SELECT version_id FROM knowledge_active WHERE source_id=?", (sid,)).fetchone()
        existed = db.execute("SELECT 1 FROM knowledge_versions WHERE id=?", (version,)).fetchone()
        if not existed:
            db.execute("INSERT INTO knowledge_versions VALUES(?,?,?,?,?,?,?,?)",
                       (version,sid,title,content_hash,now,published,origin,observed))
            for index,(heading,body,topic,aliases,prod,vendor,category,claim_key,claim_value) in enumerate(rows):
                rowid = db.execute("INSERT INTO knowledge_chunks VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?)",
                                   (digest(version+str(index)),version,heading,body,topic,aliases or "",prod,vendor,category,claim_key,claim_value)).lastrowid
                db.execute(
                               "INSERT INTO knowledge_fts(rowid,heading,body,aliases,product,vendor,category) VALUES(?,?,?,?,?,?,?)",
                               (rowid,heading,body,aliases or "",prod,vendor,category))
        db.execute("INSERT INTO knowledge_active VALUES(?,?) ON CONFLICT(source_id) DO UPDATE SET version_id=excluded.version_id",(sid,version))
        outcome = "UNCHANGED" if active == (version,) else "ACTIVATED"
        db.execute("INSERT INTO knowledge_imports VALUES(NULL,?,?,?,?)",(now,sid,outcome,version))
    return outcome


def record_unavailable(db,url,code):
    now = timestamp()
    sid = digest(url + "#fetched")
    with db:
        db.execute("INSERT INTO knowledge_sources VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status='UNAVAILABLE',checked_at=excluded.checked_at",
                   (sid,url+"#fetched","reference","html","UNAVAILABLE",now))
        db.execute("INSERT INTO knowledge_imports VALUES(NULL,?,?,?,?)",(now,sid,"UNAVAILABLE",code))


def cli():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db",type=Path,default=ROOT/"data/processed/knowledge.sqlite")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--manifest",type=Path)
    mode.add_argument("--url",action="append")
    parser.add_argument("--terms-reviewed",action="store_true")
    args = parser.parse_args()
    if args.url and (not args.terms_reviewed or len(args.url)>6):
        parser.error("online imports require terms review and at most six explicit URLs")
    args.db.parent.mkdir(parents=True,exist_ok=True)
    with closing(open_db(args.db)) as db:
        if args.manifest:
            with args.manifest.open("rb") as f:
                body=f.read(MAX_BYTES+1)
            if len(body)>MAX_BYTES:
                raise ValueError("manifest_too_large")
            docs=json.loads(body)
            if not isinstance(docs,list) or not 0<len(docs)<=30:
                raise ValueError("invalid_manifest")
            for doc in docs:
                validate(doc, "REVIEWED_NOTE")
            for doc in docs:
                print(import_document(db,doc))
        else:
            fetcher = Fetcher()
            for url in args.url:
                source_url(url)
                try:
                    extraction = MainHTML()
                    extraction.feed(fetcher.page(url))
                    import_document(db,dict(url=url,title=extraction.rows[0]["heading"] if extraction.rows else "Страница",
                        scope="reference",kind="html",chunks=extraction.rows[:150]),"FETCHED")
                    print("ACTIVATED")
                except (OSError,ValueError,LookupError) as e:
                    code = str(e) if re.fullmatch(r"[a-z_]+(?:_[0-9]+)?",str(e)) else type(e).__name__
                    record_unavailable(db,url,code)
                    print("UNAVAILABLE",code)
        active = " FROM knowledge_active a JOIN knowledge_sources s ON s.id=a.source_id "
        print("ACTIVE", db.execute("SELECT COUNT(*)" + active + "WHERE s.status='AVAILABLE'").fetchone()[0],
              "CHUNKS",db.execute("SELECT COUNT(*)" + active +
                  "JOIN knowledge_chunks c ON c.version_id=a.version_id WHERE s.status='AVAILABLE'").fetchone()[0])


if __name__ == "__main__":
    cli()
