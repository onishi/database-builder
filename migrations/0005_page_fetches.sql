-- URL先から値を埋めようとした結果。同じページを何度も見に行かないために残す
CREATE TABLE page_fetches (
  record_id TEXT NOT NULL, field_id TEXT NOT NULL, database_id TEXT NOT NULL,
  url TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('found','blocked','none','refused','failed')),
  error TEXT, fetched_at TEXT NOT NULL,
  PRIMARY KEY (record_id, field_id)
);
CREATE INDEX page_fetches_db ON page_fetches (database_id);
