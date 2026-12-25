/**
 * 閲覧画面の1ページ分の中身を組み立てる。
 * 画面はこれを描き、AIには同じものを文章にして返す（preview_page）。
 */
import { dbPath, notFound, type Ctx, type Row } from "./base";
import { colorField, findView, hiddenOf, menuOf, pageOf, refOf, stepId, stepLabel, stepOf, topOf, viewOf, type Ref, type Scope, type Step } from "./design";
import { TYPES, type FieldDef } from "./fieldtypes";
import { countBy, countRecords, fieldExpr, firstImage, firstRecords, getRecords, listRecords, loadDictionary, neighborsOf } from "./records";
import { activeRelations, fieldsOf, findField, findTable } from "./schema";
import { active, parseRow, type Schema } from "./tx";
import { renderMarkdown } from "../shared/links";
import { countText } from "../shared/text";
import { diffOrder, meanOrder } from "./compare";
import { treeOrder } from "./tree";

type Lite = Row; // id, table_id, title, reading, summary, props
interface Edge { rid: string; props: Row; row: Lite }
type Edges = (self: string, step: Step) => Edge[];

/** 指定したレコードから、指定したリレーションでつながる相手をまとめて読む */
async function loadEdges(db: D1Database, reqs: { ids: string[]; steps: Step[] }[]): Promise<Edges> {
  const got = new Map<string, Edge[]>();
  const stmts: D1PreparedStatement[] = [];
  const dirs: string[] = [];
  for (const q of reqs) for (const dir of ["out", "in"] as const) {
    const rts = [...new Set(q.steps.filter((x) => x.dir === dir).map((x) => x.r.id))];
    if (!rts.length || !q.ids.length) continue;
    const [me, ot] = dir === "out" ? ["from_id", "to_id"] : ["to_id", "from_id"];
    dirs.push(dir);
    stmts.push(
      db.prepare(
        `SELECT r.${me} AS self, r.id AS rid, r.relation_type_id AS rt, r.props AS rprops, o.id, o.table_id, o.title, o.reading, o.summary, o.props
         FROM relations r JOIN records o ON o.id = r.${ot} WHERE r.${me} IN (SELECT value FROM json_each(?)) AND r.relation_type_id IN (SELECT value FROM json_each(?)) AND r.deleted_at IS NULL AND o.deleted_at IS NULL
         ORDER BY ${dir === "out" ? "r.position, " : ""}o.title, r.id`,
      ).bind(JSON.stringify([...new Set(q.ids)]), JSON.stringify(rts)),
    );
  }
  if (stmts.length) (await db.batch<Row>(stmts)).forEach((r, i) => {
    for (const { self, rid, rt, rprops, props, ...row } of r.results) {
      const k = `${self}|${rt}:${dirs[i]}`;
      const list = got.get(k) ?? got.set(k, []).get(k)!;
      if (!list.some((e) => e.rid === rid)) list.push({ rid, props: JSON.parse(rprops), row: { ...row, props: JSON.parse(props) } });
    }
  });
  return (self, step) => got.get(`${self}|${stepId(step)}`) ?? [];
}

/** 2段でたどった相手ごとに、中間が全部で何件あるかを数える。known は、1段目のつながりを1つでも持つもの */
async function loadTotals(db: D1Database, ids: string[], [a, z]: Step[]): Promise<Map<string, { all: number; known: number }>> {
  if (!ids.length) return new Map();
  const [mid, end] = z.dir === "out" ? ["from_id", "to_id"] : ["to_id", "from_id"];
  const { results } = await db.prepare(
    `SELECT id, count(*) AS n, sum(k) AS known FROM (SELECT DISTINCT r.${end} AS id, o.id AS via,
       EXISTS (SELECT 1 FROM relations q JOIN records p ON p.id = q.${a.dir === "out" ? "from_id" : "to_id"} WHERE q.${a.dir === "out" ? "to_id" : "from_id"} = o.id AND q.relation_type_id = ? AND q.deleted_at IS NULL AND p.deleted_at IS NULL) AS k
     FROM relations r JOIN records o ON o.id = r.${mid} WHERE r.${end} IN (SELECT value FROM json_each(?)) AND r.relation_type_id = ? AND r.deleted_at IS NULL AND o.deleted_at IS NULL) GROUP BY id`,
  ).bind(a.r.id, JSON.stringify(ids), z.r.id).all<{ id: string; n: number; known: number }>();
  return new Map(results.map((x) => [x.id, { all: x.n, known: x.known }]));
}

// ---------------------------------------------------------------- 部品の共通部分

class Builder {
  private colors = new Map<string, ReturnType<typeof colorField>>();
  readonly tables: Map<string, Row>;
  constructor(readonly db: D1Database, readonly s: Schema) {
    this.tables = new Map(active(s.tables as any[]).map((t) => [t.id, t]));
  }
  color(r: Lite): { color?: string; mark?: string } {
    if (!this.colors.has(r.table_id)) this.colors.set(r.table_id, colorField(this.s, r.table_id));
    const c = this.colors.get(r.table_id);
    const id = c && r.props[c.field.id]?.[0];
    return id ? { ...(c.colors[id] ? { color: c.colors[id] } : {}), mark: c.field.config.options?.find((o: Row) => o.id === id)?.name } : {};
  }
  item(r: Lite): Row {
    const image = firstImage(this.s, r.table_id, r.props);
    return { id: r.id, table: this.tables.get(r.table_id)?.key, title: r.title, summary: r.summary, ...(image ? { image } : {}), ...this.color(r) };
  }
  cell(f: FieldDef, v: unknown): Row | undefined {
    if (v === undefined || v === null) return;
    const colors = f.type === "select" && !f.config.spoiler ? this.s.database.design[`colors.${f.id}`] : undefined;
    const { options, ...config } = f.config;
    return {
      key: f.key, label: f.name, field: { type: f.type, config }, v: TYPES[f.type].present?.(v, f.config) ?? v, ...(f.config.spoiler ? { spoiler: true } : {}),
      ...(colors ? { colors: Object.fromEntries((options ?? []).filter((o: Row) => colors[o.id]).map((o: Row) => [o.name, colors[o.id]])) } : {}),
    };
  }
  text(f: FieldDef, v: any): string {
    return v === undefined || v === null ? "" : f.type === "boolean" ? (v ? f.config.true_label || "はい" : f.config.false_label || "いいえ") : TYPES[f.type].text(v, f.config);
  }
  private listing(v: Row, o: { query?: string; filters?: Row[]; sort?: Row[] }) {
    const c = usable(this.s, v);
    const g = c.group_by && findField(this.s, v.table_id, c.group_by);
    let sort: Row[] = o.sort ?? c.sort ?? [];
    // 見出しごとにまとまるよう、先に見出しの項目で並べる
    if (g && g.type !== "date") sort = [{ field: g.id, dir: "asc" }, ...sort];
    else if (g && sort[0]?.field !== g.id) sort = [{ field: g.id, dir: "asc" }, ...sort];
    return { table: v.table_id, query: o.query, filters: [...(c.filters ?? []), ...(o.filters ?? [])] as any, sort: sort as any, safe: true };
  }
  view(v: Row, o: { limit: number; offset?: number; query?: string; filters?: Row[]; sort?: Row[] }) {
    return listRecords(this.db, this.s, { ...this.listing(v, o), limit: o.limit, offset: o.offset ?? 0, light: true });
  }
  all(v: Row, limit: number) {
    return firstRecords(this.db, this.s, { ...this.listing(v, {}), limit });
  }
  neighbors(v: Row, id: string) {
    return neighborsOf(this.db, this.s, { ...this.listing(v, {}), max: 3000 }, id);
  }
}

/** 並べ替えに使う値。選択肢は、決めた順 */
const sortValue = (f: FieldDef, v: any): any => v === undefined || v === null ? undefined : f.type === "select" ? (f.config.options ?? []).findIndex((o: Row) => o.id === v[0]) : f.type === "date" ? v.value : f.type === "datetime" ? v.utc : v;
/** 値のないものは、向きによらず最後に置く。同じ値は元の順 */
function sortedBy<T>(xs: T[], dir: string | undefined, key: (x: T) => any): T[] {
  const sign = dir === "desc" ? -1 : 1;
  return xs.map((x) => ({ x, k: key(x) })).sort((a, c) => (a.k === c.k ? 0 : a.k === undefined ? 1 : c.k === undefined ? -1 : a.k < c.k ? -sign : a.k > c.k ? sign : 0)).map((y) => y.x);
}

/** 保存した後に定義が変わっていても開けるよう、今使えるものだけにする */
function usable(s: Schema, v: Row): Row {
  const t = v.table_id;
  const f = (k?: string) => (k ? findField(s, t, k) : undefined);
  const any = (k: string) => ["title", "updated_at", "created_at"].includes(k) || !!f(k) || !!stepOf(s, t, k);
  const c: Row = { ...v.config };
  const open = (k?: string) => { const x = f(k); return x && !x.config.spoiler ? x.id : undefined; };
  c.sort = c.sort?.filter((x: Row) => any(x.field));
  c.filters = c.filters?.filter((x: Row) => {
    const d = f(x.field);
    if (d?.type === "select" && x.value != null) return [x.value].flat().every((y: unknown) => (d.config.options ?? []).some((o: Row) => o.id === y || o.name === y));
    return any(x.field);
  });
  c.group_by = open(c.group_by);
  c.time = f(c.time)?.id;
  c.controls = c.controls && { filters: (c.controls.filters ?? []).filter((k: string) => open(k)), sorts: (c.controls.sorts ?? []).filter((x: Row) => x.sort.every((y: Row) => any(y.field))), kinds: c.controls.kinds, counts: c.controls.counts, compact: c.controls.compact };
  return c;
}

// ---------------------------------------------------------------- 詳細ページ

interface Entry { rels: Edge[]; via?: Lite; target?: Lite }

async function recordBlocks(b: Builder, r: Lite, blocks: Row[]): Promise<Row[]> {
  const { s, db } = b;
  const links = blocks.filter((x) => x.type === "links").map((x) => {
    const path: Step[] = [];
    for (const p of x.path) path.push(stepOf(s, path.at(-1)?.table ?? r.table_id, p)!);
    const scope: Scope = { path };
    const ref = (k?: string) => (k ? refOf(s, scope, k) : undefined);
    const refs = { parent: x.as === "tree" ? ref(x.parent) : undefined, with: (x.with ?? []).map(ref).filter(Boolean) as Ref[], where: (x.where ?? []).map((c: Row) => ({ ref: ref(c.by)!, in: c.in })), group: x.group_by === "via" ? undefined : ref(x.group_by), sort: x.sort && !["count", "title"].includes(x.sort.by) ? ref(x.sort.by) : undefined, number: x.number?.by ? { ref: ref(x.number.by)!, in: x.number.in } : undefined };
    const all = [...refs.with, ...refs.where.map((c: Row) => c.ref), refs.group, refs.sort, refs.number?.ref, refs.parent].filter(Boolean) as Ref[];
    return { x, path, refs, near: all.filter((k) => k.step).map((k) => k.step!) };
  });
  const inline = blocks.filter((x) => x.type === "fields").flatMap((x) => x.fields.map((k: string) => (findField(s, r.table_id, k) ? undefined : stepOf(s, r.table_id, k))).filter(Boolean) as Step[]);
  // 帯は並びの全件、前後のレコードはその前後だけを読む。つながりとは互いに待たない
  const universe = new Map<string, Lite[]>();
  const beside = new Map<string, Awaited<ReturnType<Builder["neighbors"]>>>();
  const each = (ids: string[], f: (view: Row, v: string) => Promise<unknown>) => [...new Set(ids)].map(async (v) => { const view = viewOf(s, v); if (view) await f(view, v); });
  const around = Promise.all([
    ...each(blocks.flatMap((x) => (x.type !== "neighbors" && x.strip_view ? [x.strip_view] : [])), async (view, v) => universe.set(v, await b.all(view, 3000))),
    ...each(blocks.flatMap((x) => (x.type === "neighbors" ? x.views : [])), async (view, v) => beside.set(v, await b.neighbors(view, r.id))),
  ]);
  around.catch(() => {}); // 下で待つ前に、ほかの読み込みが失敗したとき
  const first = await loadEdges(db, [{ ids: [r.id], steps: [...links.map((l) => l.path[0]), ...inline] }]);
  // 2段目と、中間（1段なら相手）が持つつながりを、まとめて1回で読む
  const second = await loadEdges(db, links.map((l) => ({ ids: first(r.id, l.path[0]).map((e) => e.row.id), steps: [...(l.path[1] ? [l.path[1]] : []), ...l.near] })));
  const totals = new Map(await Promise.all(links.filter((l) => l.x.show_total && l.path[1]).map(async (l) =>
    [l.x, await loadTotals(db, [...new Set(first(r.id, l.path[0]).flatMap((v) => second(v.row.id, l.path[1]).map((t) => t.row.id as string)))], l.path)] as const)));
  await around;

  const evalLinks = ({ x, path, refs }: (typeof links)[number]): Row => {
    const outOf = (id?: string): Row => {
      const t = id && totals.get(x)?.get(id);
      return t ? { of: { n: t.known, unit: b.tables.get(path[0].table)!.name, ...(t.all > t.known ? { rest: t.all - t.known, lack: stepLabel({ ...path[0], dir: path[0].dir === "out" ? "in" : "out" }) } : {}) } } : {};
    };
    const two = path.length === 2;
    const fallback = two && x.fallback ? findField(s, path[0].table, x.fallback) : undefined;
    const base = { type: "links", title: x.title ?? stepLabel(path.at(-1)!), as: x.as ?? "list", fold: x.fold, limit: x.limit, ordered: x.ordered ?? (path.length === 1 && !x.sort && path[0].dir === "out" && !!path[0].r.ordered) };
    const entries: Entry[] = first(r.id, path[0]).flatMap((v): Entry[] => {
      if (!two) return [{ rels: [v], target: v.row }];
      const ts = second(v.row.id, path[1]);
      return ts.length ? ts.map((t) => ({ rels: [v, t], via: v.row, target: t.row })) : fallback && fallback.id in v.row.props ? [{ rels: [v], via: v.row }] : [];
    });
    const owner = (e: Entry, k: Ref) => (k.on === "via" ? e.via : e.target);
    const near = (e: Entry, k: Ref) => { const o = two ? e.via : e.target; return o && k.step ? second(o.id, k.step).map((y) => y.row) : []; };
    const raw = (e: Entry, k: Ref): any => (k.on === "rel" ? e.rels.findLast((y) => k.field!.id in y.props)?.props[k.field!.id] : owner(e, k)?.props[k.field!.id]);
    const keys = (e: Entry, k: Ref): string[] => {
      if (k.step) return near(e, k).map((y) => y.id);
      const v = raw(e, k);
      return v === undefined ? [] : k.field!.type === "select" ? v : [String(v), b.text(k.field!, v)];
    };
    const hit = (e: Entry, c: { ref: Ref; in: string[] }) => { const h = keys(e, c.ref); return c.in.some((y) => h.includes(y)); };
    const via = x.group_by === "via";
    const kept = entries.filter((e) => refs.where.every((c: any) => hit(e, c)) && (via || e.target?.id !== r.id));

    if (x.as === "compare") {
      const f = refs.sort?.on === "via" ? refs.sort.field : undefined;
      const key = (y: Lite) => { const v: any = f && y.props[f.id]; return v === undefined ? undefined : f!.type === "date" ? v.value : f!.type === "datetime" ? v.utc : f!.type === "select" ? (f!.config.options ?? []).findIndex((o: Row) => o.id === v[0]) : v; };
      const sign = x.sort?.dir === "desc" ? -1 : 1;
      const all = first(r.id, path[0]).map((v) => ({ row: v.row, k: key(v.row) }));
      if (f) all.sort((a, c) => (a.k === undefined ? 1 : c.k === undefined ? -1 : a.k < c.k ? -sign : a.k > c.k ? sign : 0));
      const items = new Map(kept.map((e) => [e.target!.id as string, e.target!]));
      const cols = all.map(({ row }) => ({ row, ids: kept.filter((e) => e.via!.id === row.id).map((e) => e.target!.id as string) })).filter((c) => c.ids.length).slice(0, 60);
      const rows = meanOrder(cols.map((c) => c.ids)).slice(0, 400);
      return {
        ...base, total: cols.length, groups: [], missing: all.length - cols.length,
        cols: cols.map((c, i) => ({ ...b.item(c.row), size: c.ids.length, ...(f && !f.config.spoiler ? { by: b.cell(f, c.row.props[f.id]) } : {}), ...(i ? { diff: diffOrder(cols[i - 1].ids, c.ids) } : {}) })),
        rows: rows.map((id) => ({ ...b.item(items.get(id)!), summary: undefined, at: cols.map((c) => c.ids.flatMap((y, i) => (y === id ? [i + 1] : []))) })),
      };
    }

    const cells = (es: Entry[]): Row[] => {
      const out: Row[] = [];
      if (!x.with && !two) for (const f of fieldsOf(s, path[0].r.id)) if (f.id !== refs.group?.field?.id) { const c = es[0].rels[0].props[f.id] === false ? undefined : b.cell(f, es[0].rels[0].props[f.id]); if (c) out.push(c); }
      for (const k of refs.with) {
        if (k.step) {
          const m = new Map(es.flatMap((e) => near(e, k)).filter((y) => y.id !== r.id).map((y) => [y.id, b.item(y)]));
          if (m.size) out.push({ label: stepLabel(k.step), items: [...m.values()] });
        } else {
          const seen = new Set<string>();
          for (const e of es) { const c = b.cell(k.field!, raw(e, k)); if (c && !seen.has(JSON.stringify(c.v))) (seen.add(JSON.stringify(c.v)), out.push(c)); }
        }
      }
      return out;
    };
    const groups = new Map<string, { label: string; item?: Row; order: number; es: Entry[] }>();
    for (const e of kept) {
      let gs: { k: string; label: string; item?: Row; order?: number }[] = [{ k: "", label: "" }];
      if (via) gs = [{ k: e.via!.id, label: e.via!.title, item: b.item(e.via!) }];
      else if (refs.group?.step) gs = near(e, refs.group).map((y) => ({ k: y.id, label: y.title, order: refs.where.find((c: any) => c.ref.step && stepId(c.ref.step) === stepId(refs.group!.step!))?.in.indexOf(y.id) }));
      else if (refs.group) {
        const f = refs.group.field!;
        const v = raw(e, refs.group);
        if (v !== undefined) gs = f.type === "select" ? v.map((id: string) => { const i = (f.config.options ?? []).findIndex((o: Row) => o.id === id); return { k: id, label: f.config.options?.[i]?.name ?? "", order: i }; }) : [{ k: b.text(f, v), label: b.text(f, v) }];
        else gs = [];
      }
      if (!gs.length) gs = [{ k: "~", label: "その他", order: 1e9 }];
      for (const g of gs) { const cur = groups.get(g.k) ?? groups.set(g.k, { label: g.label, item: g.item, order: g.order ?? 0, es: [] }).get(g.k)!; cur.es.push(e); }
    }
    const out = [...groups.values()].sort((a, c) => a.order - c.order).map((g) => {
      const merged = new Map<string, Entry[]>();
      // 1段のつながりは、同じ相手が何度出てもそのまま並べる（セットリストなど）。2段では同じ相手をまとめる
      g.es.forEach((e, i) => { const k = !two ? `${i}` : (e.target?.id ?? `f:${b.text(fallback!, e.via!.props[fallback!.id])}`); merged.set(k, [...(merged.get(k) ?? []), e]); });
      let rows = [...merged.values()].map((es) => {
        const e = es[0];
        const spoiler = !e.target && fallback!.config.spoiler;
        return { es, m: { ...(e.target ? b.item(e.target) : { title: b.text(fallback!, e.via!.props[fallback!.id]), via: e.via!.id, ...(spoiler ? { spoiler: true } : {}) }), ...(e.target?.id === r.id ? { current: true } : {}), cells: cells(es), ...(x.show_count || x.show_total ? { count: new Set(es.map((y) => y.via?.id ?? y.rels[0].rid)).size } : {}), ...outOf(e.target?.id) } as Row };
      });
      if (x.sort) {
        const f = refs.sort?.field;
        const key = (y: (typeof rows)[number]): any => {
          if (x.sort.by === "count") return new Set(y.es.map((e) => e.via?.id ?? e.rels[0].rid)).size;
          if (x.sort.by === "title") return y.es[0].target?.reading || y.m.title;
          if (refs.sort?.step) return near(y.es[0], refs.sort)[0]?.title;
          return sortValue(f!, raw(y.es[0], refs.sort!));
        };
        rows = sortedBy(rows, x.sort.dir, key);
      }
      if (refs.parent) rows = treeOrder(rows.map((y) => y.m.id), (i) => near(rows[i].es[0], refs.parent!).map((y) => y.id)).map(({ i, depth }) => ({ ...rows[i], m: { ...rows[i].m, depth } }));
      let n = 0;
      if (x.number) for (const y of rows) if (!refs.number || hit(y.es[0], refs.number)) y.m.no = ++n;
      return { label: g.label, ...(g.item ? { item: g.item } : {}), items: rows.map((y) => y.m).slice(0, 500) };
    });
    const total = !two ? kept.length : new Set(out.flatMap((g) => g.items.map((i) => i.id ?? i.title))).size;
    if (x.as === "strip") {
      const on = new Set(out.flatMap((g) => g.items.map((i) => i.id)));
      const all = universe.get(x.strip_view) ?? [];
      return { ...base, total, strip: on.size ? all.map((u) => ({ ...b.item(u), summary: undefined, on: on.has(u.id) })) : [], groups: [] };
    }
    return { ...base, total, groups: out.filter((g) => g.items.length) };
  };

  return blocks.map((x) => {
    switch (x.type) {
      case "fields": {
        const cells = x.fields.map((k: string) => {
          const f = findField(s, r.table_id, k);
          if (f) return b.cell(f, r.props[f.id]);
          const step = stepOf(s, r.table_id, k);
          const es = step ? first(r.id, step) : [];
          return es.length ? { label: stepLabel(step!), items: es.map((e) => b.item(e.row)) } : undefined;
        }).filter(Boolean);
        return { type: "fields", title: x.title, cells };
      }
      case "text": { const f = findField(s, r.table_id, x.field)!; return { type: "text", title: x.title ?? f.name, key: f.key, fold: x.fold, spoiler: !!f.config.spoiler, has: f.id in r.props, plain: f.type === "text" ? r.props[f.id] : undefined }; }
      case "images": {
        const fs = fieldsOf(s, r.table_id).filter((f) => f.type === "image" && r.props[f.id] && (x.field ? f.id === x.field : !x.only || x.only.includes(f.id)));
        // URL先から埋める画像は、押したら取得元のページを開く
        const from = (f: FieldDef) => { const u = f.config.fill_from && findField(s, r.table_id, f.config.fill_from); return u && u.type === "url" && !u.config.spoiler && r.props[u.id] ? { link: { url: r.props[u.id], label: u.name } } : {}; };
        return { type: "images", cells: fs.map((f) => ({ ...b.cell(f, r.props[f.id]), ...from(f) })) };
      }
      case "media": {
        const fs = fieldsOf(s, r.table_id).filter((f) => f.type === "media" && r.props[f.id] && (x.field ? f.id === x.field : !x.only || x.only.includes(f.id)));
        return { type: "media", title: x.title, cells: fs.map((f) => b.cell(f, r.props[f.id])) };
      }
      case "map": return { type: "map", cells: fieldsOf(s, r.table_id).filter((f) => f.type === "location" && r.props[f.id]).map((f) => b.cell(f, r.props[f.id])) };
      case "neighbors": return {
        type: "neighbors",
        rows: x.views.map((v: string) => {
          const x = beside.get(v);
          return x ? { label: viewOf(s, v)!.name, no: x.no, total: x.total, prev: x.prev ? b.item(x.prev as Lite) : null, next: x.next ? b.item(x.next as Lite) : null } : null;
        }).filter(Boolean),
      };
      case "links": return evalLinks(links.find((l) => l.x === x)!);
      default: return { ...x };
    }
  });
}

const isEmptyBlock = (x: Row, rec: Row): boolean => {
  switch (x.type) {
    case "body": return !rec.html.body;
    case "summary": return !rec.summary;
    case "fields": case "images": case "media": case "map": return !x.cells.length;
    case "text": return !x.has;
    case "links": return x.as === "strip" ? !x.strip.length : x.as === "compare" ? x.cols.length < 2 : !x.groups.length;
    case "neighbors": return !x.rows.length;
    case "backlinks": return !rec.backlinks.length;
    case "sources": return !rec.citations.some((c: Row) => c.adopted);
    default: return false;
  }
};

/** 詳細ページの元になる行。定義を待たずに読める */
export const recordRow = (db: D1Database, databaseId: string, id: string) => db.prepare("SELECT * FROM records WHERE id = ? AND database_id = ?").bind(id, databaseId).first<Row>();
export async function recordPage(ctx: Ctx, s: Schema, raw: Row | null): Promise<Row> {
  const db = ctx.env.DB;
  if (raw?.merged_into) return recordPage(ctx, s, await recordRow(db, s.database.id, raw.merged_into));
  const b = new Builder(db, s);
  const t = raw && b.tables.get(raw.table_id);
  if (!t) throw notFound("レコード");
  const r = parseRow("record", raw) as Lite;
  const p = await pageOf(db, s, t.id);
  const [{ records }, all] = await Promise.all([getRecords(ctx, s.database.id, [r.id], { render: true, backlinks: true, known: { schema: s, rows: [r] } }), recordBlocks(b, r, [...p.main, ...p.side, ...p.bottom, ...p.tabs.flatMap((x) => x.blocks)])]);
  const rec: Row | undefined = records[0];
  if (!rec) throw notFound("レコード");
  const empty = all.map((x) => isEmptyBlock(x, rec));
  const cut = (from: number, n: number) => all.slice(from, from + n).filter((_, i) => !empty[from + i]);
  let at = p.main.length + p.side.length + p.bottom.length;
  const tabs = p.tabs.map((x) => { const blocks = cut(at, x.blocks.length); at += x.blocks.length; return { title: x.title, blocks }; }).filter((x) => x.blocks.length);
  const header = p.header.map((f) => b.cell(f, r.props[f.id])).filter(Boolean);
  const used = new Set(rec.citations.filter((c: Row) => c.relation_id).map((c: Row) => c.relation_id));
  return {
    page: "record", record: { ...rec, links: rec.links.filter((l: Row) => used.has(l.relation_id)) }, table: { key: t.key, name: t.name }, ...b.color(r), header, lead: !all.some((x) => x.type === "summary"),
    main: cut(0, p.main.length), side: cut(p.main.length, p.side.length), bottom: cut(p.main.length + p.side.length, p.bottom.length), tabs,
    empty: all.filter((x, i) => empty[i] && !["body", "backlinks", "sources", "note"].includes(x.type)).map((x) => x.title ?? x.type),
  };
}

// ---------------------------------------------------------------- 一覧

export interface ViewQuery { view?: string; kind?: string; query?: string; choose?: Record<string, string>; order?: number; sort?: Row[]; cursor?: string; limit?: number }
export async function viewPage(db: D1Database, s: Schema, tableRef: string, q: ViewQuery, draft?: Row): Promise<Row> {
  const b = new Builder(db, s);
  const t = findTable(s, tableRef);
  const saved = active(s.views as any[]).filter((v) => v.table_id === t.id);
  const hidden = hiddenOf(s, t.id);
  const hasImage = fieldsOf(s, t.id).some((f) => f.type === "image");
  const plain = (kind: string): Row => ({ id: kind, table_id: t.id, name: kind === "card" ? "カード" : "表", kind, config: {} });
  const v: Row = draft ? { id: "draft", table_id: t.id, ...draft } : q.view === "table" || q.view === "card" ? plain(q.view) : q.view ? findView(s, q.view) : (saved[0] ?? plain(hasImage ? "card" : "table"));
  if (v.table_id !== t.id) throw notFound("ビュー");
  const c = usable(s, v);
  // 読者が選んだ形。設定で許したものだけを受け付ける
  const kinds: string[] = c.controls?.kinds?.length ? [...new Set([v.kind, ...c.controls.kinds])] : [];
  const kind: string = q.kind && kinds.includes(q.kind) ? q.kind : v.kind;
  const fids = fieldsOf(s, t.id);

  const auto = [...fids.filter((f) => !["markdown", "image"].includes(f.type) && !hidden.has(f.id)).map((f) => f.id), ...activeRelations(s).filter((r) => r.from_table_id === t.id && !hidden.has(`${r.id}:out`)).map((r) => `${r.id}:out`)].slice(0, 6);
  const cols = ((c.fields ?? (kind === "table" ? auto : [])) as string[]).map((k) => { const field = findField(s, t.id, k); return field ? { field } : { step: stepOf(s, t.id, k) }; }).filter((x) => x.field || x.step) as { field?: FieldDef; step?: Step }[];
  const counts = (c.counts ?? []).map((k: string) => stepOf(s, t.id, k)).filter(Boolean) as Step[];
  const sizeField = c.size && findField(s, t.id, c.size);
  const sizeStep = c.size && !sizeField ? stepOf(s, t.id, c.size) : undefined;
  const lane = kind === "rows" && c.items ? stepOf(s, t.id, c.items.path) : undefined;
  const number = lane && c.items.number?.by ? { ref: refOf(s, { path: [lane] }, c.items.number.by), in: c.items.number.in as string[] } : undefined;
  const imageField = c.image && findField(s, t.id, c.image);
  const g = c.group_by && findField(s, t.id, c.group_by);

  // 読者の選択。設定にあるものだけを受け付ける
  const filterFields = ((c.controls?.filters ?? []) as string[]).map((k) => findField(s, t.id, k)!).filter(Boolean);
  const filters = Object.entries(q.choose ?? {}).flatMap(([k, value]) => {
    const f = findField(s, t.id, k);
    return f && !f.config.spoiler && (["select", "boolean"].includes(f.type) || (f.type === "date" && /^\d{4}$/.test(value))) ? [{ field: f.id, op: "eq", value }] : [];
  });
  // 伏せている項目で並べ替えると、順番から中身を推測できてしまう
  const sort = q.sort?.length && q.sort.every((x) => !findField(s, t.id, x.field)?.config.spoiler) ? q.sort : q.order !== undefined ? c.controls?.sorts?.[q.order]?.sort : undefined;
  const limit = q.limit ?? (["table", "card", "list"].includes(kind) ? 60 : 200);
  const offset = Math.max(0, Number(q.cursor ?? 0) || 0);
  // 件数は、その項目自身の絞り込みを外して数える。別の選択肢に替えたときの件数が分かる
  const counted = offset ? [] : filterFields.filter((f) => c.controls?.counts || f.type === "date");
  const [{ rows, total }, counts1] = await Promise.all([
    b.view(v, { limit, offset, query: q.query, filters, sort }),
    countBy(db, s, counted.map((field) => ({ field, q: { table: t.id, query: q.query, safe: true, filters: [...(c.filters ?? []), ...filters.filter((x) => x.field !== field.id)] as any } }))),
  ]);
  const numbers = new Map(counted.map((f, i) => [f.id, counts1[i]]));
  const steps = [...cols.flatMap((x) => (x.step ? [x.step] : [])), ...counts, ...(sizeStep ? [sizeStep] : []), ...(lane ? [lane] : [])];
  const loaded = await loadEdges(db, [{ ids: rows.map((r) => r.id), steps }]);
  const linked = new Map(((c.linked ?? []) as Row[]).flatMap((x) => { const step = stepOf(s, t.id, x.path); return step ? [[stepId(step), x] as const] : []; }));
  const edges = (id: string, step: Step) => {
    const es = loaded(id, step);
    const by = linked.get(stepId(step))?.sort;
    if (!by) return es;
    if (by.by === "title") return sortedBy(es, by.dir, (e) => e.row.reading || e.row.title);
    // 伏せている項目で並べ替えると、順番から中身を推測できてしまう
    const f = findField(s, step.table, by.by);
    return f && !f.config.spoiler ? sortedBy(es, by.dir, (e) => sortValue(f, e.row.props[f.id])) : es;
  };
  const label = (r: Lite) => {
    if (!g) return undefined;
    const x = r.props[g.id];
    return x === undefined ? "その他" : g.type === "date" ? `${x.value.slice(0, 4)}年` : g.type === "select" ? (g.config.options?.find((o: Row) => o.id === x[0])?.name ?? "その他") : b.text(g, x);
  };
  let no = offset;
  const items = rows.map((r) => {
    const it = b.item(r);
    if (imageField) it.image = imageField.config.spoiler ? undefined : (r.props[imageField.id]?.[0]?.asset ?? r.props[imageField.id]?.[0]?.url);
    let n = 0;
    return {
      ...it, reading: r.reading, ...(g ? { group: label(r) } : {}), ...(c.numbered ? { no: ++no } : {}),
      cells: cols.map((x) => {
        if (x.field) return b.cell(x.field, r.props[x.field.id]) ?? null;
        const es = edges(r.id, x.step!);
        return es.length ? { label: stepLabel(x.step!), items: es.slice(0, linked.get(stepId(x.step!))?.limit ?? 6).map((e) => b.item(e.row)), total: es.length } : null;
      }),
      ...(counts.length ? { counts: counts.map((x) => edges(r.id, x).length) } : {}),
      ...(sizeField ? { size: r.props[sizeField.id] ?? 0 } : sizeStep ? { size: edges(r.id, sizeStep).length } : {}),
      ...(c.time ? { time: b.cell(findField(s, t.id, c.time)!, r.props[c.time]) } : {}),
      ...(lane ? { children: edges(r.id, lane).map((e) => {
        const f = number?.ref;
        const x = f?.field ? (f.on === "rel" ? e.props : e.row.props)[f.field.id] : undefined;
        const hit = !c.items.number ? false : !number ? true : x !== undefined && (f!.field!.type === "select" ? x : [String(x)]).some((y: string) => number.in.includes(y));
        return { ...b.item(e.row), ...(hit ? { no: ++n } : {}) };
      }) } : {}),
    } as Row;
  });
  const optionsOf = (f: FieldDef): Row[] => f.type === "boolean" ? [["true", f.config.true_label || "はい"], ["false", f.config.false_label || "いいえ"]].map(([value, name]) => ({ value, name }))
    : f.type === "date" ? [...(numbers.get(f.id)?.keys() ?? [])].sort().reverse().map((value) => ({ value, name: `${value}年` }))
    : (f.config.options ?? []).map((o: Row) => ({ value: o.id, name: o.name, color: s.database.design[`colors.${f.id}`]?.[o.id] }));
  return {
    page: "view", table: { key: t.key, name: t.name, description: t.description }, view: { id: v.id, name: v.name, kind, ...(c.ratio ? { ratio: c.ratio } : {}), ...(c.density ? { density: c.density } : {}), ...(c.article ? { article: true } : {}), ...(hasImage ? { images: true } : {}) },
    views: saved.map((x) => ({ id: x.id, name: x.name })),
    columns: cols.map((x) => (x.field ? { key: x.field.id, label: x.field.name, sortable: !["image", "media", "markdown", "location"].includes(x.field.type) && !x.field.config.spoiler } : { key: stepId(x.step!), label: stepLabel(x.step!), sortable: false })),
    counts: counts.map(stepLabel), grouped: !!g, total, items,
    controls: {
      filters: filterFields.map((f) => ({ key: f.id, label: f.name, options: optionsOf(f).map((o) => ({ ...o, ...(c.controls?.counts && !offset ? { n: numbers.get(f.id)?.get(f.type === "boolean" ? String(Number(o.value === "true")) : o.value) ?? 0 } : {}) })) })),
      sorts: (c.controls?.sorts ?? []).map((x: Row) => x.label), kinds, kind: v.kind, ...(c.controls?.compact ? { compact: true } : {}),
      active: Object.entries(q.choose ?? {}).flatMap(([k, value]) => { const f = findField(s, t.id, k); return f ? [{ key: f.id, label: f.name, name: f.type === "select" ? (f.config.options?.find((o: Row) => o.id === value || o.name === value)?.name ?? value) : f.type === "date" ? `${value}年` : f.type === "boolean" ? (value === "true" ? f.config.true_label || "はい" : f.config.false_label || "いいえ") : value, value: f.config.options?.find((o: Row) => o.id === value || o.name === value)?.id ?? value }] : []; }),
    },
    ...(offset + rows.length < total ? { next_cursor: String(offset + rows.length) } : {}),
  };
}

// ---------------------------------------------------------------- トップ

/** 期間内の相手が多い順。同じ件数なら、相手がより新しいものを先にする */
async function rankWithin(db: D1Database, s: Schema, q: { table: string; filters: Row[] }, step: Step, f: FieldDef, range: [string, string], limit: number): Promise<Row[]> {
  const [me, ot] = step.dir === "out" ? ["from_id", "to_id"] : ["to_id", "from_id"];
  // 期間で相手を絞ってから、そのつながりだけを読む。CROSS JOIN は、この順で読ませるため
  const { results } = await db.prepare(
    `SELECT x.${me} AS id FROM records r CROSS JOIN relations x ON x.${ot} = r.id AND x.relation_type_id = ? AND x.deleted_at IS NULL WHERE r.database_id = ? AND r.table_id = ? AND r.deleted_at IS NULL AND ${fieldExpr(f)} BETWEEN ? AND ? GROUP BY x.${me} ORDER BY count(*) DESC, max(${fieldExpr(f)}) DESC, x.${me}`,
  ).bind(step.r.id, s.database.id, step.table, ...range).all<Row>();
  const ids = results.map((r) => r.id as string);
  const rows = await firstRecords(db, s, { ...q, ids, limit: ids.length } as any);
  const at = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((a, b) => at.get(a.id)! - at.get(b.id)!).slice(0, limit);
}

export async function topPage(db: D1Database, s: Schema): Promise<Row> {
  const b = new Builder(db, s);
  const list = await topOf(db, s);
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const tableName = (id: string) => b.tables.get(id)?.name;
  const need = list.some((x) => x.type === "tables");
  const n = need ? new Map((await db.prepare("SELECT table_id, count(*) AS n FROM records WHERE database_id = ? AND deleted_at IS NULL GROUP BY table_id").bind(s.database.id).all<Row>()).results.map((r) => [r.table_id, r.n])) : new Map();
  const menu = await menuOf(db, s);
  const blocks = await Promise.all(list.map(async (x): Promise<Row> => {
    switch (x.type) {
      case "text": return { type: "text", title: x.title, html: renderMarkdown(x.text, await loadDictionary(db, s), { field: "body", pins: [], href: (id) => `${dbPath(s.database)}/r/${id}` }).html };
      case "search": return { type: "search", title: x.title, targets: x.targets.map((y: Row) => {
        const f = y.field && findField(s, y.table, y.field);
        return { table: b.tables.get(y.table)!.key, view: y.view, label: y.label ?? (f ? `${tableName(y.table)}の${f.name}` : tableName(y.table)), kind: !f ? "text" : f.type === "date" ? "year" : "choice", field: f?.id, ...(f && f.type !== "date" ? { options: f.type === "boolean" ? [{ value: "true", name: f.config.true_label || "はい" }, { value: "false", name: f.config.false_label || "いいえ" }] : (f.config.options ?? []).map((o: Row) => ({ value: o.id, name: o.name })) } : {}) };
      }) };
      case "feature": {
        const { results } = await db.prepare("SELECT id, table_id, title, reading, summary, props FROM records WHERE database_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(s.database.id, JSON.stringify(x.items.map((y: Row) => y.record))).all<Row>();
        const got = new Map(results.filter((r) => b.tables.has(r.table_id)).map((r) => [r.id, { ...r, props: JSON.parse(r.props) } as Lite]));
        return { type: "feature", title: x.title ?? "特集", text: x.text, items: x.items.flatMap((y: Row) => { const r = got.get(y.record); return r ? [{ ...b.item(r), ...(y.note ? { sub: y.note } : {}) }] : []; }) };
      }
      case "tables": return { type: "tables", title: x.title, items: menu.map((m) => ({ ...m, count: m.table && !m.view ? (n.get(findTable(s, m.table).id) ?? 0) : undefined })) };
      case "view": { const v = findView(s, x.view); return { type: "view", title: x.title ?? v.name, more: { table: b.tables.get(v.table_id)!.key, view: v.id }, ...(await viewPage(db, s, v.table_id, { view: v.id, limit: x.limit ?? (["table", "card"].includes(v.kind) ? 12 : 200) })), page: undefined }; }
      case "recent": {
        const v = findView(s, x.view);
        const f = findField(s, v.table_id, x.date)!;
        const past = x.when !== "future";
        const filters = usable(s, v).filters ?? [];
        // 件数は「すべて見る」で開く一覧と同じ数にする（日付のないものや先の日付のものも入る）
        const [rows, total] = await Promise.all([
          firstRecords(db, s, { table: v.table_id, filters: [...filters, { field: f.id, op: past ? "lte" : "gt", value: today }] as any, sort: [{ field: f.id, dir: past ? "desc" : "asc" }], limit: x.limit ?? 8 }),
          x.as === "magazine" ? countRecords(db, s, { table: v.table_id, filters: filters as any }) : undefined,
        ]);
        const extra = ((x.with ?? []) as string[]).map((k) => ({ field: findField(s, v.table_id, k), step: stepOf(s, v.table_id, k) })).filter((y) => (y.field ? !y.field.config.spoiler : y.step));
        const edges = await loadEdges(db, [{ ids: rows.map((r) => r.id), steps: extra.flatMap((y) => (!y.field && y.step ? [y.step] : [])) }]);
        const cellOf = (r: Lite, y: (typeof extra)[number]) => {
          if (y.field) return b.cell(y.field, r.props[y.field.id]);
          const es = edges(r.id, y.step!);
          return es.length ? { label: stepLabel(y.step!), items: es.slice(0, 4).map((e) => b.item(e.row)), total: es.length } : undefined;
        };
        return {
          type: "recent", title: x.title ?? (past ? "新しいもの" : "これから"), ...(total !== undefined ? { as: x.as, all: { table: b.tables.get(v.table_id)!.key, view: v.id, total } } : {}),
          items: rows.map((r) => ({ ...b.item(r), cells: [b.cell(f, r.props[f.id]), ...extra.map((y) => cellOf(r, y))].filter(Boolean) })),
        };
      }
      case "ranking": {
        const v = findView(s, x.view);
        const step = stepOf(s, v.table_id, x.by)!;
        const f = x.date && findField(s, step.table, x.date);
        const from = f && new Date(Date.parse(today) - (x.days - 1) * 86400_000).toISOString().slice(0, 10);
        const filters = usable(s, v).filters ?? [];
        const rows = f
          ? await rankWithin(db, s, { table: v.table_id, filters }, step, f, [from, today], x.limit ?? 10)
          : await firstRecords(db, s, { table: v.table_id, filters: filters as any, sort: [{ field: stepId(step), dir: "desc" }], limit: x.limit ?? 10 });
        const counted = (r: Lite) => { const d = f && (r.props[f.id]?.value as string | undefined); return !f || (!!d && d >= from && d <= today); };
        const edges = await loadEdges(db, [{ ids: rows.map((r) => r.id), steps: [step] }]);
        const sv = x.strip_view && viewOf(s, x.strip_view);
        const all = sv ? await b.all(sv, 400) : [];
        return { type: "ranking", ...(x.compact ? { compact: true } : {}), title: x.title ?? `${f ? `最近${x.days}日で` : ""}${stepLabel(step)}の多い${tableName(v.table_id)}`, universe: all.map((u) => ({ id: u.id, title: u.title, ...b.color(u) })), items: rows.flatMap((r) => {
          const es = edges(r.id, step).filter((e) => counted(e.row));
          if (!f && !es.length) return []; // つながりのないものも並びの最後に入ってくる
          const on = new Set(es.map((e) => e.row.id));
          return [{ ...b.item(r), count: es.length, ...(sv ? { on: all.flatMap((u, i) => (on.has(u.id) ? [i] : [])) } : {}) }];
        }) };
      }
      case "choices": {
        const f = findField(s, x.table, x.field)!;
        const v = x.view && viewOf(s, x.view);
        const { results } = await db.prepare(`SELECT j.value AS v, count(*) AS n FROM records r, json_each(r.props, '$."${f.id}"') j WHERE r.database_id = ? AND r.table_id = ? AND r.deleted_at IS NULL GROUP BY j.value`).bind(s.database.id, x.table).all<Row>();
        const c = new Map(results.map((r) => [r.v, r.n]));
        const colors = s.database.design[`colors.${f.id}`] ?? {};
        return { type: "choices", title: x.title ?? f.name, table: b.tables.get(x.table)!.key, view: v?.id, field: f.id, items: (f.config.options ?? []).filter((o: Row) => c.has(o.id)).map((o: Row) => ({ value: o.id, name: o.name, count: c.get(o.id), color: colors[o.id] })) };
      }
      default: {
        const rows = await firstRecords(db, s, { sort: [{ field: "updated_at", dir: "desc" }], limit: x.limit ?? 12 });
        return { type: "updated", title: x.title ?? "最近の更新", items: rows.map((r) => ({ ...b.item(r), sub: tableName(r.table_id) })) };
      }
    }
  }));
  return { page: "top", blocks };
}

// ---------------------------------------------------------------- 文章にする

const HIDDEN = "〔ネタバレ〕";
const cellText = (c: Row): string => {
  if (c.spoiler) return `${c.label}：${HIDDEN}`;
  if (c.items) return `${c.label}：${c.items.slice(0, 5).map((x: Row) => x.title).join("、")}${(c.total ?? c.items.length) > 5 ? `ほか計${c.total ?? c.items.length}件` : ""}`;
  const v = c.v;
  return `${c.label}：${Array.isArray(v) ? v.map((x) => x.asset ?? x.url ?? x).join("、") : v && typeof v === "object" ? (v.value ?? `${v.lat},${v.lng}`) : v}`;
};
const itemText = (x: Row): string => `${x.no ? `${x.no}. ` : ""}${x.spoiler ? HIDDEN : x.title}${x.current ? "（このページ）" : ""}${x.count !== undefined ? `［${countText(x)}］` : ""}${x.mark ? `〔${x.mark}${x.color ? ` ${x.color}` : ""}〕` : ""}${(x.cells ?? []).filter(Boolean).length ? `（${x.cells.filter(Boolean).map(cellText).join("／")}）` : ""}`;
const some = (xs: Row[], n = 5) => `${xs.slice(0, n).map((x) => `  ${"  ".repeat(x.depth ?? 0)}- ${itemText(x)}`).join("\n")}${xs.length > n ? `\n  - ほか${xs.length - n}件` : ""}`;

function blockText(x: Row, rec?: Row): string {
  const h = `■ ${x.title ? `${x.title}（${x.type}）` : x.type}`;
  switch (x.type) {
    case "summary": return `${h}：${rec!.summary}`;
    case "body": return `■ 本文（${rec!.body.length}文字）：${rec!.body.replace(/\s+/g, " ").slice(0, 100)}`;
    case "text": return x.html !== undefined ? `${h}：${x.html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").slice(0, 100)}` : `${h}${x.fold ? "［折りたたみ］" : ""}${x.spoiler ? `：${HIDDEN}` : ""}`;
    case "fields": case "images": case "media": case "map": return `${h}\n${x.cells.map((c: Row) => `  - ${cellText(c)}`).join("\n")}`;
    case "neighbors": return `${h}\n${x.rows.map((y: Row) => `  - ${y.label}：${y.no}/${y.total}、前＝${y.prev?.title ?? "なし"}、次＝${y.next?.title ?? "なし"}`).join("\n")}`;
    case "links": {
      const head = `${h}［${x.as}${x.fold ? "・折りたたみ" : ""}］${x.total}件`;
      if (x.as === "strip") return `${head}：全${x.strip.length}件の帯のうち${x.strip.filter((y: Row) => y.on).length}件に色`;
      if (x.as === "compare") {
        const name = new Map(x.rows.map((y: Row) => [y.id, y.title]));
        const names = (ids: string[]) => ids.map((y) => name.get(y)).join("、");
        return `${h}［compare］${x.cols.length}件を比較${x.missing ? `（中身のない${x.missing}件を除く）` : ""}\n${x.cols.map((c: Row) => `  - ${c.title}：${c.size}件${c.diff ? `、増＝${names(c.diff.in) || "なし"}、減＝${names(c.diff.out) || "なし"}、順番の変化＝${c.diff.moved.length}件` : ""}`).join("\n")}`;
      }
      return `${head}\n${x.groups.map((g: Row) => `${g.label ? `  【${g.label}】${g.items.length}件\n` : ""}${some(g.items)}`).join("\n")}`;
    }
    case "view": return `${h}\n${viewText(x)}`;
    case "backlinks": return `${h}：${rec!.backlinks.length}件`;
    case "sources": return `${h}：採用中の引用${rec!.citations.filter((c: Row) => c.adopted).length}件`;
    case "note": return `${h}：見ている本人の記録`;
    case "search": return `${h}：${x.targets.map((y: Row) => `${y.label}（${({ text: "言葉", year: "年", choice: "選択肢" } as Row)[y.kind]}）`).join("、")}`;
    case "feature": return `${h}\n${x.items.map((y: Row) => `  - ${itemText(y)}${y.sub ? `：${y.sub}` : ""}`).join("\n")}`;
    case "tables": return `${h}：${x.items.map((y: Row) => `${y.label}${y.count !== undefined ? ` ${y.count}件` : ""}`).join("、")}`;
    case "choices": return `${h}：${x.items.map((y: Row) => `${y.name} ${y.count}件`).join("、")}`;
    default: return `${h}${x.items.length ? `\n${some(x.items)}` : "：該当なし（空）"}`;
  }
}
function viewText(m: Row): string {
  const head = `［${m.view.kind}］${m.total}件${m.columns.length ? `、列：${m.columns.map((c: Row) => c.label).join("、")}` : ""}${m.counts.length ? `、件数：${m.counts.join("、")}` : ""}${m.controls.filters.length ? `、絞り込み：${m.controls.filters.map((f: Row) => f.label).join("、")}` : ""}${m.controls.sorts.length ? `、並び順：${m.controls.sorts.join("、")}` : ""}${m.controls.kinds.length ? `、形の切り替え：${m.controls.kinds.join("、")}` : ""}`;
  const line = (x: Row) => `${x.time ? `${cellText(x.time)}｜` : ""}${itemText(x)}${x.size !== undefined ? `（高さ ${x.size}）` : ""}${x.counts ? `（件数 ${x.counts.join("、")}）` : ""}${x.children ? `：${x.children.slice(0, 6).map(itemText).join(" → ")}${x.children.length > 6 ? ` ほか${x.children.length - 6}件` : ""}` : ""}`;
  if (!m.grouped) return `${head}\n${m.items.slice(0, 8).map((x: Row) => `  - ${line(x)}`).join("\n")}`;
  const gs = new Map<string, Row[]>();
  for (const x of m.items) gs.set(x.group, [...(gs.get(x.group) ?? []), x]);
  return `${head}\n${[...gs].map(([k, xs]) => `  【${k}】${xs.length}件\n${xs.slice(0, 3).map((x) => `    - ${line(x)}`).join("\n")}`).join("\n")}`;
}
export function pageText(m: Row): string {
  if (m.page === "top") return m.blocks.map((x: Row) => blockText(x)).join("\n");
  if (m.page === "view") return `${m.table.name}「${m.view.name}」${viewText(m)}`;
  const sec = (n: string, xs: Row[]) => (xs.length ? `\n── ${n} ──\n${xs.map((x) => blockText(x, m.record)).join("\n")}` : "");
  return `${m.table.name}「${m.record.title}」${m.mark ? `〔${m.mark} ${m.color ?? "色なし"}〕` : ""}${m.lead && m.record.summary ? `\n短い説明：${m.record.summary}` : ""}\n見出し：${m.header.map(cellText).join("、") || "名前だけ"}${sec("本文の列", m.main)}${sec("脇の列", m.side)}${m.tabs.map((x: Row) => sec(`タブ「${x.title}」`, x.blocks)).join("")}${sec("下の段", m.bottom)}${m.empty.length ? `\n\nこのレコードでは空のため出ない部品：${m.empty.join("、")}` : ""}`;
}
