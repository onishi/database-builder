import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { A, call, clearUnsaved, duration, imageRef, Img, navigate, op, relationsFor, State, tableOf, useAct, useDb, useLoad, useToast, useUnsaved, Value, type Row } from "./lib";
import { CitationDialog, CsvDialog, downloadCsv, GridEdit, PasteDialog, SetFieldDialog } from "./bulk";
import { LocationInput } from "./map";
import { MEDIA_SERVICES, mediaOf } from "../shared/media";
import { defaultColumns, columnName, Pager, Prose, VERIFY } from "./view";

// ---------------------------------------------------------------- レコード一覧

export function EditTable({ tableKey, newTitle }: { tableKey?: string; newTitle: string | null }) {
  const db = useDb();
  const { act } = useAct();
  const t = tableOf(db.schema, tableKey) ?? db.schema.tables[0];
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"" | "grid" | "csv" | "set">("");
  const toast = useToast();
  useEffect(() => { const h = setTimeout(() => setDq(q), 250); return () => clearTimeout(h); }, [q]);
  useEffect(() => { setSel(new Set()); setQ(""); setDq(""); setMode(""); }, [t?.id]);
  if (!t) return <p className="empty">まだテーブルがありません。{db.schema.role === "owner" && <A href={`${db.base}/edit/schema`}>構造を作る</A>}</p>;
  if (newTitle !== null) return (
    <div><h1>「{newTitle}」を作る</h1><p>どのテーブルに入れますか？</p>
      <div className="shelf">{db.schema.tables.filter((x: Row) => !x.title_template).map((x: Row) => <A key={x.id} href={`${db.base}/edit/new/${encodeURIComponent(x.key)}?title=${encodeURIComponent(newTitle)}`}><strong>{x.name}</strong></A>)}</div></div>
  );
  if (mode === "grid") return <GridEdit key={t.id} t={t} onClose={() => setMode("")} />;
  const cols = defaultColumns(db.schema, t);
  const relKey = (c: string) => relationsFor(db.schema, t).find((x) => x.rel.key === c);
  return (
    <div>
      <div className="bar"><h1>{t.name}</h1>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="絞り込む" aria-label="絞り込む" />
        {sel.size > 0 && <button onClick={() => setMode("set")}>{sel.size}件をまとめて変える</button>}
        {db.schema.role === "owner" && sel.size > 0 && <button className="danger" onClick={async () => { if (await act("delete_records", { database_id: db.id, ids: [...sel] }, { done: `${sel.size}件をごみ箱に入れました`, after: db.reload })) setSel(new Set()); }}>{sel.size}件を削除</button>}
        <A className="btn primary" href={`${db.base}/edit/new/${encodeURIComponent(t.key)}`}>追加</A></div>
      <p className="acts"><button onClick={() => setMode("grid")}>表で編集</button><button onClick={() => setMode("csv")}>CSVを取り込む</button><button onClick={() => downloadCsv(db.id, t).catch((e) => toast({ text: e.message, error: true }))}>CSVで書き出す</button></p>
      {mode === "csv" && <CsvDialog t={t} onClose={() => setMode("")} />}
      {mode === "set" && <SetFieldDialog t={t} ids={[...sel]} Input={(p) => <FieldInput key={p.f.id} {...p} />} onClose={() => setMode("")} onDone={() => (setMode(""), setSel(new Set()))} />}
      <Pager deps={[db.id, t.id, dq, db.schema]} load={(cursor) => op("search_records", { database_id: db.id, table: t.id, query: dq, cursor, limit: 100 })}
        render={(rs) => <div className="scroll"><table className="grid fold"><thead><tr><th><input type="checkbox" aria-label="すべて選ぶ" checked={rs.length > 0 && rs.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(rs.map((r) => r.id)) : new Set())} /></th><th>名前</th>{cols.map((c) => <th key={c}>{columnName(db.schema, t, c)}</th>)}</tr></thead>
          <tbody>{rs.map((r) => <tr key={r.id}><td><input type="checkbox" aria-label={`${r.title}を選ぶ`} checked={sel.has(r.id)} onChange={(e) => setSel((s) => { const n = new Set(s); e.target.checked ? n.add(r.id) : n.delete(r.id); return n; })} /></td>
            <th scope="row"><A href={`${db.base}/edit/r/${r.id}`}>{r.title}</A></th>
            {cols.map((c) => { const f = t.fields.find((x: Row) => x.key === c); return <td key={c} data-label={columnName(db.schema, t, c)}>{f ? <Value f={f} v={r.values[c]} /> : r.links.filter((l: Row) => l.relation === relKey(c)?.rel.key && l.direction === "out").map((l: Row) => l.record.title).slice(0, 4).join("、")}</td>; })}</tr>)}</tbody></table></div>} />
    </div>
  );
}

// ---------------------------------------------------------------- 1件の編集

const toInput = (f: Row, v: any): any => {
  if (v === undefined || v === null) return f.type === "select" && f.config.multiple ? [] : ["image", "media"].includes(f.type) ? [] : "";
  if (f.type === "duration") return duration(v);
  if (f.type === "datetime") return v.value;
  if (f.type === "boolean") return v ? "true" : "false";
  return f.type === "number" ? String(v) : v;
};
const fromInput = (v: any) => (v === "" || (Array.isArray(v) && !v.length) ? null : v);

/** 画像。手元のファイルを送る、URLのまま持つ、URLからコピーを保存する、の3通り */
function ImageInput({ id, v, set, multiple }: { id: string; v: Row[]; set: (v: Row[]) => void; multiple: boolean }) {
  const db = useDb();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (x) { toast({ text: (x as Error).message, error: true }); } finally { setBusy(false); } };
  const copy = async (from: string) => (await op("add_image", { database_id: db.id, url: from })).asset_id as string;
  const add = (x: Row) => { set([...v.filter((y) => imageRef(y) !== imageRef(x)), { ...x, alt: "" }]); setUrl(""); };
  const link = () => {
    const u = URL.parse(url.trim());
    if (u?.protocol === "https:") add({ url: u.href });
    else toast({ text: u?.protocol === "http:" ? "http:// の画像は表示できません。「コピーを保存」を使ってください" : "https:// で始まる、画像そのもののURLを入れてください", error: true });
  };
  return (
    <div className="imgs" id={id}>
      {v.map((x, i) => <figure key={imageRef(x)}><Img of={imageRef(x)} alt={x.alt} /><input value={x.alt} placeholder="画像の説明" aria-label="画像の説明" onChange={(e) => set(v.map((y, j) => (i === j ? { ...y, alt: e.target.value } : y)))} />
        {x.url && <small title={x.url}>{new URL(x.url).hostname} の画像</small>}
        {x.url && <button type="button" disabled={busy} onClick={() => run(async () => { const asset = await copy(x.url); set(v.map((y, j) => (i === j ? { asset, alt: y.alt } : y))); })}>コピーを保存</button>}
        <button type="button" onClick={() => set(v.filter((_, j) => j !== i))}>外す</button></figure>)}
      {(multiple || !v.length) && <div className="addimg">
        <label className="btn">{busy ? "処理中…" : "ファイルを選ぶ"}<input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/avif" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void run(async () => add({ asset: (await call(`/api/files/${db.id}`, { method: "POST", body: file })).asset_id })); }} /></label>
        <div className="row"><input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" placeholder="https://… 画像のURL" aria-label="画像のURL" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (url.trim()) link(); } }} />
          <button type="button" disabled={busy || !url.trim()} onClick={link}>URLのまま使う</button><button type="button" disabled={busy || !url.trim()} onClick={() => run(async () => add({ asset: await copy(url.trim()) }))}>コピーを保存</button></div>
        <p className="hint">「URLのまま」は元のサイトから直接表示します。元の画像が消えると見られなくなり、見る人の接続元が元のサイトに伝わります。</p></div>}
    </div>);
}

/** 音楽や動画。貼ったURLを、その場でサービスと照らし合わせる */
function MediaInput({ id, v, set }: { id: string; v: Row[]; set: (v: Row[]) => void }) {
  const toast = useToast();
  const [url, setUrl] = useState("");
  const add = (raw = url) => {
    const m = mediaOf(raw);
    if (!m) return toast({ text: `再生できるURLではありません。${MEDIA_SERVICES}の、曲や動画などのURLを入れてください`, error: true });
    set([...v.filter((x) => x.url !== m.url), { url: m.url, title: "" }]);
    setUrl("");
  };
  return (
    <div className="medias" id={id}>
      {v.map((x, i) => <div className="row" key={x.url}><small title={x.url}>{mediaOf(x.url)?.service}</small><input value={x.title ?? ""} placeholder="曲名など（なくてもよい）" aria-label={`${x.url} の名前`} onChange={(e) => set(v.map((y, j) => (i === j ? { ...y, title: e.target.value } : y)))} />
        <button type="button" aria-label="上へ" disabled={!i} onClick={() => set(v.map((y, j) => (j === i - 1 ? x : j === i ? v[i - 1] : y)))}>↑</button><button type="button" onClick={() => set(v.filter((_, j) => j !== i))}>外す</button></div>)}
      <div className="row"><input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" placeholder={`https://… ${MEDIA_SERVICES}のURL`} aria-label="音楽や動画のURL" onBlur={() => mediaOf(url) && add()}
        onPaste={(e) => { const raw = e.clipboardData.getData("text"); if (!url && mediaOf(raw)) { e.preventDefault(); add(raw); } }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (url.trim()) add(); } }} />
        <button type="button" disabled={!url.trim()} onClick={() => add()}>足す</button></div>
    </div>);
}

export function FieldInput({ f, v, set, id }: { f: Row; v: any; set: (v: any) => void; id: string }) {
  switch (f.type) {
    case "markdown": return <MarkdownInput id={id} v={v} set={set} />;
    case "boolean": return <select id={id} value={v} onChange={(e) => set(e.target.value)}><option value="">未入力</option><option value="true">{f.config.true_label || "はい"}</option><option value="false">{f.config.false_label || "いいえ"}</option></select>;
    case "select": return f.config.multiple
      ? <div className="checks" id={id}>{(f.config.options ?? []).map((o: Row) => <label key={o.id}><input type="checkbox" checked={v.includes(o.name)} onChange={(e) => set(e.target.checked ? [...v, o.name] : v.filter((x: string) => x !== o.name))} />{o.name}</label>)}</div>
      : <select id={id} value={v} onChange={(e) => set(e.target.value)}><option value="">未入力</option>{(f.config.options ?? []).map((o: Row) => <option key={o.id}>{o.name}</option>)}</select>;
    case "image": return <ImageInput id={id} v={v} set={set} multiple={!!f.config.multiple} />;
    case "media": return <MediaInput id={id} v={v} set={set} />;
    case "location": return <LocationInput id={id} v={v} set={set} />;
    case "datetime": return <input id={id} type="datetime-local" value={v} onChange={(e) => set(e.target.value)} />;
    default: return <input id={id} value={v} onChange={(e) => set(e.target.value)} inputMode={f.type === "number" ? "decimal" : f.type === "url" ? "url" : undefined}
      placeholder={({ date: "2008、2008-05、2008-05-02", duration: "4:05 か 2:05:00", url: "https://" } as Row)[f.type]} />;
  }
}

function MarkdownInput({ id, v, set, recordId, rows = 6 }: { id: string; v: string; set: (v: string) => void; recordId?: string; rows?: number }) {
  const db = useDb();
  const [html, setHtml] = useState<string | null>(null);
  return (
    <div className="md">
      <div className="tabs"><button type="button" aria-current={html === null ? "page" : undefined} onClick={() => setHtml(null)}>書く</button><button type="button" aria-current={html !== null ? "page" : undefined} onClick={async () => setHtml((await op("render_markdown", { database_id: db.id, text: v, record_id: recordId })).html)}>プレビュー</button></div>
      {html === null ? <textarea id={id} rows={rows} value={v} onChange={(e) => set(e.target.value)} placeholder="Markdownで書けます。登録済みの名前は自動でリンクになります。[[名前]] で明示もできます。```mermaid で図も、URLだけの行で音楽や動画のプレイヤーも書けます。" /> : <div className="preview"><Prose html={html || "<p>（空）</p>"} /></div>}
    </div>
  );
}

/** 相手を検索して選ぶ。なければその場で作る */
function Picker({ table, onPick }: { table: Row; onPick: (x: { to?: string; to_title?: string; title: string }) => void }) {
  const db = useDb();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const h = setTimeout(async () => { const r = await op("search_records", { database_id: db.id, table: table.id, query: q, limit: 12 }).catch(() => ({ records: [] })); if (live) setHits(r.records); }, 200);
    return () => ((live = false), clearTimeout(h));
  }, [q, open]);
  const pick = (x: { to?: string; to_title?: string; title: string }) => (onPick(x), setQ(""), setOpen(false));
  const exact = hits.some((h) => h.title === q.trim());
  return (
    <div className="picker" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <input value={q} placeholder={`${table.name}を探して追加`} aria-label={`${table.name}を探して追加`} onFocus={() => setOpen(true)} onChange={(e) => (setQ(e.target.value), setOpen(true))}
        onKeyDown={(e) => { if (e.key !== "Enter" || e.nativeEvent.isComposing) return; e.preventDefault(); if (!q.trim()) return; const h = hits.find((x) => x.title === q.trim()); if (h) pick({ to: h.id, title: h.title }); else if (!table.title_template) pick({ to_title: q.trim(), title: q.trim() }); }} />
      {open && <ul>{hits.map((h) => <li key={h.id}><button type="button" onClick={() => pick({ to: h.id, title: h.title })}>{h.title}<small>{h.summary}</small></button></li>)}
        {q.trim() && !exact && !table.title_template && <li><button type="button" onClick={() => pick({ to_title: q.trim(), title: q.trim() })}>＋「{q.trim()}」を新しく作る</button></li>}
        {!hits.length && !q.trim() && <li className="none">名前を入力してください</li>}</ul>}
    </div>
  );
}

interface LinkDraft { k: string; relation_id?: string; to?: string; to_title?: string; title: string; values: Row; removed?: boolean }

export function EditRecord({ id, tableKey, initialTitle = "" }: { id?: string; tableKey?: string; initialTitle?: string }) {
  const db = useDb();
  const s = useLoad(async () => (id ? (await op("get_records", { database_id: db.id, ids: [id] })).records[0] ?? { gone: true } : { isNew: true }), [db.id, id]);
  if (s.data?.gone) return <p className="empty">レコードが見つからないか、削除されています。</p>;
  return <State s={s}>{s.data && <RecordForm key={(s.data.id ?? "new") + (s.data.version ?? "")} r={s.data.isNew ? undefined : s.data} table={tableOf(db.schema, s.data.table ?? tableKey)} initialTitle={initialTitle} reload={s.reload} />}</State>;
}

function RecordForm({ r, table: t, initialTitle, reload }: { r?: Row; table?: Row; initialTitle: string; reload: () => Promise<void> }) {
  const db = useDb();
  const { act, busy } = useAct();
  const rels = useMemo(() => (t ? relationsFor(db.schema, t) : []), [db.schema, t]);
  const first = useMemo(() => ({
    title: r?.title ?? initialTitle, reading: r?.reading ?? "", summary: r?.summary ?? "", body: r?.body ?? "", aliases: (r?.aliases ?? []).map((a: Row) => (a.autolink ? a.name : `-${a.name}`)).join("\n"), autolink: r?.autolink ?? true,
    values: Object.fromEntries((t?.fields ?? []).map((f: Row) => [f.key, toInput(f, r?.values[f.key])])) as Row,
    links: Object.fromEntries(rels.map((x) => [x.rel.id + x.dir, (r?.links ?? []).filter((l: Row) => l.relation === x.rel.key && l.direction === x.dir).map((l: Row) => ({ k: l.relation_id, relation_id: l.relation_id, title: l.record.title, to: l.record.id, values: Object.fromEntries(x.rel.fields.map((f: Row) => [f.key, toInput(f, l.values[f.key])])) }))])) as Record<string, LinkDraft[]>,
  }), []);
  const [d, setD] = useState(first);
  const dirty = JSON.stringify(d) !== JSON.stringify(first);
  useUnsaved(dirty);
  const [pasting, setPasting] = useState("");
  const [citing, setCiting] = useState(false);
  const drag = useRef<{ rel: string; i: number } | null>(null);
  if (!t) return <p className="empty">テーブルが見つかりません。</p>;
  const set = (p: Partial<typeof d>) => setD((x) => ({ ...x, ...p }));
  const setLinks = (k: string, fn: (l: LinkDraft[]) => LinkDraft[]) => setD((x) => ({ ...x, links: { ...x.links, [k]: fn(x.links[k]) } }));
  const move = (k: string, from: number, to: number) => setLinks(k, (l) => { const n = [...l]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return n; });

  const save = async () => {
    const values: Row = {};
    for (const f of t.fields) if (JSON.stringify(d.values[f.key]) !== JSON.stringify(first.values[f.key])) values[f.key] = fromInput(d.values[f.key]);
    const links: Row[] = [];
    for (const x of rels) {
      const k = x.rel.id + x.dir;
      const [now, old] = [d.links[k], first.links[k]];
      const live = now.filter((l) => !l.removed);
      const moved = x.rel.ordered && x.dir === "out" && (live.length !== old.length || live.some((l, i) => l.k !== old[i].k));
      const base = { relation: x.rel.key, direction: x.dir };
      for (const l of now.filter((l) => l.removed && l.relation_id)) links.push({ ...base, relation_id: l.relation_id, remove: true });
      live.forEach((l, i) => {
        const before = old.find((o) => o.k === l.k);
        const vals = Object.fromEntries(Object.entries(l.values).filter(([f, v]) => JSON.stringify(v) !== JSON.stringify(before?.values[f] ?? "")).map(([f, v]) => [f, fromInput(v)]).filter(([, v]) => before || v !== null));
        const position = moved ? { position: i + 1 } : {};
        if (l.relation_id) (moved || Object.keys(vals).length) && links.push({ ...base, relation_id: l.relation_id, ...position, values: vals });
        else links.push({ ...base, to: l.to, to_title: l.to_title, ...position, values: vals });
      });
    }
    const aliases = d.aliases.split("\n").map((a: string) => a.trim()).filter((a: string) => a && a !== "-").map((a: string) => (a.startsWith("-") ? { name: a.slice(1).trim(), autolink: false } : { name: a, autolink: true }));
    const res = await act("write_records", { database_id: db.id, records: [{
      ...(r ? { id: r.id, expected_version: r.version } : { table: t.id }), ...(t.title_template ? {} : { title: d.title }), reading: d.reading, summary: d.summary, ...(d.body !== first.body ? { body: d.body } : {}), aliases, autolink: d.autolink, values, links,
    }] }, { done: "保存しました" });
    if (!res) return;
    clearUnsaved();
    void db.reload();
    if (r) await reload();
    else navigate(`${db.base}/edit/r/${res.records[0].id}`, true);
  };
  const fieldRow = (label: string, input: ReactNode, o: { id?: string; hint?: ReactNode; by?: string } = {}) => (
    <div className="field"><label htmlFor={o.id}>{label}{o.by && o.by !== "human" && <span className="by" title="AIが入力した値です。直すと人の値として守られます">AI</span>}</label><div>{input}{o.hint && <p className="hint">{o.hint}</p>}</div></div>
  );
  const others = (r?.citations ?? []).filter((c: Row) => !c.adopted && c.value !== null);
  return (
    <><form className="form" onSubmit={(e) => (e.preventDefault(), void save())} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); void save(); } }}>
      <div className="bar sticky"><h1>{r ? r.title : `${t.name}を追加`}</h1>
        {r && <A className="btn" href={`${db.base}/r/${r.id}`}>見る</A>}
        {r && <A className="btn" href={`${db.base}/edit/history?target=${r.id}`}>履歴</A>}
        {r && <button type="button" disabled={dirty} title={dirty ? "先に保存してください" : undefined} onClick={() => setCiting(true)}>出典を付ける</button>}
        {r && db.schema.role === "owner" && <button type="button" className="danger" onClick={async () => { if (await act("delete_records", { database_id: db.id, ids: [r.id] }, { done: "ごみ箱に入れました", after: db.reload })) (clearUnsaved(), navigate(`${db.base}/edit/t/${encodeURIComponent(t.key)}`)); }}>削除</button>}
        <button className="primary" disabled={busy || (!!r && !dirty)}>{busy ? "保存中…" : "保存"}</button></div>
      {t.title_template ? fieldRow("名前", <p className="auto">{r?.title ?? "つながりから自動で付きます"}</p>) : fieldRow("名前", <input id="title" required value={d.title} onChange={(e) => set({ title: e.target.value })} autoFocus={!r} />, { id: "title", by: r?.origins.title })}
      {fieldRow("短い説明", <input id="summary" value={d.summary} maxLength={500} onChange={(e) => set({ summary: e.target.value })} />, { id: "summary", by: r?.origins.summary })}
      {t.fields.map((f: Row) => <div key={f.id}>{fieldRow(f.name + (f.required ? "（必須）" : ""), <FieldInput id={f.id} f={f} v={d.values[f.key]} set={(v) => setD((x) => ({ ...x, values: { ...x.values, [f.key]: v } }))} />, { id: f.id, hint: <>{f.description}{others.filter((c: Row) => c.field === f.key).map((c: Row) => <Candidate key={c.id} c={c} f={f} dirty={dirty} after={reload} />)}</>, by: r?.origins[f.key] })}</div>)}
      {rels.map((x) => {
        const k = x.rel.id + x.dir;
        const items = d.links[k] ?? [];
        const single = x.dir === "out" ? x.rel.to_single : x.rel.from_single;
        const ordered = x.rel.ordered && x.dir === "out";
        const alive = items.filter((l) => !l.removed);
        return <div key={k}>{fieldRow(x.label + (x.rel.required && x.dir === "out" ? "（必須）" : ""), <div className="linkedit">
          <ol className={ordered ? "num" : ""}>{items.map((l, i) => !l.removed && (
            <li key={l.k} draggable={ordered} onDragStart={() => (drag.current = { rel: k, i })} onDragOver={(e) => drag.current?.rel === k && e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (drag.current?.rel === k) move(k, drag.current.i, i); drag.current = null; }}>
              <span className="name">{l.title}{!l.relation_id && <em>{l.to ? "追加" : "新しく作る"}</em>}</span>
              {x.rel.fields.map((f: Row) => <label key={f.id} className="mini">{f.name}<FieldInput id={l.k + f.id} f={f} v={l.values[f.key]} set={(v) => setLinks(k, (ls) => ls.map((y) => (y.k === l.k ? { ...y, values: { ...y.values, [f.key]: v } } : y)))} /></label>)}
              {ordered && <><button type="button" aria-label="上へ" disabled={i === 0} onClick={() => move(k, i, i - 1)}>↑</button><button type="button" aria-label="下へ" disabled={i === items.length - 1} onClick={() => move(k, i, i + 1)}>↓</button></>}
              <button type="button" onClick={() => setLinks(k, (ls) => (l.relation_id ? ls.map((y) => (y.k === l.k ? { ...y, removed: true } : y)) : ls.filter((y) => y.k !== l.k)))}>外す</button>
            </li>))}</ol>
          {(!single || !alive.length) && <Picker table={x.other} onPick={(p) => setLinks(k, (ls) => [...ls, { k: crypto.randomUUID(), ...p, values: Object.fromEntries(x.rel.fields.map((f: Row) => [f.key, toInput(f, undefined)])) }])} />}
          {!single && !x.other.title_template && <button type="button" onClick={() => setPasting(k)}>まとめて貼り付け</button>}
          {pasting === k && <PasteDialog rel={{ ...x.rel, name: x.label }} other={x.other} onClose={() => setPasting("")} onAdd={(xs) => { setLinks(k, (ls) => [...ls, ...xs.map((p) => ({ k: crypto.randomUUID(), ...p, values: { ...Object.fromEntries(x.rel.fields.map((f: Row) => [f.key, toInput(f, undefined)])), ...p.values } }))]); setPasting(""); }} />}
        </div>)}</div>;
      })}
      {fieldRow("本文", <MarkdownInput id="body" rows={14} v={d.body} set={(body) => set({ body })} recordId={r?.id} />, { id: "body", by: r?.origins.body })}
      <details className="field-more"><summary>別名・ふりがな・自動リンク</summary>
        {fieldRow("別名", <textarea id="aliases" rows={3} value={d.aliases} onChange={(e) => set({ aliases: e.target.value })} />, { id: "aliases", hint: "1行に1つ。先頭に - を付けると、その別名は自動リンクに使いません" })}
        {fieldRow("ふりがな", <input id="reading" value={d.reading} onChange={(e) => set({ reading: e.target.value })} />, { id: "reading" })}
        {fieldRow("自動リンク", <label className="check"><input type="checkbox" checked={d.autolink} onChange={(e) => set({ autolink: e.target.checked })} />ほかの記事に名前が出てきたらリンクする</label>)}
      </details>
    </form>
    {citing && r && <CitationDialog r={r} onClose={() => setCiting(false)} after={reload} />}</>
  );
}
function Candidate({ c, f, dirty, after }: { c: Row; f: Row; dirty: boolean; after: () => Promise<void> }) {
  const db = useDb();
  const { act } = useAct();
  return <span className="cand">別の値：<Value f={f} v={c.value} />（{c.source.title}・{VERIFY[c.verification]}）{c.verification !== "mismatch" && <button type="button" disabled={dirty} title={dirty ? "先に保存してください" : undefined} onClick={() => act("adopt_citation", { database_id: db.id, citation_id: c.id }, { done: "値を切り替えました", after })}>この値にする</button>}</span>;
}
