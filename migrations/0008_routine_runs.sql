-- ルーチンを最後に実行した日時と、短い記録
CREATE TABLE routine_runs (
  database_id TEXT NOT NULL, routine_id TEXT NOT NULL,
  done_at TEXT NOT NULL, note TEXT NOT NULL, user_id TEXT NOT NULL,
  PRIMARY KEY (database_id, routine_id)
);
