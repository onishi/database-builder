import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { AppError, invalid, newId, now, type Ctx, type Row } from "./base";
import { safeDesign, safeTheme } from "./design";
import { safeSettings } from "./guide";
import { imageType } from "./fetch";
import { TYPES, FIELD_TYPES, isEmpty, parseDate, type FieldType } from "./fieldtypes";
import { normalize } from "../shared/text";

export const FORMAT = "database-builder";
const TABLES = {
  tables: ["key", "name", "description", "title_template", "autolink", "position"],
  relation_types: ["key", "from_table_id", "to_table_id", "name", "inverse_name", "to_single", "from_single", "ordered", "allow_duplicates", "required", "position"],
  fields: ["table_id", "relation_type_id", "key", "name", "description", "type", "required", "config", "position"],
  records: ["table_id", "title", "reading", "aliases", "summary", "body", "props", "pins", "origins", "autolink", "created_at", "updated_at"],
  relations: ["relation_type_id", "from_id", "to_id", "position", "props", "origins", "created_at"],
  views: ["table_id", "name", "kind", "config", "position"],
  assets: ["mime_type", "size", "source_url", "created_at"],
  sources: ["url", "title", "trust", "created_at"],
  source_snapshots: ["source_id", "fetched_at", "content_hash", "fetched_by", "error"],
  citations: ["source_id", "snapshot_id", "record_id", "relation_id", "target_key", "quote", "value", "verification", "adopted", "created_at"],
} as const;
type Name = keyof typeof TABLES;
const JSON_COLS = new Set(["config", "aliases", "props", "pins", "origins"]);
const SOFT = new Set<Name>(["tables", "relation_types", "fields", "records", "relations", "views"]);

/** userId を渡すと、その人自身の個人の記録だけを含める。ほかの人の記録は決して含めない */
export async function exportData(db: D1Database, databaseId: string, userId?: string): Promise<Row> {
  const names = Object.keys(TABLES) as Name[];
  const res = await db.batch<Row>([
    db.prepare("SELECT name, description, theme, settings, design FROM databases WHERE id = ?").bind(databaseId),
    ...names.map((n) =>
      n === "source_snapshots"
        ? db.prepare("SELECT p.* FROM source_snapshots p JOIN sources s ON s.id = p.source_id WHERE s.database_id = ?").bind(databaseId)
        : db.prepare(`SELECT * FROM ${n} WHERE database_id = ?${SOFT.has(n) ? " AND deleted_at IS NULL" : ""}`).bind(databaseId),
    ),
  ]);
  const d = res[0].results[0];
  const out: Row = { format: FORMAT, version: 1, exported_at: now(), database: { ...d, theme: JSON.parse(d.theme), settings: JSON.parse(d.settings), design: JSON.parse(d.design) } };
  names.forEach((n, i) => {
    out[n] = res[i + 1].results.map((r) => Object.fromEntries([["id", r.id], ...TABLES[n].map((c) => [c, JSON_COLS.has(c) ? JSON.parse(r[c]) : r[c]])]));
  });
  // 削除済みの定義や相手を指す行は、読み込み先で行き場がないので含めない
  const t = new Set(out.tables.map((x: Row) => x.id));
  out.relation_types = out.relation_types.filter((x: Row) => t.has(x.from_table_id) && t.has(x.to_table_id));
  const rt = new Set(out.relation_types.map((x: Row) => x.id));
  out.fields = out.fields.filter((x: Row) => t.has(x.table_id) || rt.has(x.relation_type_id));
  out.records = out.records.filter((x: Row) => t.has(x.table_id));
  const rec = new Set(out.records.map((x: Row) => x.id));
  out.relations = out.relations.filter((x: Row) => rt.has(x.relation_type_id) && rec.has(x.from_id) && rec.has(x.to_id));
  const rel = new Set(out.relations.map((x: Row) => x.id));
  out.views = out.views.filter((x: Row) => t.has(x.table_id));
  out.citations = out.citations.filter((x: Row) => rec.has(x.record_id) || rel.has(x.relation_id));
  const f = new Set(out.fields.map((x: Row) => x.id));
  for (const r of [...out.records, ...out.relations]) r.props = Object.fromEntries(Object.entries(r.props).filter(([k]) => f.has(k)));
  for (const r of out.records) r.pins = r.pins.filter((p: Row) => rec.has(p.to));
  const skips = await db.prepare("SELECT rule_id, record_id, reason FROM todo_skips WHERE database_id = ?").bind(databaseId).all<Row>();
  out.todo_skips = skips.results.filter((x) => rec.has(x.record_id));
  const runs = await db.prepare("SELECT routine_id, done_at, note FROM routine_runs WHERE database_id = ?").bind(databaseId).all<Row>();
  if (runs.results.length) out.routine_runs = runs.results;
  if (userId) {
    const { results } = await db.prepare("SELECT record_id, rating, dates, memo, updated_at FROM user_notes WHERE database_id = ? AND user_id = ?").bind(databaseId, userId).all<Row>();
    const mine = results.filter((x) => rec.has(x.record_id)).map((x) => ({ ...x, dates: JSON.parse(x.dates) }));
    if (mine.length) out.my_notes = mine;
  }
  return out;
}

export async function exportZip(ctx: Ctx, databaseId: string): Promise<Uint8Array<ArrayBuffer>> {
  const data = await exportData(ctx.env.DB, databaseId, ctx.user.id);
  if (data.assets.reduce((n: number, a: Row) => n + a.size, 0) > 60_000_000) throw new AppError("too_large", "画像の合計が60MBを超えるため、まとめて書き出せません");
  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = { "data.json": [strToU8(JSON.stringify(data, null, 1)), { level: 6 }] };
  for (const a of data.assets) {
    const o = await ctx.env.FILES.get(`${databaseId}/${a.id}`);
    if (o) files[`images/${a.id}`] = [new Uint8Array(await o.arrayBuffer()), { level: 0 }];
  }
  return zipSync(files) as Uint8Array<ArrayBuffer>;
}

/** 書き出したデータから、新しいデータベースを作る。IDはすべて振り直す。 */
export async function importData(ctx: Ctx, bytes: Uint8Array | Row, name?: string): Promise<Row> {
  let images: Record<string, Uint8Array> = {};
  let raw: Row;
  try {
    if (bytes instanceof Uint8Array) {
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        let total = 0;
        const files = unzipSync(bytes, { filter: (f) => (total += f.originalSize) < 90_000_000 && (f.name === "data.json" || /^images\/ast_[a-z0-9]{16}$/.test(f.name)) });
        images = files;
        raw = JSON.parse(strFromU8(files["data.json"]));
      } else raw = JSON.parse(strFromU8(bytes));
    } else raw = bytes;
  } catch {
    throw invalid("書き出したファイル（ZIPかJSON）として読めません");
  }
  if (raw?.format !== FORMAT || raw.version !== 1) throw invalid("対応していない形式か版です");
  const names = Object.keys(TABLES) as Name[];
  for (const n of names) if (!Array.isArray(raw[n] ?? [])) throw invalid(`${n} が配列ではありません`);

  const map = new Map<string, string>();
  for (const n of names) for (const r of raw[n] ?? []) {
    if (!/^[a-z]{2,4}_[a-z0-9]{16}$/.test(r?.id) || map.has(r.id)) throw invalid(`${n} に不正か重複したIDがあります`);
    map.set(r.id, newId(r.id.split("_")[0]));
  }
  for (const f of raw.fields ?? []) for (const o of f.config?.options ?? []) if (/^opt_[a-z0-9]{16}$/.test(o.id)) map.set(o.id, newId("opt"));
  const oldAsset = new Map((raw.assets ?? []).map((a: Row) => [map.get(a.id), a.id]));
  // キーも値も、既知のIDだけを一括で置き換える
  const d: Row = JSON.parse(JSON.stringify(raw).replace(/\b[a-z]{2,4}_[a-z0-9]{16}\b/g, (id) => map.get(id) ?? id));

  const id = newId("db");
  const cs = newId("cs");
  const at = now();
  const ids = (n: Name) => new Set((d[n] ?? []).map((x: Row) => x.id));
  const [tables, rts, recs, rels, srcs, snaps] = [ids("tables"), ids("relation_types"), ids("records"), ids("relations"), ids("sources"), ids("source_snapshots")];
  const need = (ok: boolean, what: string) => {
    if (!ok) throw invalid(`参照先のないデータがあります（${what}）`);
  };
  for (const r of d.relation_types ?? []) need(tables.has(r.from_table_id) && tables.has(r.to_table_id), "リレーション");
  for (const f of d.fields ?? []) {
    need(f.table_id ? tables.has(f.table_id) && !f.relation_type_id : rts.has(f.relation_type_id), "フィールド");
    if (!FIELD_TYPES.includes(f.type)) throw invalid(`未対応の型 ${f.type} があります`);
  }
  for (const r of d.records ?? []) need(tables.has(r.table_id) && typeof r.title === "string", "レコード");
  for (const r of d.relations ?? []) need(rts.has(r.relation_type_id) && recs.has(r.from_id) && recs.has(r.to_id), "つながり");
  for (const v of d.views ?? []) need(tables.has(v.table_id), "ビュー");
  for (const s of d.source_snapshots ?? []) need(srcs.has(s.source_id), "出典");
  for (const c of d.citations ?? []) need(srcs.has(c.source_id) && snaps.has(c.snapshot_id) && (recs.has(c.record_id) || rels.has(c.relation_id)), "引用");
  const fields = new Map<string, Row>((d.fields ?? []).map((f: Row) => [f.id, f]));
  for (const r of [...(d.records ?? []), ...(d.relations ?? [])]) {
    for (const [k, v] of Object.entries(r.props ?? {})) {
      const f = fields.get(k);
      if (!f || (f.table_id ?? f.relation_type_id) !== (r.table_id ?? r.relation_type_id)) throw invalid(`「${r.title ?? r.id}」に定義のない値があります`);
      const p = TYPES[f.type as FieldType].parse(v, f.config);
      if (isEmpty(p)) delete r.props[k];
      else r.props[k] = p;
    }
    r.origins = Object.fromEntries(Object.entries((r.origins ?? {}) as Row).filter(([, o]) => ["human", "ai", "import"].includes(o?.by)).map(([k, o]) => [k, { by: o.by, cs, ...(srcs.has(o.s) ? { s: o.s } : {}) }]));
    if (r.table_id) {
      r.aliases = (r.aliases ?? []).filter((a: Row) => typeof a?.name === "string").map((a: Row) => ({ name: a.name, autolink: !!a.autolink }));
      r.pins = (r.pins ?? []).filter((p: Row) => recs.has(p.to) && typeof p.surface === "string");
    }
  }

  const db = ctx.env.DB;
  const settings = safeSettings(d.database?.settings);
  const stmts = [
    db.prepare("INSERT INTO databases (id, name, description, theme, settings, design, created_at) VALUES (?,?,?,?,?,?,?)").bind(id, String(name || d.database?.name || "読み込んだデータベース").slice(0, 100), String(d.database?.description ?? ""), JSON.stringify(safeTheme(d.database?.theme)), JSON.stringify(settings), JSON.stringify(safeDesign(d.database?.design)), at),
    db.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,'owner')").bind(id, ctx.user.id),
    db.prepare("INSERT INTO change_sets (id, database_id, user_id, mcp_connection_id, actor, via, summary, created_at) VALUES (?,?,?,?,?,?,?,?)").bind(cs, id, ctx.user.id, ctx.connectionId ?? null, "import", ctx.via, "書き出したデータの読み込み", at),
  ];
  for (const n of names) {
    const cols = ["id", ...(n === "source_snapshots" ? [] : ["database_id"]), ...TABLES[n], ...(n === "records" ? ["search_text"] : []), ...(n === "citations" ? ["change_set_id"] : [])];
    const sql = `INSERT INTO ${n} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
    for (const r of d[n] ?? []) {
      const val = (c: string): unknown => {
        if (c === "database_id") return id;
        if (c === "change_set_id") return cs;
        if (c === "search_text") return normalize([r.title, r.reading, ...r.aliases.map((a: Row) => a.name), r.summary, r.body, ...Object.entries(r.props).map(([k, v]) => TYPES[fields.get(k)!.type as FieldType].text(v, fields.get(k)!.config))].filter(Boolean).join("\n"));
        if (JSON_COLS.has(c)) return JSON.stringify(r[c] ?? (c === "aliases" || c === "pins" ? [] : {}));
        const v = r[c];
        if (v === undefined || v === null) return ["reading", "summary", "body", "description"].includes(c) ? "" : ["created_at", "updated_at", "fetched_at"].includes(c) ? at : null;
        return typeof v === "object" ? JSON.stringify(v) : typeof v === "boolean" ? Number(v) : v;
      };
      stmts.push(db.prepare(sql).bind(...cols.map(val)));
    }
  }
  for (const n of Array.isArray(d.my_notes) ? d.my_notes : []) {
    need(recs.has(n.record_id), "個人の記録");
    const rating = Number.isInteger(n.rating) && n.rating >= 1 && n.rating <= 5 ? n.rating : null;
    const dates = (Array.isArray(n.dates) ? n.dates : []).slice(0, 200).map((x: unknown) => parseDate(x).value);
    stmts.push(db.prepare("INSERT OR REPLACE INTO user_notes (user_id, record_id, database_id, rating, dates, memo, updated_at) VALUES (?,?,?,?,?,?,?)").bind(ctx.user.id, n.record_id, id, rating, JSON.stringify(dates), String(n.memo ?? "").slice(0, 20_000), at));
  }
  for (const k of Array.isArray(d.todo_skips) ? d.todo_skips : []) {
    if (!recs.has(k?.record_id) || !settings.rules?.some((r: Row) => r.id === k.rule_id)) continue;
    stmts.push(db.prepare("INSERT OR REPLACE INTO todo_skips (database_id, rule_id, record_id, reason, user_id, created_at) VALUES (?,?,?,?,?,?)").bind(id, k.rule_id, k.record_id, String(k.reason ?? "").slice(0, 300), ctx.user.id, at));
  }
  for (const k of Array.isArray(d.routine_runs) ? d.routine_runs : []) {
    if (!settings.routines?.some((r: Row) => r.id === k?.routine_id) || Number.isNaN(Date.parse(k.done_at))) continue;
    stmts.push(db.prepare("INSERT OR REPLACE INTO routine_runs (database_id, routine_id, done_at, note, user_id) VALUES (?,?,?,?,?)").bind(id, k.routine_id, new Date(k.done_at).toISOString(), String(k.note ?? "").slice(0, 300), ctx.user.id));
  }
  const missing: string[] = [];
  for (const a of d.assets ?? []) {
    const bytes = images[`images/${oldAsset.get(a.id)}`];
    const type = bytes && imageType(bytes);
    if (type) await ctx.env.FILES.put(`${id}/${a.id}`, bytes, { httpMetadata: { contentType: type } });
    else missing.push(a.id);
  }
  await db.batch(stmts);
  return { database_id: id, records: d.records?.length ?? 0, relations: d.relations?.length ?? 0, ...(missing.length ? { missing_images: missing.length } : {}) };
}
