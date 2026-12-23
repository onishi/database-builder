-- 招待。リンクのトークンはハッシュだけを保存する
CREATE TABLE invites (
  id TEXT PRIMARY KEY, database_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
  token_hash TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  used_by TEXT, used_at TEXT, revoked_at TEXT
);
CREATE INDEX invites_db ON invites (database_id);
-- 個人の記録。本人だけが読み書きし、共有データの履歴には残さない
CREATE TABLE user_notes (
  user_id TEXT NOT NULL, record_id TEXT NOT NULL, database_id TEXT NOT NULL,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5), dates TEXT NOT NULL DEFAULT '[]', memo TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL, PRIMARY KEY (user_id, record_id)
);
CREATE INDEX user_notes_db ON user_notes (database_id, user_id);
CREATE INDEX user_notes_record ON user_notes (record_id);
