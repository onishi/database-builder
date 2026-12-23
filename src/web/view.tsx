import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { A, fileUrl, navigate, op, relationsFor, Spoiler, State, tableOf, useAct, useDb, useLoad, Value, when, type Row } from "./lib";

export function Card({ r, sub }: { r: Row; sub?: ReactNode }) {
  const db = useDb();
  return (
    <A className="card" href={`/d/${db.id}/r/${r.id}`}>
      {r.image ? <img src={fileUrl(db.id, r.image)} alt="" loading="lazy" /> : <span className="noimg" aria-hidden>{[...r.title][0]}</span>}
      <strong>{r.title}</strong>
      <small>{sub ?? r.summary}</small>
    </A>
  );
}

export function Top() {
  const db = useDb();
  const [q, setQ] = useState("");
  const recent = useLoad(() => op("search_records", { database_id: db.id, sort: [{ field: "updated_at", dir: "desc" }], limit: 12 }), [db.id]);
  const { database, tables } = db.schema;
  return (
    <main className="read">
      <header className="hero">
        <h1>{database.theme.icon && <span>{database.theme.icon} </span>}{database.name}</h1>
        {database.description && <p>{database.description}</p>}
        <form onSubmit={(e) => (e.preventDefault(), navigate(`/d/${db.id}/search?q=${encodeURIComponent(q)}`))}>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="名前や本文から探す" aria-label="検索" />
        </form>
      </header>
      {tables.length === 0 && <p className="empty">まだテーブルがありません。<A href={`/d/${db.id}/edit/schema`}>最初のテーブルを作る</A></p>}
      <nav className="shelf">
        {tables.map((t: Row) => <A key={t.id} href={`/d/${db.id}/t/${encodeURIComponent(t.key)}`}><strong>{t.name}</strong><span>{t.record_count}件</span></A>)}
      </nav>
      {!!recent.data?.records.length && <><h2>最近の更新</h2><div className="cards">{recent.data.records.map((r: Row) => <Card key={r.id} r={r} sub={tableOf(db.schema, r.table)?.name} />)}</div></>}
    </main>
  );
}

const cell = (db: Row, t: Row, key: string, r: Row): ReactNode => {
  const f = t.fields.find((x: Row) => x.key === key);
  if (f) return r.values[f.key] === undefined ? null : <Spoiler on={!!f.config.spoiler}><Value f={f} v={f.type === "markdown" ? String(r.values[f.key]).slice(0, 80) : r.values[f.key]} db={db.id} /></Spoiler>;
  const rel = relationsFor(db.schema, t).find((x) => x.rel.key === key || x.rel.id === key || x.label === key);
  if (!rel) return null;
  const ls = r.links.filter((l: Row) => l.relation === rel.rel.key && l.direction === rel.dir);
  return <>{ls.slice(0, 5).map((l: Row, i: number) => <span key={l.relation_id}>{i > 0 && "、"}<A href={`/d/${db.id}/r/${l.record.id}`}>{l.record.title}</A></span>)}{ls.length > 5 && ` ほか${ls.length - 5}件`}</>;
};
export const columnName = (s: Row, t: Row, key: string): string => t.fields.find((x: Row) => x.key === key)?.name ?? relationsFor(s, t).find((x) => x.rel.key === key || x.rel.id === key || x.label === key)?.label ?? key;
export const defaultColumns = (s: Row, t: Row): string[] => [...t.fields.filter((f: Row) => !["markdown", "image"].includes(f.type)).map((f: Row) => f.key), ...relationsFor(s, t).filter((x) => x.dir === "out").map((x) => x.rel.key)].slice(0, 6);

export function Pager({ load, render, deps }: { load: (cursor?: string) => Promise<Row>; render: (rs: Row[], reload: () => void) => ReactNode; deps: unknown[] }) {
  const [more, setMore] = useState<Row[]>([]);
  const s = useLoad(async () => { const d = await load(); setMore([]); return d; }, deps);
  const last = more.at(-1) ?? s.data;
  return (
    <State s={s}>
      <p className="count">{s.data?.total}件</p>
      {s.data?.total === 0 ? <p className="empty">該当するものがありません。</p> : render([...(s.data?.records ?? []), ...more.flatMap((m) => m.records)], s.reload)}
      {last?.next_cursor && <button className="more" onClick={async () => { const d = await load(last.next_cursor); setMore((m) => [...m, d]); }}>さらに表示</button>}
    </State>
  );
}

export function TableView({ tableKey, view }: { tableKey: string; view: string | null }) {
  const db = useDb();
  const t = tableOf(db.schema, tableKey);
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [sort, setSort] = useState<{ field: string; dir: "asc" | "desc" } | null>(null);
  useEffect(() => { const h = setTimeout(() => setDq(q), 250); return () => clearTimeout(h); }, [q]);
  useEffect(() => { setSort(null); setQ(""); setDq(""); }, [tableKey, view]);
  if (!t) return <p className="empty">テーブルが見つかりません。</p>;
  const views = db.schema.views.filter((v: Row) => v.table_id === t.id);
  const hasImage = t.fields.some((f: Row) => f.type === "image");
  const v = views.find((x: Row) => x.id === view) ?? (view === "table" || view === "card" ? undefined : views[0]) ?? { id: view ?? (hasImage ? "card" : "table"), kind: view ?? (hasImage ? "card" : "table"), config: {} };
  const cols: string[] = v.config.fields ?? defaultColumns(db.schema, t);
  const base = `/d/${db.id}/t/${encodeURIComponent(t.key)}`;
  const sortable = (k: string) => k === "title" || t.fields.some((f: Row) => f.key === k && f.type !== "image" && f.type !== "markdown");
  const head = (k: string, label: string) => !sortable(k) ? label : <button className="sort" onClick={() => setSort((s) => (s?.field === k ? (s.dir === "asc" ? { field: k, dir: "desc" } : null) : { field: k, dir: "asc" }))}>{label}{sort?.field === k ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}</button>;
  return (
    <main className="read wide">
      <h1>{t.name}</h1>
      {t.description && <p className="lead">{t.description}</p>}
      <div className="bar">
        <div className="tabs">
          {views.map((x: Row) => <A key={x.id} href={`${base}?v=${x.id}`} aria-current={x.id === v.id ? "page" : undefined}>{x.name}</A>)}
          <A href={`${base}?v=table`} aria-current={v.id === "table" ? "page" : undefined}>表</A>
          <A href={`${base}?v=card`} aria-current={v.id === "card" ? "page" : undefined}>カード</A>
        </div>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${t.name}から探す`} aria-label={`${t.name}から探す`} />
      </div>
      <Pager
        deps={[db.id, t.id, v.id, dq, sort?.field, sort?.dir, db.schema]}
        load={(cursor) => op("search_records", { database_id: db.id, table: t.id, query: dq, filters: v.config.filters, sort: sort ? [sort] : v.config.sort, cursor, limit: 60 })}
        render={(rs) => v.kind === "card" ? (
          <div className="cards">{rs.map((r) => <Card key={r.id} r={{ ...r, image: v.config.image ? r.values[v.config.image]?.[0]?.asset : r.image }} sub={v.config.fields ? cols.map((c) => <span key={c} className="line">{cell(db, t, c, r)}</span>) : undefined} />)}</div>
        ) : (
          <div className="scroll"><table><thead><tr><th>{head("title", "名前")}</th>{cols.map((c) => <th key={c}>{head(c, columnName(db.schema, t, c))}</th>)}</tr></thead>
            <tbody>{rs.map((r) => <tr key={r.id}><th scope="row"><A href={`/d/${db.id}/r/${r.id}`}>{r.title}</A></th>{cols.map((c) => <td key={c}>{cell(db, t, c, r)}</td>)}</tr>)}</tbody></table></div>
        )}
      />
    </main>
  );
}

export function Search({ q }: { q: string }) {
  const db = useDb();
  const [text, set] = useState(q);
  useEffect(() => set(q), [q]);
  return (
    <main className="read">
      <h1>検索</h1>
      <form onSubmit={(e) => (e.preventDefault(), navigate(`/d/${db.id}/search?q=${encodeURIComponent(text)}`))}><input type="search" autoFocus value={text} onChange={(e) => set(e.target.value)} aria-label="検索" /></form>
      {q && <Pager deps={[db.id, q]} load={(cursor) => op("search_records", { database_id: db.id, query: q, cursor })} render={(rs) => <ul className="results">{rs.map((r) => <li key={r.id}><A href={`/d/${db.id}/r/${r.id}`}>{r.title}</A> <span className="chip">{tableOf(db.schema, r.table)?.name}</span><p>{r.summary}</p></li>)}</ul>} />}
    </main>
  );
}

/** リンクを解決済みのHTML（サーバーで無害化済み）を表示し、プレビューと同名の選択を受け持つ */
export function Prose({ html, record, onPinned }: { html: string; record?: Row; onPinned?: () => void }) {
  const db = useDb();
  const { act } = useAct();
  const box = useRef<HTMLDivElement>(null);
  const cache = useRef(new Map<string, Row | null>());
  const [pop, setPop] = useState<{ x: number; y: number; items?: Row[]; card?: Row; pin?: { surface: string; manual: boolean; field: string } } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const at = (el: Element) => {
    const [a, b] = [el.getBoundingClientRect(), box.current!.getBoundingClientRect()];
    return { x: Math.max(0, Math.min(a.left - b.left, b.width - 290)), y: a.bottom - b.top + 6 };
  };
  const light = async (ids: string[]) => {
    const need = ids.filter((i) => !cache.current.has(i));
    if (need.length) {
      const { records } = await op("get_records", { database_id: db.id, ids: need.slice(0, 50) }).catch(() => ({ records: [] }));
      need.forEach((i) => cache.current.set(i, records.find((r: Row) => r.id === i) ?? null));
    }
    return ids.map((i) => cache.current.get(i)).filter(Boolean) as Row[];
  };
  const over = (e: MouseEvent) => {
    const a = (e.target as Element).closest<HTMLElement>("a[data-rec]");
    clearTimeout(timer.current);
    if (!a || pop?.items) return;
    timer.current = setTimeout(async () => { const [card] = await light([a.dataset.rec!]); if (card && a.isConnected) setPop({ ...at(a), card }); }, 300);
  };
  const click = async (e: { target: EventTarget; preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean }) => {
    const a = (e.target as Element).closest<HTMLElement>("a.wl");
    if (!a) return setPop(null);
    if (a.dataset.candidates) {
      e.preventDefault();
      setPop({ ...at(a), items: await light(a.dataset.candidates.split(",")), pin: { surface: a.dataset.surface!, manual: a.dataset.manual === "1", field: a.dataset.field! } });
    } else if (a.dataset.missing !== undefined) {
      e.preventDefault();
      navigate(`/d/${db.id}/edit?new=${encodeURIComponent(a.dataset.missing)}`);
    } else if (!e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      setPop(null);
      navigate(a.getAttribute("href")!);
    }
  };
  return (
    <div className="prose-wrap" ref={box} onMouseLeave={() => (clearTimeout(timer.current), setPop((p) => (p?.items ? p : null)))}>
      <div className="prose" onClick={click} onMouseOver={over} onKeyDown={(e) => e.key === "Enter" && (e.target as Element).matches("a[data-candidates]") && click(e)} dangerouslySetInnerHTML={{ __html: html }} />
      {pop && (
        <div className="pop" style={{ left: pop.x, top: pop.y }}>
          {pop.card && <A href={`/d/${db.id}/r/${pop.card.id}`}>{pop.card.image && <img src={fileUrl(db.id, pop.card.image)} alt="" />}<strong>{pop.card.title}</strong><small>{tableOf(db.schema, pop.card.table)?.name}</small><p>{pop.card.summary}</p></A>}
          {pop.items && <><p>同じ名前のものが{pop.items.length}件あります</p><ul>{pop.items.map((r) => (
            <li key={r.id}><A href={`/d/${db.id}/r/${r.id}`}>{r.title}<small>{tableOf(db.schema, r.table)?.name}　{r.summary}</small></A>
              {record && <button onClick={async () => { const f = tableOf(db.schema, record.table)?.fields.find((x: Row) => x.id === pop.pin!.field)?.key ?? "body"; setPop(null); await act("write_records", { database_id: db.id, records: [{ id: record.id, pins: [{ ...pop.pin, field: f, to: r.id }] }] }, { done: "リンク先を決めました", after: onPinned }); }}>これに決める</button>}</li>))}</ul></>}
        </div>
      )}
    </div>
  );
}

const TRUST: Record<string, string> = { official: "公式", general: "一般", personal: "個人" };
export const VERIFY: Record<string, string> = { verified: "引用を照合済み", unverified: "未照合", mismatch: "引用が見つからない" };

export function RecordView({ id }: { id: string }) {
  const db = useDb();
  const s = useLoad(() => op("get_records", { database_id: db.id, ids: [id], render: true, backlinks: true }), [db.id, id, db.schema]);
  const r: Row | undefined = s.data?.records[0];
  useEffect(() => {
    if (!r) return;
    document.title = `${r.title} - ${db.schema.database.name}`;
    if (r.id !== id) navigate(`/d/${db.id}/r/${r.id}`, true);
  }, [r]);
  if (s.data && !r) return <p className="empty">このページは見つからないか、削除されています。</p>;
  return <State s={s}>{r && <Article r={r} reload={s.reload} />}</State>;
}

function Article({ r, reload }: { r: Row; reload: () => void }) {
  const db = useDb();
  const t = tableOf(db.schema, r.table)!;
  const facts = t.fields.filter((f: Row) => !["markdown", "image"].includes(f.type) && r.values[f.key] !== undefined);
  const images = t.fields.filter((f: Row) => f.type === "image" && r.values[f.key]);
  const texts = t.fields.filter((f: Row) => f.type === "markdown" && r.html[f.key]);
  const rels = relationsFor(db.schema, t).map((x) => ({ ...x, items: r.links.filter((l: Row) => l.relation === x.rel.key && l.direction === x.dir) })).filter((x) => x.items.length);
  const single = rels.filter((x) => (x.dir === "out" ? x.rel.to_single : x.rel.from_single));
  const many = rels.filter((x) => !single.includes(x));
  const cites = r.citations.filter((c: Row) => c.adopted);
  const sources = [...new Map(cites.map((c: Row) => [c.source.id, c.source])).values()] as Row[];
  return (
    <main className="read article">
      <p className="crumb"><A href={`/d/${db.id}`}>{db.schema.database.name}</A> › <A href={`/d/${db.id}/t/${encodeURIComponent(t.key)}`}>{t.name}</A></p>
      <header><h1>{r.title}</h1>{(r.reading || r.aliases.length > 0) && <p className="alias">{[r.reading, ...r.aliases.map((a: Row) => a.name)].filter(Boolean).join(" ／ ")}</p>}{r.summary && <p className="lead">{r.summary}</p>}</header>
      {(facts.length > 0 || images.length > 0 || single.length > 0) && (
        <aside className="info">
          {images.map((f: Row) => <Spoiler key={f.id} on={!!f.config.spoiler}>{r.values[f.key].map((x: Row) => <a key={x.asset} href={fileUrl(db.id, x.asset)} target="_blank" rel="noreferrer"><img src={fileUrl(db.id, x.asset)} alt={x.alt || r.title} /></a>)}</Spoiler>)}
          <dl>
            {facts.map((f: Row) => <div key={f.id}><dt>{f.name}</dt><dd><Spoiler on={!!f.config.spoiler}><Value f={f} v={r.values[f.key]} db={db.id} /></Spoiler></dd></div>)}
            {single.map((x) => <div key={x.rel.id + x.dir}><dt>{x.label}</dt><dd><A href={`/d/${db.id}/r/${x.items[0].record.id}`}>{x.items[0].record.title}</A></dd></div>)}
          </dl>
        </aside>
      )}
      {r.html.body && <Prose html={r.html.body} record={r} onPinned={reload} />}
      {texts.map((f: Row) => <section key={f.id}><h2>{f.name}</h2><Spoiler on={!!f.config.spoiler}><Prose html={r.html[f.key]} record={r} onPinned={reload} /></Spoiler></section>)}
      {many.map((x) => (
        <section key={x.rel.id + x.dir}><h2>{x.label}<small>{x.items.length}</small></h2>
          {x.rel.ordered && x.dir === "out" ? (
            <ol className="setlist">{x.items.map((l: Row) => <li key={l.relation_id}><A href={`/d/${db.id}/r/${l.record.id}`}>{l.record.title}</A><LinkValues rel={x.rel} l={l} /></li>)}</ol>
          ) : x.items.some((l: Row) => l.record.image) ? (
            <div className="cards small">{x.items.map((l: Row) => <Card key={l.relation_id} r={l.record} sub={<LinkValues rel={x.rel} l={l} />} />)}</div>
          ) : <ul className="links">{x.items.map((l: Row) => <li key={l.relation_id}><A href={`/d/${db.id}/r/${l.record.id}`}>{l.record.title}</A><LinkValues rel={x.rel} l={l} /></li>)}</ul>}
        </section>
      ))}
      {r.backlinks.length > 0 && (
        <section className="back"><h2>このページに触れているページ</h2>
          {(["manual", "auto"] as const).map((k) => { const xs = r.backlinks.filter((b: Row) => b.kind === k); return xs.length > 0 && <div key={k}><h3>{k === "manual" ? "リンクしているページ" : "本文に名前が出てくるページ"}</h3><ul className="links">{xs.map((b: Row) => <li key={b.id}><A href={`/d/${db.id}/r/${b.id}`}>{b.title}</A> <small>{tableOf(db.schema, b.table)?.name}</small></li>)}</ul></div>; })}
        </section>
      )}
      {sources.length > 0 && (
        <details className="sources"><summary>出典（{sources.length}）</summary>
          <ul>{sources.map((x) => <li key={x.id}>{x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a> : x.title} <span className="chip">{TRUST[x.trust]}</span> <small>{when(x.fetched_at)}</small>
            <ul>{cites.filter((c: Row) => c.source.id === x.id).slice(0, 60).map((c: Row) => <li key={c.id}><small>{c.relation_id ? r.links.find((l: Row) => l.relation_id === c.relation_id)?.record.title ?? "つながり" : columnName(db.schema, t, ({ title: "タイトル", body: "本文", summary: "短い説明", reading: "ふりがな" } as Row)[c.field] ?? c.field)}</small>「{c.quote}」<em className={c.verification}>{VERIFY[c.verification]}</em></li>)}</ul></li>)}</ul>
        </details>
      )}
      <footer><small>更新：{when(r.updated_at)}</small> <A className="btn" href={`/d/${db.id}/edit/r/${r.id}`}>編集</A></footer>
    </main>
  );
}
function LinkValues({ rel, l }: { rel: Row; l: Row }) {
  const db = useDb();
  const fs = rel.fields.filter((f: Row) => l.values[f.key] !== undefined && l.values[f.key] !== false);
  return <>{fs.map((f: Row) => <span key={f.id} className="lv">{f.type === "boolean" ? f.name : <><i>{f.name}</i> <Value f={f} v={l.values[f.key]} db={db.id} /></>}</span>)}</>;
}
