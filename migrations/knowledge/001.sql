CREATE TABLE IF NOT EXISTS knowledge_sources(
  id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, scope TEXT NOT NULL, kind TEXT NOT NULL,
  status TEXT NOT NULL, checked_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS knowledge_versions(
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES knowledge_sources,
  title TEXT NOT NULL, body_hash TEXT NOT NULL, received_at TEXT NOT NULL, published_at TEXT,
  origin TEXT NOT NULL, UNIQUE(source_id,body_hash));
CREATE TABLE IF NOT EXISTS knowledge_active(
  source_id TEXT PRIMARY KEY REFERENCES knowledge_sources, version_id TEXT NOT NULL REFERENCES knowledge_versions);
CREATE TABLE IF NOT EXISTS knowledge_chunks(
  rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, version_id TEXT NOT NULL REFERENCES knowledge_versions,
  heading TEXT NOT NULL, body TEXT NOT NULL, topic TEXT, aliases TEXT NOT NULL,
  product TEXT, vendor TEXT, category TEXT,
  UNIQUE(version_id,id));
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(heading,body,aliases,product,vendor,category,tokenize='unicode61');
CREATE TABLE IF NOT EXISTS knowledge_imports(
  id INTEGER PRIMARY KEY, occurred_at TEXT NOT NULL, source_id TEXT REFERENCES knowledge_sources,
  outcome TEXT NOT NULL, detail TEXT NOT NULL);
PRAGMA application_id=1397506374;
PRAGMA user_version=1;
