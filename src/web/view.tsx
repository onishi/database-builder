import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { aim, unaim } from "./data";
import { A, Cover, Ext, Img, LoadMore, navigate, op, ownPath, relationsFor, State, tableOf, useAct, useDb, useLoad, useOp, useTyped, when, type Row } from "./lib";
import { RecordPage, TopPage } from "./page";
import { pageInput } from "../shared/route";
import { drawDiagrams } from "./diagram";
import { Player } from "./player";
import { mediaOf } from "../shared/media";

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
      {last?.next_cursor && <LoadMore next={last.next_cursor} load={async (c) => { const d = await load(c); setMore((m) => [...m, d]); }} />}
    </State>
  );
}

export function Search({ q }: { q: string }) {
  const db = useDb();
  const t = useTyped(q, (v) => navigate(`${db.base}/search${v ? `?q=${encodeURIComponent(v)}` : ""}`, true));
  const input = { database_id: db.id, query: q, hide_spoilers: true };
  const s = useOp("search_records", q ? input : null, { hold: q ? "search" : "" });
  const rs: Row[] = [...(s.data?.records ?? []), ...s.more.flatMap((m) => m.records)];
  const next = (s.more.at(-1) ?? s.data)?.next_cursor;
  return (
    <main className="read">
      <h1>検索</h1>
      <form className="find-form" onSubmit={(e) => (e.preventDefault(), t.flush())}><input {...t.input} autoFocus={!q} placeholder="名前や本文から探す" aria-label="検索" /></form>
      {q && <State s={s}><p className="count">{s.data?.total}件</p>
        {!rs.length ? <p className="empty">「{q}」は見つかりませんでした。</p> : <ul className="results">{rs.map((r) => <li key={r.id}><A href={`${db.base}/r/${r.id}`}>{r.image && <Cover x={r} />}<span><strong>{r.title}</strong> <span className="chip">{tableOf(db.schema, r.table)?.name}</span>{r.summary && <small>{r.summary}</small>}</span></A></li>)}</ul>}
        {next && <LoadMore next={next} load={async (cursor) => s.addMore(await op("search_records", { ...input, cursor }))} />}</State>}
    </main>
  );
}

/** リンクを解決済みのHTML（サーバーで無害化済み）を表示し、プレビューと同名の選択を受け持つ */
export function Prose({ html, record, onPinned }: { html: string; record?: Row; onPinned?: () => void }) {
  const db = useDb();
  const { act } = useAct();
  const box = useRef<HTMLDivElement>(null);
  // 本文に書かれた、このサービス自身のURLは、外部リンクとして扱わない
  const own = useMemo(() => {
    if (!html.includes('target="_blank"')) return html;
    const d = new DOMParser().parseFromString(html, "text/html");
    for (const a of d.querySelectorAll<HTMLAnchorElement>("a[target]")) { const to = ownPath(a.getAttribute("href") ?? ""); if (to) { a.setAttribute("href", to); a.removeAttribute("target"); a.dataset.own = ""; } }
    // 行にURLだけを書いた音楽や動画は、プレイヤーに置き換える
    for (const p of d.querySelectorAll("p")) {
      const links = [...p.children].filter((x) => x.localName !== "br");
      if (!links.length || !links.every((x) => x.localName === "a" && /^https?:/.test(x.textContent ?? "") && mediaOf(x.getAttribute("href") ?? "")) || links.map((x) => x.textContent).join("") !== p.textContent?.replace(/\s/g, "")) continue;
      p.replaceWith(...links.map((x) => { const box = d.createElement("div"); box.dataset.media = x.getAttribute("href")!; return box; }));
    }
    return d.body.innerHTML;
  }, [html]);
  const cache = useRef(new Map<string, Row | null>());
  const [pop, setPop] = useState<{ x: number; y: number; items?: Row[]; card?: Row; pin?: { surface: string; manual: boolean; field: string } } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => drawDiagrams(box.current!), [own]);
  const [players, setPlayers] = useState<HTMLElement[]>([]);
  useEffect(() => setPlayers([...box.current!.querySelectorAll<HTMLElement>("[data-media]")]), [own]);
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
    aim(a.getAttribute("href")!);
    timer.current = setTimeout(async () => { const [card] = await light([a.dataset.rec!]); if (card && a.isConnected) setPop({ ...at(a), card }); }, 300);
  };
  const click = async (e: { target: EventTarget; preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean }) => {
    const a = (e.target as Element).closest<HTMLElement>("a.wl, a[data-own]");
    if (!a) return setPop(null);
    if (a.dataset.candidates) {
      e.preventDefault();
      setPop({ ...at(a), items: await light(a.dataset.candidates.split(",")), pin: { surface: a.dataset.surface!, manual: a.dataset.manual === "1", field: a.dataset.field! } });
    } else if (a.dataset.missing !== undefined) {
      e.preventDefault();
      navigate(`${db.base}/edit?new=${encodeURIComponent(a.dataset.missing)}`);
    } else if (!e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      setPop(null);
      navigate(a.getAttribute("href")!);
    }
  };
  return (
    <div className="prose-wrap" ref={box} onMouseLeave={() => (unaim(), clearTimeout(timer.current), setPop((p) => (p?.items ? p : null)))}>
      <div className="prose" onClick={click} onPointerDown={(e) => { const a = (e.target as Element).closest("a[data-rec], a[data-own]"); if (a) aim(a.getAttribute("href")!, 30); }} onPointerCancel={unaim} onMouseOver={over} onKeyDown={(e) => e.key === "Enter" && (e.target as Element).matches("a[data-candidates]") && click(e)} dangerouslySetInnerHTML={{ __html: own }} />
      {players.map((x, i) => createPortal(<Player url={x.dataset.media!} />, x, `${i}`))}
      {pop && (
        <div className="pop" style={{ left: pop.x, top: pop.y }}>
          {pop.card && <A href={`${db.base}/r/${pop.card.id}`}>{pop.card.image && <Img of={pop.card.image} />}<strong>{pop.card.title}</strong><small>{tableOf(db.schema, pop.card.table)?.name}</small><p>{pop.card.summary}</p></A>}
          {pop.items && <><p>同じ名前のものが{pop.items.length}件あります</p><ul>{pop.items.map((r) => (
            <li key={r.id}><A href={`${db.base}/r/${r.id}`}>{r.title}<small>{tableOf(db.schema, r.table)?.name}　{r.summary}</small></A>
              {record && <button onClick={async () => { const f = tableOf(db.schema, record.table)?.fields.find((x: Row) => x.id === pop.pin!.field)?.key ?? pop.pin!.field; setPop(null); await act("write_records", { database_id: db.id, records: [{ id: record.id, pins: [{ ...pop.pin, field: f, to: r.id }] }] }, { done: "リンク先を決めました", after: onPinned }); }}>これに決める</button>}</li>))}</ul></>}
        </div>
      )}
    </div>
  );
}

const TRUST: Record<string, string> = { official: "公式", general: "一般", personal: "個人" };
export const VERIFY: Record<string, string> = { verified: "引用を照合済み", unverified: "未照合", mismatch: "引用が見つからない" };

export function Top() {
  const db = useDb();
  const s = useOp("load_page", pageInput(db.id, [], new URLSearchParams())!, { dep: db.schema });
  return <State s={s}>{s.data && <TopPage m={s.data} />}</State>;
}

export function RecordView({ id }: { id: string }) {
  const db = useDb();
  const s = useOp("load_page", pageInput(db.id, ["r", id], new URLSearchParams())!, { dep: db.schema });
  const r: Row | undefined = s.data?.record;
  useEffect(() => {
    if (!r) return;
    document.title = `${r.title} - ${db.schema.database.name}`;
    if (r.id !== id) navigate(`${db.base}/r/${r.id}`, true);
  }, [r]);
  if (s.error?.code === "not_found") return <p className="empty">このページは見つからないか、削除されています。</p>;
  return <State s={s}>{r && <RecordPage key={r.id} m={s.data!} reload={s.reload} />}</State>;
}

export function Sources({ r }: { r: Row }) {
  const db = useDb();
  const t = tableOf(db.schema, r.table)!;
  const cites = r.citations.filter((c: Row) => c.adopted);
  const sources = [...new Map(cites.map((c: Row) => [c.source.id, c.source])).values()] as Row[];
  return (
    <details className="sources"><summary>出典（{sources.length}）</summary>
      <ul>{sources.map((x) => <li key={x.id}>{x.url ? <Ext href={x.url}>{x.title}</Ext> : x.title} <span className="chip">{TRUST[x.trust]}</span> <small>{when(x.fetched_at)}</small>
        <ul>{cites.filter((c: Row) => c.source.id === x.id).slice(0, 60).map((c: Row) => <li key={c.id}><small>{c.relation_id ? r.links.find((l: Row) => l.relation_id === c.relation_id)?.record.title ?? "つながり" : columnName(db.schema, t, ({ title: "タイトル", body: "本文", summary: "短い説明", reading: "ふりがな" } as Row)[c.field] ?? c.field)}</small>「{c.quote}」<em className={c.verification}>{VERIFY[c.verification]}</em></li>)}</ul></li>)}</ul>
    </details>
  );
}
