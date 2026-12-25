/** ごみ箱からの完全削除。履歴、引用、個人の記録、画像も含めて消し、元に戻せない */
import { AppError, invalid, newId, notFound, now, type Ctx, type Row } from "./base";
import { loadSchema, parseRow, searchTextOf } from "./tx";

const IN = "IN (SELECT value FROM json_each(?))";

/** どこかから参照されている画像のID。履歴から戻せるものも含む */
async function usedAssets(db: D1Database, databaseId: string): Promise<Set<string>> {
  const res = await db.batch<Row>([
    db.prepare("SELECT props AS a, body AS b FROM records WHERE database_id = ? AND (instr(props, 'ast_') > 0 OR instr(body, 'ast_') > 0)").bind(databaseId),
    db.prepare("SELECT props AS a FROM relations WHERE database_id = ? AND instr(props, 'ast_') > 0").bind(databaseId),
    db.prepare("SELECT before AS a, after AS b FROM changes WHERE database_id = ? AND (instr(after, 'ast_') > 0 OR instr(coalesce(before, ''), 'ast_') > 0)").bind(databaseId),
    db.prepare("SELECT value AS a FROM citations WHERE database_id = ? AND instr(coalesce(value, ''), 'ast_') > 0").bind(databaseId),
  ]);
  return new Set(res.flatMap((r) => r.results).flatMap((r) => `${r.a ?? ""} ${r.b ?? ""}`.match(/ast_[a-z0-9]{16}/g) ?? []));
}

export async function purgeItems(ctx: Ctx, databaseId: string, ids: string[]): Promise<Row> {
  const { DB, FILES } = ctx.env;
  const s = await loadSchema(DB, databaseId);
  const defs = new Map([...s.tables.map((x) => ["table", x] as const), ...s.fields.map((x) => ["field", x] as const), ...s.relationTypes.map((x) => ["rel", x] as const), ...s.views.map((x) => ["view", x] as const)].map(([k, x]) => [x.id as string, { k, x: x as Row }]));
  const picked = { table: new Set<string>(), field: new Set<string>(), rel: new Set<string>(), view: new Set<string>() };
  const recIds: string[] = [];
  for (const id of ids) {
    const d = defs.get(id);
    if (!d) recIds.push(id);
    else if (!d.x.deleted_at) throw invalid(`「${d.x.name}」は、ごみ箱に入っていません`);
    else picked[d.k].add(id);
  }
  // テーブルを消すと、その中身と、そこにつながる定義も消える
  for (const r of s.relationTypes) if (picked.table.has(r.from_table_id) || picked.table.has(r.to_table_id)) picked.rel.add(r.id);
  for (const f of s.fields) if (picked.table.has(f.table_id!) || picked.rel.has(f.relation_type_id!)) picked.field.add(f.id);
  for (const v of s.views) if (picked.table.has(v.table_id)) picked.view.add(v.id);
  const j = (x: Iterable<string>) => JSON.stringify([...x]);
  const [r1, r2] = await DB.batch<Row>([
    DB.prepare(`SELECT id, title FROM records WHERE database_id = ? AND deleted_at IS NOT NULL AND id ${IN}`).bind(databaseId, j(recIds)),
    DB.prepare(`SELECT id, title FROM records WHERE database_id = ? AND table_id ${IN}`).bind(databaseId, j(picked.table)),
  ]);
  if (r1.results.length !== new Set(recIds).size) throw notFound("ごみ箱の項目");
  const recs = new Map([...r1.results, ...r2.results].map((r) => [r.id as string, r.title as string]));
  const R = j(recs.keys());
  const rels = (await DB.prepare(`SELECT id FROM relations WHERE database_id = ? AND (relation_type_id ${IN} OR from_id ${IN} OR to_id ${IN})`).bind(databaseId, j(picked.rel), R, R).all<Row>()).results.map((r) => r.id as string);
  const L = j(rels);
  const targets = j([...recs.keys(), ...rels, ...picked.table, ...picked.field, ...picked.rel, ...picked.view]);
  // 消えた名前が履歴の説明文に残らないようにする
  const names = [...recs.values(), ...Object.values(picked).flatMap((x) => [...x].map((id) => defs.get(id)!.x.name as string))].filter(Boolean).sort((a, b) => b.length - a.length);
  const sets = (await DB.prepare(`SELECT id, summary FROM change_sets WHERE database_id = ? AND id IN (SELECT change_set_id FROM changes WHERE target_id ${IN})`).bind(databaseId, targets).all<Row>()).results;
  const S = j(sets.map((x) => x.id));
  const summaries = sets.map((x) => ({ id: x.id, s: names.reduce((t: string, n) => t.replaceAll(`「${n}」`, "「（完全に削除）」"), x.summary) })).filter((x, i) => x.s !== sets[i].summary);
  // 残るレコードから、消すフィールドの値と検索用の文字を取り除く
  const live = [...picked.field].filter((f) => { const d = defs.get(f)!.x; return !picked.table.has(d.table_id) && !picked.rel.has(d.relation_type_id); });
  const rewrite: D1PreparedStatement[] = [];
  const rest = { ...s, fields: s.fields.filter((f) => !picked.field.has(f.id)) };
  for (const f of live) {
    const d = defs.get(f)!.x;
    const paths = [`$."${f}"`, `$."${f}"`];
    rewrite.push(
      DB.prepare(`UPDATE ${d.table_id ? "records" : "relations"} SET props = json_remove(props, ?), origins = json_remove(origins, ?) WHERE database_id = ? AND ${d.table_id ? "table_id" : "relation_type_id"} = ?`).bind(...paths, databaseId, d.table_id ?? d.relation_type_id),
      DB.prepare("UPDATE changes SET before = CASE WHEN before IS NULL THEN NULL ELSE json_remove(before, ?1, ?2) END, after = json_remove(after, ?1, ?2) WHERE database_id = ?3 AND (instr(after, ?4) > 0 OR instr(coalesce(before, ''), ?4) > 0) AND target_type IN ('record', 'relation')").bind(`$."props.${f}"`, `$."origins.${f}"`, databaseId, f),
      DB.prepare("DELETE FROM changes WHERE database_id = ? AND after = '{}'").bind(databaseId),
    );
    if (d.table_id) {
      const { results } = await DB.prepare("SELECT * FROM records WHERE database_id = ? AND table_id = ? AND json_type(props, ?) IS NOT NULL").bind(databaseId, d.table_id, paths[0]).all<Row>();
      for (const r of results.filter((x) => !recs.has(x.id))) rewrite.push(DB.prepare("UPDATE records SET search_text = ? WHERE id = ?").bind(searchTextOf(rest, parseRow("record", r)), r.id));
    }
  }
  const F = j(picked.field);
  const before = await usedAssets(DB, databaseId);
  const at = now();
  const count = ids.length;
  try {
    await DB.batch([
      DB.prepare("UPDATE databases SET revision = CASE WHEN revision = ? THEN revision + 1 ELSE NULL END WHERE id = ?").bind(s.database.revision, databaseId),
      DB.prepare(`DELETE FROM changes WHERE database_id = ? AND target_id ${IN}`).bind(databaseId, targets),
      DB.prepare(`DELETE FROM citations WHERE database_id = ? AND (record_id ${IN} OR relation_id ${IN} OR target_key ${IN})`).bind(databaseId, R, L, F),
      DB.prepare(`DELETE FROM review_items WHERE database_id = ? AND (record_id ${IN} OR relation_id ${IN} OR target_key ${IN})`).bind(databaseId, R, L, F),
      DB.prepare(`DELETE FROM page_fetches WHERE database_id = ? AND (record_id ${IN} OR field_id ${IN})`).bind(databaseId, R, F),
      DB.prepare(`DELETE FROM todo_skips WHERE database_id = ? AND record_id ${IN}`).bind(databaseId, R),
      DB.prepare("DELETE FROM top_cache WHERE database_id = ?").bind(databaseId),
      DB.prepare(`DELETE FROM user_notes WHERE database_id = ? AND record_id ${IN}`).bind(databaseId, R),
      DB.prepare(`DELETE FROM relations WHERE database_id = ? AND id ${IN}`).bind(databaseId, L),
      DB.prepare(`UPDATE records SET merged_into = NULL WHERE database_id = ? AND merged_into ${IN}`).bind(databaseId, R),
      DB.prepare(`DELETE FROM records WHERE database_id = ? AND id ${IN}`).bind(databaseId, R),
      ...rewrite,
      ...(["fields", "relation_types", "views", "tables"] as const).map((n, i) => DB.prepare(`DELETE FROM ${n} WHERE database_id = ? AND id ${IN}`).bind(databaseId, j([picked.field, picked.rel, picked.view, picked.table][i]))),
      ...summaries.map((x) => DB.prepare("UPDATE change_sets SET summary = ? WHERE id = ?").bind(x.s, x.id)),
      DB.prepare(`UPDATE change_sets SET result = '{}' WHERE id ${IN}`).bind(S),
      DB.prepare(`DELETE FROM change_sets WHERE id ${IN} AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.change_set_id = change_sets.id)`).bind(S),
      DB.prepare("INSERT INTO change_sets (id, database_id, user_id, actor, via, summary, created_at) VALUES (?,?,?,?,?,?,?)").bind(newId("cs"), databaseId, ctx.user.id, ctx.actor, ctx.via, `ごみ箱の${count}件を完全に削除`, at),
    ]);
  } catch (e) {
    if (/databases\.revision/.test(String(e))) throw new AppError("busy", "ほかの変更と重なりました。もう一度お試しください");
    throw e;
  }
  // どこからも参照されなくなった画像と、使われないまま1日過ぎた画像を消す
  const after = await usedAssets(DB, databaseId);
  const { results: assets } = await DB.prepare("SELECT id, created_at FROM assets WHERE database_id = ?").bind(databaseId).all<Row>();
  const old = new Date(Date.now() - 86400_000).toISOString();
  const drop = assets.filter((a) => !after.has(a.id) && (before.has(a.id) || a.created_at < old)).map((a) => a.id as string);
  for (let i = 0; i < drop.length; i += 1000) await FILES.delete(drop.slice(i, i + 1000).map((a) => `${databaseId}/${a}`));
  if (drop.length) await DB.prepare(`DELETE FROM assets WHERE database_id = ? AND id ${IN}`).bind(databaseId, j(drop)).run();
  return { purged: { records: recs.size, definitions: Object.values(picked).reduce((n, x) => n + x.size, 0), images: drop.length } };
}

export async function purgeDatabase(ctx: Ctx, databaseId: string, confirmName: string): Promise<Row> {
  const { DB, FILES } = ctx.env;
  const d = await DB.prepare("SELECT name, deleted_at FROM databases WHERE id = ?").bind(databaseId).first<Row>();
  if (!d?.deleted_at) throw invalid("先にデータベースをごみ箱に入れてください");
  if (d.name !== confirmName) throw invalid("名前が一致しません");
  const by = ["changes", "change_sets", "citations", "review_items", "page_fetches", "todo_skips", "routine_runs", "top_cache", "user_notes", "relations", "records", "fields", "relation_types", "views", "tables", "assets", "invites", "members"];
  // 途中で復元されていたら何も消さない
  const guard = DB.prepare("UPDATE databases SET revision = CASE WHEN deleted_at IS NOT NULL THEN revision + 1 ELSE NULL END WHERE id = ?").bind(databaseId);
  await DB.batch([
    guard,
    DB.prepare("DELETE FROM source_snapshots WHERE source_id IN (SELECT id FROM sources WHERE database_id = ?)").bind(databaseId),
    DB.prepare("DELETE FROM sources WHERE database_id = ?").bind(databaseId),
    ...by.map((n) => DB.prepare(`DELETE FROM ${n} WHERE database_id = ?`).bind(databaseId)),
    DB.prepare("DELETE FROM databases WHERE id = ?").bind(databaseId),
  ]);
  for (;;) {
    const l = await FILES.list({ prefix: `${databaseId}/` });
    if (l.objects.length) await FILES.delete(l.objects.map((o) => o.key));
    if (!l.truncated) break;
  }
  return { purged: true };
}
