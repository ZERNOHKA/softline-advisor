BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS import_runs(
  id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PASS','FAIL')), source_file TEXT NOT NULL,
  sha256 TEXT, source_date TEXT, offers_seen INTEGER NOT NULL, elapsed_ms INTEGER NOT NULL, error_code TEXT);
CREATE TABLE IF NOT EXISTS catalog_state(
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), run_id INTEGER NOT NULL REFERENCES import_runs);
CREATE TABLE IF NOT EXISTS currencies(id TEXT PRIMARY KEY, rate_raw TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS categories(
  id TEXT PRIMARY KEY, parent_id TEXT REFERENCES categories DEFERRABLE INITIALLY DEFERRED,
  name TEXT NOT NULL, name_norm TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS category_parent ON categories(parent_id);
CREATE INDEX IF NOT EXISTS category_name ON categories(name_norm);
CREATE TABLE IF NOT EXISTS vendors(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, name_norm TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS vendor_name ON vendors(name_norm);
CREATE TABLE IF NOT EXISTS offers(
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, name_norm TEXT NOT NULL,
  sku TEXT, sku_norm TEXT, vendor_id INTEGER REFERENCES vendors, category_id TEXT REFERENCES categories,
  group_id TEXT, price_minor INTEGER CHECK(price_minor>=0), oldprice_minor INTEGER CHECK(oldprice_minor>=0),
  currency TEXT REFERENCES currencies, available INTEGER CHECK(available IN (0,1)),
  url TEXT, raw_fields TEXT NOT NULL, raw_xml_attributes TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS offer_sku ON offers(sku_norm) WHERE sku_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS offer_name ON offers(name_norm);
CREATE INDEX IF NOT EXISTS offer_vendor ON offers(vendor_id);
CREATE INDEX IF NOT EXISTS offer_category ON offers(category_id);
CREATE INDEX IF NOT EXISTS offer_group ON offers(group_id);
CREATE INDEX IF NOT EXISTS offer_price ON offers(currency,price_minor);
CREATE TABLE IF NOT EXISTS attribute_values(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, value TEXT, name_norm TEXT NOT NULL, value_norm TEXT,
  UNIQUE(name,value));
CREATE INDEX IF NOT EXISTS attribute_lookup ON attribute_values(name_norm,value_norm);
CREATE TABLE IF NOT EXISTS offer_attributes(
  offer_seq INTEGER NOT NULL REFERENCES offers, ordinal INTEGER NOT NULL,
  value_id INTEGER NOT NULL REFERENCES attribute_values, PRIMARY KEY(offer_seq,ordinal)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS attribute_offers ON offer_attributes(value_id,offer_seq);
CREATE VIRTUAL TABLE IF NOT EXISTS offer_fts USING fts5(
  name, sku, vendor, category, features, description, content='', tokenize='unicode61 remove_diacritics 0');
CREATE TABLE IF NOT EXISTS search_terms(term TEXT PRIMARY KEY, frequency INTEGER NOT NULL) WITHOUT ROWID;
PRAGMA application_id=1397506372;
PRAGMA user_version=1;
COMMIT;
