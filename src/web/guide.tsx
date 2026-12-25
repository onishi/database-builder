import { useEffect, useState } from "react";
import { A, op, relationsFor, State, useAct, useDb, useLoad, useUnsaved, type Row } from "./lib";
import { Many, Pick } from "./design";

type Opt = [string, string];
const COLUMNS: Opt[] = [["summary", "短い説明"], ["body", "本文"], ["reading", "ふりがな"]];
const OPS: Opt[] = [["eq", "が次と同じ"], ["neq", "が次と違う"], ["contains", "が次を含む"], ["gte", "が次以上・以降"], ["lte", "が次以下・以前"], ["empty", "が空"], ["not_empty", "が入っている"]];

/** 運用の手引きと、完成の条件。編集者は見るだけで、変えられるのは所有者 */
export function GuidePage() {
  const db = useDb();
  const [at, setAt] = useState<{ rule?: string; skipped?: boolean }>({});
  const s = useLoad(() => op("get_todo", { database_id: db.id, limit: 50, ...at }), [db.id, at.rule, at.skipped]);
  return <div className="guide"><h1>手引きと残り</h1>
    <p className="hint">つないだAIに渡す、このデータベースの決まりです。AIは定義と一緒に手引きを読み、登録のたびに残りの件数を受け取ります。</p>
    <State s={s}>{s.data && <><Remaining d={s.data} at={at} setAt={setAt} reload={s.reload} />
      {db.schema.role === "owner" ? <Form key={JSON.stringify([s.data.guide, s.data.rules.map(({ total: _t, remaining: _r, skipped: _s, ...r }: Row) => r)])} d={s.data} reload={s.reload} /> : <section className="panel"><h2>手引き</h2>{s.data.guide ? <p style={{ whiteSpace: "pre-wrap" }}>{s.data.guide}</p> : <p className="empty">まだありません。</p>}<p className="hint">変えられるのは所有者だけです。</p></section>}</>}</State></div>;
}

const requireOpts = (s: Row, t: Row): Opt[] => [...COLUMNS, ...t.fields.map((f: Row) => [f.id, f.name] as Opt), ...relationsFor(s, t).map((x) => [`${x.rel.id}:${x.dir}`, x.label] as Opt)];

function Remaining({ d, at, setAt, reload }: { d: Row; at: { rule?: string; skipped?: boolean }; setAt: (x: { rule?: string; skipped?: boolean }) => void; reload: () => Promise<void> }) {
  const db = useDb();
  const { act, busy } = useAct();
  if (!d.rules.length) return <section className="panel"><h2>残り</h2><p className="empty">完成の条件を決めると、足りないレコードをここで数えます。</p></section>;
  const now = d.rules.find((r: Row) => r.id === d.rule);
  const table = now && db.schema.tables.find((t: Row) => t.key === now.table);
  const names = new Map(table ? requireOpts(db.schema, table) : []);
  const skip = (ids: string[], p: Row, done: string) => act("skip_todo", { database_id: db.id, rule: d.rule, ids, ...p }, { done, after: reload });
  return <section className="panel"><h2>残り</h2>
    <table className="grid"><thead><tr><th>完成の条件</th><th>対象</th><th>残り</th><th>対象外</th></tr></thead><tbody>{d.rules.map((r: Row) => <tr key={r.id}><th scope="row">{r.name}{r.problem && <p className="err">{r.problem}</p>}</th>{r.problem ? <td colSpan={3} /> : <><td>{r.total}</td>
      <td>{r.remaining ? <button aria-pressed={d.rule === r.id && !at.skipped} onClick={() => setAt({ rule: r.id })}>{r.remaining}件</button> : "なし"}</td><td>{r.skipped ? <button aria-pressed={d.rule === r.id && !!at.skipped} onClick={() => setAt({ rule: r.id, skipped: true })}>{r.skipped}件</button> : "なし"}</td></>}</tr>)}</tbody></table>
    {d.items.length > 0 && <><h3>{now.name}：{at.skipped ? "対象外" : "残り"}{d.next_cursor && "（先頭の50件）"}</h3>
      <ul className="todo">{d.items.map((x: Row) => <li key={x.id}><div><A href={`${db.base}/edit/r/${x.id}`}>{x.title}</A><small>{at.skipped ? x.reason : <>{x.missing.map((k: string) => names.get(k) ?? k).join("、")}{x.tried && `（${x.tried}）`}</>}</small></div>
        {at.skipped ? <button disabled={busy} onClick={() => void skip([x.id], { undo: true }, "対象に戻しました")}>対象に戻す</button> : <button disabled={busy} onClick={() => { const reason = prompt(`「${x.title}」を対象から外す理由`)?.trim(); if (reason) void skip([x.id], { reason }, "対象から外しました"); }}>対象から外す</button>}</li>)}</ul></>}
  </section>;
}

function Form({ d, reload }: { d: Row; reload: () => Promise<void> }) {
  const db = useDb();
  const { act, busy } = useAct();
  const first = () => ({ guide: d.guide as string, rules: d.rules.map((r: Row) => ({ id: r.id, name: r.name, table: r.table ?? "", how: r.how, filters: r.filters, require: r.require })) as Row[] });
  const [x, set] = useState(first);
  const dirty = JSON.stringify(x) !== JSON.stringify(first());
  useUnsaved(dirty);
  const tables: Opt[] = db.schema.tables.map((t: Row) => [t.key, t.name]);
  const up = (i: number, p: Row) => set({ ...x, rules: x.rules.map((r, k) => (k === i ? { ...r, ...p } : r)) });
  const bad = x.rules.some((r) => !r.name.trim() || !r.table || !r.require.length);
  return <form className="panel" onSubmit={(e) => { e.preventDefault(); void act("update_guide", { database_id: db.id, guide: x.guide, rules: JSON.parse(JSON.stringify(x.rules)) }, { done: "手引きを保存しました", after: reload }); }}>
    <h2>手引き</h2><label className="stack">AIに守ってほしいこと<textarea rows={14} maxLength={10_000} value={x.guide} onChange={(e) => set({ ...x, guide: e.target.value })} /><small>目的、集める範囲、書き方、使わない情報源、更新の手順など。参加者がつないだAIにも渡るので、パスワードなどは書かないでください。</small></label>
    <h2>完成の条件</h2>{x.rules.map((r, i) => <Rule key={r.id ?? i} r={r} tables={tables} up={(p) => up(i, p)} drop={() => set({ ...x, rules: x.rules.filter((_, k) => k !== i) })} />)}
    <button type="button" onClick={() => set({ ...x, rules: [...x.rules, { name: "", table: tables[0]?.[0] ?? "", require: [] }] })}>＋ 条件を足す</button>
    {bad && <p className="hint">条件には、名前と、埋まっているべき項目が必要です。</p>}
    <footer><button className="primary" disabled={busy || !dirty || bad}>保存</button></footer></form>;
}

function Rule({ r, tables, up, drop }: { r: Row; tables: Opt[]; up: (p: Row) => void; drop: () => void }) {
  const db = useDb();
  const t = db.schema.tables.find((x: Row) => x.key === r.table);
  const filters: Row[] = r.filters ?? [];
  const setF = (xs: Row[]) => up({ filters: xs.length ? xs : undefined });
  const [open, setOpen] = useState(!r.id);
  useEffect(() => { if (!r.name) setOpen(true); }, [r.name]);
  return <details className="part" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary><span>{r.name || "新しい条件"}</span><button type="button" onClick={(e) => (e.preventDefault(), drop())}>外す</button></summary><div>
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
    <label className="stack">埋め方（任意）<input value={r.how ?? ""} maxLength={500} onChange={(e) => up({ how: e.target.value || undefined })} /></label></div></details>;
}
