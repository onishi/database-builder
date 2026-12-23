/** まとめて入力する画面：一覧の貼り付け、表での編集、CSV */
import { useEffect, useMemo, useState, type ClipboardEvent } from "react";
import { A, Dialog, op, tableOf, useAct, useDb, useToast, useUnsaved, type Row } from "./lib";
import { parseList, parseTable, toCsv, unguard } from "../shared/paste";

/** 1行1件の一覧を、相手のテーブルと照合してから、つながりの下書きに足す */
export function PasteDialog({ rel, other, onAdd, onClose }: { rel: Row; other: Row; onAdd: (xs: { to?: string; to_title?: string; title: string; values: Row }[]) => void; onClose: () => void }) {
  const db = useDb();
  const toast = useToast();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const targets = rel.fields.filter((f: Row) => ["text", "select", "boolean"].includes(f.type));
  const [head, setHead] = useState<string>("");
  const headings = [...new Set((rows ?? []).map((r) => r.heading).filter(Boolean))] as string[];
  const check = async () => {
    const lines = parseList(text);
    if (!lines.length) return;
    if (lines.length > 300) return toast({ text: "一度に貼り付けられるのは300行までです", error: true });
    setBusy(true);
    try {
      const { results } = await op("match_titles", { database_id: db.id, table: other.id, titles: lines.map((l) => l.title) });
      setRows(results.map((r: Row, i: number) => ({ ...r, heading: lines[i].heading, use: true, pick: r.status === "match" ? r.record.id : r.status === "candidates" ? "" : "new" })));
    } catch (e) { toast({ text: (e as Error).message, error: true }); } finally { setBusy(false); }
  };
  const live = (rows ?? []).filter((r) => r.use);
  const wait = live.filter((r) => !r.pick).length;
  const n = (s: string) => (rows ?? []).filter((r) => r.status === s).length;
  const f = targets.find((x: Row) => x.key === head);
  const valueOf = (h?: string) => {
    if (!f || !h) return {};
    if (f.type === "boolean") return /アンコール|encore|^w?en\b/i.test(h) ? { [f.key]: "true" } : {};
    if (f.type === "select") { const o = f.config.options.find((x: Row) => x.name === h); return o ? { [f.key]: f.config.multiple ? [o.name] : o.name } : {}; }
    return { [f.key]: h };
  };
  const set = (i: number, p: Row) => setRows(rows!.map((r, j) => (i === j ? { ...r, ...p } : r)));
  return (
    <Dialog title={`${rel.name}をまとめて貼り付け`} onClose={onClose} wide>
      {!rows ? <form onSubmit={(e) => { e.preventDefault(); void check(); }}><label className="stack">1行に1件ずつ貼り付けてください。番号や曲の長さは自動で外し、「アンコール」などの見出しは区分として読みます。<textarea rows={14} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={"1. Overture\n2. Anthem of the Trinity\n【アンコール】\n3. Destiny"} /></label><footer><button className="primary" disabled={busy || !text.trim()}>{busy ? "照合中…" : "照合する"}</button></footer></form>
      : <form onSubmit={(e) => { e.preventDefault(); onAdd(live.map((r) => ({ ...(r.pick === "new" ? { to_title: r.title, title: r.title } : { to: r.pick, title: [r.record, ...(r.candidates ?? [])].find((c?: Row) => c?.id === r.pick)?.title ?? r.title }), values: valueOf(r.heading) }))); }}>
        <p>一致 {n("match")}件、候補あり {n("candidates")}件、新規 {n("new")}件{wait > 0 && <strong>　候補から選んでいない行が{wait}件あります</strong>}</p>
        {headings.length > 0 && targets.length > 0 && <label className="stack">見出し（{headings.join("、")}）を入れる項目<select value={head} onChange={(e) => setHead(e.target.value)}><option value="">入れない</option>{targets.map((x: Row) => <option key={x.id} value={x.key}>{x.name}</option>)}</select></label>}
        <div className="scroll"><table className="grid paste"><tbody>{rows.map((r, i) => <tr key={i} className={!r.use ? "off" : !r.pick ? "ask" : ""}><td><input type="checkbox" aria-label={`${r.title}を入れる`} checked={r.use} onChange={(e) => set(i, { use: e.target.checked })} /></td><td>{i + 1}</td><th scope="row">{r.title}{r.heading && <small>　{r.heading}</small>}</th>
          <td>{r.status === "match" ? <span>一致：{r.record.title}</span> : <select aria-label={`${r.title}の相手`} value={r.pick} onChange={(e) => set(i, { pick: e.target.value })}>{r.status === "candidates" && <option value="">選んでください</option>}{r.candidates?.map((c: Row) => <option key={c.id} value={c.id}>{c.title}{c.summary ? `（${c.summary.slice(0, 20)}）` : ""}</option>)}<option value="new">新しく作る</option></select>}</td></tr>)}</tbody></table></div>
        <footer><button type="button" onClick={() => setRows(null)}>貼り直す</button>{wait > 0 && <button type="button" onClick={() => setRows(rows.map((r) => (r.pick ? r : { ...r, pick: "new" })))}>残りを新しく作る</button>}<button className="primary" disabled={!live.length || wait > 0}>{live.length}件を足す</button></footer></form>}
    </Dialog>
  );
}

const PER = 100;
type GridRow = { id?: string; version?: number; cells: string[]; old: string[] };
/** 表計算のように編集する。セルを選んで貼り付けると、右下へ広がる */
export function GridEdit({ t, onClose }: { t: Row; onClose: () => void }) {
  const db = useDb();
  const { act, busy } = useAct();
  const [cols, setCols] = useState<Row[]>([]);
  const [rows, setRows] = useState<GridRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [q, setQ] = useState("");
  const [find, setFind] = useState("");
  const load = async () => {
    const d = await op("read_table", { database_id: db.id, table: t.id, limit: PER, cursor: String(page * PER), query: find || undefined });
    const keep = d.columns.map((c: Row, i: number) => ({ ...c, i })).filter((c: Row) => c.kind !== "id" && c.type !== "markdown" && c.type !== "image" && c.key !== "body");
    setCols(keep);
    setTotal(d.total);
    setRows(d.rows.map((r: Row) => { const cells = keep.map((c: Row) => r.cells[c.i]); return { id: r.id, version: r.version, cells, old: cells }; }));
  };
  useEffect(() => void load(), [t.id, page, find]);
  const dirty = (rows ?? []).filter((r) => r.cells.some((c, i) => c !== r.old[i]));
  useUnsaved(dirty.length > 0);
  const blank = (): GridRow => ({ cells: cols.map(() => ""), old: cols.map(() => "") });
  const put = (r: number, c: number, block: string[][]) => setRows((cur) => {
    const next = cur!.map((x) => ({ ...x, cells: [...x.cells] }));
    block.forEach((line, i) => { while (next.length <= r + i) next.push(blank()); line.forEach((v, j) => { if (c + j < cols.length && !cols[c + j].readonly) next[r + i].cells[c + j] = unguard(v).trim(); }); });
    return next;
  });
  const paste = (e: ClipboardEvent, r: number, c: number) => {
    const s = e.clipboardData.getData("text/plain");
    if (!/[\t\n]/.test(s.trimEnd())) return;
    e.preventDefault();
    // 1列だけの複数行に含まれるカンマは、区切りではない
    put(r, c, s.includes("\t") ? parseTable(s) : s.trimEnd().split(/\r?\n/).map((x) => [x]));
  };
  const save = async () => {
    const send = dirty.map((r) => ({ id: r.id, version: r.version, cells: Object.fromEntries(cols.flatMap((c, i) => (r.cells[i] !== r.old[i] ? [[c.key, r.cells[i]]] : []))) }));
    const r = await act("write_table", { database_id: db.id, table: t.id, match: false, rows: send }, { done: `${dirty.length}行を保存しました` });
    if (r) (await load(), void db.reload());
  };
  const leave = (fn: () => void) => { if (!dirty.length || confirm("保存していない変更があります。移動しますか？")) fn(); };
  return (
    <div className="bulk"><div className="bar"><h1>{t.name}<small>　表で編集</small></h1><form onSubmit={(e) => { e.preventDefault(); leave(() => (setPage(0), setFind(q))); }}><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="絞り込んでEnter" aria-label="絞り込む" /></form><button onClick={() => leave(onClose)}>一覧に戻る</button><button className="primary" disabled={busy || !dirty.length} onClick={save}>{busy ? "保存中…" : dirty.length ? `${dirty.length}行を保存` : "保存"}</button></div>
      <p className="hint">表計算ソフトでコピーし、始めたいセルを選んで貼り付けられます。複数の相手や別名は「 | 」で区切ります。長文と画像は、1件ずつの画面で編集します。</p>
      {!rows ? <p className="empty">読み込み中…</p> : <div className="scroll sheet"><table><thead><tr>{cols.map((c) => <th key={c.key}>{c.name}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={r.id ?? `n${i}`} className={r.id ? "" : "newrow"}>{cols.map((c, j) => { const p = { "aria-label": `${i + 1}行目の${c.name}`, value: r.cells[j], className: r.cells[j] !== r.old[j] ? "ch" : "", onPaste: (e: ClipboardEvent<any>) => paste(e, i, j) }; const set = (v: string) => put(i, j, [[v]]);
        return <td key={c.key}>{(c.type === "select" && !c.multiple) || c.type === "boolean" ? <select {...p} onChange={(e) => set(e.target.value)}><option value="" />{r.cells[j] && !(c.options ?? ["はい", "いいえ"]).includes(r.cells[j]) && <option>{r.cells[j]}</option>}{(c.options ?? ["はい", "いいえ"]).map((o: string) => <option key={o}>{o}</option>)}</select> : <input {...p} readOnly={c.readonly} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, cells: x.cells.map((y, l) => (l === j ? e.target.value : y)) } : x)))} onKeyDown={(e) => { if (e.key !== "Enter" || e.nativeEvent.isComposing) return; e.preventDefault(); (e.currentTarget.closest("tr")?.nextElementSibling?.children[j]?.firstElementChild as HTMLElement | null)?.focus(); }} />}</td>; })}</tr>)}</tbody></table></div>}
      <div className="bar"><button onClick={() => setRows([...(rows ?? []), blank()])}>＋ 行</button><span>{total}件中 {total ? page * PER + 1 : 0}〜{Math.min(total, (page + 1) * PER)}件</span><button disabled={!page} onClick={() => leave(() => setPage(page - 1))}>前へ</button><button disabled={(page + 1) * PER >= total} onClick={() => leave(() => setPage(page + 1))}>次へ</button></div></div>
  );
}

export async function downloadCsv(databaseId: string, t: Row): Promise<void> {
  const out: string[][] = [];
  let cursor: string | undefined;
  do {
    const d = await op("read_table", { database_id: databaseId, table: t.id, limit: 200, cursor });
    if (!out.length) out.push(d.columns.map((c: Row) => c.name));
    out.push(...d.rows.map((r: Row) => r.cells));
    cursor = d.next_cursor;
  } while (cursor);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([toCsv(out)], { type: "text/csv" }));
  a.download = `${t.name}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const CHUNK = 200;
/** CSVか、表計算ソフトからの貼り付けを取り込む。確かめてから反映する */
export function CsvDialog({ t, onClose }: { t: Row; onClose: () => void }) {
  const db = useDb();
  const toast = useToast();
  const [rows, setRows] = useState<string[][] | null>(null);
  const [cols, setCols] = useState<Row[]>([]);
  const [map, setMap] = useState<string[]>([]);
  const [clear, setClear] = useState(false);
  const [text, setText] = useState("");
  const [plan, setPlan] = useState<Row | null>(null);
  const [busy, setBusy] = useState("");
  const read = async (s: string) => {
    const r = parseTable(s);
    if (r.length < 2) return toast({ text: "1行目に見出し、2行目からデータを入れてください", error: true });
    const { columns } = await op("read_table", { database_id: db.id, table: t.id, limit: 1 });
    const inverse = db.schema.relations.filter((x: Row) => x.to_table_id === t.id).map((x: Row) => ({ key: `${x.id}:in`, name: x.inverse_name, kind: "relation" }));
    const cs = [...columns.filter((c: Row) => !c.readonly), ...inverse];
    const norm = (x: string) => x.normalize("NFKC").trim().toLowerCase();
    setCols(cs);
    setMap(r[0].map((h) => cs.find((c) => norm(c.name) === norm(h) || c.key === h || (c.key === "title" && ["title", "タイトル", "名称"].includes(norm(h))))?.key ?? ""));
    setRows(r);
    setPlan(null);
  };
  const input = useMemo(() => (rows ?? []).slice(1).filter((r) => r.some((c) => c.trim())).map((r) => ({ cells: Object.fromEntries(map.flatMap((k, i) => { const v = unguard(r[i] ?? ""); return k && (v.trim() || clear) ? [[k, v]] : []; })) })).filter((r) => Object.keys(r.cells).length), [rows, map, clear]);
  const send = async (dry: boolean) => {
    const sum: Row = { created: 0, updated: 0, unchanged: 0, also: [] as string[], sets: [] as string[] };
    let at = 0;
    try {
      for (; at < input.length; at += CHUNK) {
        setBusy(dry ? "確かめています…" : `${at} / ${input.length} 行`);
        const r = await op("write_table", { database_id: db.id, table: t.id, rows: input.slice(at, at + CHUNK), dry_run: dry, summary: `CSVの取り込み（${t.name}）` });
        for (const k of ["created", "updated", "unchanged"]) sum[k] += r[k];
        for (const x of r.also_created ?? []) if (!sum.also.includes(`${x.table}「${x.title}」`)) sum.also.push(`${x.table}「${x.title}」`);
        if (r.change_set_id) sum.sets.push(r.change_set_id);
      }
      if (dry) return setPlan(sum);
      toast({ text: `取り込みました（新規${sum.created}件、更新${sum.updated}件）`, undo: async () => { for (const id of sum.sets.reverse()) await op("revert_changes", { database_id: db.id, change_set_id: id }); await db.reload(); toast({ text: "元に戻しました" }); } });
      onClose();
      await db.reload();
    } catch (e) {
      const m = (e as Error).message.replace(/^(\d+)行目/, (_, n) => `データの${Number(n) + at}行目`);
      toast({ text: `${!dry && at ? `${at}行目までは取り込みました。残りは取り込んでいません。` : ""}${m}`, error: true });
    } finally { setBusy(""); }
  };
  return (
    <Dialog title={`${t.name}にCSVを取り込む`} onClose={onClose} wide>
      {!rows ? <><p>CSVのファイルを選ぶか、表計算ソフトからコピーして貼り付けてください。1行目は見出しです。</p><label className="btn">ファイルを選ぶ<input type="file" hidden accept=".csv,.tsv,.txt,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const b = await f.arrayBuffer(); let s: string; try { s = new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { s = new TextDecoder("shift_jis").decode(b); } void read(s); }} /></label>
        <label className="stack">貼り付け<textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} /></label><footer><button className="primary" disabled={!text.trim()} onClick={() => read(text)}>次へ</button></footer></>
      : <><p>{rows.length - 1}行あります。列ごとに、入れる項目を確かめてください。</p>
        <div className="scroll"><table className="grid"><tbody>{rows[0].map((h, i) => <tr key={i}><th scope="row">{h || `${i + 1}列目`}</th><td><small>{rows.slice(1).map((r) => r[i]).filter(Boolean).slice(0, 2).join("、").slice(0, 60)}</small></td><td><select aria-label={`${h}を入れる項目`} value={map[i]} onChange={(e) => (setMap(map.map((x, j) => (i === j ? e.target.value : x))), setPlan(null))}><option value="">取り込まない</option>{cols.map((c) => <option key={c.key} value={c.key} disabled={map.includes(c.key) && map[i] !== c.key}>{c.name}</option>)}</select></td></tr>)}</tbody></table></div>
        <label className="check"><input type="checkbox" checked={clear} onChange={(e) => (setClear(e.target.checked), setPlan(null))} />空のセルで、今の値を消す</label>
        <p className="hint">ID か名前が同じレコードは更新し、なければ新しく作ります。</p>
        {plan && <div className="panel"><p>新規 {plan.created}件、更新 {plan.updated}件、変更なし {plan.unchanged}件</p>{plan.also.length > 0 && <p>つなぐ相手がないため新しく作るもの（{plan.also.length}件）：{plan.also.slice(0, 20).join("、")}{plan.also.length > 20 && " ほか"}</p>}</div>}
        <footer><button onClick={() => (setRows(null), setPlan(null))}>選び直す</button>{!plan ? <button className="primary" disabled={!!busy || !input.length} onClick={() => send(true)}>{busy || "確かめる"}</button> : <button className="primary" disabled={!!busy || !(plan.created + plan.updated)} onClick={() => send(false)}>{busy || "取り込む"}</button>}</footer></>}
    </Dialog>
  );
}

/** 選んだレコードの1項目を、同じ値にそろえる */
export function SetFieldDialog({ t, ids, onClose, onDone, Input }: { t: Row; ids: string[]; onClose: () => void; onDone: () => void; Input: (p: { f: Row; v: any; set: (v: any) => void; id: string }) => React.ReactNode }) {
  const db = useDb();
  const { act, busy } = useAct();
  const fields = t.fields.filter((f: Row) => f.type !== "image");
  const [k, setK] = useState<string>(fields[0]?.key ?? "");
  const empty = (f?: Row) => (f?.type === "select" && f.config.multiple ? [] : "");
  const [v, setV] = useState<any>(empty(fields[0]));
  const f = fields.find((x: Row) => x.key === k);
  if (!f) return <Dialog title="まとめて変える" onClose={onClose}><p>変えられる項目がありません。<A href={`/d/${db.id}/edit/schema`}>構造を編集</A></p></Dialog>;
  const value = v === "" || (Array.isArray(v) && !v.length) ? null : v;
  return <Dialog title={`${ids.length}件をまとめて変える`} onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); if (await act("write_records", { database_id: db.id, records: ids.map((id) => ({ id, values: { [k]: value } })) }, { done: `${ids.length}件を変えました`, after: db.reload })) onDone(); }}>
    <label className="stack">項目<select value={k} onChange={(e) => { setK(e.target.value); setV(empty(fields.find((x: Row) => x.key === e.target.value))); }}>{fields.map((x: Row) => <option key={x.id} value={x.key}>{x.name}</option>)}</select></label>
    <div className="stack">新しい値{Input({ f, v, set: setV, id: "bulk-value" })}</div><p className="hint">空にすると、{ids.length}件とも未入力に戻ります。</p><footer><button className="primary" disabled={busy}>変える</button></footer></form></Dialog>;
}

/** 今入っている値に、根拠のページと引用を付ける */
export function CitationDialog({ r, onClose, after }: { r: Row; onClose: () => void; after: () => Promise<void> }) {
  const db = useDb();
  const { act, busy } = useAct();
  const t = tableOf(db.schema, r.table)!;
  const opts: [string, string][] = [["title", "名前"], ...([["summary", "短い説明"], ["body", "本文"]] as [string, string][]).filter(([k]) => r[k]), ...t.fields.filter((f: Row) => r.values[f.key] !== undefined).map((f: Row) => [f.key, f.name] as [string, string])];
  const [d, setD] = useState<Row>({ field: opts[1]?.[0] ?? "title", url: "", title: "", trust: "general", quote: "" });
  const up = (p: Row) => setD({ ...d, ...p });
  return <Dialog title="出典を付ける" onClose={onClose}><form onSubmit={async (e) => { e.preventDefault(); const x = await act("add_citation", { database_id: db.id, record_id: r.id, field: d.field, quote: d.quote, source: { title: d.title, trust: d.trust, ...(d.url ? { url: d.url } : {}) } }, { done: "出典を付けました", after }); if (x) onClose(); }}>
    <label className="stack">根拠を付ける項目<select value={d.field} onChange={(e) => up({ field: e.target.value })}>{opts.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
    <label className="stack">ページのURL（本などの場合は空）<input type="url" value={d.url} onChange={(e) => up({ url: e.target.value })} /></label><label className="stack">資料名<input required maxLength={300} value={d.title} onChange={(e) => up({ title: e.target.value })} /></label>
    <label className="stack">信頼度<select value={d.trust} onChange={(e) => up({ trust: e.target.value })}><option value="official">公式</option><option value="general">一般</option><option value="personal">個人</option></select></label>
    <label className="stack">引用（ページの文をそのまま）<textarea required rows={3} maxLength={1000} value={d.quote} onChange={(e) => up({ quote: e.target.value })} /></label><footer><button className="primary" disabled={busy}>{busy ? "照合中…" : "照合して付ける"}</button></footer></form></Dialog>;
}
