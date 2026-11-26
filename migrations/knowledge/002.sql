ALTER TABLE knowledge_chunks ADD COLUMN claim_key TEXT;
ALTER TABLE knowledge_chunks ADD COLUMN claim_value TEXT;
ALTER TABLE knowledge_versions ADD COLUMN observed_at TEXT;
PRAGMA user_version=2;
