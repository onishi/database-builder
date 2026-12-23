-- 閲覧画面の設定。「menu」「top」「page.テーブルID」「colors.フィールドID」ごとに値を持つ
ALTER TABLE databases ADD COLUMN design TEXT NOT NULL DEFAULT '{}';
