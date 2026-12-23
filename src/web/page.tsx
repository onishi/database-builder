/** サーバーが組み立てたページ（src/core/page.ts）を描く */
import { useState, type CSSProperties, type ReactNode } from "react";
import { A, fileUrl, imageRef, Img, LoadMore, navigate, op, Slide, Spoiler, State, tableOf, useDb, useOp, useTyped, Value, when, type Row } from "./lib";
import { pageInput } from "../shared/route";
import { MapView } from "./map";
import { NoteBlock } from "./note";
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
  const inner = <>{x.no && <b>{x.no}</b>}<span>{x.title}</span>{x.count !== undefined && <em>{x.count}</em>}</>;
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
      {x.image ? <Img of={x.image} lazy /> : <span className={x.color ? "noimg painted" : "noimg"} aria-hidden>{[...x.title][0]}</span>}
      <strong>{x.title}</strong>
      <small>{sub ?? (cells.length ? cells.map((c: Row, i: number) => <span key={i} className="line">{c.items ? c.items.map((y: Row) => y.title).join("、") : <Cell c={c} />}</span>) : x.summary)}</small>
    </A>
  );
}
function ListItem({ x }: { x: Row }) {
  const db = useDb();
  const cells = (x.cells ?? []).filter(Boolean);
  return <li style={paint(x.color)} className={x.color ? "has" : undefined}>{x.spoiler ? <Spoiler on><span>{x.title}</span></Spoiler> : x.id ? <A href={href(db.base, x)}>{x.title}</A> : <span>{x.title}</span>}{x.count !== undefined && <em className="n">{x.count}</em>}{cells.map((c: Row, i: number) => <span key={i} className="lv">{c.field?.type === "boolean" ? c.label : <Cell c={c} label={!c.items} />}</span>)}</li>;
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
  const name = new Map(rows.map((r) => [r.id, r.title]));
  const sets = cols.map((c) => ({ in: new Set(c.diff?.in), out: new Set(c.diff?.out), moved: new Set(c.diff?.moved) }));
  const changed = rows.filter((r) => r.at.some((a: number[]) => !a.length));
  const years = new Set(cols.map((c) => String(c.by?.v ?? "").slice(0, 4)));
  const short = (c: Row) => { const d = c.by?.field.type === "date" && /^(\d+)-(\d+)-(\d+)$/.exec(c.by.v); return d ? <>{years.size > 1 && <small>{d[1]}</small>}{Number(d[2])}/{Number(d[3])}</> : c.by ? <Value f={c.by.field} v={c.by.v} /> : c.title; };
  const list = (ids: string[], cls: string, sign: string) => ids.map((id) => <A key={id} className={`dif ${cls}`} href={`${db.base}/r/${id}`}>{sign} {name.get(id)}</A>);
  return <div className="compare">
    <div className="acts"><span className="key"><b className="in">4</b>前になかった</span><span className="key"><b className="mv">7</b>順番が変わった</span><span className="key"><b className="out">−</b>なくなった</span>{changed.length > 0 && <label className="check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />毎回あるものを隠す</label>}</div>
    <div className="scroll"><table><thead><tr><th scope="col"><small>数字は順番</small></th>{cols.map((c) => <th key={c.id} scope="col"><A href={`${db.base}/r/${c.id}`} title={c.title}>{short(c)}</A></th>)}</tr></thead>
      <tbody>{(only ? changed : rows).map((r) => <tr key={r.id}><th scope="row"><A href={`${db.base}/r/${r.id}`}>{r.title}</A></th>{r.at.map((a: number[], i: number) => { const s = sets[i]; const k = s.in.has(r.id) ? "in" : s.out.has(r.id) ? "out" : s.moved.has(r.id) ? "mv" : ""; return <td key={i} className={k} title={({ in: "前になかった", out: "なくなった", mv: "順番が変わった" } as Row)[k]}>{a.length ? a.join("・") : k ? "−" : ""}</td>; })}</tr>)}</tbody></table></div>
    <ol className="difs">{cols.map((c) => <li key={c.id}><strong><A href={`${db.base}/r/${c.id}`}>{c.title}</A></strong><small>{c.size}件</small>
      {c.diff && <div>{list(c.diff.in, "in", "＋")}{list(c.diff.out, "out", "−")}{!c.diff.in.length && !c.diff.out.length && <span>{c.diff.moved.length ? "中身は前と同じ" : "前とまったく同じ"}</span>}{c.diff.moved.length > 0 && <span>順番の変化 {c.diff.moved.length}件</span>}</div>}</li>)}</ol>
    {x.missing > 0 && <p className="hint">中身が登録されていない{x.missing}件は、比べていません。</p>}
  </div>;
}

function Links({ x }: { x: Row }) {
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
    case "text": return wrap(x.title, <Spoiler on={x.spoiler}>{x.plain !== undefined ? <p>{x.plain}</p> : <Prose html={r.html[x.key]} record={r} onPinned={reload} />}</Spoiler>);
    case "images": return <div className="block pics">{x.cells.map((c: Row) => <Spoiler key={c.key} on={!!c.spoiler}>{c.v.map((i: Row) => <a key={imageRef(i)} href={fileUrl(db.id, imageRef(i))} target="_blank" rel="noreferrer"><Img of={imageRef(i)} alt={i.alt || r.title} /></a>)}</Spoiler>)}</div>;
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

export function RecordPage({ m, reload }: { m: Row; reload: () => void }) {
  const db = useDb();
  const r = m.record;
  const area = (xs: Row[], side = false) => xs.map((x, i) => <Block key={i} x={x} m={m} side={side} reload={reload} />);
  return (
    <main className="read article wide">
      <p className="crumb"><A href={`${db.base}`}>{db.schema.database.name}</A> › <A href={`${db.base}/t/${encodeURIComponent(m.table.key)}`}>{m.table.name}</A></p>
      <header className={m.color ? "band painted" : ""} style={paint(m.color)}><h1>{r.title}</h1>
        {(r.reading || r.aliases.length > 0) && <p className="alias">{[r.reading, ...r.aliases.map((a: Row) => a.name)].filter(Boolean).join(" ／ ")}</p>}
        {r.summary && <p className="lead">{r.summary}</p>}
        {m.header.length > 0 && <p className="heads">{m.header.map((c: Row) => <span key={c.key} title={c.label}><Cell c={{ ...c, colors: undefined }} /></span>)}</p>}</header>
      <div className={m.side.length ? "cols2" : ""}><div className="maincol">{area(m.main)}</div>{m.side.length > 0 && <aside className="sidecol">{area(m.side, true)}</aside>}</div>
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
/** 一覧の中身。m.view.kind の形で描く */
export function ViewBody({ m, items, sort, onSort }: { m: Row; items: Row[]; sort?: Row | null; onSort?: (k: string) => void }) {
  const db = useDb();
  const kind = m.view.kind;
  const max = (i: number) => Math.max(1, ...items.map((x) => x.counts?.[i] ?? 0));
  const grouped = (render: (xs: Row[]) => ReactNode) => m.grouped ? groupsOf(items).map((g) => <section key={g.label} className="grp"><h2>{g.label}<small>{g.items.length}</small></h2>{render(g.items)}</section>) : render(items);
  switch (kind) {
    case "card": return <>{grouped((xs) => <div className="cards">{xs.map((x) => <ItemCard key={x.id} x={x} />)}</div>)}</>;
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
      return <div className="scroll"><table className={m.controls?.sorts?.length ? "fold sorts" : "fold"}><thead><tr><th>{head({ key: "title", label: "名前", sortable: true })}</th>{m.counts.map((c: string) => <th key={c}>{c}</th>)}{m.columns.map((c: Row) => <th key={c.key}>{head(c)}</th>)}</tr></thead>
        <tbody>{groupsOf(items).flatMap((g) => [m.grouped && <tr key={`g${g.label}`} className="gr"><th colSpan={1 + m.counts.length + m.columns.length}>{g.label}</th></tr>, ...g.items.map((x) => <tr key={x.id}><th scope="row" className={x.color ? "has" : undefined} style={paint(x.color)}><A href={href(db.base, x)}>{x.title}</A></th>{(x.counts ?? []).map((n: number, i: number) => <td key={`n${i}`} className="bar-cell" data-label={m.counts[i]}><span style={{ width: `${(n / max(i)) * 6}rem` }} />{n}</td>)}{x.cells.map((c: Row | null, i: number) => <td key={i} data-label={m.columns[i].label}>{c && <Cell c={c.field?.type === "markdown" ? { ...c, v: String(c.v).slice(0, 80) } : c} />}</td>)}</tr>)])}</tbody></table></div>;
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
          <A href={`${base}?v=table`} aria-current={m?.view?.id === "table" ? "page" : undefined}>表</A>
          <A href={`${base}?v=card`} aria-current={m?.view?.id === "card" ? "page" : undefined}>カード</A>
        </Slide>
        <input {...typed.input} placeholder={`${t.name}から探す`} aria-label={`${t.name}から探す`} />
      </div>
      <State s={s}>{m?.view && <>
        <Controls m={m} set={set} order={order} setOrder={(i) => go((n) => { n.delete("s"); if (i === null) n.delete("o"); else n.set("o", i); })} />
        <p className="count">{m.total}件</p>
        {!m.total ? <p className="empty">該当するものがありません。</p> : <ViewBody m={m} items={items} sort={sort} onSort={(k) => go((n) => (sort?.field !== k ? n.set("s", `${k}:asc`) : sort.dir === "asc" ? n.set("s", `${k}:desc`) : n.delete("s")))} />}
        {next && <LoadMore next={next} load={async (cursor) => s.addMore(await op("load_page", { ...query, cursor }))} />}</>}</State>
    </main>
  );
}
function Controls({ m, set, order, setOrder }: { m: Row; set: (k: string, v: string | null) => void; order: string | null; setOrder: (i: string | null) => void }) {
  const on = (k: string) => m.controls.active.find((a: Row) => a.key === k)?.value;
  const extra = m.controls.active.filter((a: Row) => !m.controls.filters.some((f: Row) => f.key === a.key));
  if (!m.controls.filters.length && !m.controls.sorts.length && !extra.length) return null;
  return (
    <div className="controls">
      {m.controls.filters.map((f: Row) => <Slide key={f.key} role="group" aria-label={f.label}><small>{f.label}</small><button aria-pressed={!on(f.key)} onClick={() => set(f.key, null)}>すべて</button>{f.options.map((o: Row) => <button key={o.value} aria-pressed={on(f.key) === o.value} onClick={() => set(f.key, on(f.key) === o.value ? null : o.value)}>{o.color && <i className="dot" style={paint(o.color)} />}{o.name}</button>)}</Slide>)}
      {extra.map((a: Row) => <div key={a.key}><small>{a.label}</small><button aria-pressed onClick={() => set(a.key, null)}>{a.name}　×</button></div>)}
      {m.controls.sorts.length > 0 && <Slide role="group" aria-label="並び順"><small>並び順</small>{m.controls.sorts.map((l: string, i: number) => <button key={l} aria-pressed={order === String(i) || (order === null && i === 0)} onClick={() => setOrder(i ? String(i) : null)}>{l}</button>)}</Slide>}
    </div>
  );
}

// ---------------------------------------------------------------- トップ

export function TopPage({ m }: { m: Row }) {
  const db = useDb();
  const [q, setQ] = useState("");
  const { database } = db.schema;
  return (
    <main className="read wide">
      <header className="hero">
        <h1>{database.theme.icon && <span>{database.theme.icon} </span>}{database.name}</h1>
        {database.description && <p>{database.description}</p>}
        <form onSubmit={(e) => (e.preventDefault(), navigate(`${db.base}/search?q=${encodeURIComponent(q)}`))}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="名前や本文から探す" aria-label="検索" /></form>
      </header>
      {db.schema.tables.length === 0 && <p className="empty">まだテーブルがありません。<A href={`${db.base}/edit/schema`}>最初のテーブルを作る</A></p>}
      {m.blocks.map((x: Row, i: number) => <TopBlock key={i} x={x} />)}
    </main>
  );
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
      case "recent": return <div className="cards">{x.items.map((y: Row) => <ItemCard key={y.id} x={y} />)}</div>;
      case "ranking": return <ol className="rank">{x.items.map((y: Row) => <li key={y.id}><A href={`${base}/r/${y.id}`}>{y.title}</A><em>{y.count}</em>{x.universe.length ? <Strip all={x.universe} on={(i) => y.on.includes(i)} label={y.title} /> : <span className="meter"><span style={{ width: `${(y.count / max) * 100}%` }} /></span>}</li>)}</ol>;
      case "choices": return <nav className="tiles">{x.items.map((y: Row) => <A key={y.value} className={`tile${y.color ? " has" : ""}`} style={paint(y.color)} href={`${base}/t/${encodeURIComponent(x.table)}?${x.view ? `v=${x.view}&` : ""}f=${x.field}:${y.value}`}><span>{y.name}</span><em>{y.count}</em></A>)}</nav>;
      default: return <div className="cards">{x.items.map((y: Row) => <ItemCard key={y.id} x={y} sub={y.sub} />)}</div>;
    }
  };
  return <section className="block">{x.title && <h2>{x.more ? <A href={`${base}/t/${encodeURIComponent(x.more.table)}?v=${x.more.view}`}>{x.title}</A> : x.title}{x.more && <small>{x.total}</small>}</h2>}{body()}</section>;
}
export const menuHref = (base: string, m: Row) => (m.record ? `${base}/r/${m.record}` : `${base}/t/${encodeURIComponent(m.table)}${m.view ? `?v=${m.view}` : ""}`);
