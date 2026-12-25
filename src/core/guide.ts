/**
 * データベースごとの運用。ルール（いつも守る決まり）、ゴール（目指す状態）、ルーチン（繰り返す作業）を持ち、
 * タスクは、ゴールに合わないレコードをその場で数えて出す。
 * 履歴と書き出しの互換のため、保存する名前は、ルールが guide、ゴールが rules のまま
 */
import { z } from "zod";
import { AppError, dbPath, invalid, newId, notFound, now, type Ctx, type Row } from "./base";
import { Converter } from "./design";
import { conditions, filterInput } from "./records";
import { fieldsOf, findField, findTable } from "./schema";
import { active, loadSchema, type Schema, type Tx } from "./tx";
import { normalize } from "../shared/text";

export const guideText = z.string().max(10_000);
const base = {
  name: z.string().trim().min(1).max(60),
  filters: z.array(filterInput).max(10).optional().describe("対象を絞る条件。省略するとテーブルの全件"),
  require: z.array(z.string().min(1).max(150)).min(1).max(20).describe("埋まっているべきもの。summary（短い説明）、body（本文）、reading（ふりがな）、フィールドのkey、リレーションの名前"),
  how: z.string().max(3000).optional().describe("進め方。どこを見て、どう埋めるか"),
};
export const goalInput = z.object({ id: z.string().optional().describe("今あるゴールを直すときのID。省略すると新しいゴール"), table: z.string().describe("テーブルの key か名前"), ...base });
const savedRule = z.object({ id: z.string().regex(/^rule_[a-z0-9]{16}$/), table_id: z.string(), ...base });
type Rule = z.infer<typeof savedRule>;
const routineBase = { name: z.string().trim().min(1).max(60), steps: z.string().trim().min(1).max(5000).describe("手順。頼まれ方、見る場所、終わり方など") };
export const routineInput = z.object({ id: z.string().optional().describe("今あるルーチンを直すときのID。省略すると新しいルーチン"), ...routineBase });
const savedRoutine = z.object({ id: z.string().regex(/^rtn_[a-z0-9]{16}$/), ...routineBase });
type Routine = z.infer<typeof savedRoutine>;

const COLUMNS = ["summary", "body", "reading"];
const rulesOf = (s: Schema): Rule[] => s.database.settings.rules ?? [];
const routinesOf = (s: Schema): Routine[] => s.database.settings.routines ?? [];
type Form = "id" | "name";
const converter = (s: Schema, out: Form, strict = out === "id") => new Converter(s, out, strict, { titles: new Map() });

/** 読み込んだファイルの設定は信用せず、決めた形に合うものだけを使う */
export function safeSettings(x: unknown): Row {
  const d = (x && typeof x === "object" ? x : {}) as Row;
  const guide = guideText.safeParse(d.guide);
  const rules = z.array(savedRule).max(20).safeParse(d.rules);
  const routines = z.array(savedRoutine).max(20).safeParse(d.routines);
  return { ...(guide.success && guide.data && { guide: guide.data }), ...(rules.success && rules.data.length && { rules: rules.data }), ...(routines.success && routines.data.length && { routines: routines.data }) };
}

/** 名前やIDの重なりは、どれを指すか分からなくなるので断る */
const distinct = (xs: { id: string; name: string }[], what: string) => {
  for (const k of ["id", "name"] as const) if (new Set(xs.map((x) => normalize(x[k]))).size !== xs.length) throw invalid(`${what}の名前かIDが重複しています`);
};

export async function saveGuide(t: Tx, i: { guide?: string; goals?: z.infer<typeof goalInput>[]; routines?: z.infer<typeof routineInput>[] }): Promise<Row> {
  const { database } = t.schema;
  const next = { ...database.settings };
  if (i.guide !== undefined) next.guide = i.guide.trim() || undefined;
  if (i.routines) {
    const old = new Set(routinesOf(t.schema).map((r) => r.id));
    const routines = i.routines.map((r): Routine => {
      if (r.id && !old.has(r.id)) throw notFound(`ルーチン ${r.id}`);
      return { id: r.id ?? newId("rtn"), name: r.name, steps: r.steps };
    });
    distinct(routines, "ルーチン");
    next.routines = routines.length ? routines : undefined;
  }
  if (i.goals) {
    const c = converter(t.schema, "id");
    const old = new Set(rulesOf(t.schema).map((r) => r.id));
    const rules = i.goals.map((r): Rule => {
      if (r.id && !old.has(r.id)) throw notFound(`ゴール ${r.id}`);
      const table = findTable(t.schema, r.table);
      return {
        id: r.id ?? newId("rule"), name: r.name, table_id: table.id, ...(r.how?.trim() && { how: r.how.trim() }),
        ...(r.filters?.length && { filters: c.viewConfig(table.id, { filters: r.filters }).filters }),
        require: [...new Set(r.require.map((k) => (COLUMNS.includes(k) ? k : c.any(table.id, k)!)))],
      };
    });
    distinct(rules, "ゴール");
    // 値の形が正しいかを、保存する前に確かめる
    for (const r of rules) await compile(t.db, t.schema, r);
    next.rules = rules.length ? rules : undefined;
  }
  database.settings = JSON.parse(JSON.stringify(next));
  return {};
}

interface Part { key: string; sql: string; binds: unknown[] }
interface Compiled { rule: Rule; table: Row; where: string; binds: unknown[]; parts: Part[] }

/** 条件をSQLにする。使っている項目が消えていれば、範囲を広げず、エラーにする */
async function compile(db: D1Database, s: Schema, rule: Rule): Promise<Compiled> {
  const table = active(s.tables as any[]).find((t) => t.id === rule.table_id);
  if (!table) throw invalid("対象のテーブルがありません");
  const c = converter(s, "id");
  const { where, binds } = await conditions(db, s, { table: table.id, filters: c.viewConfig(table.id, { filters: rule.filters ?? [] }).filters });
  const all = await conditions(db, s, { table: table.id });
  const parts = await Promise.all(rule.require.map(async (k): Promise<Part> => {
    if (COLUMNS.includes(k)) return { key: k, sql: `trim(r.${k}) = ''`, binds: [] };
    const field = c.any(table.id, k)!;
    const q = await conditions(db, s, { table: table.id, filters: [{ field, op: "empty" }] });
    // 共通の条件を除いた残りが「空」の条件
    return { key: k, sql: q.where.slice(all.where.length + " AND ".length), binds: q.binds.slice(all.binds.length) };
  }));
  return { rule, table, where, binds, parts };
}
const missing = (c: Compiled) => `(${c.parts.map((p) => `(${p.sql})`).join(" OR ")})`;
const missingBinds = (c: Compiled) => c.parts.flatMap((p) => p.binds);
const SKIPPED = "EXISTS (SELECT 1 FROM todo_skips k WHERE k.database_id = r.database_id AND k.rule_id = ? AND k.record_id = r.id)";

/** AIには名前で、画面にはIDで返す */
function present(s: Schema, rule: Rule, form: Form): Row {
  const table = s.tables.find((t) => t.id === rule.table_id && !t.deleted_at);
  const c = converter(s, form, false);
  return {
    id: rule.id, name: rule.name, table: table?.key ?? null, ...(rule.how && { how: rule.how }),
    ...(table && rule.filters && { filters: c.viewConfig(table.id, { filters: rule.filters }).filters }),
    require: table ? rule.require.map((k) => (COLUMNS.includes(k) ? k : c.any(table.id, k))).filter(Boolean) : [],
  };
}

/** ゴールごとのタスクの数。saved には、いま保存したレコードのうち、まだ埋まっていない数を入れる */
export async function todoOf(db: D1Database, s: Schema, ids: string[] = [], form: Form = "name"): Promise<Row[]> {
  const rules = await Promise.all(rulesOf(s).map(async (rule) => {
    try {
      return { rule, c: await compile(db, s, rule) };
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      return { rule, problem: e.message };
    }
  }));
  const ok = rules.flatMap((r) => r.c ?? []);
  const res = ok.length ? await db.batch<Row>(ok.map((c) => db.prepare(
    `SELECT count(*) AS total, coalesce(sum(m AND NOT k), 0) AS remaining, coalesce(sum(m AND k), 0) AS skipped, coalesce(sum(m AND NOT k AND j), 0) AS saved
     FROM (SELECT ${missing(c)} AS m, ${SKIPPED} AS k, r.id IN (SELECT value FROM json_each(?)) AS j FROM records r WHERE ${c.where})`,
  ).bind(...missingBinds(c), c.rule.id, JSON.stringify(ids), ...c.binds))) : [];
  const n = new Map(ok.map((c, i) => [c.rule.id, res[i].results[0]]));
  return rules.map((r) => {
    const { saved, ...count } = n.get(r.rule.id) ?? {};
    return { ...present(s, r.rule, form), ...count, ...(ids.length && saved ? { saved } : {}), ...(r.problem && { problem: `数えられません：${r.problem}` }) };
  });
}

/** ルーチンと、前回の実行。手順は、定義と一緒に毎回渡すと長いので、求められたときだけ付ける */
export async function routinesWithRuns(db: D1Database, s: Schema, steps: boolean): Promise<Row[]> {
  const routines = routinesOf(s);
  if (!routines.length) return [];
  const { results } = await db.prepare("SELECT routine_id, done_at, note FROM routine_runs WHERE database_id = ?").bind(s.database.id).all<Row>();
  const last = new Map(results.map((r) => [r.routine_id, { at: r.done_at, ...(r.note && { note: r.note }) }]));
  return routines.map((r) => ({ id: r.id, name: r.name, last_run: last.get(r.id) ?? null, ...(steps && { steps: r.steps }) }));
}

export async function finishRoutine(ctx: Ctx, i: { database_id: string; routine: string; note?: string }): Promise<Row> {
  const s = await loadSchema(ctx.env.DB, i.database_id);
  const r = routinesOf(s).find((x) => x.id === i.routine || normalize(x.name) === normalize(i.routine));
  if (!r) throw notFound(`ルーチン「${i.routine}」`);
  const at = now();
  await ctx.env.DB.prepare("INSERT INTO routine_runs (database_id, routine_id, done_at, note, user_id) VALUES (?,?,?,?,?) ON CONFLICT DO UPDATE SET done_at = excluded.done_at, note = excluded.note, user_id = excluded.user_id").bind(i.database_id, r.id, at, i.note ?? "", ctx.user.id).run();
  return { routine: r.name, last_run: { at, ...(i.note && { note: i.note }) } };
}

const ruleOf = (s: Schema, k: string): Rule => {
  const r = rulesOf(s).find((x) => x.id === k || normalize(x.name) === normalize(k));
  if (!r) throw notFound(`ゴール「${k}」`);
  return r;
};

export async function getTodo(ctx: Ctx, i: { database_id: string; goal?: string; skipped?: boolean; limit: number; cursor?: string }): Promise<Row> {
  const { DB } = ctx.env;
  const s = await loadSchema(DB, i.database_id);
  const [goals, routines] = await Promise.all([todoOf(DB, s, [], ctx.via === "web" ? "id" : "name"), routinesWithRuns(DB, s, true)]);
  const out: Row = { guide: s.database.settings.guide ?? "", goals, routines };
  const id = i.goal ? ruleOf(s, i.goal).id : goals.find((r) => (i.skipped ? r.skipped : r.remaining))?.id;
  const now = goals.find((r) => r.id === id);
  if (!now || now.problem) return { ...out, items: [] };
  const c = await compile(DB, s, ruleOf(s, now.id));
  const offset = Math.max(0, Math.trunc(Number(i.cursor)) || 0);
  const { results } = await DB.prepare(
    `SELECT r.id, r.title, r.props, k.reason, ${c.parts.map((p, n) => `(${p.sql}) AS m${n}`).join(", ")}
     FROM records r LEFT JOIN todo_skips k ON k.database_id = r.database_id AND k.rule_id = ? AND k.record_id = r.id
     WHERE ${c.where} AND ${missing(c)} AND k.record_id IS ${i.skipped ? "NOT " : ""}NULL ORDER BY r.created_at DESC, r.id LIMIT ? OFFSET ?`,
  ).bind(...missingBinds(c), c.rule.id, ...c.binds, ...missingBinds(c), i.limit, offset).all<Row>();
  const fields = fieldsOf(s, c.table.id);
  const urls = fields.filter((f) => f.type === "url");
  const fills = c.parts.flatMap((p) => { const f = findField(s, c.table.id, p.key); return f?.type === "image" && f.config.fill_from ? [f] : []; });
  // 画像を取りに行って取れなかったものは、その理由も添える
  const tried = fills.length ? (await DB.prepare("SELECT record_id, error FROM page_fetches WHERE database_id = ? AND error IS NOT NULL AND field_id IN (SELECT value FROM json_each(?)) AND record_id IN (SELECT value FROM json_each(?))").bind(i.database_id, JSON.stringify(fills.map((f) => f.id)), JSON.stringify(results.map((r) => r.id))).all<Row>()).results : [];
  const why = new Map(tried.map((r) => [r.record_id, r.error]));
  const total = i.skipped ? now.skipped : now.remaining;
  const steps = [
    ...(fills.length ? [`画像の項目（${fills.map((f) => f.key).join("、")}）は fill_from_url で埋める`] : []),
    "書き終えたら get_todo をもう一度呼び、タスクが減ったことを確かめる", "元の資料が読めないなど、どうしても埋められないものは、推測で埋めず、skip_todo に理由を付けて外す",
  ];
  return {
    ...out, goal: now.id,
    items: results.map((r) => {
      const props = JSON.parse(r.props);
      const src = Object.fromEntries(urls.filter((f) => props[f.id]).map((f) => [f.key, props[f.id]]));
      return { id: r.id, title: r.title, url: `${ctx.env.APP_ORIGIN}${dbPath(s.database)}/r/${r.id}`, missing: c.parts.flatMap((p, n) => (r[`m${n}`] ? [now.require[n]] : [])), ...(Object.keys(src).length && { sources: src }), ...(why.has(r.id) && { tried: why.get(r.id) }), ...(r.reason && { reason: r.reason }) };
    }),
    ...(offset + results.length < total ? { next_cursor: String(offset + results.length) } : {}),
    ...(ctx.via === "mcp" && results.length && !i.skipped ? { next: `${steps.join("。")}。` } : {}),
  };
}

export async function skipTodo(ctx: Ctx, i: { database_id: string; goal: string; ids: string[]; reason?: string; undo?: boolean }): Promise<Row> {
  const { DB } = ctx.env;
  const s = await loadSchema(DB, i.database_id);
  const rule = ruleOf(s, i.goal);
  const ids = JSON.stringify(i.ids);
  if (i.undo) {
    const r = await DB.prepare("DELETE FROM todo_skips WHERE database_id = ? AND rule_id = ? AND record_id IN (SELECT value FROM json_each(?))").bind(i.database_id, rule.id, ids).run();
    return { restored: r.meta.changes };
  }
  if (!i.reason) throw invalid("対象から外す理由を reason に書いてください");
  const { results } = await DB.prepare("SELECT id FROM records WHERE database_id = ? AND table_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(i.database_id, rule.table_id, ids).all<Row>();
  const lost = i.ids.filter((id) => !results.some((r) => r.id === id));
  if (lost.length) throw notFound(`対象のテーブルのレコード ${lost.slice(0, 5).join("、")}`);
  await DB.prepare("INSERT INTO todo_skips (database_id, rule_id, record_id, reason, user_id, created_at) SELECT ?, ?, value, ?, ?, ? FROM json_each(?) WHERE true ON CONFLICT DO UPDATE SET reason = excluded.reason, user_id = excluded.user_id, created_at = excluded.created_at")
    .bind(i.database_id, rule.id, i.reason, ctx.user.id, now(), ids).run();
  return { skipped: results.length };
}
