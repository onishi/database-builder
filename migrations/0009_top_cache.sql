-- トップの計算結果の控え。データベースごとに1つ。revision、日付、版のどれかが違えば使わず、作り直す
CREATE TABLE top_cache (
  database_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, day TEXT NOT NULL, version TEXT NOT NULL, page TEXT NOT NULL
);
