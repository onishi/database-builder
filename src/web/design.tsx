/** 見せ方の編集。左で部品を並べ、右で実際の画面を確かめてから保存する */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { A, op, relationsFor, tableOf, useAct, useDb, useLoad, useUnsaved, Slide, State, type Row } from "./lib";
import { KIND_NAMES, RecordPage, TopPage, ViewBody } from "./page";

type Opt = [string, string];
const fieldOpts = (t: Row, types?: string[]): Opt[] => t.fields.filter((f: Row) => (!types || types.includes(f.type))).map((f: Row) => [f.id, f.name]);
const stepOpts = (s: Row, t: Row): Opt[] => relationsFor(s, t).map((x) => [`${x.rel.id}:${x.dir}`, `${x.label}（${x.other.name}）`]);
const stepTable = (s: Row, t: Row, id?: string): Row | undefined => relationsFor(s, t).find((x) => `${x.rel.id}:${x.dir}` === id)?.other;
const viewOpts = (s: Row, t?: Row): Opt[] => s.views.filter((v: Row) => !t || v.table_id === t.id).map((v: Row) => [v.id, t ? v.name : `${tableOf(s, v.table)?.name}：${v.name}`]);

export const Pick = ({ label, v, opts, set, none = "なし" }: { label: string; v?: string | null; opts: Opt[]; set: (v?: string) => void; none?: string | null }) => <label className="stack">{label}<select value={v ?? ""} onChange={(e) => set(e.target.value || undefined)}>{none !== null && <option value="">{none}</option>}{v && !opts.some(([k]) => k === v) && <option value={v}>（今は使えない項目）</option>}{opts.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>;
const Txt = ({ label, v, set, placeholder }: { label: string; v?: string; set: (v?: string) => void; placeholder?: string }) => <label className="stack">{label}<input value={v ?? ""} placeholder={placeholder} onChange={(e) => set(e.target.value || undefined)} /></label>;
const Num = ({ label, v, set }: { label: string; v?: number; set: (v?: number) => void }) => <label className="stack">{label}<input type="number" min={1} max={200} value={v ?? ""} onChange={(e) => set(e.target.value ? Number(e.target.value) : undefined)} /></label>;
export const Check = ({ label, v, set }: { label: string; v?: boolean; set: (v: boolean) => void }) => <label className="check"><input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} />{label}</label>;
export const Many = ({ label, v = [], opts, set }: { label: string; v?: string[]; opts: Opt[]; set: (v: string[]) => void }) => <fieldset><legend>{label}</legend>
  {v.map((k, i) => <div className="rowline" key={k}><span>{opts.find(([o]) => o === k)?.[1] ?? "（今は使えない項目）"}</span><button type="button" aria-label="上へ" disabled={!i} onClick={() => set(swap(v, i, i - 1))}>↑</button><button type="button" onClick={() => set(v.filter((x) => x !== k))}>外す</button></div>)}
  <select aria-label={`${label}に足す`} value="" onChange={(e) => set([...v, e.target.value])}><option value="">＋ 足す</option>{opts.filter(([k]) => !v.includes(k)).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></fieldset>;
const swap = <T,>(xs: T[], i: number, j: number): T[] => { const n = [...xs]; [n[i], n[j]] = [n[j], n[i]]; return n; };

const PAGE_PARTS: Opt[] = [["body", "本文"], ["summary", "短い説明"], ["links", "つながり"], ["fields", "項目の表"], ["text", "長文の項目"], ["images", "画像"], ["media", "音楽・動画"], ["neighbors", "前後の移動"], ["map", "地図"], ["note", "自分の記録"], ["backlinks", "触れているページ"], ["sources", "出典"]];
const TOP_PARTS: Opt[] = [["search", "検索の入口"], ["feature", "特集（選んだもの）"], ["view", "一覧（ビュー）"], ["recent", "新しいもの・これから"], ["ranking", "つながりの多い順"], ["choices", "選択肢ごとの入口"], ["text", "文章"], ["tables", "メニューの一覧"], ["updated", "最近の更新"]];
const STYLES: Opt[] = [["list", "一覧"], ["tiles", "札"], ["cards", "カード"], ["inline", "1行"], ["strip", "分布の帯"], ["compare", "比較の表"], ["tree", "返信のツリー"]];

/** 部品の並び。順番を変え、開いて中を直す */
function Parts({ xs, kinds, set, form, move }: { xs: Row[]; kinds: Opt[]; set: (xs: Row[]) => void; form: (x: Row, up: (p: Row) => void) => ReactNode; move?: (x: Row, i: number) => ReactNode }) {
  return <>{xs.map((x, i) => <details className="part" key={i}><summary><span>{x.title || kinds.find(([k]) => k === x.type)?.[1]}{x.title && <small>　{kinds.find(([k]) => k === x.type)?.[1]}</small>}</span>
    {move?.(x, i)}<button type="button" aria-label="上へ" disabled={!i} onClick={(e) => (e.preventDefault(), set(swap(xs, i, i - 1)))}>↑</button><button type="button" aria-label="下へ" disabled={i === xs.length - 1} onClick={(e) => (e.preventDefault(), set(swap(xs, i, i + 1)))}>↓</button><button type="button" onClick={(e) => (e.preventDefault(), set(xs.filter((_, j) => j !== i)))}>外す</button></summary>
    <div>{form(x, (p) => set(xs.map((y, j) => (i === j ? JSON.parse(JSON.stringify({ ...y, ...p })) : y))))}</div></details>)}
    <select aria-label="部品を足す" value="" onChange={(e) => set([...xs, { type: e.target.value }])}><option value="">＋ 部品を足す</option>{kinds.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></>;
}

/** まだ選び終えていない部品は、プレビューにも保存にも含めない */
const ready = (x: Row): boolean => ({ links: () => !!x.path?.[0] && (x.as !== "strip" || !!x.strip_view) && (x.as !== "compare" || !!x.path[1]) && (x.as !== "tree" || !!x.parent), fields: () => !!x.fields?.length, text: () => !!(x.field || x.text), neighbors: () => !!x.views?.length, view: () => !!x.view, recent: () => !!(x.view && x.date), ranking: () => !!(x.view && x.by), choices: () => !!(x.table && x.field), search: () => !!x.targets?.some((y: Row) => y.table), feature: () => !!x.items?.length } as Record<string, () => boolean>)[x.type]?.() ?? true;
const readyParts = (xs: Row[]): Row[] => xs.filter(ready).map((x) => ({ ...x, ...(x.where ? { where: x.where.filter((c: Row) => c.by && c.in?.length) } : {}) }));
const readyPage = (p: Row): Row => ({ ...p, ...Object.fromEntries(["main", "side", "bottom"].filter((a) => p[a]).map((a) => [a, readyParts(p[a])])), ...(p.tabs ? { tabs: p.tabs.filter((x: Row) => x.title?.trim()).map((x: Row) => ({ ...x, blocks: readyParts(x.blocks) })) } : {}) });

function PageForm({ x, up, t }: { x: Row; up: (p: Row) => void; t: Row }) {
  const { schema: s } = useDb();
  const all: Opt[] = [...fieldOpts(t), ...stepOpts(s, t)];
  switch (x.type) {
    case "fields": return <><Txt label="見出し" v={x.title} set={(title) => up({ title })} /><Many label="出す項目" v={x.fields} opts={all} set={(fields) => up({ fields })} /></>;
    case "summary": return <><Txt label="見出し" v={x.title} set={(title) => up({ title })} /><Check label="登録済みの名前をリンクにする" v={x.links} set={(links) => up({ links: links || undefined })} /></>;
    case "text": return <><Pick label="項目" v={x.field} opts={fieldOpts(t, ["markdown", "text"])} set={(field) => up({ field })} /><Txt label="見出し" v={x.title} set={(title) => up({ title })} /><Check label="最初は折りたたむ" v={x.fold} set={(fold) => up({ fold })} /></>;
    case "images": return <Pick label="項目" none="すべての画像" v={x.field} opts={fieldOpts(t, ["image"])} set={(field) => up({ field })} />;
    case "media": return <><Pick label="項目" none="すべての音楽・動画" v={x.field} opts={fieldOpts(t, ["media"])} set={(field) => up({ field })} /><Txt label="見出し" v={x.title} set={(title) => up({ title })} /></>;
    case "neighbors": return <Many label="並びに使うビュー" v={x.views} opts={viewOpts(s, t)} set={(views) => up({ views })} />;
    case "links": return <LinksForm x={x} up={up} t={t} />;
    default: return <p className="hint">設定する項目はありません。</p>;
  }
}
function LinksForm({ x, up, t }: { x: Row; up: (p: Row) => void; t: Row }) {
  const { schema: s } = useDb();
  const mid = stepTable(s, t, x.path?.[0]);
  const end = x.path?.[1] ? mid && stepTable(s, mid, x.path[1]) : mid;
  const two = !!x.path?.[1];
  const rel = (id?: string): Row | undefined => s.relations.find((r: Row) => r.id === id?.split(":")[0]);
  const pre = (on: string, xs: Opt[], name: string): Opt[] => xs.map(([k, n]) => [`${on}:${k}`, `${name}：${n}`]);
  const scope: Opt[] = [...[rel(x.path?.[0]), rel(x.path?.[1])].flatMap((r) => (r ? pre("rel", fieldOpts(r), "つながり") : [])), ...(two && mid ? pre("via", [...fieldOpts(mid), ...stepOpts(s, mid)], mid.name) : []), ...(end ? pre("target", [...fieldOpts(end), ...(two ? [] : stepOpts(s, end))], end.name) : [])];
  const uniq = scope.filter(([k], i) => scope.findIndex(([y]) => y === k) === i);
  const reset = { with: undefined, where: undefined, fallback: undefined, group_by: undefined, sort: undefined, number: undefined, strip_view: undefined, parent: undefined, ...(["tree", "compare"].includes(x.as) ? { as: undefined } : {}) };
  const self: Opt[] = !two && end ? relationsFor(s, end).filter((y) => y.other.id === end.id).map((y) => [`target:${y.rel.id}:${y.dir}`, y.label]) : [];
  const optionsOf = (by?: string): Opt[] | undefined => { const f = [...s.tables, ...s.relations].flatMap((o: Row) => o.fields).find((f: Row) => f.id === by?.split(":")[1]); return f?.config.options?.map((o: Row) => [o.id, o.name]); };
  const cond = (c: Row, set: (c: Row) => void) => <><Pick label="項目" v={c.by} opts={uniq} set={(by) => set({ by, in: [] })} />{c.by && (optionsOf(c.by) ? <Many label="次のどれか" v={c.in} opts={optionsOf(c.by)!} set={(xs) => set({ ...c, in: xs })} /> : <Titles by={c.by} v={c.in ?? []} set={(xs) => set({ ...c, in: xs })} />)}</>;
  return <>
    <Pick label="たどるつながり" v={x.path?.[0]} opts={stepOpts(s, t)} set={(p) => up({ ...reset, path: p ? [p] : undefined })} />
    {mid && <Pick label="さらにその先（中間を飛ばす）" v={x.path?.[1]} opts={stepOpts(s, mid)} set={(p) => up({ ...reset, path: p ? [x.path[0], p] : [x.path[0]] })} />}
    {mid && <><Txt label="見出し" v={x.title} set={(title) => up({ title })} />
      <Pick label="形" none={null} v={x.as ?? "list"} opts={STYLES.filter(([k]) => k === "compare" ? two : k === "tree" ? self.length > 0 : true)} set={(as) => up({ as })} />
      {x.as === "tree" && <Pick label="親を指すつながり（返信先など）" v={x.parent} opts={self} set={(parent) => up({ parent })} />}
      {x.as === "strip" ? <Pick label="全体の並びに使うビュー" v={x.strip_view} opts={viewOpts(s, end)} set={(strip_view) => up({ strip_view })} /> : x.as === "compare" ? <>
        <Pick label="列の並び順" none="標準" v={x.sort?.by} opts={uniq.filter(([k]) => k.startsWith("via") && !k.includes("rlt_"))} set={(by) => up({ sort: by ? { by, dir: "asc" } : undefined })} /></> : <>
        <Many label="横に添える項目" v={x.with} opts={uniq} set={(xs) => up({ with: xs.length ? xs : undefined })} />
        <Pick label="見出しで分ける" v={x.group_by} opts={[...(two ? [["via", `${mid.name}ごと`] as Opt] : []), ...uniq]} set={(group_by) => up({ group_by })} />
        <Pick label="並べ替え" none="標準" v={x.sort?.by} opts={[["title", "名前"], ["count", "つながりの多さ"], ...uniq.filter(([k]) => !k.startsWith("via"))]} set={(by) => up({ sort: by ? { by, dir: by === "count" ? "desc" : "asc" } : undefined })} />
        {x.sort && <Check label="大きい・新しいものから" v={x.sort.dir === "desc"} set={(d) => up({ sort: { ...x.sort, dir: d ? "desc" : "asc" } })} />}
        {two && <Pick label="相手がないときに出す項目" v={x.fallback} opts={fieldOpts(mid, ["text"])} set={(fallback) => up({ fallback })} />}
        {two && <Check label="回数を添える" v={x.show_count} set={(show_count) => up({ show_count })} />}
        {two && <Check label={`全体の数も添える（6/8${mid.name}）`} v={x.show_total} set={(show_total) => up({ show_total })} />}
        {x.as === "tiles" && <Check label="番号を付ける" v={!!x.number} set={(n) => up({ number: n ? {} : undefined })} />}
        {x.as === "tiles" && x.number && <fieldset><legend>番号を付けるもの（選ばなければすべて）</legend>{cond(x.number, (number) => up({ number: number.by ? number : {} }))}</fieldset>}
        <Num label="最初に見せる件数" v={x.limit} set={(limit) => up({ limit })} /></>}
      <fieldset><legend>絞り込み</legend>{(x.where ?? []).map((c: Row, i: number) => <div key={i}>{cond(c, (n) => up({ where: x.where.map((y: Row, j: number) => (i === j ? n : y)) }))}<button type="button" onClick={() => up({ where: x.where.filter((_: Row, j: number) => i !== j) })}>この条件を外す</button></div>)}<button type="button" onClick={() => up({ where: [...(x.where ?? []), {}] })}>＋ 条件</button></fieldset>
      <Check label="最初は折りたたむ" v={x.fold} set={(fold) => up({ fold })} /></>}</>;
}
/** 相手のレコードや値を、候補から選ぶ */
function Titles({ by, v, set }: { by: string; v: string[]; set: (xs: string[]) => void }) {
  const db = useDb();
  const m = /(rlt_\w+):(in|out)$/.exec(by);
  const r = m && db.schema.relations.find((x: Row) => x.id === m[1]);
  const table = r && (m![2] === "out" ? r.to_table_id : r.from_table_id);
  const s = useLoad(async () => (table ? op("search_records", { database_id: db.id, table, limit: 200 }) : { records: [] }), [table]);
  if (!r) return <Txt label="値（、で区切る）" v={v.join("、")} set={(x) => set((x ?? "").split("、").filter(Boolean))} />;
  return <Many label="次のどれか" v={v} opts={(s.data?.records ?? []).map((x: Row) => [x.id, x.title])} set={set} />;
}
/** 特集に載せるレコードを、探して選ぶ */
function Featured({ items, set }: { items: Row[]; set: (xs: Row[]) => void }) {
  const db = useDb();
  const [q, setQ] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const missing = items.map((x) => x.record).filter((id) => !names[id]);
  useEffect(() => { if (missing.length) void op("get_records", { database_id: db.id, ids: missing }).then((r) => setNames((n) => ({ ...n, ...Object.fromEntries(missing.map((id) => [id, "（削除されたレコード）"])), ...Object.fromEntries(r.records.map((x: Row) => [x.id, x.title])) }))).catch(() => undefined); }, [missing.join()]);
  const found = useLoad(async () => (q.trim() ? op("search_records", { database_id: db.id, query: q, limit: 8 }) : { records: [] }), [q]);
  return <fieldset><legend>載せるもの</legend>{items.map((x, i) => <div className="rowline" key={x.record}><span>{names[x.record] ?? "…"}</span><input aria-label="ひとこと" placeholder="ひとこと" maxLength={200} value={x.note ?? ""} onChange={(e) => set(items.map((y, j) => (i === j ? { record: y.record, ...(e.target.value ? { note: e.target.value } : {}) } : y)))} /><button type="button" aria-label="上へ" disabled={!i} onClick={() => set(swap(items, i, i - 1))}>↑</button><button type="button" onClick={() => set(items.filter((_, j) => j !== i))}>外す</button></div>)}
    {items.length < 24 && <><input type="search" aria-label="載せるものを探す" placeholder="名前で探して足す" value={q} onChange={(e) => setQ(e.target.value)} />{q.trim() && <ul className="picks">{(found.data?.records ?? []).filter((r: Row) => !items.some((x) => x.record === r.id)).map((r: Row) => <li key={r.id}><button type="button" onClick={() => { setNames((n) => ({ ...n, [r.id]: r.title })); set([...items, { record: r.id }]); setQ(""); }}>{r.title}　<small>{tableOf(db.schema, r.table)?.name}</small></button></li>)}</ul>}</>}</fieldset>;
}
function TopForm({ x, up }: { x: Row; up: (p: Row) => void }) {
  const { schema: s } = useDb();
  const v = s.views.find((y: Row) => y.id === x.view);
  const t = tableOf(s, x.type === "choices" ? x.table : v?.table_id);
  const head = <Txt label="見出し" v={x.title} set={(title) => up({ title })} />;
  const view = (label: string) => <Pick label={label} v={x.view} opts={viewOpts(s)} set={(w) => up({ view: w, date: undefined, days: undefined, by: undefined, with: undefined, strip_view: undefined })} />;
  switch (x.type) {
    case "text": return <>{head}<label className="stack">文章（Markdown）<textarea rows={4} value={x.text ?? ""} onChange={(e) => up({ text: e.target.value })} /></label></>;
    case "view": return <>{view("ビュー")}{head}<Num label="件数" v={x.limit} set={(limit) => up({ limit })} /></>;
    case "recent": return <>{view("対象のビュー")}{t && <Pick label="日付の項目" v={x.date} opts={fieldOpts(t, ["date"])} set={(date) => up({ date })} />}<Pick label="向き" none={null} v={x.when ?? "past"} opts={[["past", "新しいもの"], ["future", "これからのもの"]]} set={(when) => up({ when })} /><Pick label="形" none="同じ大きさのカード" v={x.as === "magazine" ? x.as : undefined} opts={[["magazine", "先頭を大きく（記事向き）"]]} set={(as) => up({ as })} />{t && <Many label="名前に添える項目" v={x.with} opts={[...fieldOpts(t).filter(([k]) => k !== x.date), ...stepOpts(s, t)]} set={(xs) => up({ with: xs.length ? xs : undefined })} />}{head}<Num label="件数" v={x.limit} set={(limit) => up({ limit })} /></>;
    case "ranking": return <>{view("対象のビュー")}{t && <Pick label="数えるつながり" v={x.by} opts={stepOpts(s, t)} set={(by) => up({ by, strip_view: undefined, date: undefined, days: undefined })} />}{t && x.by && <Pick label="最近の分だけ数える日付" none="区切らない" v={x.date} opts={fieldOpts(stepTable(s, t, x.by) ?? { fields: [] }, ["date"])} set={(date) => up({ date, days: date ? (x.days ?? 30) : undefined })} />}{x.date && <Num label="何日間" v={x.days} set={(days) => up({ days })} />}{t && x.by && <Pick label="分布の帯に使うビュー" v={x.strip_view} opts={viewOpts(s, stepTable(s, t, x.by))} set={(strip_view) => up({ strip_view })} />}<Check label="小さくする（続けて置くと横に並ぶ）" v={x.compact} set={(c) => up({ compact: c || undefined })} />{head}<Num label="件数" v={x.limit} set={(limit) => up({ limit })} /></>;
    case "choices": return <><Pick label="テーブル" v={x.table} opts={s.tables.map((y: Row) => [y.id, y.name])} set={(table) => up({ table, field: undefined, view: undefined })} />{t && <Pick label="選択肢の項目" v={x.field} opts={fieldOpts(t, ["select"])} set={(field) => up({ field })} />}{t && <Pick label="開くビュー" none="標準" v={x.view} opts={viewOpts(s, t)} set={(w) => up({ view: w })} />}{head}</>;
    case "search": { const set = (i: number, p: Row) => up({ targets: x.targets.map((y: Row, j: number) => (i === j ? { ...y, ...p } : y)) }); return <>{head}{(x.targets ?? []).map((y: Row, i: number) => { const w = tableOf(s, y.table); return <fieldset key={i}><legend>探す対象{i + 1}</legend><Pick label="テーブル" v={y.table} opts={s.tables.map((z: Row) => [z.id, z.name])} set={(table) => set(i, { table, field: undefined, view: undefined })} />{w && <><Pick label="探し方" none="言葉で探す" v={y.field} opts={fieldOpts(w, ["date", "select", "boolean"])} set={(field) => set(i, { field })} /><Pick label="結果を開くビュー" none="標準" v={y.view} opts={viewOpts(s, w)} set={(view) => set(i, { view })} /></>}<Txt label="呼び名" v={y.label} set={(label) => set(i, { label })} /><button type="button" onClick={() => up({ targets: x.targets.filter((_: Row, j: number) => j !== i) })}>外す</button></fieldset>; })}<button type="button" disabled={x.targets?.length >= 8} onClick={() => up({ targets: [...(x.targets ?? []), {}] })}>＋ 探す対象</button></>; }
    case "feature": return <>{head}<label className="stack">紹介文<textarea rows={2} value={x.text ?? ""} onChange={(e) => up({ text: e.target.value || undefined })} /></label><Featured items={x.items ?? []} set={(items) => up({ items })} /></>;
    case "updated": return <>{head}<Num label="件数" v={x.limit} set={(limit) => up({ limit })} /></>;
    default: return head;
  }
}

const AREAS: Opt[] = [["main", "本文の列"], ["side", "脇の列"], ["bottom", "下の段"]];

export function DesignPage({ tab }: { tab: string }) {
  const db = useDb();
  const s = useLoad(() => op("get_design", { database_id: db.id }), [db.id, db.schema]);
  return <State s={s}>{s.data && <DesignForm key={JSON.stringify([s.data.raw, db.schema.database.theme]) + tab} raw={s.data.raw} tab={tab} />}</State>;
}
function DesignForm({ raw, tab }: { raw: Row; tab: string }) {
  const db = useDb();
  const { act, busy } = useAct();
  const { schema } = db;
  const base = `${db.base}/edit/design`;
  const t = tableOf(schema, tab);
  const start = useMemo(() => ({
    theme: { ...schema.database.theme }, menu: raw.menu ?? null, top: raw.top ?? null, page: t ? (raw[`page.${t.id}`] ?? null) : null,
    colors: Object.fromEntries(Object.entries(raw).filter(([k]) => k.startsWith("colors.")).map(([k, v]) => [k.slice(7), v])) as Row,
  }), []);
  const [d, setD] = useState<Row>(start);
  const set = (p: Row) => setD((x) => ({ ...x, ...p }));
  const dirty = JSON.stringify(d) !== JSON.stringify(start);
  useUnsaved(dirty);
  const page: Row = d.page ?? {};
  const setPage = (p: Row) => set({ page: JSON.parse(JSON.stringify({ ...page, ...p })) });
  const tabs: Row[] = page.tabs ?? [];
  const setTab = (k: number, p: Row) => setPage({ tabs: tabs.map((x, j) => (j === k ? { ...x, ...p } : x)) });
  // 部品を、列やタブの間で移す
  const places: Opt[] = [...AREAS, ...tabs.map((x, k): Opt => [`tab:${k}`, `タブ「${x.title}」`])];
  const mover = (from: string) => (x: Row, i: number) => <select aria-label="置き場所" value={from} onClick={(e) => e.stopPropagation()} onChange={(e) => {
    const n: Row = structuredClone(page);
    const at = (k: string): Row[] => (k.startsWith("tab:") ? n.tabs[Number(k.slice(4))].blocks : (n[k] ??= []));
    at(from).splice(i, 1); at(e.target.value).push(x); setPage(n);
  }} style={{ width: "auto" }}>{places.map(([k, m]) => <option key={k} value={k}>{k === from ? m : `→ ${m}`}</option>)}</select>;
  const input = useMemo(() => {
    const out: Row = {};
    if (tab === "theme") {
      out.theme = { paper: null, heading: null, heading_font: null, radius: null, density: null, ...d.theme };
      out.colors = Object.entries(d.colors).map(([field, options]) => ({ field, options })).filter((c) => schema.tables.some((x: Row) => x.fields.some((f: Row) => f.id === c.field)));
    } else if (tab === "top") {
      out.menu = d.menu;
      out.top = d.top && d.top.filter(ready).map((x: Row) => (x.type === "search" ? { ...x, targets: x.targets.filter((y: Row) => y.table) } : x));
    } else if (t) out.pages = [{ table: t.id, page: d.page && readyPage(d.page) }];
    return out;
  }, [d]);
  const save = async () => { await act("update_design", { database_id: db.id, ...input }, { done: "見せ方を保存しました", after: db.reload }); };
  const colorsOf = (f: Row) => f.config.options.map((o: Row) => <div className="rowline" key={o.id}><input type="color" aria-label={`${o.name}の色`} value={d.colors[f.id]?.[o.id] ?? "#cccccc"} onChange={(e) => set({ colors: { ...d.colors, [f.id]: { ...d.colors[f.id], [o.id]: e.target.value } } })} /><span>{o.name}{!d.colors[f.id]?.[o.id] && <small>（色なし）</small>}</span>{d.colors[f.id]?.[o.id] && <button type="button" onClick={() => set({ colors: { ...d.colors, [f.id]: { ...d.colors[f.id], [o.id]: null } } })}>消す</button>}</div>);
  const theme = (p: Row) => set({ theme: JSON.parse(JSON.stringify({ ...d.theme, ...p })) });
  const color = (label: string, k: string, dflt: string) => <div className="rowline"><input type="color" aria-label={label} value={d.theme[k] ?? dflt} onChange={(e) => theme({ [k]: e.target.value })} /><span>{label}</span>{d.theme[k] && k !== "accent" && <button type="button" onClick={() => theme({ [k]: undefined })}>標準に戻す</button>}</div>;
  return (
    <div>
      <div className="bar"><h1>見せ方</h1><button className="primary" disabled={busy || !dirty} onClick={save}>{busy ? "保存中…" : "保存"}</button></div>
      <Slide as="nav" className="tabs"><A href={base} aria-current={tab === "theme" ? "page" : undefined}>色と書体</A><A href={`${base}/top`} aria-current={tab === "top" ? "page" : undefined}>トップとメニュー</A><A href={`${db.base}/edit/views`}>一覧（ビュー）</A>{schema.tables.map((x: Row) => <A key={x.id} href={`${base}/${encodeURIComponent(x.key)}`} aria-current={t?.id === x.id ? "page" : undefined}>{x.name}のページ</A>)}</Slide>
      <p className="hint">見せ方だけが変わり、データは変わりません。接続したAIに「作品のページの右側に監督を出して」のように頼んでも、同じ設定を変えられます。</p>
      <div className="design"><div>
        {tab === "theme" && <><section className="panel"><h2>全体</h2>{color("主な色", "accent", "#31506b")}{color("地の色", "paper", "#fbfbf9")}{color("見出しの色", "heading", "#22262a")}
          <Txt label="アイコン（絵文字）" v={d.theme.icon} set={(icon) => theme({ icon: icon ?? "" })} /><Pick label="本文の書体" none="標準（ゴシック）" v={d.theme.font} opts={[["sans", "ゴシック"], ["serif", "明朝"], ["rounded", "丸ゴシック"]]} set={(font) => theme({ font: font ?? "sans" })} /><Pick label="見出しの書体" none="本文と同じ" v={d.theme.heading_font} opts={[["sans", "ゴシック"], ["heavy", "太いゴシック"], ["serif", "明朝"], ["rounded", "丸ゴシック"]]} set={(heading_font) => theme({ heading_font })} />
          <Pick label="角の丸み" none="標準" v={d.theme.radius} opts={[["none", "なし"], ["small", "小さい"], ["large", "大きい"]]} set={(radius) => theme({ radius })} /><Pick label="間隔" none="標準" v={d.theme.density} opts={[["compact", "詰める"], ["relaxed", "広げる"]]} set={(density) => theme({ density })} /></section>
          <h2>選択肢の色</h2><p className="hint">レコードを色分けするには、「作品のページ」などで、色分けに使う項目も選びます。</p>
          {schema.tables.flatMap((x: Row) => x.fields.filter((f: Row) => f.type === "select" && !f.config.spoiler && f.config.options?.length).map((f: Row) => <details className="part" key={f.id} open={!!d.colors[f.id]}><summary><span>{x.name}の「{f.name}」</span></summary><div>{colorsOf(f)}</div></details>))}</>}
        {tab === "top" && <><h2>メニュー</h2>{!d.menu ? <p>標準（関係を表すもの以外のすべてのテーブル） <button type="button" onClick={() => set({ menu: schema.tables.filter((x: Row) => !x.title_template).map((x: Row) => ({ table: x.id })) })}>並びを決める</button></p> : <>
          {d.menu.map((m: Row, i: number) => { const up = (p: Row) => set({ menu: d.menu.map((y: Row, j: number) => (i === j ? JSON.parse(JSON.stringify({ ...y, ...p })) : y)) }); const name = m.record ? "レコード" : m.view ? schema.views.find((v: Row) => v.id === m.view)?.name : tableOf(schema, m.table)?.name; return <div className="rowline" key={i}><span>{name}</span><input aria-label={`${name}の呼び名`} placeholder="呼び名" value={m.label ?? ""} onChange={(e) => up({ label: e.target.value || undefined })} /><button type="button" aria-label="上へ" disabled={!i} onClick={() => set({ menu: swap(d.menu, i, i - 1) })}>↑</button><button type="button" onClick={() => set({ menu: d.menu.filter((_: Row, j: number) => j !== i) })}>外す</button></div>; })}
          <select aria-label="メニューに足す" value="" onChange={(e) => set({ menu: [...d.menu, e.target.value.startsWith("view_") ? { view: e.target.value } : { table: e.target.value }] })}><option value="">＋ 足す</option>{schema.tables.map((x: Row) => <option key={x.id} value={x.id}>{x.name}</option>)}{viewOpts(schema).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select> <button type="button" onClick={() => set({ menu: null })}>標準に戻す</button></>}
          <h2>トップの部品</h2>{!d.top ? <p>標準（テーブルの一覧と最近の更新） <button type="button" onClick={() => set({ top: [{ type: "tables" }, { type: "updated" }] })}>組み立てる</button></p> : <><Parts xs={d.top} kinds={TOP_PARTS} set={(top) => set({ top })} form={(x, up) => <TopForm x={x} up={up} />} /> <button type="button" onClick={() => set({ top: null })}>標準に戻す</button></>}</>}
        {t && <><section className="panel"><Pick label="色分けに使う項目" v={page.color} opts={fieldOpts(t, ["select"])} set={(c) => setPage({ color: c })} /><Many label="見出しに出す項目" v={page.header} opts={fieldOpts(t)} set={(header) => setPage({ header })} />
          <Many label="表示しないもの" v={page.hidden} opts={[...fieldOpts(t), ...stepOpts(schema, t), ["body", "本文"], ["note", "自分の記録"], ["backlinks", "触れているページ"], ["sources", "出典"]]} set={(hidden) => setPage({ hidden })} /><Check label="配置していない項目も自動で出す" v={page.rest !== false} set={(r) => setPage({ rest: r ? undefined : false })} /></section>
          {AREAS.map(([a, n]) => <div key={a}><h2>{n}</h2><Parts xs={page[a] ?? []} kinds={PAGE_PARTS} set={(xs) => setPage({ [a]: xs })} form={(x, up) => <PageForm x={x} up={up} t={t} />} move={mover(a)} />
            {a === "main" && <><h2>タブ</h2><p className="hint">本文の列の下で、内容を切り替えて見せます。中身が空のタブは出ません。</p>{tabs.map((x, k) => <section className="panel" key={k}><div className="rowline"><input aria-label="タブの名前" required maxLength={30} placeholder="タブの名前（例：公演）" value={x.title} onChange={(e) => setTab(k, { title: e.target.value })} /><button type="button" aria-label="上へ" disabled={!k} onClick={() => setPage({ tabs: swap(tabs, k, k - 1) })}>↑</button><button type="button" onClick={() => setPage({ tabs: tabs.length > 1 ? tabs.filter((_, j) => j !== k) : undefined })}>外す</button></div><Parts xs={x.blocks} kinds={PAGE_PARTS} set={(blocks) => setTab(k, { blocks })} form={(y, up) => <PageForm x={y} up={up} t={t} />} move={mover(`tab:${k}`)} /></section>)}{tabs.length < 8 && <button type="button" onClick={() => setPage({ tabs: [...tabs, { title: `タブ${tabs.length + 1}`, blocks: [] }] })}>＋ タブ</button>}</>}</div>)}
          {d.page && <p><button type="button" onClick={() => set({ page: null })}>このページを標準に戻す</button></p>}</>}
        {tab !== "theme" && tab !== "top" && !t && <p className="empty">テーブルが見つかりません。</p>}
      </div><Preview tab={tab} table={t} design={input} theme={d.theme} /></div>
    </div>
  );
}

function Preview({ tab, table, design, theme }: { tab: string; table?: Row; design: Row; theme: Row }) {
  const db = useDb();
  const [draft, setDraft] = useState(design);
  const [id, setId] = useState("");
  useEffect(() => { const h = setTimeout(() => setDraft(design), 400); return () => clearTimeout(h); }, [design]);
  const target = table ?? (tab === "theme" ? db.schema.tables.find((x: Row) => x.fields.some((f: Row) => f.id in Object.fromEntries((design.colors ?? []).map((c: Row) => [c.field, 1]))) && x.record_count) : undefined);
  // つながりの多いものほど確かめやすいので、件数の多いリレーションの順に見本を選ぶ
  const samples = useLoad(async () => { if (!target) return { records: [] }; const rel = relationsFor(db.schema, target)[0]; return op("search_records", { database_id: db.id, table: target.id, limit: 30, ...(rel ? { sort: [{ field: `${rel.rel.id}:${rel.dir}`, dir: "desc" }] } : {}) }); }, [db.id, target?.id]);
  const rec = id || samples.data?.records[0]?.id;
  const s = useLoad(async (): Promise<Row> => (target ? (rec ? op("load_page", { database_id: db.id, page: "record", record_id: rec, draft: { design: draft } }) : { none: true }) : op("load_page", { database_id: db.id, page: "top", draft: { design: draft } })), [draft, rec, target?.id]);
  const style = { "--accent": theme.accent ?? "#31506b", "--paper": theme.paper ?? "#fbfbf9", "--head": theme.heading ?? "var(--fg)", "--bg": "light-dark(var(--paper), color-mix(in oklab, var(--paper) 6%, #15171a))" } as Row;
  return (
    <div><div className="bar"><h2>プレビュー</h2>{target && <select aria-label="見本のレコード" value={rec ?? ""} onChange={(e) => setId(e.target.value)} style={{ width: "auto", maxWidth: "16rem" }}>{samples.data?.records.map((r: Row) => <option key={r.id} value={r.id}>{r.title}</option>)}</select>}</div>
      <div className="preview" style={style} data-font={theme.font} data-headfont={theme.heading_font} data-radius={theme.radius} data-density={theme.density}>
        {s.error ? <p className="empty err">{s.error.message}</p> : !s.data ? <p className="empty">読み込み中…</p> : s.data.none ? <p className="empty">レコードがまだありません。</p> : s.data.page === "top" ? <TopPage m={s.data} /> : <RecordPage m={s.data} reload={s.reload} preview />}</div></div>
  );
}

// ---------------------------------------------------------------- ビューの設定（一覧の形）

export const KINDS: Opt[] = Object.entries(KIND_NAMES);
export function ViewOptions({ t, kind, c, up }: { t: Row; kind: string; c: Row; up: (p: Row) => void }) {
  const { schema: s } = useDb();
  const groups = fieldOpts(t, ["select", "date", "text", "number", "boolean"]);
  const sorts: Opt[] = [["title", "名前"], ["updated_at", "更新日時"], ...t.fields.filter((f: Row) => !["markdown", "image", "media", "location"].includes(f.type)).map((f: Row) => [f.id, f.name] as Opt), ...stepOpts(s, t).map(([k, n]) => [k, `${n}の件数`] as Opt)];
  const ctl = c.controls ?? {};
  // 一覧の中に並べる、つながる相手。並び順と数を決められる
  const linked = relationsFor(s, t).map((x) => ({ ...x, id: `${x.rel.id}:${x.dir}` })).filter((x) => c.fields?.includes(x.id) || (kind === "rows" && c.items?.path === x.id));
  const setLinked = (path: string, p: Row) => {
    const n = JSON.parse(JSON.stringify({ path, ...c.linked?.find((x: Row) => x.path === path), ...p }));
    const xs = [...(c.linked ?? []).filter((x: Row) => x.path !== path), ...(n.sort || n.limit ? [n] : [])];
    up({ linked: xs.length ? xs : undefined });
  };
  const setCtl = (p: Row) => { const n = { ...ctl, ...p }; up({ controls: n.filters?.length || n.sorts?.length || n.kinds?.length ? n : undefined }); };
  return <>
    {kind === "shelf" && <Pick label="背の高さに使う項目" v={c.size} opts={[...fieldOpts(t, ["number", "duration"]), ...stepOpts(s, t)]} set={(size) => up({ size })} />}
    {kind === "rows" && <Pick label="1件を1行にして、並べる相手" none="使わない（見出しごとの行）" v={c.items?.path} opts={stepOpts(s, t)} set={(p) => up({ items: p ? { path: p, number: {} } : undefined })} />}
    {!(kind === "rows" && c.items) && <Pick label="見出しで分ける" v={c.group_by} opts={groups} set={(group_by) => up({ group_by })} />}
    {kind === "timeline" && <Pick label="左に出す時期" v={c.time} opts={fieldOpts(t)} set={(time) => up({ time })} />}
    {["tiles", "rows"].includes(kind) && !c.items && <Check label="通し番号を付ける" v={c.numbered} set={(numbered) => up({ numbered: numbered || undefined })} />}
    {(kind === "card" || ctl.kinds?.includes("card")) && <Pick label="画像の縦横比" none="正方形" v={c.ratio} opts={[["portrait", "縦長（ポスター、書影）"], ["landscape", "横長（場面写真）"]]} set={(ratio) => up({ ratio })} />}
    {(["card", "list"].includes(kind) || ctl.kinds?.some((k: string) => k !== "table")) && fieldOpts(t, ["image"]).length > 1 && <Pick label="使う画像" none="最初の画像" v={c.image} opts={fieldOpts(t, ["image"])} set={(image) => up({ image })} />}
    {(kind === "list" || ctl.kinds?.includes("list")) && <Check label="行を記事向きにする（横長の画像と短い説明）" v={c.article} set={(x) => up({ article: x || undefined })} />}
    {(kind === "table" || ctl.kinds?.includes("table")) && <Pick label="行の密度" none="標準" v={c.density} opts={[["compact", "詰める"], ["relaxed", "広げる"]]} set={(density) => up({ density })} />}
    {kind === "table" && <Many label="件数を棒で見せるつながり" v={c.counts} opts={stepOpts(s, t)} set={(xs) => up({ counts: xs.length ? xs : undefined })} />}
    <Pick label="並べ替え" none="名前" v={c.sort?.[0]?.field} opts={sorts} set={(f) => up({ sort: f ? [{ field: f, dir: c.sort?.[0]?.dir ?? "asc" }] : undefined })} />
    {c.sort && <Check label="大きい・新しいものから" v={c.sort[0].dir === "desc"} set={(x) => up({ sort: [{ ...c.sort[0], dir: x ? "desc" : "asc" }, ...c.sort.slice(1)] })} />}
    {linked.map((x) => { const l = c.linked?.find((y: Row) => y.path === x.id) ?? {}; return <fieldset key={x.id}><legend>「{x.label}」の並び</legend>
      <Pick label="並べ替え" none="標準" v={l.sort?.by} opts={[["title", "名前"], ...fieldOpts(x.other, ["text", "number", "date", "datetime", "duration", "select", "boolean"])]} set={(by) => setLinked(x.id, { sort: by ? { by, dir: l.sort?.dir ?? "asc" } : undefined })} />
      {l.sort && <Check label="大きい・新しいものから" v={l.sort.dir === "desc"} set={(d) => setLinked(x.id, { sort: { ...l.sort, dir: d ? "desc" : "asc" } })} />}
      {c.fields?.includes(x.id) && <Num label="1件に並べる数（標準は6、最大30）" v={l.limit} set={(n) => setLinked(x.id, { limit: n && Math.min(30, n) })} />}</fieldset>; })}
    <Many label="読む人が押せる絞り込み（日付は年ごと）" v={ctl.filters} opts={fieldOpts(t, ["select", "boolean", "date"])} set={(filters) => setCtl({ filters })} />
    {ctl.filters?.length > 0 && <Check label="絞り込みに件数を添える" v={ctl.counts} set={(counts) => setCtl({ counts: counts || undefined })} />}
    {(ctl.filters?.length > 0 || ctl.sorts?.length > 0 || ctl.kinds?.length > 0) && <Check label="絞り込みや並び順を、選択欄にして1行にまとめる" v={ctl.compact} set={(x) => setCtl({ compact: x || undefined })} />}
    <Many label="読む人が切り替えられる形" v={ctl.kinds} opts={["table", "card", "list"].map((k) => [k, KIND_NAMES[k]] as Opt)} set={(kinds) => setCtl({ kinds: kinds.length ? kinds : undefined })} />
    <fieldset><legend>読む人が選べる並び順</legend>{(ctl.sorts ?? []).map((x: Row, i: number) => { const set = (p: Row) => setCtl({ sorts: ctl.sorts.map((y: Row, j: number) => (i === j ? { ...y, ...p } : y)) }); return <div className="rowline" key={i}><input aria-label="並び順の名前" required value={x.label} onChange={(e) => set({ label: e.target.value })} /><select aria-label="並べる項目" value={x.sort[0].field} onChange={(e) => set({ sort: [{ ...x.sort[0], field: e.target.value }] })}>{sorts.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select><select aria-label="向き" value={x.sort[0].dir} onChange={(e) => set({ sort: [{ ...x.sort[0], dir: e.target.value }] })}><option value="asc">昇順</option><option value="desc">降順</option></select><button type="button" onClick={() => setCtl({ sorts: ctl.sorts.filter((_: Row, j: number) => i !== j) })}>外す</button></div>; })}<button type="button" onClick={() => setCtl({ sorts: [...(ctl.sorts ?? []), { label: "名前順", sort: [{ field: "title", dir: "asc" }] }] })}>＋ 並び順</button></fieldset></>;
}
export function ViewPreview({ t, name, kind, config }: { t: Row; name: string; kind: string; config: Row }) {
  const db = useDb();
  const key = JSON.stringify([kind, config]);
  const [k, setK] = useState(key);
  useEffect(() => { const h = setTimeout(() => setK(key), 400); return () => clearTimeout(h); }, [key]);
  const s = useLoad(() => op("load_page", { database_id: db.id, page: "view", table: t.id, limit: 40, draft: { view: { name, kind, config } } }), [k, t.id]);
  return <div className="preview" style={{ maxHeight: "40vh", overflow: "auto" }}>{s.error ? <p className="err">{s.error.message}</p> : s.data ? <><p className="count">{s.data.total}件</p><ViewBody m={s.data} items={s.data.items} /></> : "読み込み中…"}</div>;
}
