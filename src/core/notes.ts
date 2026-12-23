/** 個人の記録（評価、体験した日、メモ）。必ず本人の user_id で絞り、共有データや履歴には混ぜない */
import { invalid, notFound, now, type Ctx, type Row } from "./base";
import { parseDate } from "./fieldtypes";

const show = (r: Row): Row => ({ rating: r.rating, dates: JSON.parse(r.dates), memo: r.memo, updated_at: r.updated_at });

export async function myNotes(ctx: Ctx, databaseId: string, i: { record_id?: string; limit: number; cursor?: string }): Promise<Row> {
  const { DB } = ctx.env;
  if (i.record_id) {
    // 統合された側に書いた記録も、統合先のページから読めるようにする
    const { results } = await DB.prepare(
      `SELECT n.*, r.id AS rid, r.title, r.merged_into FROM user_notes n JOIN records r ON r.id = n.record_id
       WHERE n.user_id = ? AND n.database_id = ? AND ((r.id = ? AND r.deleted_at IS NULL) OR r.merged_into = ?) ORDER BY n.updated_at DESC`,
    ).bind(ctx.user.id, databaseId, i.record_id, i.record_id).all<Row>();
    const own = results.find((r) => r.rid === i.record_id);
    const merged = results.filter((r) => r !== own).map((r) => ({ title: r.title, ...show(r) }));
    return { note: own ? show(own) : null, ...(merged.length ? { merged } : {}) };
  }
  const offset = Math.max(0, Number(i.cursor ?? 0) || 0);
  const from = "FROM user_notes n JOIN records r ON r.id = n.record_id JOIN tables t ON t.id = r.table_id WHERE n.user_id = ? AND n.database_id = ? AND r.deleted_at IS NULL AND t.deleted_at IS NULL";
  const [rows, count] = await DB.batch<Row>([
    DB.prepare(`SELECT n.*, r.id AS rid, r.title, t.name AS table_name ${from} ORDER BY coalesce((SELECT max(value) FROM json_each(n.dates)), '') DESC, n.updated_at DESC LIMIT ? OFFSET ?`).bind(ctx.user.id, databaseId, i.limit, offset),
    DB.prepare(`SELECT count(*) AS n ${from}`).bind(ctx.user.id, databaseId),
  ]);
  const total = count.results[0].n as number;
  return { total, notes: rows.results.map((r) => ({ record: { id: r.rid, title: r.title, table: r.table_name }, ...show(r) })), ...(offset + rows.results.length < total ? { next_cursor: String(offset + rows.results.length) } : {}) };
}

export async function writeMyNote(ctx: Ctx, databaseId: string, i: { record_id: string; rating?: number | null; dates?: string[]; memo?: string }): Promise<Row> {
  const { DB } = ctx.env;
  if (!(await DB.prepare("SELECT 1 FROM records WHERE id = ? AND database_id = ? AND deleted_at IS NULL").bind(i.record_id, databaseId).first())) throw notFound("レコード");
  const cur = await DB.prepare("SELECT * FROM user_notes WHERE user_id = ? AND record_id = ?").bind(ctx.user.id, i.record_id).first<Row>();
  const next = {
    rating: i.rating === undefined ? (cur?.rating ?? null) : i.rating,
    dates: i.dates ? [...new Set(i.dates.filter((d) => d.trim()).map((d) => parseDate(d).value))].sort() : cur ? JSON.parse(cur.dates) : [],
    memo: i.memo === undefined ? (cur?.memo ?? "") : i.memo.trim(),
  };
  if (next.dates.length > 200) throw invalid("体験した日は200件までです");
  if (next.rating === null && !next.dates.length && !next.memo) {
    await DB.prepare("DELETE FROM user_notes WHERE user_id = ? AND record_id = ?").bind(ctx.user.id, i.record_id).run();
    return { note: null };
  }
  const at = now();
  await DB.prepare("INSERT INTO user_notes (user_id, record_id, database_id, rating, dates, memo, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (user_id, record_id) DO UPDATE SET rating = excluded.rating, dates = excluded.dates, memo = excluded.memo, updated_at = excluded.updated_at")
    .bind(ctx.user.id, i.record_id, databaseId, next.rating, JSON.stringify(next.dates), next.memo, at).run();
  return { note: { ...next, updated_at: at } };
}
