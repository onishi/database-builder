/** サーバーが組み立てたページ（src/core/page.ts）を描く */
import { useState, type CSSProperties, type ReactNode } from "react";
import { A, Cover, fileUrl, imageRef, Img, LoadMore, navigate, op, Slide, Spoiler, State, tableOf, useDb, useOp, usePath, useTyped, Value, when, type Row } from "./lib";
import { pageInput } from "../shared/route";
import { countText } from "../shared/text";
import { MapView } from "./map";
import { NoteBlock } from "./note";
import { Players } from "./player";
import { Prose, Sources } from "./view";

/** 地の色に対して読める文字色 */
export const inkOn = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#1a1a1a" : "#fff";
};
const paint = (c?: string): CSSProperties | undefined => (c ? ({ "--c": c, "--ink": inkOn(c) } as CSSProperties) : undefined);
const href = (base: string, x: Row) => `${base}/r/${x.id}`;

function Cell({ c, label }: { c: Row; label?: boolean }) {
  const db = useDb();
  const body = c.items
    ? <>{c.items.map((x: Row, i: number) => <span key={x.id}>{i > 0 && "、"}<A href={href(db.base, x)}>{x.title}</A></span>)}{c.total > c.items.length && ` ほか${c.total - c.items.length}件`}</>
    : c.colors ? <>{[c.v].flat().map((v: string) => <span key={v} className={c.colors[v] ? "chip painted" : "chip"} style={paint(c.colors[v])}>{v}</span>)}</>
    : <Value f={c.field} v={c.v} />;
  return <>{label && <i>{c.label}</i>}<Spoiler on={!!c.spoiler}>{body}</Spoiler></>;
}

function More<T>({ items, limit, children }: { items: T[]; limit?: number; children: (xs: T[]) => ReactNode }) {
  const [all, set] = useState(false);
  const cut = !!limit && !all && items.length > limit;
  return <>{children(cut ? items.slice(0, limit) : items)}{cut && <button className="more" onClick={() => set(true)}>残り{items.length - limit!}件を表示</button>}</>;
}

export function Tile({ x }: { x: Row }) {
  const db = useDb();
  const inner = <>{x.no && <b>{x.no}</b>}<span>{x.title}</span>{x.count !== undefined && <em>{countText(x)}</em>}</>;
  if (x.spoiler) return <Spoiler on><span className="tile plain">{x.title}</span></Spoiler>;
  if (!x.id) return <span className="tile plain">{inner}</span>;
  return <A className={`tile${x.color ? " has" : ""}${x.current ? " now" : ""}`} aria-current={x.current ? "page" : undefined} style={paint(x.color)} href={href(db.base, x)} title={x.mark}>{inner}</A>;
}
export function ItemCard({ x, sub }: { x: Row; sub?: ReactNode }) {
  const db = useDb();
  // 上に大きく出す画像は、項目に選ばれていても繰り返さない
  const cells = (x.cells ?? []).filter((c: Row | null) => c && !(x.image && c.field?.type === "image" && c.v.some((i: Row) => imageRef(i) === x.image)));
  return (
    <A className="card" style={paint(x.color)} href={href(db.base, x)}>
      <Cover x={x} />
      <strong title={x.title}>{x.title}</strong>
      <small>{sub ?? (cells.length ? cells.map((c: Row, i: number) => <span key={i} className="line">{c.items ? c.items.map((y: Row) => y.title).join("、") : <Cell c={c} />}</span>) : x.summary)}</small>
    </A>
  );
}
/** 真偽の項目は名前だけを出すので、当てはまらないときは出さない */
const shownCells = (x: Row): Row[] => (x.cells ?? []).filter((c: Row | null) => c && !(c.field?.type === "boolean" && !c.v));
function ListItem({ x }: { x: Row }) {
  const db = useDb();
  const cells = shownCells(x);
  return <li style={paint(x.color)} className={x.color ? "has" : undefined}>{x.spoiler ? <Spoiler on><span>{x.title}</span></Spoiler> : x.id ? <A href={href(db.base, x)}>{x.title}</A> : <span>{x.title}</span>}{x.count !== undefined && <em className="n">{countText(x)}</em>}{cells.map((c: Row, i: number) => <span key={i} className="lv">{c.field?.type === "boolean" ? c.label : <Cell c={c} label={!c.items} />}</span>)}</li>;
}

export function Strip({ all, on, label }: { all: Row[]; on: (i: number) => boolean; label: string }) {
  const db = useDb();
  const n = all.filter((_, i) => on(i)).length;
  return <div className="strip" role="group" aria-label={`${label}：全${all.length}件のうち${n}件`}>{all.map((u, i) => on(i) ? <A key={u.id} href={href(db.base, u)} title={u.title} aria-label={u.title} style={paint(u.color)} className="on" /> : <span key={u.id} title={u.title} />)}</div>;
}

/** 並びの比較。列ごとの並び（公演ごとのセットリストなど）を重ね、前の列からの変化に印を付ける */
function Compare({ x }: { x: Row }) {
  const db = useDb();
  const [only, setOnly] = useState(false);
  const { cols, rows } = x as { cols: Row[]; rows: Row[] };
  const sets = cols.map((c) => ({ in: new Set(c.diff?.in), out: new Set(c.diff?.out), moved: new Set(c.diff?.moved) }));
  const changed = rows.filter((r) => r.at.some((a: number[]) => !a.length));
  const years = new Set(cols.map((c) => String(c.by?.v ?? "").slice(0, 4)));
  const short = (c: Row) => { const d = c.by?.field.type === "date" && /^(\d+)-(\d+)-(\d+)$/.exec(c.by.v); return d ? <>{years.size > 1 && <small>{d[1]}</small>}{Number(d[2])}/{Number(d[3])}</> : c.by ? <Value f={c.by.field} v={c.by.v} /> : c.title; };
  return <div className="compare">
    <div className="acts"><span className="key"><b className="in">4</b>前になかった</span><span className="key"><b className="mv">7</b>順番が変わった</span><span className="key"><b className="out">−</b>なくなった</span>{changed.length > 0 && <label className="check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />毎回あるものを隠す</label>}</div>
    <div className="scroll"><table><thead><tr><th scope="col"><small>数字は順番</small></th>{cols.map((c) => <th key={c.id} scope="col"><A href={`${db.base}/r/${c.id}`} title={c.title}>{short(c)}</A></th>)}</tr></thead>
      <tbody>{(only ? changed : rows).map((r) => <tr key={r.id}><th scope="row"><A href={`${db.base}/r/${r.id}`}>{r.title}</A></th>{r.at.map((a: number[], i: number) => { const s = sets[i]; const k = s.in.has(r.id) ? "in" : s.out.has(r.id) ? "out" : s.moved.has(r.id) ? "mv" : ""; return <td key={i} className={k} title={({ in: "前になかった", out: "なくなった", mv: "順番が変わった" } as Row)[k]}>{a.length ? a.join("・") : k ? "−" : ""}</td>; })}</tr>)}</tbody></table></div>
    {x.missing > 0 && <p className="hint">中身が登録されていない{x.missing}件は、比べていません。</p>}
  </div>;
}

/** 返信のツリー。親のすぐ下に、深さの分だけ字下げして並べる。深いほど1段の幅を狭め、本文の幅を残す */
function Tree({ x }: { x: Row }) {
  const db = useDb();
  return <>{x.groups.map((g: Row, i: number) => <div key={g.item?.id ?? g.label + i} className="grp">{g.label && <h3>{g.label}<small>{g.items.length}</small></h3>}
    <More items={g.items as Row[]} limit={x.limit}>{(xs) => <div className="tree" role="list" style={{ "--max": Math.max(1, ...g.items.map((y: Row) => y.depth)) } as CSSProperties}>{xs.map((y, j) => {
      const cells = shownCells(y);
      const long = (c: Row) => ["markdown", "text"].includes(c.field?.type);
      return <article key={j} role="listitem" aria-level={y.depth + 1} style={{ ...paint(y.color), "--d": y.depth } as CSSProperties}>
        <header><A href={href(db.base, y)}>{y.title}</A>{cells.filter((c: Row) => !long(c)).map((c: Row, k: number) => <span key={k} className="lv">{c.field?.type === "boolean" ? c.label : <Cell c={c} label={!!c.items} />}</span>)}</header>
        {cells.filter(long).map((c: Row, k: number) => <div key={k} className="txt"><Cell c={c} /></div>)}</article>;
    })}</div>}</More></div>)}</>;
}

function Links({ x }: { x: Row }) {
  if (x.as === "tree") return <Tree x={x} />;
  if (x.as === "compare") return <Compare x={x} />;
  if (x.as === "strip") return <Strip all={x.strip} on={(i) => x.strip[i].on} label={x.title} />;
  return <>{x.groups.map((g: Row, i: number) => (
    <div key={g.item?.id ?? g.label + i} className="grp">{g.label && <h3>{g.item ? <ItemLink x={g.item} /> : g.label}<small>{g.items.length}</small></h3>}
      <More items={g.items as Row[]} limit={x.limit}>{(xs) => x.as === "tiles" ? <div className="tiles">{xs.map((y, j) => <Tile key={j} x={y} />)}</div>
        : x.as === "cards" ? <div className="cards small">{xs.map((y, j) => <ItemCard key={j} x={y} />)}</div>
        : x.ordered ? <ol className="setlist" start={1 + x.groups.slice(0, i).reduce((n: number, y: Row) => n + y.items.length, 0)}>{xs.map((y, j) => <ListItem key={j} x={y} />)}</ol>
        : x.auto !== false && xs.some((y) => y.image) ? <div className="cards small">{xs.map((y, j) => <ItemCard key={j} x={y} />)}</div>
        : <ul className={xs.length > 5 ? "links cols" : "links"}>{xs.map((y, j) => <ListItem key={j} x={y} />)}</ul>}</More></div>))}</>;
}
const ItemLink = ({ x }: { x: Row }) => { const db = useDb(); return <A href={href(db.base, x)}>{x.title}</A>; };

function Block({ x, m, side, reload }: { x: Row; m: Row; side?: boolean; reload: () => void }) {
  const db = useDb();
  const r = m.record;
  const wrap = (title: ReactNode, body: ReactNode, cls = "") => x.fold ? <details className={`block ${cls}`}><summary>{title}</summary>{body}</details> : <section className={`block ${cls}`}>{title && <h2>{title}</h2>}{body}</section>;
  switch (x.type) {
    case "body": return <div className="block"><Prose html={r.html.body} record={r} onPinned={reload} /></div>;
    case "summary": return wrap(x.title, x.links && r.html.summary ? <Prose html={r.html.summary} record={r} onPinned={reload} /> : <p>{r.summary}</p>);
    case "text": return wrap(x.title, <Spoiler on={x.spoiler}>{x.plain !== undefined ? <p>{x.plain}</p> : <Prose html={r.html[x.key]} record={r} onPinned={reload} />}</Spoiler>);
    case "images": return <div className="block pics">{x.cells.map((c: Row, n: number) => <Spoiler key={c.key} on={!!c.spoiler}>{c.v.map((i: Row, k: number) => <a key={imageRef(i)} href={c.link?.url ?? fileUrl(db.id, imageRef(i))} title={c.link && `${c.link.label}を開く`} target="_blank" rel="noopener noreferrer"><Img of={imageRef(i)} alt={i.alt || r.title} lazy={n + k > 0} first={!(n + k)} /></a>)}</Spoiler>)}</div>;
    case "media": return wrap(x.title, <>{x.cells.map((c: Row) => <Spoiler key={c.key} on={!!c.spoiler}><Players v={c.v} /></Spoiler>)}</>);
    case "fields": return wrap(x.title, <dl>{x.cells.map((c: Row, i: number) => <div key={i}><dt>{c.label}</dt><dd><Cell c={c} /></dd></div>)}</dl>, "facts");
    case "map": return <div className="block">{x.cells.map((c: Row) => <Spoiler key={c.key} on={!!c.spoiler}><MapView v={c.v} label={c.label} /></Spoiler>)}</div>;
    case "neighbors": return <nav className="block around" aria-label="前後">{x.rows.map((n: Row) => <div key={n.label}><small>{n.label}　{n.no} / {n.total}</small><p>{n.prev ? <A href={href(db.base, n.prev)}>← {n.prev.title}</A> : <span />}{n.next && <A href={href(db.base, n.next)}>{n.next.title} →</A>}</p></div>)}</nav>;
    case "links": {
      if (x.as === "inline" && !x.fold) return <section className="block facts"><dl><div><dt>{x.title}</dt><dd>{x.groups.map((g: Row, i: number) => <div key={i}>{g.label && <small>{g.label}：</small>}<More items={g.items as Row[]} limit={x.limit}>{(xs) => <>{xs.map((y, j) => <span key={j}>{j > 0 && "、"}{y.id ? <A href={href(db.base, y)}>{y.title}</A> : <Spoiler on={!!y.spoiler}>{y.title}</Spoiler>}{(y.cells ?? []).filter(Boolean).map((c: Row, k: number) => <span key={k} className="lv"><Cell c={c} label={!c.items} /></span>)}</span>)}</>}</More></div>)}</dd></div></dl></section>;
      return wrap(<>{x.title}<small>{x.total}</small></>, <Links x={x.as === "inline" ? { ...x, as: "tiles" } : x} />, side ? "tight" : "");
    }
    case "backlinks": return <section className="block back"><h2>このページに触れているページ</h2>
      {(["manual", "auto"] as const).map((k) => { const xs = r.backlinks.filter((b: Row) => b.kind === k); return xs.length > 0 && <div key={k}><h3>{k === "manual" ? "リンクしているページ" : "本文に名前が出てくるページ"}</h3><More items={xs as Row[]} limit={20}>{(ys) => <ul className="links cols">{ys.map((b) => <li key={b.id}><A href={`${db.base}/r/${b.id}`}>{b.title}</A> <small>{tableOf(db.schema, b.table)?.name}</small></li>)}</ul>}</More></div>; })}</section>;
    case "note": return <NoteBlock recordId={r.id} />;
    case "sources": return <Sources r={r} />;
    default: return null;
  }
}

/** 選んだタブはURLに残し、そのまま人に渡せるようにする。プレビューでは画面の中だけで切り替える */
function Tabs({ tabs, preview, area }: { tabs: Row[]; preview?: boolean; area: (xs: Row[]) => ReactNode }) {
  const url = usePath();
  const [local, setLocal] = useState<string | null>(null);
  const want = preview ? local : url.searchParams.get("tab");
  const now = tabs.find((x) => x.title === want) ?? tabs[0];
  const to = (x: Row) => { const q = new URLSearchParams(url.search); if (x === tabs[0]) q.delete("tab"); else q.set("tab", x.title); return `${url.pathname}${q.size ? `?${q}` : ""}`; };
  return <section className="pagetabs">
    <Slide as="nav" className="tabs" aria-label="このページの内容">{tabs.map((x) => <a key={x.title} href={to(x)} aria-current={x === now ? "page" : undefined} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); if (preview) setLocal(x.title); else navigate(to(x), true); }}>{x.title}</a>)}</Slide>
    <div key={now.title}>{area(now.blocks)}</div></section>;
}

export function RecordPage({ m, reload, preview }: { m: Row; reload: () => void; preview?: boolean }) {
  const db = useDb();
  const r = m.record;
  const area = (xs: Row[], side = false) => xs.map((x, i) => <Block key={i} x={x} m={m} side={side} reload={reload} />);
  return (
    <main className="read article wide">
      <p className="crumb"><A href={`${db.base}`}>{db.schema.database.name}</A> › <A href={`${db.base}/t/${encodeURIComponent(m.table.key)}`}>{m.table.name}</A></p>
      <header className={m.color ? "band painted" : ""} style={paint(m.color)}><h1>{r.title}</h1>
        {(r.reading || r.aliases.length > 0) && <p className="alias">{[r.reading, ...r.aliases.map((a: Row) => a.name)].filter(Boolean).join(" ／ ")}</p>}
        {m.lead && r.summary && <p className="lead">{r.summary}</p>}
        {m.header.length > 0 && <p className="heads">{m.header.map((c: Row) => <span key={c.key} title={c.label}><Cell c={{ ...c, colors: undefined }} /></span>)}</p>}</header>
      <div className={m.side.length ? "cols2" : ""}><div className="maincol">{area(m.main)}{m.tabs?.length > 0 && <Tabs tabs={m.tabs} preview={preview} area={(xs) => area(xs)} />}</div>{m.side.length > 0 && <aside className="sidecol">{area(m.side, true)}</aside>}</div>
      <div className="below">{area(m.bottom)}</div>
      <footer><small>更新：{when(r.updated_at)}</small>{db.schema.role !== "viewer" && <> <A className="btn" href={`${db.base}/edit/r/${r.id}`}>編集</A></>}</footer>
    </main>
  );
}

// ---------------------------------------------------------------- 一覧

const groupsOf = (items: Row[]) => {
  const out: { label: string; items: Row[] }[] = [];
  for (const x of items) { const g = out.find((y) => y.label === (x.group ?? "")); if (g) g.items.push(x); else out.push({ label: x.group ?? "", items: [x] }); }
  return out;
};
export const KIND_NAMES: Record<string, string> = { table: "表", card: "カード", list: "画像つきの行", shelf: "背表紙の棚", rows: "行ごとの札", tiles: "札", timeline: "年表" };
function ThumbRow({ x, images }: { x: Row; images: boolean }) {
  const db = useDb();
  // 左に出す画像は、項目に選ばれていても繰り返さない
  const cells = (x.cells ?? []).filter((c: Row | null) => c && c.field?.type !== "image");
  return <li className={x.color ? "has" : undefined} style={paint(x.color)}>{images && <A href={href(db.base, x)} tabIndex={-1} aria-hidden><Cover x={x} /></A>}
    <div><A href={href(db.base, x)}>{x.title}</A>{cells.length ? <p>{cells.map((c: Row, i: number) => <span key={i}><Cell c={c.field?.type === "markdown" ? { ...c, v: String(c.v).slice(0, 80) } : c} /></span>)}</p> : x.summary && <p>{x.summary}</p>}</div></li>;
}
/** 記事向きの行。選択肢、題名、短い説明、残りの項目の順 */
function ArticleRow({ x, images }: { x: Row; images: boolean }) {
  const db = useDb();
  const icon = db.schema.database.theme.icon;
  const cells = shownCells(x).filter((c) => c.field?.type !== "image");
  const kick = (c: Row) => c.field?.type === "select";
  const blank = <span className="noimg" aria-hidden>{icon || [...x.title][0]}</span>;
  return <li style={paint(x.color)}>{images && <A className="shot" href={href(db.base, x)} tabIndex={-1} aria-hidden>{x.image ? <Img of={x.image} lazy instead={blank} /> : blank}</A>}
    <div>{cells.some(kick) && <p className="kicks">{cells.filter(kick).map((c, i) => <Cell key={i} c={c} />)}</p>}<A className="name" href={href(db.base, x)}>{x.title}</A>{x.summary && <p className="sum">{x.summary}</p>}
      <p className="meta">{cells.filter((c) => !kick(c)).map((c, i) => <span key={i}><Cell c={c.field?.type === "markdown" ? { ...c, v: String(c.v).slice(0, 80) } : c} /></span>)}</p></div></li>;
}
/** 一覧の中身。m.view.kind の形で描く */
export function ViewBody({ m, items, sort, onSort }: { m: Row; items: Row[]; sort?: Row | null; onSort?: (k: string) => void }) {
  const db = useDb();
  const kind = m.view.kind;
  const max = (i: number) => Math.max(1, ...items.map((x) => x.counts?.[i] ?? 0));
  const grouped = (render: (xs: Row[]) => ReactNode) => m.grouped ? groupsOf(items).map((g) => <section key={g.label} className="grp"><h2>{g.label}<small>{g.items.length}</small></h2>{render(g.items)}</section>) : render(items);
  switch (kind) {
    case "list": return m.view.article ? <>{grouped((xs) => <ul className="articles">{xs.map((x) => <ArticleRow key={x.id} x={x} images={!!m.view.images} />)}</ul>)}</> : <>{grouped((xs) => <ul className="thumbs">{xs.map((x) => <ThumbRow key={x.id} x={x} images={!!m.view.images} />)}</ul>)}</>;
    case "card": return <>{grouped((xs) => <div className="cards" data-ratio={m.view.images ? m.view.ratio : undefined}>{xs.map((x) => <ItemCard key={x.id} x={x} />)}</div>)}</>;
    case "tiles": return <>{grouped((xs) => <div className="tiles">{xs.map((x) => <Tile key={x.id} x={x} />)}</div>)}</>;
    case "shelf": {
      const top = Math.max(1, ...items.map((x) => x.size ?? 0));
      return <>{grouped((xs) => <div className="spines">{xs.map((x) => <A key={x.id} href={href(db.base, x)} title={`${x.title}${x.mark ? `（${x.mark}）` : ""}`} className="spine" style={{ ...paint(x.color ?? "#7a8088"), height: `${11 + (x.size === undefined ? 4 : 7 * (x.size / top))}rem` }}><span>{x.title}</span></A>)}</div>)}</>;
    }
    case "rows": return <div className="lanes">{m.grouped ? groupsOf(items).map((g) => <div key={g.label}><h3>{g.label}</h3><div className="tiles">{g.items.map((x) => <Tile key={x.id} x={x} />)}</div></div>)
      : items.map((x) => <div key={x.id}><h3><A href={href(db.base, x)}>{x.title}</A></h3><div className="tiles">{(x.children ?? []).map((y: Row) => <Tile key={y.id} x={y} />)}</div></div>)}</div>;
    case "timeline": return <>{m.grouped && groupsOf(items).length > 1 && <nav className="jump" aria-label="目次">{groupsOf(items).map((g, i) => <a key={g.label} href={`#g${i}`}>{g.label}</a>)}</nav>}{groupsOf(items).map((g, i) => <section key={g.label} id={`g${i}`} className="grp">{g.label && <h2>{g.label}<small>{g.items.length}</small></h2>}
      <ol className="time">{g.items.map((x) => <li key={x.id} style={paint(x.color)}><span className="t">{x.time && <Cell c={x.time} />}</span><div><A href={href(db.base, x)}>{x.title}</A>{x.summary && <p>{x.summary}</p>}{x.cells.filter(Boolean).map((c: Row, j: number) => <span key={j} className="lv"><Cell c={c} label={!c.items} /></span>)}</div></li>)}</ol></section>)}</>;
    default: {
      const head = (c: Row) => !c.sortable || !onSort ? c.label : <button className="sort" onClick={() => onSort(c.key)}>{c.label}{sort?.field === c.key ? (sort!.dir === "asc" ? " ▲" : " ▼") : ""}</button>;
      return <div className="scroll"><table className={m.controls?.sorts?.length ? "fold sorts" : "fold"} data-density={m.view.density}><thead><tr><th>{head({ key: "title", label: "名前", sortable: true })}</th>{m.counts.map((c: string) => <th key={c}>{c}</th>)}{m.columns.map((c: Row) => <th key={c.key}>{head(c)}</th>)}</tr></thead>
        <tbody>{groupsOf(items).flatMap((g) => [m.grouped && <tr key={`g${g.label}`} className="gr"><th colSpan={1 + m.counts.length + m.columns.length}>{g.label}</th></tr>, ...g.items.map((x) => <tr key={x.id}><th scope="row" className={x.color ? "has" : undefined} style={paint(x.color)}><A href={href(db.base, x)}>{x.title}</A></th>{(x.counts ?? []).map((n: number, i: number) => <td key={`n${i}`} className="bar-cell" data-label={m.counts[i]}><span style={{ width: `${(n / max(i)) * 6}rem` }} />{n}</td>)}{x.cells.map((c: Row | null, i: number) => <td key={i} data-type={c?.field?.type} data-label={m.columns[i].label}>{c && <Cell c={c.field?.type === "markdown" ? { ...c, v: String(c.v).slice(0, 80) } : c} />}</td>)}</tr>)])}</tbody></table></div>;
    }
  }
}

export function TableView({ tableKey, url }: { tableKey: string; url: URL }) {
  const db = useDb();
  const t = tableOf(db.schema, tableKey);
  const p = url.searchParams;
  const order = p.get("o");
  const query = t ? pageInput(db.id, ["t", tableKey], p) : null;
  const sort = (query?.sort as Row[] | undefined)?.[0] ?? null;
  const s = useOp("load_page", query, { dep: db.schema, hold: tableKey });
  const typed = useTyped(p.get("q") ?? "", (v) => go((n) => (v ? n.set("q", v) : n.delete("q"))));
  if (!t) return <p className="empty">テーブルが見つかりません。</p>;
  const m = s.data;
  const base = `${db.base}/t/${encodeURIComponent(t.key)}`;
  const go = (fn: (n: URLSearchParams) => void) => { const n = new URLSearchParams(p); fn(n); navigate(`${base}?${n}`, true); };
  const set = (k: string, v: string | null) => go((n) => { const keep = n.getAll("f").filter((x) => !x.startsWith(`${k}:`)); n.delete("f"); for (const x of [...keep, ...(v ? [`${k}:${v}`] : [])]) n.append("f", x); });
  const items = m?.items ? [...m.items, ...s.more.flatMap((x) => x.items)] : [];
  const next = s.waiting ? undefined : (s.more.at(-1) ?? m)?.next_cursor;
  return (
    <main className="read wide">
      <h1>{t.name}</h1>
      {t.description && <p className="lead">{t.description}</p>}
      <div className="bar">
        <Slide className="tabs">
          {m?.views?.map((x: Row) => <A key={x.id} href={`${base}?v=${x.id}`} aria-current={x.id === m.view.id ? "page" : undefined}>{x.name}</A>)}
          {!m?.controls?.kinds?.length && <><A href={`${base}?v=table`} aria-current={m?.view?.id === "table" ? "page" : undefined}>表</A>
          <A href={`${base}?v=card`} aria-current={m?.view?.id === "card" ? "page" : undefined}>カード</A></>}
        </Slide>
        <input {...typed.input} placeholder={`${t.name}から探す`} aria-label={`${t.name}から探す`} />
      </div>
      <State s={s}>{m?.view && <>
        <Controls m={m} set={set} order={order} setKind={(k) => go((n) => (k ? n.set("k", k) : n.delete("k")))} setOrder={(i) => go((n) => { n.delete("s"); if (i === null) n.delete("o"); else n.set("o", i); })} />
        <p className="count">{m.total}件</p>
        {!m.total ? <p className="empty">該当するものがありません。</p> : <ViewBody m={m} items={items} sort={sort} onSort={(k) => go((n) => (sort?.field !== k ? n.set("s", `${k}:asc`) : sort.dir === "asc" ? n.set("s", `${k}:desc`) : n.delete("s")))} />}
        {next && <LoadMore next={next} load={async (cursor) => s.addMore(await op("load_page", { ...query, cursor }))} />}</>}</State>
    </main>
  );
}
function Controls({ m, set, order, setOrder, setKind }: { setKind: (k: string | null) => void; m: Row; set: (k: string, v: string | null) => void; order: string | null; setOrder: (i: string | null) => void }) {
  const on = (k: string) => m.controls.active.find((a: Row) => a.key === k)?.value;
  const extra = m.controls.active.filter((a: Row) => !m.controls.filters.some((f: Row) => f.key === a.key));
  if (!m.controls.filters.length && !m.controls.sorts.length && !m.controls.kinds.length && !extra.length) return null;
  const num = (o: Row) => o.n !== undefined && <em>{o.n}</em>;
  if (m.controls.compact) {
    const pick = (label: string, v: string, opts: [string, string, boolean?][], go: (v: string) => void, on: boolean) => <label key={label} className={on ? "on" : undefined}><small>{label}</small><select value={v} onChange={(e) => go(e.target.value)}>{opts.map(([k, n, off]) => <option key={k} value={k} disabled={off}>{n}</option>)}</select></label>;
    return <div className="controls one">
      {m.controls.filters.map((f: Row) => pick(f.label, on(f.key) ?? "", [["", "すべて"], ...f.options.map((o: Row) => [o.value, `${o.name}${o.n !== undefined ? `（${o.n}）` : ""}`, o.n === 0 && on(f.key) !== o.value] as [string, string, boolean])], (v) => set(f.key, v || null), !!on(f.key)))}
      {m.controls.sorts.length > 0 && pick("並び順", order ?? "0", m.controls.sorts.map((l: string, i: number) => [String(i), l]), (v) => setOrder(v === "0" ? null : v), false)}
      {m.controls.kinds.length > 1 && pick("表示", m.view.kind, m.controls.kinds.map((k: string) => [k, k === "list" && !m.view.images ? "行" : KIND_NAMES[k]]), (k) => setKind(k === m.controls.kind ? null : k), false)}
      {extra.map((a: Row) => <button key={a.key} aria-pressed onClick={() => set(a.key, null)}>{a.label}：{a.name}　×</button>)}
    </div>;
  }
  return (
    <div className="controls">
      {m.controls.filters.map((f: Row) => f.options.length > 12 ? <div key={f.key}><small>{f.label}</small><select aria-label={f.label} value={on(f.key) ?? ""} onChange={(e) => set(f.key, e.target.value || null)}><option value="">すべて</option>{f.options.map((o: Row) => <option key={o.value} value={o.value} disabled={o.n === 0 && on(f.key) !== o.value}>{o.name}{o.n !== undefined && `（${o.n}）`}</option>)}</select></div> : <Slide key={f.key} role="group" aria-label={f.label}><small>{f.label}</small><button aria-pressed={!on(f.key)} onClick={() => set(f.key, null)}>すべて</button>{f.options.map((o: Row) => <button key={o.value} aria-pressed={on(f.key) === o.value} disabled={o.n === 0 && on(f.key) !== o.value} onClick={() => set(f.key, on(f.key) === o.value ? null : o.value)}>{o.color && <i className="dot" style={paint(o.color)} />}{o.name}{num(o)}</button>)}</Slide>)}
      {extra.map((a: Row) => <div key={a.key}><small>{a.label}</small><button aria-pressed onClick={() => set(a.key, null)}>{a.name}　×</button></div>)}
      {m.controls.sorts.length > 0 && <Slide role="group" aria-label="並び順"><small>並び順</small>{m.controls.sorts.map((l: string, i: number) => <button key={l} aria-pressed={order === String(i) || (order === null && i === 0)} onClick={() => setOrder(i ? String(i) : null)}>{l}</button>)}</Slide>}
      {m.controls.kinds.length > 1 && <Slide role="group" aria-label="表示の形"><small>表示</small>{m.controls.kinds.map((k: string) => <button key={k} aria-pressed={m.view.kind === k} onClick={() => setKind(k === m.controls.kind ? null : k)}>{k === "list" && !m.view.images ? "行" : KIND_NAMES[k]}</button>)}</Slide>}
    </div>
  );
}

// ---------------------------------------------------------------- トップ

export function TopPage({ m }: { m: Row }) {
  const db = useDb();
  const { database } = db.schema;
  // 先頭に検索の入口を置いたら、いつもの検索と1つにまとめる
  const find = m.blocks[0]?.type === "search" ? m.blocks[0] : undefined;
  return (
    <main className="read wide">
      <header className="hero">
        <h1>{database.theme.icon && <span>{database.theme.icon} </span>}{database.name}</h1>
        {database.description && <p>{database.description}</p>}
        <Finder targets={[{ kind: "all", label: "すべて" }, ...(find?.targets ?? [])]} />
      </header>
      {db.schema.tables.length === 0 && <p className="empty">まだテーブルがありません。{db.schema.role === "owner" && <A href={`${db.base}/edit/schema`}>最初のテーブルを作る</A>}</p>}
      {besides(find ? m.blocks.slice(1) : m.blocks).map((xs, i) => xs.length > 1 ? <div key={i} className="abreast">{xs.map((x, j) => <TopBlock key={j} x={x} />)}</div> : <TopBlock key={i} x={xs[0]} />)}
    </main>
  );
}
/** 続けて置いた小さな順位表を、横に並べる1組にまとめる */
function besides(xs: Row[]): Row[][] {
  const out: Row[][] = [];
  for (const x of xs.filter((y) => !y.items || y.items.length)) {
    if (x.compact && out.at(-1)?.[0].compact) out.at(-1)!.push(x);
    else out.push([x]);
  }
  return out;
}
/** 先頭の1件を大きく、残りを横長の画像で見せる */
function Magazine({ items }: { items: Row[] }) {
  const db = useDb();
  const icon = db.schema.database.theme.icon;
  return <div className="mag">{items.map((x, i) => {
    const blank = <span className="noimg" aria-hidden>{icon || [...x.title][0]}</span>;
    return <A key={x.id} className={i ? "piece" : "piece first"} style={paint(x.color)} href={href(db.base, x)}>
      <div className="shot">{x.image ? <Img of={x.image} lazy={i > 0} first={!i} instead={blank} /> : blank}</div>
      <div>{x.mark && <span className="kick">{x.mark}</span>}<strong title={x.title}>{x.title}</strong>{i === 0 && x.summary && <p>{x.summary}</p>}
        <small>{(x.cells ?? []).map((c: Row, k: number) => <span key={k}>{c.items ? `${c.items.map((y: Row) => y.title).join("、")}${c.total > c.items.length ? ` ほか${c.total - c.items.length}件` : ""}` : <Cell c={c} />}</span>)}</small></div></A>;
  })}</div>;
}
/** 探す対象を選んでから探す。結果は一覧で開き、条件はURLに残る */
function Finder({ targets }: { targets: Row[] }) {
  const db = useDb();
  const [i, setI] = useState(0);
  const [v, setV] = useState("");
  const t = targets[i] ?? targets[0];
  const go = (value: string) => {
    if (t.kind === "all") return navigate(`${db.base}/search?q=${encodeURIComponent(value)}`);
    const q = new URLSearchParams(t.view ? { v: t.view } : {});
    if (value.trim()) q.set(t.kind === "text" ? "q" : "f", t.kind === "text" ? value.trim() : `${t.field}:${value.trim()}`);
    navigate(`${db.base}/t/${encodeURIComponent(t.table)}${q.size ? `?${q}` : ""}`);
  };
  return <form className="finder" onSubmit={(e) => (e.preventDefault(), go(v))}>
    {targets.length > 1 && <select className="what" aria-label="探す対象" value={i} onChange={(e) => (setI(Number(e.target.value)), setV(""))}>{targets.map((y, j) => <option key={j} value={j}>{y.label}</option>)}</select>}
    {t.kind === "choice" ? <select aria-label={t.label} value={v} onChange={(e) => setV(e.target.value)}><option value="">すべて</option>{t.options.map((o: Row) => <option key={o.value} value={o.value}>{o.name}</option>)}</select>
      : t.kind === "year" ? <input key={i} aria-label={t.label} inputMode="numeric" pattern="[0-9]{4}" title="4けたの西暦" value={v} onChange={(e) => setV(e.target.value)} placeholder="西暦（例：2019）" />
      : <input key={i} type="search" aria-label={t.label} maxLength={200} value={v} onChange={(e) => setV(e.target.value)} placeholder={t.kind === "all" ? "名前や本文から探す" : `${t.label}から探す`} />}<button className="primary">探す</button></form>;
}
function TopBlock({ x }: { x: Row }) {
  const db = useDb();
  const base = `${db.base}`;
  if (x.items && !x.items.length) return null;
  const max = Math.max(1, ...(x.items ?? []).map((y: Row) => y.count ?? 0));
  const body = () => {
    switch (x.type) {
      case "text": return <Prose html={x.html} />;
      case "tables": return <nav className="shelf">{x.items.map((y: Row, i: number) => <A key={i} href={menuHref(base, y)}><strong>{y.label}</strong>{y.count !== undefined && <span>{y.count}件</span>}</A>)}</nav>;
      case "view": return <ViewBody m={x} items={x.items} />;
      case "search": return <Finder targets={x.targets} />;
      case "feature": return <>{x.text && <p>{x.text}</p>}<div className="cards">{x.items.map((y: Row) => <ItemCard key={y.id} x={y} sub={y.sub} />)}</div></>;
      case "recent": return x.as === "magazine" ? <Magazine items={x.items} /> : <div className="cards">{x.items.map((y: Row) => <ItemCard key={y.id} x={y} />)}</div>;
      case "ranking": return <ol className={x.compact ? "rank small" : "rank"}>{x.items.map((y: Row) => <li key={y.id}><A href={`${base}/r/${y.id}`}>{y.title}</A><em>{y.count}</em>{x.universe.length ? <Strip all={x.universe} on={(i) => y.on.includes(i)} label={y.title} /> : <span className="meter"><span style={{ width: `${(y.count / max) * 100}%` }} /></span>}</li>)}</ol>;
      case "choices": return <nav className="tiles">{x.items.map((y: Row) => <A key={y.value} className={`tile${y.color ? " has" : ""}`} style={paint(y.color)} href={`${base}/t/${encodeURIComponent(x.table)}?${x.view ? `v=${x.view}&` : ""}f=${x.field}:${y.value}`}><span>{y.name}</span><em>{y.count}</em></A>)}</nav>;
      default: return <div className="cards">{x.items.map((y: Row) => <ItemCard key={y.id} x={y} sub={y.sub} />)}</div>;
    }
  };
  return <section className="block">{x.title && <h2>{x.more ? <A href={`${base}/t/${encodeURIComponent(x.more.table)}?v=${x.more.view}`}>{x.title}</A> : x.title}{x.more && <small>{x.total}</small>}{x.all && <A className="all" href={`${base}/t/${encodeURIComponent(x.all.table)}?v=${x.all.view}`}>{x.all.total !== undefined && `${x.all.total.toLocaleString("ja-JP")}件を`}すべて見る</A>}</h2>}{body()}</section>;
}
export const menuHref = (base: string, m: Row) => (m.record ? `${base}/r/${m.record}` : `${base}/t/${encodeURIComponent(m.table)}${m.view ? `?v=${m.view}` : ""}`);
