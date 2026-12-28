import { useEffect, useState } from "react";
import { A, op, relationsFor, State, useAct, useDb, useLoad, useUnsaved, when, type Row } from "./lib";
import { Many, Pick } from "./design";

type Opt = [string, string];
const COLUMNS: Opt[] = [["summary", "短い説明"], ["body", "本文"], ["reading", "ふりがな"]];
const OPS: Opt[] = [["eq", "が次と同じ"], ["neq", "が次と違う"], ["contains", "が次を含む"], ["gte", "が次以上・以降"], ["lte", "が次以下・以前"], ["empty", "が空"], ["not_empty", "が入っている"]];

/** データベースの運用。タスク、ゴール、ルーチン、ルール。編集者は見るだけで、変えられるのはDB 管理者 */
export function GuidePage() {
  const db = useDb();
  const [at, setAt] = useState<At>({});
  const s = useLoad(() => op("get_todo", { database_id: db.id, limit: 50, ...at }), [db.id, at.goal, at.skipped]);
  return <div className="guide"><h1>運用</h1>
    <p className="hint">つないだAIと一緒に、このデータベースを育てるための決まりです。AIには「タスクを進めて」「（ルーチンの名前）をやって」のように頼めます。</p>
    <State s={s}>{s.data && <>{s.data.goals.length > 0 && <Tasks d={s.data} at={at} setAt={setAt} reload={s.reload} />}
      {db.schema.role === "owner" ? <Form key={JSON.stringify(toForm(s.data))} d={s.data} reload={s.reload} /> : <View d={s.data} />}</>}</State></div>;
}
type At = { goal?: string; skipped?: boolean };

/** 保存できる形。数や前回の実行は除く */
const toForm = (d: Row) => ({
  guide: d.guide as string, goals: d.goals.map((r: Row) => ({ id: r.id, name: r.name, table: r.table ?? "", how: r.how, filters: r.filters, require: r.require })) as Row[],
  routines: d.routines.map((r: Row) => ({ id: r.id, name: r.name, steps: r.steps })) as Row[],
});
const lastRun = (r?: Row) => (r?.last_run ? `前回 ${when(r.last_run.at)}${r.last_run.note ? `（${r.last_run.note}）` : ""}` : "まだ実行の記録がありません");

function View({ d }: { d: Row }) {
  if (!d.goals.length && !d.routines.length && !d.guide) return <p className="empty">まだ何も決めていません。変えられるのはDB 管理者だけです。</p>;
  return <section className="panel">
    {d.goals.length > 0 && <><h2>ゴール</h2>{d.goals.map((r: Row) => <details className="part" key={r.id}><summary><span>{r.name}</span></summary><p className="pre">{r.how || "進め方はまだありません。"}</p></details>)}</>}
    {d.routines.length > 0 && <><h2>ルーチン</h2>{d.routines.map((r: Row) => <details className="part" key={r.id}><summary><span>{r.name}<small>{lastRun(r)}</small></span></summary><p className="pre">{r.steps}</p></details>)}</>}
    {d.guide && <><h2>ルール</h2><p className="pre">{d.guide}</p></>}
    <p className="hint">変えられるのはDB 管理者だけです。</p></section>;
}

const requireOpts = (s: Row, t: Row): Opt[] => [...COLUMNS, ...t.fields.map((f: Row) => [f.id, f.name] as Opt), ...relationsFor(s, t).map((x) => [`${x.rel.id}:${x.dir}`, x.label] as Opt)];

function Tasks({ d, at, setAt, reload }: { d: Row; at: At; setAt: (x: At) => void; reload: () => Promise<void> }) {
  const db = useDb();
  const { act, busy } = useAct();
  const now = d.goals.find((r: Row) => r.id === d.goal);
  const table = now && db.schema.tables.find((t: Row) => t.key === now.table);
  const names = new Map(table ? requireOpts(db.schema, table) : []);
  const skip = (ids: string[], p: Row, done: string) => act("skip_todo", { database_id: db.id, goal: d.goal, ids, ...p }, { done, after: reload });
  return <section className="panel"><h2>タスク</h2>
    <table className="grid"><thead><tr><th>ゴール</th><th>進み具合</th><th>タスク</th><th>対象外</th></tr></thead><tbody>{d.goals.map((r: Row) => <tr key={r.id}><th scope="row">{r.name}{r.problem && <p className="err">{r.problem}</p>}</th>{r.problem ? <td colSpan={3} /> : <><td>{r.total - r.skipped - r.remaining} / {r.total - r.skipped}件</td>
      <td>{r.remaining ? <button aria-pressed={d.goal === r.id && !at.skipped} onClick={() => setAt({ goal: r.id })}>{r.remaining}件</button> : "なし"}</td><td>{r.skipped ? <button aria-pressed={d.goal === r.id && !!at.skipped} onClick={() => setAt({ goal: r.id, skipped: true })}>{r.skipped}件</button> : "なし"}</td></>}</tr>)}</tbody></table>
    {d.items.length > 0 && <><h3>{now.name}：{at.skipped ? "対象外" : "タスク"}{d.next_cursor && "（先頭の50件）"}</h3>
      <ul className="todo">{d.items.map((x: Row) => <li key={x.id}><div><A href={`${db.base}/edit/r/${x.id}`}>{x.title}</A><small>{at.skipped ? x.reason : <>{x.missing.map((k: string) => names.get(k) ?? k).join("、")}{x.tried && `（${x.tried}）`}</>}</small></div>
        {at.skipped ? <button disabled={busy} onClick={() => void skip([x.id], { undo: true }, "対象に戻しました")}>対象に戻す</button> : <button disabled={busy} onClick={() => { const reason = prompt(`「${x.title}」を対象から外す理由`)?.trim(); if (reason) void skip([x.id], { reason }, "対象から外しました"); }}>対象から外す</button>}</li>)}</ul></>}
  </section>;
}

function Form({ d, reload }: { d: Row; reload: () => Promise<void> }) {
  const db = useDb();
  const { act, busy } = useAct();
  const [x, set] = useState(() => toForm(d));
  const [ruled, setRuled] = useState(!!d.guide);
  const dirty = JSON.stringify(x) !== JSON.stringify(toForm(d));
  useUnsaved(dirty);
  const tables: Opt[] = db.schema.tables.map((t: Row) => [t.key, t.name]);
  const edit = (k: "goals" | "routines") => ({ up: (i: number, p: Row) => set({ ...x, [k]: x[k].map((r, n) => (n === i ? { ...r, ...p } : r)) }), drop: (i: number) => set({ ...x, [k]: x[k].filter((_, n) => n !== i) }), add: (r: Row) => set({ ...x, [k]: [...x[k], r] }) });
  const goals = edit("goals"), routines = edit("routines");
  const badGoal = x.goals.some((r) => !r.name.trim() || !r.table || !r.require.length), badRoutine = x.routines.some((r) => !r.name.trim() || !r.steps.trim());
  return <form className="panel" onSubmit={(e) => { e.preventDefault(); void act("update_guide", { database_id: db.id, ...JSON.parse(JSON.stringify(x)) }, { done: "運用を保存しました", after: reload }); }}>
    <h2>ゴール</h2><p className="hint">目指す状態です。足りないレコードを、タスクとして自動で数えます。</p>
    {x.goals.map((r, i) => <Goal key={r.id ?? `new${i}`} r={r} tables={tables} up={(p) => goals.up(i, p)} drop={() => goals.drop(i)} />)}
    <button type="button" onClick={() => goals.add({ name: "", table: tables[0]?.[0] ?? "", require: [] })}>＋ ゴールを足す</button>
    {badGoal && <p className="hint">ゴールには、名前と、埋まっているべき項目が必要です。</p>}
    <h2>ルーチン</h2><p className="hint">新着の確認など、繰り返す作業です。AIが終えると、実行した日時が残ります。自動では動きません。</p>
    {x.routines.map((r, i) => <Routine key={r.id ?? `new${i}`} r={r} last={r.id && lastRun(d.routines.find((y: Row) => y.id === r.id))} up={(p) => routines.up(i, p)} drop={() => routines.drop(i)} />)}
    <button type="button" onClick={() => routines.add({ name: "", steps: "" })}>＋ ルーチンを足す</button>
    {badRoutine && <p className="hint">ルーチンには、名前と手順が必要です。</p>}
    <h2>ルール</h2><p className="hint">どの作業でも守る決まりです。集める範囲、書き方、使わない情報源など。</p>
    {ruled ? <label className="stack">AIに守ってほしいこと<textarea rows={14} maxLength={10_000} value={x.guide} onChange={(e) => set({ ...x, guide: e.target.value })} /></label> : <button type="button" onClick={() => setRuled(true)}>＋ ルールを書く</button>}
    <p className="hint">ここに書いたことは、参加者がつないだAIにも渡ります。パスワードなどは書かないでください。</p>
    <footer><button className="primary" disabled={busy || !dirty || badGoal || badRoutine}>保存</button></footer></form>;
}

function Routine({ r, last, up, drop }: { r: Row; last?: string; up: (p: Row) => void; drop: () => void }) {
  const [open, setOpen] = useState(!r.id);
  return <details className="part" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary><span>{r.name || "新しいルーチン"}{last && <small>{last}</small>}</span><button type="button" onClick={(e) => (e.preventDefault(), drop())}>外す</button></summary><div>
    <label className="stack">名前<input value={r.name} maxLength={60} placeholder="例：日々の更新" onChange={(e) => up({ name: e.target.value })} /></label>
    <label className="stack">手順<textarea rows={12} maxLength={5000} value={r.steps} onChange={(e) => up({ steps: e.target.value })} /></label></div></details>;
}

function Goal({ r, tables, up, drop }: { r: Row; tables: Opt[]; up: (p: Row) => void; drop: () => void }) {
  const db = useDb();
  const t = db.schema.tables.find((x: Row) => x.key === r.table);
  const filters: Row[] = r.filters ?? [];
  const setF = (xs: Row[]) => up({ filters: xs.length ? xs : undefined });
  const [open, setOpen] = useState(!r.id);
  useEffect(() => { if (!r.name) setOpen(true); }, [r.name]);
  return <details className="part" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary><span>{r.name || "新しいゴール"}</span><button type="button" onClick={(e) => (e.preventDefault(), drop())}>外す</button></summary><div>
    <label className="stack">名前<input value={r.name} maxLength={60} placeholder="例：2025年以降の要約" onChange={(e) => up({ name: e.target.value })} /></label>
    <Pick label="テーブル" none={null} v={r.table} opts={tables} set={(table) => up({ table, filters: undefined, require: [] })} />
    {t && <><fieldset><legend>対象を絞る（なければ全件）</legend>{filters.map((f, i) => { const d = t.fields.find((y: Row) => y.id === f.field); const set = (p: Row) => setF(filters.map((y, k) => (k === i ? { ...y, ...p } : y))); const bare = ["empty", "not_empty"].includes(f.op); return <div className="rowline" key={i}>
      <select aria-label="項目" value={f.field} onChange={(e) => set({ field: e.target.value, value: "" })}>{[["title", "名前"] as Opt, ...requireOpts(db.schema, t).slice(COLUMNS.length)].map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
      <select aria-label="比べ方" value={f.op} onChange={(e) => set({ op: e.target.value })}>{!OPS.some(([k]) => k === f.op) && <option value={f.op}>（AIが決めた条件）</option>}{OPS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
      {!bare && (d?.type === "select" && !Array.isArray(f.value) ? <select aria-label="値" required value={f.value ?? ""} onChange={(e) => set({ value: e.target.value })}><option value="">選ぶ</option>{d.config.options?.map((o: Row) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
        : Array.isArray(f.value) ? <span>{f.value.map((v: string) => d?.config.options?.find((o: Row) => o.id === v)?.name ?? v).join("、")}</span>
        : d?.type === "boolean" ? <select aria-label="値" required value={String(f.value ?? "")} onChange={(e) => set({ value: e.target.value })}><option value="">選ぶ</option><option value="true">はい</option><option value="false">いいえ</option></select>
        : <input aria-label="値" required value={String(f.value ?? "")} placeholder={d?.type === "date" ? "2025-01-01" : undefined} onChange={(e) => set({ value: e.target.value })} />)}
      <button type="button" onClick={() => setF(filters.filter((_, k) => k !== i))}>外す</button></div>; })}
      <button type="button" onClick={() => setF([...filters, { field: "title", op: "contains", value: "" }])}>＋ 絞り込みを足す</button></fieldset>
      <Many label="埋まっているべき項目" v={r.require} opts={requireOpts(db.schema, t)} set={(require) => up({ require })} /></>}
    <label className="stack">進め方（任意）<textarea rows={r.how?.length > 200 ? 10 : 3} value={r.how ?? ""} maxLength={3000} onChange={(e) => up({ how: e.target.value || undefined })} /></label></div></details>;
}
