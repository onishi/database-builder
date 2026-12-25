-- 統合したレコードの引用を探すときに、全件を読まないようにする。統合されたものだけを載せる
CREATE INDEX records_merged ON records (merged_into) WHERE merged_into IS NOT NULL;
