-- URLに使う短い名前。/d/lisa のように開ける。付けていなければIDで開く
ALTER TABLE databases ADD COLUMN slug TEXT;
CREATE UNIQUE INDEX databases_slug ON databases (slug);
