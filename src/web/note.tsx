/** 個人の記録。本人だけに見える */
import { useState } from "react";
import { A, op, State, useAct, useDb, useLoad, useOp, type Row } from "./lib";

const Stars = ({ n }: { n: number }) => <span className="stars" role="img" aria-label={`評価 ${n}（5段階）`}>{"★".repeat(n)}<span>{"★".repeat(5 - n)}</span></span>;
const day = (d: string) => { const [y, m, x] = d.split("-").map(Number); return `${y}年${m ? `${m}月` : ""}${x ? `${x}日` : ""}`; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function NoteView({ n }: { n: Row }) {
  return <>{n.rating && <Stars n={n.rating} />}{n.dates.length > 0 && <p>{n.dates.map(day).join("、")}{n.dates.length > 1 && `（${n.dates.length}回）`}</p>}{n.memo && <p className="memo">{n.memo}</p>}</>;
}
export function NoteBlock({ recordId }: { recordId: string }) {
  const db = useDb();
  const { act, busy } = useAct();
  const s = useOp("get_my_notes", { database_id: db.id, record_id: recordId });
  const [d, setD] = useState<Row | null>(null);
  if (!s.data) return null;
  const n: Row | null = s.data.note;
  const canEdit = db.schema.role !== "viewer";
  if (!n && !canEdit && !s.data.merged?.length) return null;
  const save = async (p: Row, done = "記録しました") => { if (await act("write_my_note", { database_id: db.id, record_id: recordId, ...p }, { done, after: s.reload })) setD(null); };
  return (
    <section className="block note"><h2>自分の記録<small>自分だけに見えます</small></h2>
      {d && canEdit ? <form onSubmit={(e) => { e.preventDefault(); void save({ rating: d.rating, dates: d.dates.split(/[、,\s]+/).filter(Boolean), memo: d.memo }); }}>
        <div className="rate" role="radiogroup" aria-label="評価">{[1, 2, 3, 4, 5].map((i) => <button key={i} type="button" role="radio" aria-checked={d.rating === i} aria-label={`${i}`} className={d.rating >= i ? "on" : ""} onClick={() => setD({ ...d, rating: d.rating === i ? null : i })}>★</button>)}</div>
        <label className="stack">体験した日（観た日、行った日。複数は、で区切る）<div className="rowline"><input value={d.dates} placeholder="2026-12-23" onChange={(e) => setD({ ...d, dates: e.target.value })} /><button type="button" onClick={() => setD({ ...d, dates: [d.dates, today()].filter(Boolean).join("、") })}>今日</button></div></label>
        <label className="stack">メモ<textarea rows={4} value={d.memo} onChange={(e) => setD({ ...d, memo: e.target.value })} /></label>
        <footer><button type="button" onClick={() => setD(null)}>やめる</button><button className="primary" disabled={busy}>保存</button></footer></form>
      : <>{n && <NoteView n={n} />}<p className="acts">{canEdit && <button onClick={() => setD({ rating: n?.rating ?? null, dates: (n?.dates ?? []).join("、"), memo: n?.memo ?? "" })}>{n ? "直す" : "記録する"}</button>}<A href={`${db.base}/notes`}>一覧</A></p></>}
      {s.data.merged?.map((m: Row, i: number) => <div key={i}><h3>統合した「{m.title}」の記録</h3><NoteView n={m} /></div>)}
    </section>
  );
}
export function NotesPage() {
  const db = useDb();
  const [more, setMore] = useState<Row[]>([]);
  const s = useLoad(() => op("get_my_notes", { database_id: db.id }), [db.id]);
  const all = [...(s.data?.notes ?? []), ...more.flatMap((x) => x.notes)];
  const next = (more.at(-1) ?? s.data)?.next_cursor;
  return (
    <main className="read"><h1>自分の記録</h1><p className="lead">評価、体験した日、メモ。自分だけに見え、書き出しにも自分の分だけが入ります。</p>
      <State s={s}>{!all.length ? <p className="empty">まだ記録がありません。</p> : <><p className="count">{s.data?.total}件</p><ul className="mynotes">{all.map((n) => <li key={n.record.id}><A href={`${db.base}/r/${n.record.id}`}>{n.record.title}</A> <small>{n.record.table}</small><NoteView n={n} /></li>)}</ul>
        {next && <button className="more" onClick={async () => { const r = await op("get_my_notes", { database_id: db.id, cursor: next }); setMore((x) => [...x, r]); }}>さらに表示</button>}</>}</State></main>
  );
}
