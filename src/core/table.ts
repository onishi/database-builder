/** 表としての読み書き。画面の一括編集、表計算ソフトからの貼り付け、CSVで使う */
import { AppError, invalid, type Row } from "./base";
import { TYPES, isEmpty } from "./fieldtypes";
import { listRecords, resolveRelation, writeRecords, type RecordInput } from "./records";
import { activeRelations, fieldsOf, findTable } from "./schema";
import type { Schema, Tx } from "./tx";
import { Matcher } from "../shared/paste";
import { normalize } from "../shared/text";

export const LIST_SEP = " | ";
const split = (v: string) => v.split(/[|｜\n]/).map((x) => x.trim()).filter(Boolean);
const BASE: [string, string][] = [["title", "名前"], ["reading", "ふりがな"], ["aliases", "別名"], ["summary", "短い説明"]];

export interface Column { key: string; name: string; kind: "id" | "base" | "field" | "relation"; type?: string; options?: string[]; multiple?: boolean; readonly?: boolean }
export function columnsOf(s: Schema, t: Row): Column[] {
  const cols: Column[] = [
    { key: "id", name: "ID", kind: "id" },
    ...BASE.map(([key, name]) => ({ key, name, kind: "base" as const, ...(key === "title" && t.title_template ? { readonly: true } : {}) })),
    ...fieldsOf(s, t.id).map((f) => ({ key: f.id, name: f.name, kind: "field" as const, type: f.type, ...(f.type === "select" ? { options: (f.config.options ?? []).map((o: Row) => o.name), multiple: !!f.config.multiple } : {}) })),
    ...activeRelations(s).filter((r) => r.from_table_id === t.id).map((r) => ({ key: `${r.id}:out`, name: r.name, kind: "relation" as const })),
    { key: "body", name: "本文", kind: "base" },
  ];
  // 同じ見出しが2つあると読み込めないので、後のものに区別を付ける
  const seen = new Map<string, number>();
  for (const c of cols) { const n = (seen.get(c.name) ?? 0) + 1; seen.set(c.name, n); if (n > 1) c.name = `${c.name}（${n}）`; }
  return cols;
}
async function linksOf(db: D1Database, ids: string[]): Promise<Row[]> {
  return (await db.prepare(
    `SELECT l.id, l.relation_type_id AS rt, l.from_id, l.to_id, l.position, a.title AS from_title, b.title AS to_title FROM relations l JOIN records a ON a.id = l.from_id JOIN records b ON b.id = l.to_id
     WHERE l.deleted_at IS NULL AND a.deleted_at IS NULL AND b.deleted_at IS NULL AND (l.from_id IN (SELECT value FROM json_each(?1)) OR l.to_id IN (SELECT value FROM json_each(?1))) ORDER BY l.position, l.created_at, l.id`,
  ).bind(JSON.stringify(ids)).all<Row>()).results;
}
function cell(s: Schema, r: Row, key: string, links: Row[]): string {
  if (key === "id") return r.id;
  if (key === "aliases") return r.aliases.map((a: Row) => (a.autolink ? a.name : `-${a.name}`)).join(LIST_SEP);
  if (key.startsWith("rlt_")) return links.map((l) => (l.from_id === r.id && key.endsWith(":out") ? l.to_title : l.from_title)).join(LIST_SEP);
  if (!key.startsWith("fld_")) return r[key] ?? "";
  const f = s.fields.find((x) => x.id === key)!;
  const v = r.props[key];
  if (isEmpty(v)) return "";
  return f.type === "boolean" ? (v ? "はい" : "いいえ") : f.type === "image" ? v.map((x: Row) => x.asset ?? x.url).join("、") : TYPES[f.type].text(v, f.config);
}
const pick = (links: Row[], r: Row, key: string) => { const [rt, dir] = key.split(":"); return links.filter((l) => l.rt === rt && (dir === "in" ? l.to_id : l.from_id) === r.id); };

export async function readTable(db: D1Database, s: Schema, i: { table: string; query?: string; cursor?: string; limit: number }): Promise<Row> {
  const t = findTable(s, i.table);
  const columns = columnsOf(s, t);
  const offset = Math.max(0, Number(i.cursor ?? 0) || 0);
  const { rows, total } = await listRecords(db, s, { table: t.id, query: i.query, limit: i.limit, offset });
  const links = await linksOf(db, rows.map((r) => r.id));
  return { total, columns, rows: rows.map((r) => ({ id: r.id, version: r.version, cells: columns.map((c) => cell(s, r, c.key, c.kind === "relation" ? pick(links, r, c.key) : [])) })), ...(offset + rows.length < total ? { next_cursor: String(offset + rows.length) } : {}) };
}

export interface TableRow { id?: string; version?: number; cells: Record<string, string> }
/** cells にある列だけを変える。空文字は未入力に戻す。変わらない行には触れない */
export async function writeTable(tx: Tx, i: { table: string; rows: TableRow[]; match: boolean }): Promise<Row> {
  const s = tx.schema;
  const t = findTable(s, i.table);
  const cols = columnsOf(s, t);
  const keys = new Map<string, string>();
  const relations = new Map<string, Row>();
  for (const name of new Set(i.rows.flatMap((r) => Object.keys(r.cells)))) {
    const c = cols.find((x) => x.key === name) ?? cols.find((x) => normalize(x.name) === normalize(name)) ?? cols.find((x) => x.kind === "field" && s.fields.find((f) => f.id === x.key)?.key === name);
    if (c && c.kind !== "relation") { keys.set(name, c.key); continue; }
    try {
      const r = resolveRelation(s, t.id, { relation: c ? c.key : name });
      keys.set(name, `${r.rt.id}:${r.dir}`);
      relations.set(`${r.rt.id}:${r.dir}`, r);
    } catch {
      throw invalid(`列「${name}」に当たる項目がありません`, { columns: cols.map((x) => x.name) });
    }
  }
  const byKey = (r: TableRow) => new Map(Object.entries(r.cells).map(([k, v]) => [keys.get(k)!, v.trim()]));
  const cells = i.rows.map(byKey);

  // 1. 今あるレコードを、IDか名前で見つける
  const names = async (tableId: string) => (await tx.db.prepare("SELECT id, title, aliases FROM records WHERE database_id = ? AND table_id = ? AND deleted_at IS NULL").bind(tx.databaseId, tableId).all<Row>()).results.map((r) => ({ id: r.id as string, title: r.title as string, names: [r.title, ...JSON.parse(r.aliases).map((a: Row) => a.name)] as string[] }));
  const index = async (tableId: string) => {
    const m = new Map<string, string[]>();
    for (const r of await names(tableId)) for (const n of new Set(r.names.map(normalize))) m.set(n, [...(m.get(n) ?? []), r.id]);
    return m;
  };
  const own = i.match ? await index(t.id) : new Map<string, string[]>();
  const at = (n: number, m: string) => invalid(`${n + 1}行目：${m}`);
  const ids = i.rows.map((r, n) => {
    const id = r.id || cells[n].get("id");
    if (id) return id;
    const title = cells[n].get("title");
    const hit = title ? (own.get(normalize(title)) ?? []) : [];
    if (hit.length > 1) throw at(n, `「${title}」が複数あります。ID の列で指定してください`);
    return hit[0];
  });
  const twice = ids.findIndex((id, n) => id && ids.indexOf(id) !== n);
  if (twice >= 0) throw at(twice, "同じレコードの行が2つあります");
  const recs = new Map((await tx.load("record", ids.filter(Boolean) as string[])).map((r) => [r.id, r]));
  const links = await linksOf(tx.db, [...recs.keys()]);

  // 2. つなぐ相手を名前で見つける。なければ1つだけ作る
  const others = new Map<string, Map<string, string[]>>();
  for (const r of relations.values()) if (!others.has(r.otherTable)) others.set(r.otherTable, await index(r.otherTable));
  const fresh = new Map<string, RecordInput>();
  const target = (n: number, tableId: string, title: string): string => {
    const hit = others.get(tableId)!.get(normalize(title)) ?? [];
    if (hit.length > 1) throw at(n, `つなぐ相手「${title}」が複数あります。レコードの編集画面で選んでください`);
    if (hit.length) return hit[0];
    const ref = `new:${tableId}:${normalize(title)}`;
    if (tx.get(tableId)!.title_template) throw at(n, `「${tx.get(tableId)!.name}」に「${title}」がありません`);
    if (!fresh.has(ref)) fresh.set(ref, { ref: `n${fresh.size}`, table: tableId, title });
    return fresh.get(ref)!.ref!;
  };

  const inputs: RecordInput[] = [];
  const made = new Set<string>();
  let [created, updated, unchanged] = [0, 0, 0];
  i.rows.forEach((row, n) => {
    const id = ids[n];
    const rec = id ? recs.get(id) : undefined;
    if (id && (!rec || rec.deleted_at || rec.table_id !== t.id)) throw at(n, "ID に当たるレコードが、このテーブルにありません");
    const inp: Row = {};
    const ls: Row[] = [];
    for (const [key, v] of cells[n]) {
      if (key === "id") continue;
      const mine = key.startsWith("rlt_") && rec ? pick(links, rec, key) : [];
      const cur = rec ? cell(s, rec, key, mine) : "";
      if (v === cur.trim() || (key === "title" && t.title_template)) continue;
      if (key.startsWith("rlt_")) {
        const rel = relations.get(key)!;
        const order = rel.rt.ordered && rel.dir === "out";
        const other = (l: Row) => normalize(rel.dir === "out" ? l.to_title : l.from_title);
        const left = [...mine];
        const want = split(v).map((title) => { const k = left.findIndex((l) => other(l) === normalize(title)); return { title, link: k >= 0 ? left.splice(k, 1)[0] : undefined }; });
        // 順序のないつながりは「誰とつながっているか」だけを表すので、同じ相手との2本目以降は消さない
        for (const l of left) if (order || !want.some((w) => normalize(w.title) === other(l))) ls.push({ relation: key, relation_id: l.id, remove: true });
        let last = Math.max(0, ...mine.map((l) => l.position));
        want.forEach((w, p) => {
          if (w.link) { if (order && w.link.position !== p + 1) ls.push({ relation: key, relation_id: w.link.id, position: p + 1 }); }
          else ls.push({ relation: key, to: target(n, rel.otherTable, w.title), position: order ? p + 1 : ++last });
        });
      } else if (key === "aliases") inp.aliases = split(v).map((a) => (a.startsWith("-") ? { name: a.slice(1), autolink: false } : { name: a, autolink: true }));
      else if (key.startsWith("fld_")) (inp.values ??= {})[key] = v === "" ? null : s.fields.find((f) => f.id === key)!.type === "image" ? v.split(/[、\s]+|,(?=\s*(?:ast_|https?:))/).filter(Boolean) : v;
      else if (key === "title" && !v) throw at(n, "名前は空にできません");
      else inp[key] = v;
    }
    if (ls.length) inp.links = ls;
    if (!Object.keys(inp).length && rec) { unchanged++; return; }
    if (!rec) {
      if (!inp.title && !t.title_template) throw at(n, "名前がありません");
      const k = inp.title && normalize(inp.title);
      if (i.match && k && made.has(k)) throw at(n, `「${inp.title}」の行が2つあります`);
      made.add(k);
      // 同じ表の中で作るものを、ほかの行がつなぐ相手として先に作っていないかを確かめる
      const self = fresh.get(`new:${t.id}:${k}`);
      if (self) { Object.assign(self, inp); created++; return; }
      const ref = `r${n}`;
      inputs.push({ table: t.id, ref, ...inp } as RecordInput);
      if (k) fresh.set(`new:${t.id}:${k}`, inputs.at(-1)!);
      created++;
    } else { inputs.push({ id: rec.id, expected_version: row.version, ...inp } as RecordInput); updated++; }
  });
  const extra = [...fresh.values()].filter((x) => !inputs.includes(x));
  const all = [...extra, ...inputs];
  if (!all.length) return { created, updated, unchanged };
  const r = await writeRecords(tx, all);
  const alsoMade = extra.filter((x) => !made.has(normalize(x.title!)) || x.table !== t.id).map((x) => ({ table: tx.get(x.table!)!.name, title: x.title }));
  return { created, updated, unchanged, ...(alsoMade.length ? { also_created: alsoMade } : {}), ...(r.ambiguous_links ? { ambiguous_links: r.ambiguous_links } : {}) };
}

/** 名前の一覧を、登録済みのものとまとめて照合する */
export async function matchTitles(db: D1Database, s: Schema, table: string, titles: string[]): Promise<Row> {
  const t = findTable(s, table);
  const { results } = await db.prepare("SELECT id, title, reading, aliases, summary FROM records WHERE database_id = ? AND table_id = ? AND deleted_at IS NULL").bind(s.database.id, t.id).all<Row>();
  if (results.length > 30_000) throw new AppError("too_large", "レコードが多すぎて照合できません");
  const m = new Matcher(results.map((r) => ({ id: r.id, title: r.title, summary: r.summary, names: [r.title, r.reading, ...JSON.parse(r.aliases).map((a: Row) => a.name)].filter(Boolean) })));
  const show = (x: Row) => ({ id: x.id, title: x.title, ...(x.summary ? { summary: x.summary } : {}) });
  return {
    results: titles.map((title) => {
      const { exact, similar } = m.match(title);
      if (exact.length === 1) return { title, status: "match", record: show(exact[0]) };
      const candidates = [...exact, ...similar].map(show);
      return candidates.length ? { title, status: "candidates", candidates } : { title, status: "new" };
    }),
  };
}
