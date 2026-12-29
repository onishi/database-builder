import { z } from "zod";
import { invalid, newId, notFound, type Row } from "./base";
import { FIELD_TYPES, isEmpty, parseConfig, TYPES, type FieldDef } from "./fieldtypes";
import { active, type Schema, type Tx } from "./tx";
import { fixTitles } from "./titles";
import { normalize } from "../shared/text";

const KEY = /^[\p{L}\p{N}_ー・]{1,60}$/u;
const ref = z.string().min(1).describe("ID、key、または表示名");
const name = z.string().trim().min(1).max(100);
// Unicode property escapes are valid with the JS /u flag, but some MCP clients
// reject them in JSON Schema. Keep identical server-side validation and expose
// the compatible length bounds as metadata (counting Unicode code points).
const key = z.string().refine((value) => KEY.test(value), "keyは文字・数字・_ だけ、60文字以内")
  .meta({ minLength: 1, maxLength: 60 }).optional().describe("省略すると表示名から作る");
const fieldDef = z.object({
  key, name,
  type: z.enum(FIELD_TYPES),
  description: z.string().max(500).optional(),
  required: z.boolean().optional().describe("保存は止めず、未入力の一覧に出す"),
  config: z.record(z.string(), z.any()).optional().describe("select: {options:[名前...], multiple}、number: {integer,unit,min,max}、text/url: {unique}、image: {multiple, fill_from}（値は https:// の画像URLか add_image のID。fill_from に同じテーブルの url 型の項目の key を入れると、そのページの og:image を fill_from_url で登録できる。null でやめる）、media: 設定なし（値は YouTube、Apple Music、Spotify、ニコニコ動画のURL。複数なら配列。曲名などを添えるなら {url,title}。詳細ページに再生プレイヤーが出る）、共通: {spoiler}"),
});

export const schemaOperation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_table"), key, name, description: z.string().max(500).optional(), title_template: z.string().max(200).nullish().describe("関係を表すテーブル用。例 {人物} / {キャラクター}（{作品}）"), autolink: z.boolean().optional(), fields: z.array(fieldDef).max(50).optional() }),
  z.object({ op: z.literal("update_table"), table: ref, key, name: name.optional(), description: z.string().max(500).optional(), title_template: z.string().max(200).nullish(), autolink: z.boolean().optional() }),
  z.object({ op: z.literal("add_field"), table: ref.optional(), relation: ref.optional() }).extend(fieldDef.shape),
  z.object({ op: z.literal("update_field"), field: ref.describe("フィールドID、または テーブルkey.フィールドkey"), key, name: name.optional(), description: z.string().max(500).optional(), required: z.boolean().optional(), type: z.enum(FIELD_TYPES).optional(), config: z.record(z.string(), z.any()).optional(), on_invalid: z.enum(["reject", "clear"]).optional().describe("型を変えるとき、変換できない値をどうするか。既定はreject") }),
  z.object({ op: z.literal("add_relation"), key, name: name.describe("起点側から見た名前。例 収録曲"), inverse_name: name.describe("相手側から見た名前。例 収録リリース"), from: ref, to: ref, to_single: z.boolean().optional().describe("起点の1件がつなげる相手は1件まで"), from_single: z.boolean().optional().describe("相手の1件につながる起点は1件まで"), ordered: z.boolean().optional(), allow_duplicates: z.boolean().optional(), required: z.boolean().optional(), fields: z.array(fieldDef).max(20).optional() }),
  z.object({ op: z.literal("update_relation"), relation: ref, key, name: name.optional(), inverse_name: name.optional(), to_single: z.boolean().optional(), from_single: z.boolean().optional(), ordered: z.boolean().optional(), allow_duplicates: z.boolean().optional(), required: z.boolean().optional() }),
  z.object({ op: z.literal("reorder"), ids: z.array(z.string()).min(1).max(200).describe("同じ種類の定義のIDを、並べたい順に") }),
]);
export type SchemaOperation = z.infer<typeof schemaOperation>;

const find = <T extends Row>(xs: T[], r: string): T | undefined => {
  const live = active(xs as any) as T[];
  return live.find((x) => x.id === r) ?? live.find((x) => x.key === r) ?? live.find((x) => normalize(x.name) === normalize(r));
};
export function findTable(s: Schema, r: string): Row {
  const t = find(s.tables, r);
  if (!t) throw invalid(`テーブル「${r}」がありません。使えるもの：${active(s.tables as any[]).map((x) => x.key).join("、") || "なし"}`);
  return t;
}
export function findRelation(s: Schema, r: string, tableId?: string): Row {
  const live = activeRelations(s);
  const t = find(tableId ? live.filter((x) => x.from_table_id === tableId || x.to_table_id === tableId) : live, r);
  if (!t) throw invalid(`リレーション「${r}」がありません。使えるもの：${live.map((x) => x.key).join("、") || "なし"}`);
  return t;
}
export const activeRelations = (s: Schema): Row[] => {
  const t = new Set(active(s.tables as any[]).map((x) => x.id));
  return active(s.relationTypes as any[]).filter((r) => t.has(r.from_table_id) && t.has(r.to_table_id));
};
export const fieldsOf = (s: Schema, owner: string): FieldDef[] => active(s.fields).filter((f) => f.table_id === owner || f.relation_type_id === owner).sort((a, b) => a.position - b.position);
export function findField(s: Schema, owner: string, r: string): FieldDef | undefined {
  return find(fieldsOf(s, owner), r);
}

function makeKey(k: string | undefined, label: string, taken: Row[], self?: string): string {
  let base = k ?? label.normalize("NFKC").replace(/[^\p{L}\p{N}_ー・]+/gu, "_").slice(0, 60);
  if (!KEY.test(base)) base = "item";
  const used = new Set(taken.filter((x) => x.id !== self).map((x) => x.key));
  if (k && used.has(k)) throw invalid(`key「${k}」は既に使われています`);
  for (let i = 2; used.has(base); i++) base = `${base.replace(/_\d+$/, "")}_${i}`;
  return base;
}
const nextPos = (xs: Row[]) => Math.max(0, ...xs.map((x) => x.position)) + 1;

/** 似た名前の既存フィールドを知らせ、AIが同じ意味のものを増やすのを防ぐ */
function similar(a: string, b: string): boolean {
  const [x, y] = [normalize(a), normalize(b)];
  if (x === y) return true;
  if (Math.min(x.length, y.length) < 2) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const grams = (s: string) => new Set(Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
  const [g, h] = [grams(x), grams(y)];
  const n = [...g].filter((k) => h.has(k)).length;
  return (2 * n) / (g.size + h.size) >= 0.6;
}

function addField(tx: Tx, owner: { table_id?: string; relation_type_id?: string }, d: z.infer<typeof fieldDef>): Row {
  const s = tx.schema;
  const ownerId = (owner.table_id ?? owner.relation_type_id)!;
  const siblings = fieldsOf(s, ownerId);
  if (siblings.length >= 100) throw invalid("フィールドは100個までです");
  if (siblings.some((f) => normalize(f.name) === normalize(d.name))) throw invalid(`「${d.name}」は既にあります`);
  if (owner.table_id && RESERVED.has(normalize(d.key ?? d.name))) throw invalid(`「${d.key ?? d.name}」は全レコード共通の属性と重なります。別の名前にしてください`);
  const like = siblings.filter((f) => similar(f.name, d.name));
  if (like.length) tx.warnings.push({ kind: "similar_field", message: `「${d.name}」に似たフィールドがあります：${like.map((f) => f.name).join("、")}。同じ意味なら既存のものを使ってください` });
  return tx.create("field", {
    id: newId("fld"), table_id: owner.table_id ?? null, relation_type_id: owner.relation_type_id ?? null,
    key: makeKey(d.key, d.name, siblings), name: d.name, description: d.description ?? "", type: d.type,
    required: Number(d.required ?? false), config: parseConfig(d.type, d.config), position: nextPos(siblings),
  });
}
const RESERVED = new Set(["title", "reading", "aliases", "summary", "body", "id", "table"]);

async function rowsWithField(tx: Tx, f: FieldDef): Promise<Row[]> {
  const path = `$."${f.id}"`;
  return f.table_id
    ? tx.query("record", "table_id = ? AND json_type(props, ?) IS NOT NULL", f.table_id, path)
    : tx.query("relation", "relation_type_id = ? AND json_type(props, ?) IS NOT NULL", f.relation_type_id, path);
}

async function updateField(tx: Tx, o: Extract<SchemaOperation, { op: "update_field" }>): Promise<Row> {
  const s = tx.schema;
  let f = active(s.fields).find((x) => x.id === o.field);
  if (!f) {
    const i = o.field.lastIndexOf(".");
    const owner = i > 0 && (find(s.tables, o.field.slice(0, i)) ?? find(s.relationTypes, o.field.slice(0, i)));
    f = owner ? findField(s, owner.id, o.field.slice(i + 1)) : undefined;
  }
  if (!f) throw notFound(`フィールド「${o.field}」`);
  const siblings = fieldsOf(s, (f.table_id ?? f.relation_type_id)!);
  if (o.name && siblings.some((x) => x.id !== f.id && normalize(x.name) === normalize(o.name!))) throw invalid(`「${o.name}」は既にあります`);
  if (o.key) f.key = makeKey(o.key, o.key, siblings, f.id);
  if (o.name) f.name = o.name;
  if (o.description !== undefined) f.description = o.description;
  if (o.required !== undefined) f.required = Number(o.required);
  const type = o.type ?? f.type;
  if (type === f.type && !o.config) return f;

  // 型や制約が変わるときは、既存の値をすべて新しい決まりで検査する
  const old = { type: f.type, config: f.config };
  const rows = await rowsWithField(tx, f);
  let config = parseConfig(type, o.config, type === old.type ? old.config : {});
  if (type === "select" && old.type !== "select" && !o.config?.options) {
    const names = [...new Set(rows.map((r) => TYPES[old.type].text(r.props[f.id], old.config)).filter((x) => x && x.length <= 100))];
    if (names.length > 100) throw invalid("値の種類が100を超えるため、選択肢には変換できません");
    config = parseConfig("select", { ...config, options: names });
  }
  const failed: Row[] = [];
  for (const r of rows) {
    const v = r.props[f.id];
    try {
      const nv = type === old.type ? TYPES[type].parse(v, config) : TYPES[type].parse(TYPES[old.type].text(v, old.config), config);
      if (isEmpty(nv)) throw invalid("空になります");
      r.props = { ...r.props, [f.id]: nv };
    } catch (e) {
      failed.push({ id: r.id, title: r.title, value: TYPES[old.type].text(v, old.config), reason: (e as Error).message });
      const { [f.id]: _drop, ...rest } = r.props;
      r.props = rest;
    }
  }
  if (failed.length && o.on_invalid !== "clear") {
    throw invalid(`「${f.name}」に、新しい設定へ変換できない値が${failed.length}件あります。値を直すか、on_invalid: "clear" で空にしてください（元の値は履歴に残ります）`, failed.slice(0, 100));
  }
  if (failed.length) tx.warnings.push({ kind: "cleared", message: `変換できない値${failed.length}件を空にしました`, items: failed.slice(0, 100) });
  f.type = type;
  f.config = config;
  if (config.unique) await checkUniqueAll(tx, f, rows);
  return f;
}

async function checkUniqueAll(_tx: Tx, f: FieldDef, rows: Row[]) {
  const seen = new Map<string, Row>();
  for (const r of rows.filter((x) => !x.deleted_at && f.id in x.props)) {
    const k = normalize(String(r.props[f.id]));
    if (seen.has(k)) throw invalid(`「${f.name}」を重複禁止にできません。「${seen.get(k)!.title}」と「${r.title}」が同じ値です`);
    seen.set(k, r);
  }
}

async function checkSingle(tx: Tx, rt: Row) {
  for (const [flag, side, label] of [["to_single", "from_id", rt.name], ["from_single", "to_id", rt.inverse_name]] as const) {
    if (!rt[flag]) continue;
    const { results } = await tx.db
      .prepare(
        `SELECT r.${side} AS id, rec.title, count(*) AS n FROM relations r JOIN records rec ON rec.id = r.${side} JOIN records o ON o.id = r.${side === "from_id" ? "to_id" : "from_id"}
         WHERE r.relation_type_id = ? AND r.deleted_at IS NULL AND rec.deleted_at IS NULL AND o.deleted_at IS NULL GROUP BY r.${side} HAVING n > 1 LIMIT 50`,
      )
      .bind(rt.id)
      .all();
    if (results.length) throw invalid(`「${label}」を1件までに制限できません。既に複数つながっているレコードがあります`, results);
  }
}

export async function applySchema(tx: Tx, ops: SchemaOperation[]): Promise<Row[]> {
  const s = tx.schema;
  const out: Row[] = [];
  let retitle = false;
  for (const o of ops) {
    if (o.op === "add_table") {
      const live = active(s.tables as any[]);
      if (live.length >= 100) throw invalid("テーブルは100個までです");
      if (live.some((t) => normalize(t.name) === normalize(o.name))) throw invalid(`テーブル「${o.name}」は既にあります`);
      const t = tx.create("table", { id: newId("tbl"), key: makeKey(o.key, o.name, live), name: o.name, description: o.description ?? "", title_template: o.title_template || null, autolink: Number(o.autolink ?? !o.title_template), position: nextPos(live) });
      for (const f of o.fields ?? []) addField(tx, { table_id: t.id }, f);
      out.push({ op: o.op, id: t.id, key: t.key });
    } else if (o.op === "update_table") {
      const t = findTable(s, o.table);
      const live = active(s.tables as any[]);
      if (o.name && live.some((x) => x.id !== t.id && normalize(x.name) === normalize(o.name!))) throw invalid(`テーブル「${o.name}」は既にあります`);
      if (o.key) t.key = makeKey(o.key, o.key, live, t.id);
      if (o.name) t.name = o.name;
      if (o.description !== undefined) t.description = o.description;
      if (o.autolink !== undefined) t.autolink = Number(o.autolink);
      if (o.title_template !== undefined && (o.title_template || null) !== t.title_template) {
        t.title_template = o.title_template || null;
        if (t.title_template) await tx.query("record", "table_id = ? AND deleted_at IS NULL", t.id);
        retitle = true;
      }
      out.push({ op: o.op, id: t.id, key: t.key });
    } else if (o.op === "add_field") {
      if (!o.table === !o.relation) throw invalid("table と relation のどちらか一方を指定してください");
      const f = addField(tx, o.table ? { table_id: findTable(s, o.table).id } : { relation_type_id: findRelation(s, o.relation!).id }, o);
      out.push({ op: o.op, id: f.id, key: f.key });
    } else if (o.op === "update_field") {
      const f = await updateField(tx, o);
      out.push({ op: o.op, id: f.id, key: f.key });
    } else if (o.op === "add_relation") {
      const live = active(s.relationTypes as any[]);
      const [from, to] = [findTable(s, o.from), findTable(s, o.to)];
      const r = tx.create("relation_type", {
        id: newId("rlt"), key: makeKey(o.key, o.name, [...live, ...fieldsOf(s, from.id), ...fieldsOf(s, to.id)]), name: o.name, inverse_name: o.inverse_name, from_table_id: from.id, to_table_id: to.id,
        to_single: Number(o.to_single ?? false), from_single: Number(o.from_single ?? false), ordered: Number(o.ordered ?? false), allow_duplicates: Number(o.allow_duplicates ?? false),
        required: Number(o.required ?? false), position: nextPos(live),
      });
      for (const f of o.fields ?? []) addField(tx, { relation_type_id: r.id }, f);
      out.push({ op: o.op, id: r.id, key: r.key });
    } else if (o.op === "update_relation") {
      const r = findRelation(s, o.relation);
      if (o.key) r.key = makeKey(o.key, o.key, active(s.relationTypes as any[]), r.id);
      if (o.name) r.name = o.name;
      if (o.inverse_name) r.inverse_name = o.inverse_name;
      for (const k of ["to_single", "from_single", "ordered", "allow_duplicates", "required"] as const) if (o[k] !== undefined) r[k] = Number(o[k]);
      if (o.to_single || o.from_single) await checkSingle(tx, r);
      out.push({ op: o.op, id: r.id, key: r.key });
    } else {
      const types = new Set(o.ids.map((id) => tx.typeOf(id)));
      if (types.size !== 1 || !["table", "field", "relation_type", "view"].includes([...types][0] ?? "")) throw invalid("同じ種類の定義のIDを指定してください");
      o.ids.forEach((id, i) => (tx.get(id)!.position = i + 1));
      out.push({ op: o.op });
    }
  }
  // 画像の取得元も、すべての定義を足し終えてからIDにする
  for (const f of active(s.fields).filter((f) => f.config.fill_from)) {
    const from = f.table_id && findField(s, f.table_id, f.config.fill_from);
    if (from && from.type === "url") f.config = { ...f.config, fill_from: from.id };
    else if (tx.typeOf(f.config.fill_from) === "field") tx.warnings.push({ kind: "fill_from", message: `「${f.name}」の取得元の項目が使えなくなっているため、URLからは埋められません` });
    else throw invalid(`「${f.name}」の fill_from には、同じテーブルにある url 型の項目の key を指定してください`);
  }
  // テンプレートの {名前} が実在するかは、すべての定義を足し終えてから確かめる
  for (const t of active(s.tables as any[]).filter((t) => t.title_template)) {
    for (const m of t.title_template.matchAll(/\{([^{}]+)\}/g)) {
      if (!findField(s, t.id, m[1]) && !activeRelations(s).some((r) => (r.from_table_id === t.id && [r.key, r.name].includes(m[1])) || (r.to_table_id === t.id && r.inverse_name === m[1])))
        tx.warnings.push({ kind: "template", message: `テーブル「${t.name}」のタイトルの {${m[1]}} に当たるフィールドやリレーションがありません` });
    }
  }
  if (retitle) await fixTitles(tx, true);
  return out;
}

export function deleteSchemaItems(tx: Tx, ids: string[]): Row[] {
  return ids.map((id) => {
    const type = tx.typeOf(id);
    const row = tx.get(id);
    if (!row || !type || !["table", "field", "relation_type"].includes(type) || row.deleted_at) throw notFound(`定義 ${id}`);
    row.deleted_at = tx.at;
    return { id, type, name: row.name };
  });
}

export function presentSchema(s: Schema, counts: Record<string, number> = {}): Row {
  const field = (f: FieldDef) => ({ id: f.id, key: f.key, name: f.name, type: f.type, ...(f.description && { description: f.description }), required: !!f.required, config: f.config.fill_from ? { ...f.config, fill_from: active(s.fields).find((x) => x.id === f.config.fill_from)?.key } : f.config });
  const flags = (r: Row) => Object.fromEntries(["to_single", "from_single", "ordered", "allow_duplicates", "required"].map((k) => [k, !!r[k]]));
  const tables = active(s.tables as any[]);
  const keyOf = Object.fromEntries(tables.map((t) => [t.id, t.key]));
  return {
    database: { id: s.database.id, slug: s.database.slug, name: s.database.name, description: s.database.description, theme: s.database.theme },
    tables: tables.map((t) => ({ id: t.id, key: t.key, name: t.name, description: t.description, title_template: t.title_template, autolink: !!t.autolink, record_count: counts[t.id] ?? 0, fields: fieldsOf(s, t.id).map(field) })),
    relations: activeRelations(s).map((r) => ({ id: r.id, key: r.key, name: r.name, inverse_name: r.inverse_name, from: keyOf[r.from_table_id], to: keyOf[r.to_table_id], from_table_id: r.from_table_id, to_table_id: r.to_table_id, ...flags(r), fields: fieldsOf(s, r.id).map(field) })),
    views: active(s.views as any[]).filter((v) => keyOf[v.table_id]).map((v) => ({ id: v.id, table: keyOf[v.table_id], table_id: v.table_id, name: v.name, kind: v.kind, config: v.config })),
  };
}
