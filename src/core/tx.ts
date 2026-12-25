import { AppError, newId, now, type Ctx, type Row } from "./base";
import { TYPES, type FieldDef } from "./fieldtypes";
import { normalize } from "../shared/text";

export type EntityType = "database" | "table" | "field" | "relation_type" | "record" | "relation" | "view";

const ENTITIES: Record<EntityType, { table: string; cols: string[]; json: string[] }> = {
  database: { table: "databases", cols: ["name", "slug", "description", "theme", "settings", "design", "deleted_at", "created_at"], json: ["theme", "settings", "design"] },
  table: { table: "tables", cols: ["database_id", "key", "name", "description", "title_template", "autolink", "position", "deleted_at"], json: [] },
  field: { table: "fields", cols: ["database_id", "table_id", "relation_type_id", "key", "name", "description", "type", "required", "config", "position", "deleted_at"], json: ["config"] },
  relation_type: {
    table: "relation_types",
    cols: ["database_id", "key", "from_table_id", "to_table_id", "name", "inverse_name", "to_single", "from_single", "ordered", "allow_duplicates", "required", "position", "deleted_at"],
    json: [],
  },
  record: {
    table: "records",
    cols: ["database_id", "table_id", "title", "reading", "aliases", "summary", "body", "props", "pins", "origins", "autolink", "merged_into", "deleted_at", "created_at"],
    json: ["aliases", "props", "pins", "origins"],
  },
  relation: { table: "relations", cols: ["database_id", "relation_type_id", "from_id", "to_id", "position", "props", "origins", "deleted_at", "created_at"], json: ["props", "origins"] },
  view: { table: "views", cols: ["database_id", "table_id", "name", "kind", "config", "position", "deleted_at"], json: ["config"] },
};

export function parseRow(type: EntityType, row: Row): Row {
  const out = { ...row };
  for (const k of ENTITIES[type].json) out[k] = JSON.parse(row[k]);
  return out;
}

/** 変更の記録用に平らにする。props、origins、design、settings は項目ごとに戻せるよう分ける。 */
export function flatten(type: EntityType, row: Row): Row {
  const out: Row = {};
  for (const c of ENTITIES[type].cols) {
    if (c === "props" || c === "origins" || c === "design" || c === "settings") for (const [k, v] of Object.entries(row[c] ?? {})) out[`${c}.${k}`] = v;
    else out[c] = row[c] ?? null;
  }
  return out;
}
export function getPath(type: EntityType, row: Row, path: string): unknown {
  const [c, k] = split(path);
  return (k ? row[c]?.[k] : row[c]) ?? null;
}
export function setPath(row: Row, path: string, v: unknown): void {
  const [c, k] = split(path);
  if (!k) row[c] = v;
  else {
    row[c] = { ...row[c] };
    if (v === null || v === undefined) delete row[c][k];
    else row[c][k] = v;
  }
}
const split = (path: string): [string, string | undefined] => {
  const m = /^(props|origins|design|settings)\.(.+)$/.exec(path);
  return m ? [m[1], m[2]] : [path, undefined];
};
export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface Schema {
  database: Row;
  tables: Row[];
  fields: FieldDef[];
  relationTypes: Row[];
  views: Row[];
}
/** 色の値。style属性に入るため、この形だけを保存する */
export const HEX = /^#[0-9a-fA-F]{6}$/;
export const active = <T extends { deleted_at?: string | null }>(xs: T[]) => xs.filter((x) => !x.deleted_at);

/** revision と定義を同じ時点で読む。以降の読み取り中に他の書き込みがあれば、commit が検出する。 */
export async function loadSchema(db: D1Database, databaseId: string): Promise<Schema> {
  const by = (t: string) => db.prepare(`SELECT * FROM ${t} WHERE database_id = ? ORDER BY position, id`).bind(databaseId);
  const [d, t, f, r, v] = await db.batch<Row>([db.prepare("SELECT * FROM databases WHERE id = ?").bind(databaseId), by("tables"), by("fields"), by("relation_types"), by("views")]);
  if (!d.results[0]) throw new AppError("not_found", "データベースが見つかりません");
  return {
    database: parseRow("database", d.results[0]),
    tables: t.results,
    fields: f.results.map((x) => parseRow("field", x)) as unknown as FieldDef[],
    relationTypes: r.results,
    views: v.results.map((x) => parseRow("view", x)),
  };
}

/** 読むだけの操作で使う定義。ctx に控える場所があれば、同じ表示の中では1回だけ読む */
export function schemaFor(ctx: Ctx, databaseId: string): Promise<Schema> {
  if (!ctx.schemas) return loadSchema(ctx.env.DB, databaseId);
  let p = ctx.schemas.get(databaseId) as Promise<Schema> | undefined;
  if (!p) ctx.schemas.set(databaseId, (p = loadSchema(ctx.env.DB, databaseId)));
  return p;
}

export class Tx {
  readonly changeSetId = newId("cs");
  readonly at = now();
  readonly warnings: Row[] = [];
  /** 履歴の対象にしない追加の書き込み（出典、要確認など） */
  readonly extra: D1PreparedStatement[] = [];
  private items = new Map<string, { type: EntityType; before: Row | null; now: Row }>();

  constructor(
    readonly ctx: Ctx,
    readonly databaseId: string,
    readonly schema: Schema,
    readonly origin: "human" | "ai" | "import",
  ) {
    for (const t of schema.tables) this.track("table", t);
    for (const f of schema.fields) this.track("field", f);
    for (const r of schema.relationTypes) this.track("relation_type", r);
    for (const v of schema.views) this.track("view", v);
    this.track("database", schema.database);
  }

  get db() {
    return this.ctx.env.DB;
  }

  private track(type: EntityType, row: Row): Row {
    const cur = this.items.get(row.id);
    if (cur) return cur.now;
    this.items.set(row.id, { type, before: structuredClone(row), now: row });
    return row;
  }
  get(id: string): Row | undefined {
    return this.items.get(id)?.now;
  }
  typeOf(id: string): EntityType | undefined {
    return this.items.get(id)?.type;
  }
  isNew(id: string): boolean {
    return this.items.get(id)?.before === null;
  }
  all(type: EntityType): Row[] {
    return [...this.items.values()].filter((x) => x.type === type).map((x) => x.now);
  }
  create(type: EntityType, row: Row): Row {
    const full: Row = { deleted_at: null, created_at: this.at, ...row, ...(type === "database" ? {} : { database_id: this.databaseId }) };
    this.items.set(full.id, { type, before: null, now: full });
    if (type === "table") this.schema.tables.push(full);
    if (type === "field") this.schema.fields.push(full as FieldDef);
    if (type === "relation_type") this.schema.relationTypes.push(full);
    if (type === "view") this.schema.views.push(full);
    return full;
  }

  /** IDで読み込む。必ずこのデータベースのものに絞る。 */
  async load(type: "record" | "relation", ids: string[]): Promise<Row[]> {
    const missing = [...new Set(ids)].filter((id) => !this.items.has(id));
    if (missing.length) {
      const { results } = await this.db
        .prepare(`SELECT * FROM ${ENTITIES[type].table} WHERE database_id = ? AND id IN (SELECT value FROM json_each(?))`)
        .bind(this.databaseId, JSON.stringify(missing))
        .all<Row>();
      for (const r of results) this.track(type, parseRow(type, r));
    }
    return ids.map((id) => this.items.get(id)).filter((x) => x?.type === type).map((x) => x!.now);
  }
  async query(type: "record" | "relation", where: string, ...binds: unknown[]): Promise<Row[]> {
    const { results } = await this.db.prepare(`SELECT * FROM ${ENTITIES[type].table} WHERE database_id = ? AND (${where})`).bind(this.databaseId, ...binds).all<Row>();
    return results.map((r) => this.track(type, parseRow(type, r)));
  }
  /** あるレコードの有効なつながり。未保存のものも含む。 */
  async relationsOf(recordIds: string[]): Promise<Row[]> {
    const j = JSON.stringify(recordIds);
    await this.query("relation", "from_id IN (SELECT value FROM json_each(?)) OR to_id IN (SELECT value FROM json_each(?))", j, j);
    const set = new Set(recordIds);
    return this.all("relation").filter((r) => !r.deleted_at && (set.has(r.from_id) || set.has(r.to_id)));
  }

  /** 実際に変わったものだけを取り出す */
  diff(): { type: EntityType; id: string; row: Row; before: Row | null; after: Row }[] {
    const out = [];
    for (const [id, x] of this.items) {
      const after = flatten(x.type, x.now);
      if (!x.before) {
        if (!x.now.deleted_at) out.push({ type: x.type, id, row: x.now, before: null, after });
        continue;
      }
      const old = flatten(x.type, x.before);
      const b: Row = {};
      const a: Row = {};
      for (const k of new Set([...Object.keys(old), ...Object.keys(after)])) {
        if (same(old[k], after[k])) continue;
        b[k] = old[k] ?? null;
        a[k] = after[k] ?? null;
      }
      if (Object.keys(a).length) out.push({ type: x.type, id, row: x.now, before: b, after: a });
    }
    return out;
  }

  statements(meta: { summary: string; idempotencyKey?: string; sourceId?: string; reverts?: string; result: unknown }): D1PreparedStatement[] {
    const { db, ctx } = this;
    const out: D1PreparedStatement[] = [];
    const changes: D1PreparedStatement[] = [];
    const diff = this.diff();
    const saved = new Set(diff.filter((c) => c.type === "record").map((c) => c.id));
    const bump = [...new Set(diff.filter((c) => c.type === "relation").map((c) => c.row.from_id as string))].filter((id) => !saved.has(id));
    for (const c of diff) {
      const e = ENTITIES[c.type];
      const cols = [...e.cols];
      const vals = e.cols.map((k) => (e.json.includes(k) ? JSON.stringify(c.row[k]) : typeof c.row[k] === "boolean" ? Number(c.row[k]) : (c.row[k] ?? null)));
      let onUpdate = e.cols.map((k) => `${k} = excluded.${k}`).join(", ");
      if (c.type === "record") {
        const text = searchTextOf(this.schema, c.row);
        const size = JSON.stringify(c.row).length * 3 + text.length * 3;
        if (size > 1_900_000) throw new AppError("too_large", `「${c.row.title}」が大きすぎます。本文を分けてください`);
        cols.push("search_text", "updated_at");
        vals.push(text, this.at);
        onUpdate += ", search_text = excluded.search_text, updated_at = excluded.updated_at";
      }
      if (c.type === "record" || c.type === "relation") onUpdate += ", version = version + 1";
      out.push(db.prepare(`INSERT INTO ${e.table} (id, ${cols.join(", ")}) VALUES (?${", ?".repeat(cols.length)}) ON CONFLICT (id) DO UPDATE SET ${onUpdate}`).bind(c.id, ...vals));
      changes.push(
        db
          .prepare("INSERT INTO changes (change_set_id, database_id, target_type, target_id, before, after) VALUES (?,?,?,?,?,?)")
          .bind(this.changeSetId, this.databaseId, c.type, c.id, c.before && JSON.stringify(c.before), JSON.stringify(c.after)),
      );
    }
    if (!out.length && !this.extra.length) return [];
    // つながりの変更でも起点側の version を進め、並べ替えの競合を検出できるようにする
    if (bump.length) out.push(db.prepare("UPDATE records SET version = version + 1 WHERE database_id = ? AND id IN (SELECT value FROM json_each(?))").bind(this.databaseId, JSON.stringify(bump)));
    return [
      ...out,
      db
        .prepare(
          "INSERT INTO change_sets (id, database_id, user_id, mcp_connection_id, actor, via, summary, source_id, idempotency_key, result, reverts, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          this.changeSetId, this.databaseId, ctx.user.id, ctx.connectionId ?? null, this.origin, ctx.via, meta.summary.slice(0, 300),
          meta.sourceId ?? null, meta.idempotencyKey ?? null, JSON.stringify(meta.result), meta.reverts ?? null, this.at,
        ),
      ...changes,
      ...this.extra,
    ];
  }
}

export function searchTextOf(s: Schema, r: Row): string {
  const parts = [r.title, r.reading, ...r.aliases.map((a: Row) => a.name), r.summary, r.body];
  for (const f of s.fields) if (f.table_id === r.table_id && !f.deleted_at && f.id in r.props) parts.push(TYPES[f.type].text(r.props[f.id], f.config));
  return normalize(parts.filter(Boolean).join("\n"));
}

export interface TxOptions {
  summary: string | ((result: any) => string);
  origin?: "human" | "ai" | "import";
  idempotencyKey?: string;
  dryRun?: boolean;
  reverts?: string;
}

/**
 * 読む → 検証する → まとめて書く。D1では1つのトランザクションにできないため、
 * databases.revision が読んだ時と違えば NOT NULL 制約違反で batch 全体を失敗させ、最初からやり直す。
 */
export async function runTx<T extends Row>(
  ctx: Ctx,
  databaseId: string,
  opts: TxOptions,
  fn: (tx: Tx) => Promise<T & { source_id?: string }>,
): Promise<T & { change_set_id: string | null; warnings?: Row[]; dry_run?: true; changes?: Row[] }> {
  const { DB } = ctx.env;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (opts.idempotencyKey) {
      const done = await DB.prepare("SELECT id, database_id, result FROM change_sets WHERE user_id = ? AND idempotency_key = ?").bind(ctx.user.id, opts.idempotencyKey).first<Row>();
      if (done) {
        if (done.database_id !== databaseId) throw new AppError("conflict", "この idempotency_key は別のデータベースで使われています");
        return { ...JSON.parse(done.result), change_set_id: done.id, replayed: true };
      }
    }
    const schema = await loadSchema(DB, databaseId);
    const tx = new Tx(ctx, databaseId, schema, opts.origin ?? ctx.actor);
    const result = await fn(tx);
    const warnings = tx.warnings.length ? { warnings: tx.warnings } : {};
    if (opts.dryRun) {
      const changes = tx.diff().map((c) => ({ type: c.type, id: c.id, name: c.row.title ?? c.row.name, before: visible(c.before), after: visible(c.after) }));
      return { ...result, ...warnings, dry_run: true, change_set_id: null, changes: changes.slice(0, 200) };
    }
    const summary = typeof opts.summary === "function" ? opts.summary(result) : opts.summary;
    const stmts = tx.statements({ summary, idempotencyKey: opts.idempotencyKey, sourceId: result.source_id, reverts: opts.reverts, result: { ...result, ...warnings } });
    if (!stmts.length) return { ...result, ...warnings, change_set_id: null };
    const guard = DB.prepare("UPDATE databases SET revision = CASE WHEN revision = ? THEN revision + 1 ELSE NULL END WHERE id = ?").bind(schema.database.revision, databaseId);
    try {
      await DB.batch([guard, ...stmts]);
      return { ...result, ...warnings, change_set_id: tx.changeSetId };
    } catch (e) {
      if (/databases\.slug/.test(String(e))) throw new AppError("conflict", "そのURLの名前は、すでに使われています。別の名前にしてください");
      if (!/databases\.revision|change_sets\.(user_id|idempotency_key)/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (attempt + 1)));
    }
  }
  throw new AppError("busy", "同時に多くの更新があり、保存できませんでした。もう一度お試しください");
}

export function visible(flat: Row | null): Row | null {
  return flat && Object.fromEntries(Object.entries(flat).filter(([k]) => !k.startsWith("origins.") && !["database_id", "created_at"].includes(k)));
}
