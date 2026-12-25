import { z } from "zod";
import { dbPath, AppError, invalid, newId, notFound, type Ctx, type Row } from "./base";
import { isEmpty, TYPES, type FieldDef } from "./fieldtypes";
import { activeRelations, fieldsOf, findField, findRelation, findTable } from "./schema";
import { fixTitles } from "./titles";
import { active, loadSchema, parseRow, same, searchTextOf, setPath, type Schema, type Tx } from "./tx";
import { Dictionary, pinnedManually, renderMarkdown, type DictRow, type Pin } from "../shared/links";
import { normalize } from "../shared/text";

const values = z.record(z.string(), z.any()).describe("{フィールドkey: 値}。null で未入力に戻す");
export const linkInput = z.object({
  relation: z.string().describe("リレーションの key か名前。起点側の名前なら out、相手側の名前なら in とみなす"),
  to: z.string().optional().describe("相手のレコードID、または同じ呼び出し内の ref"),
  to_title: z.string().max(300).optional().describe("相手を名前で指定。1件だけ一致すればつなぎ、なければ新しく作る"),
  direction: z.enum(["out", "in"]).optional(),
  position: z.number().optional(),
  values: values.optional(),
  relation_id: z.string().optional().describe("既存のつながりを直す・外すとき"),
  remove: z.boolean().optional(),
});
export const recordInput = z.object({
  id: z.string().optional().describe("更新する既存レコードのID。省略すると新規"),
  ref: z.string().max(60).optional().describe("同じ呼び出しの中で links.to から参照するための仮の名前"),
  table: z.string().optional().describe("新規のときのテーブル"),
  title: z.string().max(300).optional(),
  reading: z.string().max(300).optional(),
  aliases: z.array(z.union([z.string().max(300), z.object({ name: z.string().max(300), autolink: z.boolean() })])).max(50).optional(),
  summary: z.string().max(500).optional(),
  body: z.string().max(300_000).optional().describe("Markdown。登録済みの用語は自動でリンクになる。[[名前]] や [[テーブル:名前|表示名]] で明示もできる。```mermaid のコードブロックは図（Mermaid）に、YouTube・Apple Music・Spotify・ニコニコ動画のURLだけの行は再生プレイヤーになる"),
  autolink: z.boolean().optional(),
  values: values.optional(),
  links: z.array(linkInput).max(300).optional(),
  pins: z.array(z.object({ field: z.string().default("body"), surface: z.string(), manual: z.boolean().default(false), to: z.string().nullable() })).max(100).optional().describe("同名リンクの行き先の固定。to が null なら解除"),
  expected_version: z.number().int().optional().describe("読んだときの version。変わっていれば保存しない"),
});
export type RecordInput = z.infer<typeof recordInput>;
export type LinkInput = z.infer<typeof linkInput>;

// ---------------------------------------------------------------- 用語辞書

const dictCache = new Map<string, Dictionary>();
export async function loadDictionary(db: D1Database, s: Schema, tx?: Tx): Promise<Dictionary> {
  const key = `${s.database.id}:${s.database.revision}`;
  const hit = !tx && dictCache.get(key);
  if (hit) return hit;
  const { results } = await db.prepare("SELECT id, table_id, title, aliases, autolink FROM records WHERE database_id = ? AND deleted_at IS NULL").bind(s.database.id).all<Row>();
  const rows = new Map(results.map((r) => [r.id as string, { ...r, aliases: JSON.parse(r.aliases) } as Row]));
  for (const r of tx?.all("record") ?? []) r.deleted_at ? rows.delete(r.id) : rows.set(r.id, r);
  const tables = new Map(active(s.tables as any[]).map((t) => [t.id, t]));
  const dict = new Dictionary(
    [...rows.values()].filter((r) => tables.has(r.table_id)).map((r) => ({ id: r.id, table_id: r.table_id, title: r.title, aliases: r.aliases, autolink: !!r.autolink && !!tables.get(r.table_id).autolink }) as DictRow),
    [...tables.values()],
  );
  if (!tx) {
    if (dictCache.size >= 8) dictCache.delete(dictCache.keys().next().value!);
    dictCache.set(key, dict);
  }
  return dict;
}

/** 詳細ページの設定で、短い説明の名前をリンクにすると選んだテーブルか */
const linksSummary = (s: Schema, tableId: string): boolean => {
  const p = s.database.design[`page.${tableId}`];
  return !!p && [p.main, p.side, p.bottom, ...(p.tabs ?? []).map((x: Row) => x.blocks)].some((xs) => xs?.some((x: Row) => x.type === "summary" && x.links));
};

/** リンクの対象になる文章。本文と markdown 型のフィールド。選んだテーブルでは短い説明も。 */
export function documentsOf(s: Schema, r: Row): { field: string; text: string }[] {
  return [
    { field: "body", text: r.body as string },
    ...(linksSummary(s, r.table_id) ? [{ field: "summary", text: r.summary as string }] : []),
    ...fieldsOf(s, r.table_id).filter((f) => f.type === "markdown" && r.props[f.id]).map((f) => ({ field: f.id, text: r.props[f.id] as string })),
  ].filter((d) => d.text);
}

/** 手動リンクは保存時に行き先を固定し、相手の名前が変わっても切れないようにする。同名で決まらないものを返す。 */
async function refreshPins(tx: Tx, recs: Row[]): Promise<Row[]> {
  const need = recs.filter((r) => documentsOf(tx.schema, r).length || r.pins.length);
  if (!need.length) return [];
  const dict = await loadDictionary(tx.db, tx.schema, tx);
  const ambiguous: Row[] = [];
  for (const r of need) {
    const pins: Pin[] = [];
    for (const d of documentsOf(tx.schema, r)) {
      for (const h of renderMarkdown(d.text, dict, { field: d.field, pins: r.pins, selfId: r.id }).hits) {
        const cur = (r.pins as Pin[]).find((p) => p.field === d.field && p.surface === h.surface && p.manual === h.manual);
        if (cur) pins.some((p) => p === cur) || pins.push(cur);
        else if (h.manual && h.to.length === 1) pins.push({ field: d.field, surface: h.surface, manual: true, to: h.to[0], by: "save" });
        else if (h.to.length > 1) ambiguous.push({ record_id: r.id, field: d.field, surface: h.surface, manual: h.manual, candidates: h.to.map((id) => ({ id, title: dict.get(id)?.title, table_id: dict.get(id)?.table_id })) });
      }
    }
    const seen = new Set<string>();
    r.pins = pins.filter((p) => !seen.has(`${p.field}|${p.manual}|${p.surface}`) && seen.add(`${p.field}|${p.manual}|${p.surface}`));
  }
  return ambiguous;
}

// ---------------------------------------------------------------- 書き込み

export const COMMON = ["title", "reading", "summary", "body"] as const;
export const originKey = (path: string) => `origins.${path.replace(/^props\./, "")}`;

/** 値を1つ入れる。AIは、人が入れた値を頼まれずに変えられない。 */
export function assign(tx: Tx, row: Row, path: string, v: unknown, label: string, sourceId?: string): boolean {
  const cur = path.startsWith("props.") ? row.props[path.slice(6)] : row[path];
  if (same(cur, isEmpty(v) && path.startsWith("props.") ? undefined : v)) return false;
  const o = row.origins[path.replace(/^props\./, "")];
  if (tx.origin !== "human" && o?.by === "human" && !isEmpty(cur)) {
    tx.warnings.push({ kind: "human_value_kept", record_id: row.id, field: label, message: `「${label}」は人が入力した値なので変えていません。利用者に頼まれた修正なら user_directed: true を付けてください` });
    return false;
  }
  setPath(row, path, isEmpty(v) && path.startsWith("props.") ? null : v);
  setPath(row, originKey(path), isEmpty(v) ? null : { by: tx.origin, cs: tx.changeSetId, ...(sourceId ? { s: sourceId } : {}) });
  return true;
}

export function parseValue(f: FieldDef, v: unknown): unknown {
  if (isEmpty(v)) return undefined;
  try {
    const p = TYPES[f.type].parse(v, f.config);
    return isEmpty(p) ? undefined : p;
  } catch (e) {
    if (e instanceof AppError) throw invalid(`「${f.name}」：${e.message}`, { field: f.key, value: v });
    throw e;
  }
}
export function fieldOrThrow(s: Schema, owner: string, k: string): FieldDef {
  const f = findField(s, owner, k);
  if (!f) throw invalid(`フィールド「${k}」がありません。使えるもの：${fieldsOf(s, owner).map((x) => x.key).join("、") || "なし"}。必要なら update_schema で追加できます`, { field: k });
  return f;
}

export function newRecord(tx: Tx, tableId: string, title: string): Row {
  const r = tx.create("record", { id: newId("rec"), table_id: tableId, title: "", reading: "", aliases: [], summary: "", body: "", props: {}, pins: [], origins: {}, autolink: 1, merged_into: null, version: 0 });
  if (title) assign(tx, r, "title", title, "タイトル");
  return r;
}

export function resolveRelation(s: Schema, tableId: string, l: { relation: string; direction?: "out" | "in" }): { rt: Row; dir: "out" | "in"; otherTable: string } {
  const suffix = /^(.+):(in|out)$/.exec(l.relation);
  if (suffix) l = { relation: suffix[1], direction: suffix[2] as "in" | "out" };
  const byInverse = activeRelations(s).find((r) => r.to_table_id === tableId && normalize(r.inverse_name) === normalize(l.relation));
  const byName = activeRelations(s).find((r) => r.from_table_id === tableId && (r.id === l.relation || r.key === l.relation || normalize(r.name) === normalize(l.relation)));
  const rt = l.direction === "in" ? (byInverse ?? findRelation(s, l.relation, tableId)) : (byName ?? byInverse ?? findRelation(s, l.relation, tableId));
  const dir = l.direction ?? (byName === rt ? "out" : rt.to_table_id === tableId ? "in" : "out");
  if ((dir === "out" ? rt.from_table_id : rt.to_table_id) !== tableId) throw invalid(`リレーション「${rt.name}」は、このテーブルからは${dir}の向きに使えません`);
  return { rt, dir, otherTable: dir === "out" ? rt.to_table_id : rt.from_table_id };
}

/** テーブル内を名前か別名の完全一致で探す（未保存のものも含む） */
export async function findByName(tx: Tx, tableId: string, title: string): Promise<Row[]> {
  const n = normalize(title);
  if (!n) return [];
  await tx.query("record", "table_id = ? AND deleted_at IS NULL AND instr(search_text, ?) > 0", tableId, n);
  return tx.all("record").filter((r) => !r.deleted_at && r.table_id === tableId && (normalize(r.title) === n || r.aliases.some((a: Row) => normalize(a.name) === n)));
}

export async function addRelation(tx: Tx, rt: Row, fromId: string, toId: string, o: { position?: number; props?: Row; sourceId?: string } = {}): Promise<Row> {
  // 新しいレコードのつながりはメモリーにしかなく、位置が決まっていれば数える必要もない
  const near = o.position !== undefined ? [] : tx.isNew(fromId) ? tx.all("relation").filter((r) => !r.deleted_at) : await tx.relationsOf([fromId]);
  const mine = near.filter((r) => r.relation_type_id === rt.id && r.from_id === fromId);
  const props = o.props ?? {};
  const origin = { by: tx.origin, cs: tx.changeSetId, ...(o.sourceId ? { s: o.sourceId } : {}) };
  return tx.create("relation", {
    id: newId("rel"), relation_type_id: rt.id, from_id: fromId, to_id: toId, props, version: 0,
    position: o.position ?? Math.max(0, ...mine.map((r) => r.position)) + 1,
    origins: { _: origin, ...Object.fromEntries(Object.keys(props).map((k) => [k, origin])) },
  });
}

/** 単一・重複・両端のテーブルの制約を、変更後の姿に対して確かめる */
export async function checkRelations(tx: Tx): Promise<void> {
  const touched = tx.diff().filter((d) => d.type === "relation" && !d.row.deleted_at).map((d) => d.row);
  if (!touched.length) return;
  const ends = [...new Set(touched.flatMap((r) => [r.from_id, r.to_id]))];
  const recs = new Map((await tx.load("record", ends)).map((r) => [r.id, r]));
  const rels = (await tx.relationsOf(ends)).map((r) => r);
  const alive = new Map((await tx.load("record", rels.flatMap((r) => [r.from_id, r.to_id]))).map((r) => [r.id, !r.deleted_at]));
  for (const r of touched) {
    const rt = tx.get(r.relation_type_id)!;
    const [f, t] = [recs.get(r.from_id), recs.get(r.to_id)];
    if (!f || !t || f.deleted_at || t.deleted_at) throw invalid("つなぐ相手のレコードが見つからないか、削除されています", { relation: rt.key });
    if (f.table_id !== rt.from_table_id || t.table_id !== rt.to_table_id) throw invalid(`「${rt.name}」でつなげるのは「${tx.get(rt.from_table_id)!.name}」と「${tx.get(rt.to_table_id)!.name}」です`);
    const peers = rels.filter((x) => x.relation_type_id === rt.id && x.id !== r.id && alive.get(x.from_id) && alive.get(x.to_id));
    if (rt.to_single && peers.some((x) => x.from_id === r.from_id)) throw invalid(`「${f.title}」の「${rt.name}」は1件までです。先に今のつながりを外してください`, { existing: peers.filter((x) => x.from_id === r.from_id).map((x) => ({ relation_id: x.id, to: x.to_id })) });
    if (rt.from_single && peers.some((x) => x.to_id === r.to_id)) throw invalid(`「${t.title}」の「${rt.inverse_name}」は1件までです。先に今のつながりを外してください`);
    if (!rt.allow_duplicates && peers.some((x) => x.from_id === r.from_id && x.to_id === r.to_id)) throw invalid(`「${f.title}」と「${t.title}」は「${rt.name}」で既につながっています`);
  }
}

export async function checkUnique(tx: Tx): Promise<void> {
  for (const d of tx.diff().filter((d) => d.type === "record" && !d.row.deleted_at)) {
    for (const f of fieldsOf(tx.schema, d.row.table_id).filter((f) => f.config.unique && `props.${f.id}` in d.after && f.id in d.row.props)) {
      const dup = await findUnique(tx, f, d.row.props[f.id], d.id);
      if (dup) throw invalid(`「${f.name}」の「${d.row.props[f.id]}」は「${dup.title}」で使われています`, { existing_id: dup.id });
    }
  }
}
export async function findUnique(tx: Tx, f: FieldDef, v: unknown, self?: string): Promise<Row | undefined> {
  const n = normalize(String(v));
  await tx.query("record", "table_id = ? AND deleted_at IS NULL AND instr(search_text, ?) > 0", f.table_id, n);
  return tx.all("record").find((r) => r.id !== self && !r.deleted_at && r.table_id === f.table_id && f.id in r.props && normalize(String(r.props[f.id])) === n);
}

export async function finish(tx: Tx): Promise<Row[]> {
  await checkRelations(tx);
  await checkUnique(tx);
  await fixTitles(tx);
  const changed = tx.diff().filter((d) => d.type === "record" && !d.row.deleted_at).map((d) => d.row);
  return refreshPins(tx, changed);
}

export async function writeRecords(tx: Tx, inputs: RecordInput[]): Promise<Row> {
  const s = tx.schema;
  const refs = new Map<string, string>();
  const rows: Row[] = [];
  const existing = new Map((await tx.load("record", inputs.flatMap((i) => (i.id ? [i.id] : [])))).map((r) => [r.id, r]));
  const at = <T>(i: number, fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      throw locate(e, i, inputs[i]);
    }
  };

  // 1. レコードを先にすべて用意し、互いに参照できるようにする
  inputs.forEach((inp, i) =>
    at(i, () => {
      let r: Row;
      if (inp.id) {
        r = existing.get(inp.id)!;
        if (!r || r.deleted_at) throw notFound(`レコード ${inp.id}`);
        if (inp.expected_version !== undefined && r.version !== inp.expected_version)
          throw new AppError("conflict", `「${r.title}」は、開いた後にほかの変更で更新されています。最新の内容を確かめてからやり直してください`, { id: r.id, version: r.version });
      } else {
        if (!inp.table) throw invalid("新規レコードには table が必要です");
        const t = findTable(s, inp.table);
        if (!inp.title?.trim() && !t.title_template) throw invalid("新規レコードには title が必要です");
        r = newRecord(tx, t.id, inp.title?.trim() ?? "");
      }
      if (inp.ref) {
        if (refs.has(inp.ref)) throw invalid(`ref「${inp.ref}」が重複しています`);
        refs.set(inp.ref, r.id);
      }
      rows.push(r);
      const templ = !!tx.get(r.table_id)!.title_template;
      if (inp.id && inp.title !== undefined && !templ) {
        if (!inp.title.trim()) throw invalid("タイトルは空にできません");
        assign(tx, r, "title", inp.title.trim(), "タイトル");
      }
      if (inp.reading !== undefined) assign(tx, r, "reading", inp.reading.trim(), "ふりがな");
      if (inp.summary !== undefined) assign(tx, r, "summary", inp.summary.trim(), "短い説明");
      if (inp.body !== undefined) assign(tx, r, "body", inp.body, "本文");
      if (inp.autolink !== undefined) r.autolink = Number(inp.autolink);
      if (inp.aliases) {
        const next = inp.aliases.map((a) => (typeof a === "string" ? { name: a.trim(), autolink: true } : { name: a.name.trim(), autolink: a.autolink })).filter((a) => a.name);
        // AIが一覧を渡しても、人が付けた別名は消さない
        const keep = tx.origin === "human" ? [] : r.aliases.filter((a: Row) => !next.some((n) => normalize(n.name) === normalize(a.name)));
        const seen = new Set<string>();
        r.aliases = [...keep, ...next].filter((a) => !seen.has(normalize(a.name)) && seen.add(normalize(a.name)));
      }
      for (const [k, v] of Object.entries(inp.values ?? {})) {
        const f = fieldOrThrow(s, r.table_id, k);
        assign(tx, r, `props.${f.id}`, parseValue(f, v), f.name);
      }
      for (const p of inp.pins ?? []) {
        const field = p.field === "body" || p.field === "summary" ? p.field : fieldOrThrow(s, r.table_id, p.field).id;
        const surface = normalize(p.surface);
        const old = (r.pins as Pin[]).find((x) => x.field === field && x.surface === surface && x.manual === p.manual);
        if (old?.by === "human" && tx.origin !== "human") {
          tx.warnings.push({ kind: "human_value_kept", record_id: r.id, message: `「${surface}」の行き先は人が選んだものなので変えていません` });
          continue;
        }
        r.pins = (r.pins as Pin[]).filter((x) => x !== old);
        if (p.to) r.pins = [...r.pins, { field, surface, manual: p.manual, to: p.to, by: tx.origin === "human" ? "human" : "ai" }];
      }
    }),
  );
  const pinIds = [...new Set(inputs.flatMap((i) => (i.pins ?? []).flatMap((p) => (p.to ? [p.to] : []))))];
  if ((await tx.load("record", pinIds)).filter((r) => !r.deleted_at).length !== pinIds.length) throw notFound("リンクの行き先のレコード");

  // 2. つながり
  await tx.relationsOf(rows.filter((r) => !tx.isNew(r.id)).map((r) => r.id));
  for (let i = 0; i < inputs.length; i++) {
    const r = rows[i];
    for (const l of inputs[i].links ?? []) {
      try {
        const props = (rt: Row) => {
          const out: Row = {};
          for (const [k, v] of Object.entries(l.values ?? {})) {
            const f = fieldOrThrow(s, rt.id, k);
            out[f.id] = parseValue(f, v);
          }
          return out;
        };
        if (l.relation_id) {
          const rel = (await tx.load("relation", [l.relation_id]))[0];
          if (!rel || rel.deleted_at || (rel.from_id !== r.id && rel.to_id !== r.id)) throw notFound(`つながり ${l.relation_id}`);
          if (l.remove) {
            if (tx.origin !== "human" && rel.origins._?.by === "human") tx.warnings.push({ kind: "human_value_kept", record_id: r.id, message: "人が作ったつながりなので外していません。利用者に頼まれたなら user_directed: true を付けてください" });
            else rel.deleted_at = tx.at;
            continue;
          }
          if (l.position !== undefined) rel.position = l.position;
          const rt = tx.get(rel.relation_type_id)!;
          for (const [id, v] of Object.entries(props(rt))) assign(tx, rel, `props.${id}`, v, tx.get(id)!.name);
          continue;
        }
        const { rt, dir, otherTable } = resolveRelation(s, r.table_id, l);
        let other = l.to && (refs.get(l.to) ?? l.to);
        if (!other) {
          if (!l.to_title?.trim()) throw invalid("つながりには to か to_title が必要です");
          const found = await findByName(tx, otherTable, l.to_title);
          if (found.length > 1) throw invalid(`「${l.to_title}」に当たるレコードが複数あります。to にIDを指定してください`, { candidates: found.map((x) => ({ id: x.id, title: x.title, summary: x.summary })) });
          other = (found[0] ?? newRecord(tx, otherTable, l.to_title.trim())).id as string;
        }
        await addRelation(tx, rt, dir === "out" ? r.id : other, dir === "out" ? other : r.id, { position: l.position, props: Object.fromEntries(Object.entries(props(rt)).filter(([, v]) => v !== undefined)) });
      } catch (e) {
        throw locate(e, i, inputs[i]);
      }
    }
  }
  const ambiguous = await finish(tx);
  const created = tx.diff().filter((d) => d.type === "record" && !d.before).length;
  return {
    records: rows.map((r, i) => ({ id: r.id, title: r.title, ...(inputs[i].ref ? { ref: inputs[i].ref } : {}), created: tx.isNew(r.id) })),
    created_count: created,
    ...(ambiguous.length ? { ambiguous_links: ambiguous } : {}),
  };
}

function locate(e: unknown, i: number, inp: RecordInput): unknown {
  return e instanceof AppError ? new AppError(e.code, `${i + 1}件目（${inp.title ?? inp.id ?? inp.ref ?? "無題"}）：${e.message}`, e.details) : e;
}

export async function deleteRecords(tx: Tx, ids: string[]): Promise<Row> {
  const recs = await tx.load("record", ids);
  for (const id of ids) if (!recs.some((r) => r.id === id && !r.deleted_at)) throw notFound(`レコード ${id}`);
  for (const r of recs) r.deleted_at = tx.at;
  await refreshTitlesAround(tx, ids);
  return { deleted: recs.map((r) => ({ id: r.id, title: r.title })) };
}
async function refreshTitlesAround(tx: Tx, ids: string[]) {
  // 相手が消えると、関係を表すテーブルのタイトルも変わる
  await tx.load("record", (await tx.relationsOf(ids)).flatMap((r) => [r.from_id, r.to_id]));
  await fixTitles(tx, true);
}

export async function restoreItems(tx: Tx, ids: string[]): Promise<Row> {
  const out: Row[] = [];
  await tx.load("record", ids);
  for (const id of ids) {
    const r = tx.get(id);
    const type = tx.typeOf(id);
    if (!r?.deleted_at || !type || type === "relation" || type === "database") throw notFound(`ごみ箱の ${id}`);
    if (type === "table" || type === "field" || type === "relation_type") {
      const peers = tx.all(type).filter((x) => x.id !== id && !x.deleted_at && x.table_id === r.table_id && x.relation_type_id === r.relation_type_id);
      if (type !== "relation_type" && peers.some((x) => normalize(x.name) === normalize(r.name))) throw invalid(`同じ名前の「${r.name}」があるため戻せません。先に名前を変えてください`);
      while (peers.some((x) => x.key === r.key)) r.key = `${r.key}_2`;
    }
    r.deleted_at = null;
    r.merged_into = type === "record" ? null : r.merged_into;
    out.push({ id, type, name: r.title ?? r.name });
  }
  const recIds = ids.filter((id) => tx.typeOf(id) === "record");
  if (recIds.length) {
    await checkUnique(tx);
    await refreshTitlesAround(tx, recIds);
  }
  return { restored: out };
}

/** 重複したレコードを1つにする。空欄だけを補い、食い違う値は残す側を優先する。 */
export async function mergeRecords(tx: Tx, keepId: string, dropId: string): Promise<Row> {
  if (keepId === dropId) throw invalid("別々のレコードを指定してください");
  const [keep, drop] = await tx.load("record", [keepId, dropId]);
  if (!keep || !drop || keep.deleted_at || drop.deleted_at) throw notFound("レコード");
  if (keep.table_id !== drop.table_id) throw invalid("統合できるのは同じテーブルのレコードだけです");
  const conflicts: Row[] = [];
  for (const k of [...COMMON.slice(1), ...Object.keys(drop.props).map((k) => `props.${k}`)]) {
    const get = (r: Row) => (k.startsWith("props.") ? r.props[k.slice(6)] : r[k]);
    if (isEmpty(get(drop))) continue;
    if (isEmpty(get(keep))) {
      setPath(keep, k, get(drop));
      setPath(keep, originKey(k), drop.origins[k.replace(/^props\./, "")] ?? null);
    } else if (!same(get(keep), get(drop))) conflicts.push({ field: tx.get(k.slice(6))?.name ?? k, kept: get(keep), dropped: get(drop) });
  }
  const names = new Set([keep.title, ...keep.aliases.map((a: Row) => a.name)].map(normalize));
  keep.aliases = [...keep.aliases, ...[{ name: drop.title, autolink: true }, ...drop.aliases].filter((a: Row) => !names.has(normalize(a.name)) && names.add(normalize(a.name)))];
  const rels = await tx.relationsOf([keepId, dropId]);
  for (const r of rels.filter((r) => r.from_id === dropId || r.to_id === dropId)) {
    const [f, t] = [r.from_id === dropId ? keepId : r.from_id, r.to_id === dropId ? keepId : r.to_id];
    const rt = tx.get(r.relation_type_id)!;
    const peers = rels.filter((x) => x.id !== r.id && !x.deleted_at && x.relation_type_id === rt.id);
    if ((!rt.allow_duplicates && peers.some((x) => x.from_id === f && x.to_id === t)) || (rt.to_single && peers.some((x) => x.from_id === f)) || (rt.from_single && peers.some((x) => x.to_id === t))) r.deleted_at = tx.at;
    else Object.assign(r, { from_id: f, to_id: t });
  }
  for (const p of await tx.query("record", "deleted_at IS NULL AND instr(pins, ?) > 0", dropId)) p.pins = p.pins.map((x: Pin) => (x.to === dropId ? { ...x, to: keepId } : x));
  drop.deleted_at = tx.at;
  drop.merged_into = keepId;
  tx.extra.push(
    tx.db.prepare("UPDATE review_items SET resolved_at = ?, resolved_by = ? WHERE database_id = ? AND resolved_at IS NULL AND (record_id = ? OR (record_id = ? AND instr(detail, ?) > 0))").bind(tx.at, tx.ctx.user.id, tx.databaseId, dropId, keepId, dropId),
  );
  await finish(tx);
  return { kept: { id: keep.id, title: keep.title }, merged: { id: drop.id, title: drop.title }, conflicts };
}

// ---------------------------------------------------------------- 読み取り

export function presentValues(fields: FieldDef[], props: Row): Row {
  return Object.fromEntries(fields.filter((f) => f.id in props).map((f) => [f.key, TYPES[f.type].present?.(props[f.id], f.config) ?? props[f.id]]));
}
export const firstImage = (s: Schema, tableId: string, props: Row): string | undefined => {
  for (const f of fieldsOf(s, tableId)) if (f.type === "image" && !f.config.spoiler && props[f.id]?.[0]) return props[f.id][0].asset ?? props[f.id][0].url;
};

export async function presentRecords(db: D1Database, s: Schema, rows: Row[], o: { origin: string; body?: boolean; links?: boolean } = { origin: "" }): Promise<Row[]> {
  const tables = new Map(s.tables.map((t) => [t.id, t]));
  const links = new Map<string, Row[]>();
  if (o.links && rows.length) {
    const ids = JSON.stringify(rows.map((r) => r.id));
    const cols = "r.id, r.relation_type_id, r.position, r.props, r.origins, o.id AS oid, o.title, o.table_id, o.summary, o.props AS oprops, (SELECT t.position FROM relation_types t WHERE t.id = r.relation_type_id) AS tpos";
    const { results } = await db
      .prepare(
        `SELECT 'out' AS dir, r.from_id AS self, ${cols} FROM relations r JOIN records o ON o.id = r.to_id WHERE r.from_id IN (SELECT value FROM json_each(?1)) AND r.deleted_at IS NULL AND o.deleted_at IS NULL
         UNION ALL SELECT 'in', r.to_id, ${cols} FROM relations r JOIN records o ON o.id = r.from_id WHERE r.to_id IN (SELECT value FROM json_each(?1)) AND r.deleted_at IS NULL AND o.deleted_at IS NULL
         ORDER BY 13, 5, 9, 3`,
      )
      .bind(ids)
      .all<Row>();
    const types = new Map(activeRelations(s).map((t) => [t.id, t]));
    for (const r of results) {
      const rt = types.get(r.relation_type_id);
      if (!rt) continue;
      const image = firstImage(s, r.table_id, JSON.parse(r.oprops));
      const list = links.get(r.self) ?? links.set(r.self, []).get(r.self)!;
      list.push({
        relation_id: r.id, relation: rt.key, direction: r.dir, label: r.dir === "out" ? rt.name : rt.inverse_name, position: r.position,
        record: { id: r.oid, title: r.title, table: tables.get(r.table_id)?.key, summary: r.summary, ...(image ? { image } : {}) },
        values: presentValues(fieldsOf(s, rt.id), JSON.parse(r.props)), by: JSON.parse(r.origins)._?.by,
      });
    }
  }
  return rows.map((r) => {
    const t = tables.get(r.table_id)!;
    const image = firstImage(s, r.table_id, r.props);
    return {
      id: r.id, table: t.key, title: r.title, reading: r.reading, aliases: r.aliases, summary: r.summary, ...(o.body ? { body: r.body } : {}),
      values: presentValues(fieldsOf(s, r.table_id), r.props), ...(o.links ? { links: links.get(r.id) ?? [] } : {}), ...(image ? { image } : {}),
      autolink: !!r.autolink, version: r.version, updated_at: r.updated_at, url: `${o.origin}${dbPath(s.database)}/r/${r.id}`, ...(r.deleted_at ? { deleted_at: r.deleted_at } : {}),
    };
  });
}

export const filterInput = z.object({
  field: z.string().describe("フィールドkey、title、またはリレーションkey"),
  op: z.enum(["eq", "neq", "contains", "gt", "gte", "lt", "lte", "empty", "not_empty", "linked_to"]),
  value: z.any().optional(),
});
export const sortInput = z.object({ field: z.string().describe("フィールドkey、title、updated_at、created_at、またはリレーション（つながりの件数で並べる）"), dir: z.enum(["asc", "desc"]).default("asc") });

/** 一覧に使う列。本文と検索用の文章は大きいので読まない */
const LIGHT = "r.id, r.table_id, r.title, r.reading, r.summary, r.props, r.updated_at";
interface Find { table?: string; ids?: string[]; query?: string; filters?: z.infer<typeof filterInput>[]; /** 伏せている値だけに当たるものを除く。読む画面では、件数からも中身を推測できないようにする */ safe?: boolean }
export const fieldExpr = (f: FieldDef) => `json_extract(r.props, '$."${f.id}"${TYPES[f.type].sortPath ?? ""}')`;
const findTerms = (q: Find) => normalize(q.query ?? "").split(" ").filter(Boolean).slice(0, 8);

/** 検索語がネタバレ扱いの値だけに当たっているレコード */
async function spoiled(db: D1Database, s: Schema, table: Row | undefined, terms: string[]): Promise<string[]> {
  const secret = active(s.fields).filter((f) => f.config.spoiler && (table ? f.table_id === table.id : true) && active(s.tables as any[]).some((t) => t.id === f.table_id));
  if (!terms.length || !secret.length) return [];
  const { results } = await db.prepare(
    `SELECT * FROM records r WHERE r.database_id = ? AND r.deleted_at IS NULL AND r.table_id IN (SELECT value FROM json_each(?)) AND ${terms.map(() => "instr(r.search_text, ?) > 0").join(" AND ")} AND EXISTS (SELECT 1 FROM json_each(r.props) j WHERE j.key IN (SELECT value FROM json_each(?)))`,
  ).bind(s.database.id, JSON.stringify([...new Set(secret.map((f) => f.table_id))]), ...terms, JSON.stringify(secret.map((f) => f.id))).all<Row>();
  const open = { ...s, fields: s.fields.filter((f) => !f.config.spoiler) } as Schema;
  return results.filter((r) => { const text = searchTextOf(open, parseRow("record", r)); return !terms.every((t) => text.includes(t)); }).map((r) => r.id as string);
}

/** 絞り込みの条件をSQLにする */
export async function conditions(db: D1Database, s: Schema, q: Find): Promise<{ table?: Row; where: string; binds: unknown[] }> {
  const table = q.table ? findTable(s, q.table) : undefined;
  const where = ["r.database_id = ?", "r.deleted_at IS NULL"];
  const binds: unknown[] = [s.database.id];
  if (table) (where.push("r.table_id = ?"), binds.push(table.id));
  else (where.push("r.table_id IN (SELECT value FROM json_each(?))"), binds.push(JSON.stringify(active(s.tables as any[]).map((t) => t.id))));
  if (q.ids) (where.push("r.id IN (SELECT value FROM json_each(?))"), binds.push(JSON.stringify(q.ids)));
  const terms = findTerms(q);
  for (const t of terms) (where.push("instr(r.search_text, ?) > 0"), binds.push(t));
  const hide = q.safe ? await spoiled(db, s, table, terms) : [];
  if (hide.length) (where.push("r.id NOT IN (SELECT value FROM json_each(?))"), binds.push(JSON.stringify(hide)));

  // 列名と式は定義から組み立て、利用者の文字列をSQLに入れない
  const need = (k: string): FieldDef => {
    if (!table) throw invalid("フィールドでの絞り込みと並べ替えには table が必要です");
    return fieldOrThrow(s, table.id, k);
  };
  const expr = fieldExpr;
  const CMP: Record<string, string> = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" };
  for (const f of q.filters ?? []) {
    if (["title", "updated_at", "created_at"].includes(f.field)) {
      if (f.op === "contains") (where.push(`instr(lower(r.${f.field}), lower(?)) > 0`), binds.push(String(f.value)));
      else if (f.op === "neq") (where.push(`r.${f.field} <> ?`), binds.push(String(f.value)));
      else if (CMP[f.op]) (where.push(`r.${f.field} ${CMP[f.op]} ?`), binds.push(String(f.value)));
      else throw invalid(`${f.field} に ${f.op} は使えません`);
      continue;
    }
    if (f.op === "linked_to" || (table && !findField(s, table.id, f.field))) {
      if (!table) throw invalid("リレーションでの絞り込みには table が必要です");
      const { rt, dir } = resolveRelation(s, table.id, { relation: f.field });
      const [me, ot] = dir === "out" ? ["from_id", "to_id"] : ["to_id", "from_id"];
      const sub = `EXISTS (SELECT 1 FROM relations x JOIN records o ON o.id = x.${ot} WHERE x.${me} = r.id AND x.relation_type_id = ? AND x.deleted_at IS NULL AND o.deleted_at IS NULL`;
      if (f.op === "linked_to") (where.push(`${sub} AND x.${ot} = ?)`), binds.push(rt.id, String(f.value)));
      else if (f.op === "empty" || f.op === "not_empty") (where.push(`${f.op === "empty" ? "NOT " : ""}${sub})`), binds.push(rt.id));
      else throw invalid("リレーションには linked_to、empty、not_empty を使ってください");
      continue;
    }
    const fd = need(f.field);
    const present = `json_type(r.props, '$."${fd.id}"')`;
    if (f.op === "empty" || f.op === "not_empty") {
      where.push(`${present} IS ${f.op === "empty" ? "" : "NOT "}NULL`);
      continue;
    }
    if (fd.type === "select") {
      const ids = parseValue({ ...fd, config: { ...fd.config, multiple: true } }, f.value) as string[] | undefined;
      const sub = `EXISTS (SELECT 1 FROM json_each(r.props, '$."${fd.id}"') j WHERE j.value IN (SELECT value FROM json_each(?)))`;
      where.push(f.op === "neq" ? `NOT ${sub}` : sub);
      binds.push(JSON.stringify(ids ?? []));
    } else if (f.op === "contains") {
      where.push(`instr(lower(${expr(fd)}), lower(?)) > 0`);
      binds.push(String(f.value));
    } else {
      const v = parseValue(fd, f.value) as any;
      const p = fd.type === "date" ? v?.value : fd.type === "datetime" ? v?.utc : typeof v === "boolean" ? Number(v) : v;
      // 日付の一致は、年や年月だけの指定でその期間すべてを含める
      if (fd.type === "date" && (f.op === "eq" || f.op === "lte")) (where.push(f.op === "eq" ? `substr(${expr(fd)}, 1, ${p.length}) = ?` : `substr(${expr(fd)}, 1, ${p.length}) <= ?`), binds.push(p));
      else if (f.op === "neq") (where.push(`(${present} IS NULL OR ${expr(fd)} <> ?)`), binds.push(p));
      else if (CMP[f.op]) (where.push(`${expr(fd)} ${CMP[f.op]} ?`), binds.push(p));
      else throw invalid(`${fd.name} に ${f.op} は使えません`);
    }
  }
  return { table, where: where.join(" AND "), binds };
}

/** 選択肢ごとの件数。日付は年ごと。reqs の1つずつに、それぞれの条件を当てる */
export async function countBy(db: D1Database, s: Schema, reqs: { field: FieldDef; q: Find }[]): Promise<Map<string, number>[]> {
  if (!reqs.length) return [];
  const stmts = await Promise.all(reqs.map(async ({ field: f, q }) => {
    const c = await conditions(db, s, q);
    const [v, from] = f.type === "select" ? ["j.value", `, json_each(r.props, '$."${f.id}"') j`] : [f.type === "date" ? `substr(${fieldExpr(f)}, 1, 4)` : fieldExpr(f), ""];
    return db.prepare(`SELECT ${v} AS v, count(DISTINCT r.id) AS n FROM records r${from} WHERE ${c.where} AND ${v} IS NOT NULL GROUP BY 1`).bind(...c.binds);
  }));
  return (await db.batch<{ v: string | number; n: number }>(stmts)).map((x) => new Map(x.results.map((r) => [String(r.v), r.n])));
}

type Listing = Find & { sort?: { field: string; dir?: "asc" | "desc" }[] };
/** 一覧の条件と並び順をSQLにする */
async function ordered(db: D1Database, s: Schema, q: Listing): Promise<{ where: string; binds: unknown[]; order: string; orderBinds: unknown[] }> {
  const { table, where: w, binds } = await conditions(db, s, q);
  const terms = findTerms(q);
  const need = (k: string): FieldDef => {
    if (!table) throw invalid("フィールドでの絞り込みと並べ替えには table が必要です");
    return fieldOrThrow(s, table.id, k);
  };
  const expr = fieldExpr;
  const order: string[] = [];
  const orderBinds: unknown[] = [];
  for (const o of q.sort ?? []) {
    const dir = o.dir === "desc" ? "DESC" : "ASC";
    if (o.field === "title") order.push(`CASE WHEN r.reading <> '' THEN r.reading ELSE r.title END ${dir}`);
    else if (o.field === "updated_at" || o.field === "created_at") order.push(`r.${o.field} ${dir}`);
    else if (table && !findField(s, table.id, o.field)) {
      const { rt, dir: d } = resolveRelation(s, table.id, { relation: o.field });
      const [me, ot, other] = d === "out" ? ["from_id", "to_id", rt.to_table_id] : ["to_id", "from_id", rt.from_table_id];
      // 相手を1件ずつ読まずに数え、ごみ箱にある相手だけを除く。ごみ箱のIDは、索引で1回だけ集める
      order.push(`(SELECT count(*) FROM relations x WHERE x.${me} = r.id AND x.relation_type_id = ? AND x.deleted_at IS NULL AND x.${ot} NOT IN (SELECT id FROM records WHERE database_id = ? AND table_id = ? AND deleted_at IS NOT NULL)) ${dir}`);
      orderBinds.push(rt.id, s.database.id, other);
    } else if (table && findField(s, table.id, o.field)?.type === "select") {
      // 選択肢は、定義した順に並べる
      const f = need(o.field);
      const e = expr(f);
      order.push(`${e} IS NULL`, `(SELECT j.key FROM json_each(?) j WHERE j.value = ${e}) ${dir}`);
      orderBinds.push(JSON.stringify((f.config.options ?? []).map((x: Row) => x.id)));
    } else {
      const e = expr(need(o.field));
      order.push(`${e} IS NULL`, `${e} ${dir}`);
    }
  }
  if (!order.length && terms.length) {
    order.push("CASE WHEN lower(r.title) = ? THEN 0 WHEN instr(lower(r.title), ?) > 0 THEN 1 ELSE 2 END");
    orderBinds.push(terms.join(" "), terms[0]);
  }
  order.push("CASE WHEN r.reading <> '' THEN r.reading ELSE r.title END", "r.id");
  return { where: w, binds, order: order.join(", "), orderBinds };
}

interface Paging { limit: number; offset: number; light?: boolean }
const pageStmt = (db: D1Database, o: Awaited<ReturnType<typeof ordered>>, q: Paging) =>
  db.prepare(`SELECT ${q.light ? LIGHT : "r.*"} FROM records r WHERE ${o.where} ORDER BY ${o.order} LIMIT ? OFFSET ?`).bind(...o.binds, ...o.orderBinds, q.limit, q.offset);
const readRows = (rows: Row[], light?: boolean): Row[] => rows.map((r) => (light ? { ...r, props: JSON.parse(r.props) } : parseRow("record", r)));

export async function listRecords(db: D1Database, s: Schema, q: Listing & Paging): Promise<{ rows: Row[]; total: number }> {
  const o = await ordered(db, s, q);
  const [rows, total] = await db.batch<Row>([pageStmt(db, o, q), db.prepare(`SELECT count(*) AS n FROM records r WHERE ${o.where}`).bind(...o.binds)]);
  return { rows: readRows(rows.results, q.light), total: total.results[0].n };
}
/** 件数の要らないところで使う。件数を数えるには、条件に合うものをもう一度すべて読むことになる */
export async function firstRecords(db: D1Database, s: Schema, q: Listing & { limit: number }): Promise<Row[]> {
  return readRows((await pageStmt(db, await ordered(db, s, q), { limit: q.limit, offset: 0, light: true }).all<Row>()).results, true);
}
export async function countRecords(db: D1Database, s: Schema, q: Find): Promise<number> {
  const c = await conditions(db, s, q);
  return (await db.prepare(`SELECT count(*) AS n FROM records r WHERE ${c.where}`).bind(...c.binds).first<{ n: number }>())!.n;
}

/** 並びの中での位置と、その前後。並びは先頭から max 件までで、その中になければ null */
export async function neighborsOf(db: D1Database, s: Schema, q: Listing & { max: number }, id: string): Promise<{ no: number; total: number; prev?: Row; next?: Row } | null> {
  const o = await ordered(db, s, q);
  const { results } = await db.prepare(
    `WITH v AS MATERIALIZED (SELECT r.id AS vid, row_number() OVER (ORDER BY ${o.order}) AS vi, count(*) OVER () AS vn FROM records r WHERE ${o.where}), me AS (SELECT vi FROM v WHERE vid = ? AND vi <= ?)
     SELECT ${LIGHT}, v.vi, v.vn, me.vi AS mine FROM me CROSS JOIN v ON v.vi BETWEEN me.vi - 1 AND me.vi + 1 AND v.vi <= ? CROSS JOIN records r ON r.id = v.vid`,
  ).bind(...o.orderBinds, ...o.binds, id, q.max, q.max).all<Row>();
  if (!results.length) return null;
  const { mine, vn } = results[0];
  const at = (n: number): Row | undefined => { const r = results.find((x) => x.vi === n); if (!r) return; const { vi: _i, vn: _n, mine: _m, ...row } = r; return { ...row, props: JSON.parse(row.props) }; };
  return { no: mine, total: Math.min(vn, q.max), prev: at(mine - 1), next: at(mine + 1) };
}

export async function getRecords(ctx: Ctx, databaseId: string, ids: string[], o: { render?: boolean; backlinks?: boolean; citations?: boolean; /** 読み終えている定義と行。渡すと読み直さない */ known?: { schema: Schema; rows: Row[] } }): Promise<Row> {
  const db = ctx.env.DB;
  const s = o.known?.schema ?? (await loadSchema(db, databaseId));
  const fetchRows = async (want: string[]) => (await db.prepare("SELECT * FROM records WHERE database_id = ? AND id IN (SELECT value FROM json_each(?))").bind(databaseId, JSON.stringify(want)).all<Row>()).results.map((r) => parseRow("record", r));
  let rows = o.known?.rows ?? (await fetchRows(ids));
  // 統合されたレコードは、残した側へ転送する
  for (let hop = 0; hop < 5; hop++) {
    const moved = rows.filter((r) => r.merged_into);
    if (!moved.length) break;
    rows = [...rows.filter((r) => !r.merged_into), ...(await fetchRows(moved.map((r) => r.merged_into)))];
  }
  const live = new Set(active(s.tables as any[]).map((t) => t.id));
  rows = [...new Map(rows.filter((r) => !r.deleted_at && live.has(r.table_id)).map((r) => [r.id, r])).values()];
  // 互いを待たずに読めるものは、同時に読む
  const reading = o.render || o.backlinks ? loadDictionary(db, s) : undefined;
  const [out, dict, from] = await Promise.all([
    presentRecords(db, s, rows, { origin: ctx.env.APP_ORIGIN, body: true, links: true }), reading,
    o.backlinks ? Promise.all(rows.map((r) => backlinks(db, s, reading!, r))) : undefined,
  ]);
  for (const [i, r] of rows.entries()) {
    const p = out[i];
    p.origins = Object.fromEntries(Object.entries(r.origins as Row).map(([k, v]) => [s.fields.find((f) => f.id === k)?.key ?? k, v.by]));
    p.pins = r.pins.map((x: Pin) => ({ ...x, field: s.fields.find((f) => f.id === x.field)?.key ?? x.field }));
    if (o.render) {
      const href = (id: string) => `${dbPath(s.database)}/r/${id}`;
      p.html = Object.fromEntries(documentsOf(s, r).map((d) => [s.fields.find((f) => f.id === d.field)?.key ?? d.field, renderMarkdown(d.text, dict!, { field: d.field, pins: r.pins, selfId: r.id, href }).html]));
    }
    if (from) p.backlinks = from[i];
    if (o.citations !== false) p.citations = await citationsOf(db, s, r.id, out[i].links.map((l: Row) => l.relation_id));
  }
  return { records: out, ...(rows.length < new Set(ids).size ? { missing: ids.filter((id) => !rows.some((r) => r.id === id)) } : {}) };
}

/** レコードごとの、本文から出ているリンク。辞書は定義やデータが変わるたびに作り直されるので、辞書と一緒に捨てられる。 */
const linkCache = new WeakMap<Dictionary, Map<string, Map<string, "manual" | "auto">>>();
function linksFrom(s: Schema, dict: Dictionary, x: Row): Map<string, "manual" | "auto"> {
  const cache = linkCache.get(dict) ?? linkCache.set(dict, new Map()).get(dict)!;
  let out = cache.get(x.id);
  if (!out) {
    out = new Map();
    for (const d of documentsOf(s, x)) for (const h of renderMarkdown(d.text, dict, { field: d.field, pins: x.pins, selfId: x.id, hitsOnly: true }).hits) if (h.to.length === 1 && out.get(h.to[0]) !== "manual") out.set(h.to[0], h.manual ? "manual" : "auto");
    cache.set(x.id, out);
  }
  return out;
}

/** 本文からのリンク元。索引を持たず、名前を含む文章を読み直して判定するので、改名や新規登録もすぐ反映される。 */
async function backlinks(db: D1Database, s: Schema, reading: Promise<Dictionary>, r: Row): Promise<Row[]> {
  const names = [...new Set([r.title, ...r.aliases.map((a: Row) => a.name)].map(normalize).filter(Boolean))];
  const { results } = await db
    .prepare(
      `SELECT id, table_id, title, summary, body, props, pins FROM records WHERE database_id = ? AND deleted_at IS NULL AND id <> ?
       AND (instr(pins, ?) > 0 OR EXISTS (SELECT 1 FROM json_each(?) n WHERE instr(search_text, n.value) > 0)) ORDER BY updated_at DESC LIMIT 300`,
    )
    .bind(r.database_id, r.id, r.id, JSON.stringify(names))
    .all<Row>();
  const dict = await reading;
  const tables = new Map(active(s.tables as any[]).map((t) => [t.id, t.key]));
  const out: Row[] = [];
  for (const raw of results) {
    if (!tables.has(raw.table_id)) continue;
    const x: Row = { ...raw, props: JSON.parse(raw.props), pins: JSON.parse(raw.pins) };
    const kind = documentsOf(s, x).some((d) => pinnedManually(d.text, d.field, x.pins, r.id)) ? "manual" : linksFrom(s, dict, x).get(r.id);
    if (kind) out.push({ id: x.id, title: x.title, table: tables.get(x.table_id), summary: x.summary, kind });
  }
  return out;
}

export async function citationsOf(db: D1Database, s: Schema, recordId: string, relationIds: string[]): Promise<Row[]> {
  const { results } = await db
    .prepare(
      `SELECT c.*, s.url, s.title AS source_title, s.trust, p.fetched_at FROM citations c JOIN sources s ON s.id = c.source_id JOIN source_snapshots p ON p.id = c.snapshot_id
       WHERE c.record_id = ?1 OR c.record_id IN (SELECT id FROM records WHERE merged_into = ?1) OR c.relation_id IN (SELECT value FROM json_each(?2)) ORDER BY c.adopted DESC, c.created_at DESC LIMIT 500`,
    )
    .bind(recordId, JSON.stringify(relationIds))
    .all<Row>();
  return results.map((c) => {
    const f = s.fields.find((x) => x.id === c.target_key);
    const v = c.value === null ? null : JSON.parse(c.value);
    return {
      id: c.id, field: f?.key ?? c.target_key, relation_id: c.relation_id, quote: c.quote, value: f && v !== null ? (TYPES[f.type].present?.(v, f.config) ?? v) : v,
      verification: c.verification, adopted: !!c.adopted, source: { id: c.source_id, url: c.url, title: c.source_title, trust: c.trust, fetched_at: c.fetched_at },
    };
  });
}
