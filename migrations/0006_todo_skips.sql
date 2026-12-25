-- 完成の条件から外したレコード。元のページが読めないなど、埋められない理由を残す
CREATE TABLE todo_skips (
  database_id TEXT NOT NULL, rule_id TEXT NOT NULL, record_id TEXT NOT NULL,
  reason TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (database_id, rule_id, record_id)
);
