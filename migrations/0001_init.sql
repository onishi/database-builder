-- 利用者とログイン
CREATE TABLE users (
  id TEXT PRIMARY KEY, iss TEXT NOT NULL, sub TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
  can_create_database INTEGER NOT NULL DEFAULT 0, is_owner INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, UNIQUE (iss, sub)
);
-- サービスの所有者は1人だけ
CREATE UNIQUE INDEX users_owner ON users (is_owner) WHERE is_owner = 1;
CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE login_states (id_hash TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE mcp_connections (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, client_name TEXT NOT NULL, scopes TEXT NOT NULL,
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
);

-- データベース。revision は同時書き込みの検出に使う（NULLを入れると制約違反でbatch全体が取り消される）
CREATE TABLE databases (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT '{}', settings TEXT NOT NULL DEFAULT '{}',
  deleted_at TEXT, revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE members (
  database_id TEXT NOT NULL, user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')), PRIMARY KEY (database_id, user_id)
);
CREATE INDEX members_user ON members (user_id);

-- 定義
CREATE TABLE tables (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', title_template TEXT, autolink INTEGER NOT NULL DEFAULT 1,
  position REAL NOT NULL DEFAULT 0, deleted_at TEXT
);
CREATE INDEX tables_db ON tables (database_id);
CREATE TABLE relation_types (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, key TEXT NOT NULL,
  from_table_id TEXT NOT NULL, to_table_id TEXT NOT NULL, name TEXT NOT NULL, inverse_name TEXT NOT NULL,
  to_single INTEGER NOT NULL DEFAULT 0,   -- 起点のレコードがつなげる相手は1件まで
  from_single INTEGER NOT NULL DEFAULT 0, -- 相手のレコードから見て起点は1件まで
  ordered INTEGER NOT NULL DEFAULT 0, allow_duplicates INTEGER NOT NULL DEFAULT 0,
  required INTEGER NOT NULL DEFAULT 0, position REAL NOT NULL DEFAULT 0, deleted_at TEXT
);
CREATE INDEX relation_types_db ON relation_types (database_id);
CREATE TABLE fields (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, table_id TEXT, relation_type_id TEXT,
  key TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', type TEXT NOT NULL,
  required INTEGER NOT NULL DEFAULT 0, config TEXT NOT NULL DEFAULT '{}',
  position REAL NOT NULL DEFAULT 0, deleted_at TEXT,
  CHECK ((table_id IS NULL) <> (relation_type_id IS NULL))
);
CREATE INDEX fields_db ON fields (database_id);

-- 中身
CREATE TABLE records (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, table_id TEXT NOT NULL,
  title TEXT NOT NULL, reading TEXT NOT NULL DEFAULT '', aliases TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
  props TEXT NOT NULL DEFAULT '{}', pins TEXT NOT NULL DEFAULT '[]', origins TEXT NOT NULL DEFAULT '{}',
  autolink INTEGER NOT NULL DEFAULT 1, merged_into TEXT, deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1, search_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX records_table ON records (database_id, table_id, deleted_at, title);
CREATE TABLE relations (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, relation_type_id TEXT NOT NULL,
  from_id TEXT NOT NULL, to_id TEXT NOT NULL, position REAL NOT NULL DEFAULT 0,
  props TEXT NOT NULL DEFAULT '{}', origins TEXT NOT NULL DEFAULT '{}', deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE INDEX relations_from ON relations (from_id, relation_type_id);
CREATE INDEX relations_to ON relations (to_id, relation_type_id);
CREATE INDEX relations_db ON relations (database_id);
CREATE TABLE views (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, table_id TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', position REAL NOT NULL DEFAULT 0, deleted_at TEXT
);
CREATE INDEX views_db ON views (database_id);
CREATE TABLE assets (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL,
  source_url TEXT, created_at TEXT NOT NULL
);
CREATE INDEX assets_db ON assets (database_id);

-- 出典
CREATE TABLE sources (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, url TEXT, title TEXT NOT NULL,
  trust TEXT NOT NULL DEFAULT 'general' CHECK (trust IN ('official','general','personal')), created_at TEXT NOT NULL
);
CREATE INDEX sources_db ON sources (database_id, url);
CREATE TABLE source_snapshots (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, fetched_at TEXT NOT NULL,
  content_hash TEXT, fetched_by TEXT NOT NULL, error TEXT
);
CREATE INDEX snapshots_source ON source_snapshots (source_id);
CREATE TABLE citations (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, source_id TEXT NOT NULL, snapshot_id TEXT NOT NULL,
  change_set_id TEXT NOT NULL, record_id TEXT, relation_id TEXT, target_key TEXT NOT NULL,
  quote TEXT NOT NULL, value TEXT, verification TEXT NOT NULL, adopted INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX citations_record ON citations (record_id);
CREATE INDEX citations_relation ON citations (relation_id);
CREATE INDEX citations_source ON citations (source_id);
CREATE INDEX citations_change ON citations (change_set_id);
CREATE TABLE review_items (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, record_id TEXT, relation_id TEXT, target_key TEXT,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', change_set_id TEXT,
  created_at TEXT NOT NULL, resolved_at TEXT, resolved_by TEXT
);
CREATE INDEX review_db ON review_items (database_id, resolved_at);

-- 履歴
CREATE TABLE change_sets (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, user_id TEXT NOT NULL, mcp_connection_id TEXT,
  actor TEXT NOT NULL, via TEXT NOT NULL, summary TEXT NOT NULL, source_id TEXT,
  idempotency_key TEXT, result TEXT, reverts TEXT, created_at TEXT NOT NULL
);
CREATE INDEX change_sets_db ON change_sets (database_id, created_at);
CREATE UNIQUE INDEX change_sets_idem ON change_sets (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, change_set_id TEXT NOT NULL, database_id TEXT NOT NULL,
  target_type TEXT NOT NULL, target_id TEXT NOT NULL, before TEXT, after TEXT NOT NULL
);
CREATE INDEX changes_set ON changes (change_set_id);
CREATE INDEX changes_target ON changes (target_id);
