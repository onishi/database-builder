import { useState } from "react";
import { A, Ext, Dialog, navigate, op, relationsFor, State, tableOf, TYPE_NAMES, useAct, useDb, useLoad, useToast, when, type Row } from "./lib";
import { KINDS, Many, ViewOptions, ViewPreview } from "./design";

const Check = ({ label, v, set, hint }: { label: string; v: boolean; set: (b: boolean) => void; hint?: string }) => <label className="check"><input type="checkbox" checked={v} onChange={(e) => set(e.target.checked)} />{label}{hint && <small>{hint}</small>}</label>;
const Text = ({ label, v, set, hint, ...p }: { label: string; v: string; set: (s: string) => void; hint?: string; required?: boolean; placeholder?: string; autoFocus?: boolean }) => <label className="stack">{label}<input value={v} onChange={(e) => set(e.target.value)} {...p} />{hint && <small>{hint}</small>}</label>;

// ---------------------------------------------------------------- 構造

export function SchemaPage() {
  const db = useDb();
  const { act } = useAct();
  const [dlg, setDlg] = useState<{ kind: "table" | "field" | "relation"; item?: Row; owner?: Row; isRel?: boolean } | null>(null);
  const s = db.schema;
  const ops = async (operations: Row[], done: string) => { const r = await act("update_schema", { database_id: db.id, operations }, { done, after: db.reload }); if (r) setDlg(null); };
  const del = async (id: string, name: string, n?: number) => { if (confirm(`「${name}」を削除しますか？${n ? `${n}件のレコードも見えなくなります。` : ""}ごみ箱から戻せます。`)) (await act("delete_schema_items", { database_id: db.id, ids: [id] }, { done: `「${name}」を削除しました`, after: db.reload })) && setDlg(null); };
  const shift = (list: Row[], i: number, d: number) => { const ids = list.map((x) => x.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; void ops([{ op: "reorder", ids }], "並べ替えました"); };
  const fields = (owner: Row, isRel: boolean) => (
    <table className="grid"><tbody>{owner.fields.map((f: Row, i: number) => <tr key={f.id}><th scope="row"><button className="link" onClick={() => setDlg({ kind: "field", item: f, owner, isRel })}>{f.name}</button></th><td>{TYPE_NAMES[f.type]}{f.config.multiple && "・複数"}{f.config.unique && "・重複禁止"}{f.required && "・必須"}</td><td className="act"><button aria-label="上へ" disabled={!i} onClick={() => shift(owner.fields, i, -1)}>↑</button><button aria-label="下へ" disabled={i === owner.fields.length - 1} onClick={() => shift(owner.fields, i, 1)}>↓</button></td></tr>)}</tbody></table>
  );
  return (
    <div>
      <div className="bar"><h1>構造</h1><button className="primary" onClick={() => setDlg({ kind: "table" })}>テーブルを追加</button>{s.tables.length > 0 && <button onClick={() => setDlg({ kind: "relation" })}>リレーションを追加</button>}</div>
      {!s.tables.length && <p className="empty">「作品」「人物」のように、扱うものの種類ごとにテーブルを作ります。</p>}
      {s.tables.map((t: Row, i: number) => <section className="panel" key={t.id}><header><h2>{t.name}<small>{t.record_count}件</small></h2><button aria-label="上へ" disabled={!i} onClick={() => shift(s.tables, i, -1)}>↑</button><button aria-label="下へ" disabled={i === s.tables.length - 1} onClick={() => shift(s.tables, i, 1)}>↓</button><button onClick={() => setDlg({ kind: "table", item: t })}>設定</button></header>
        {t.description && <p>{t.description}</p>}{fields(t, false)}<button onClick={() => setDlg({ kind: "field", owner: t })}>＋ フィールド</button></section>)}
      {s.relations.length > 0 && <h2>リレーション</h2>}
      {s.relations.map((r: Row) => <section className="panel" key={r.id}><header><h2>{tableOf(s, r.from)?.name} → {tableOf(s, r.to)?.name}</h2><button onClick={() => setDlg({ kind: "relation", item: r })}>設定</button></header>
        <p>「{r.name}」／逆からは「{r.inverse_name}」{r.ordered && "・順序つき"}{r.allow_duplicates && "・重複可"}{r.to_single && "・相手は1件"}{r.from_single && "・起点は1件"}</p>{fields(r, true)}<button onClick={() => setDlg({ kind: "field", owner: r, isRel: true })}>＋ つながりの項目</button></section>)}
      {dlg?.kind === "table" && <TableDialog t={dlg.item} close={() => setDlg(null)} save={ops} del={del} />}
      {dlg?.kind === "field" && <FieldDialog f={dlg.item} owner={dlg.owner!} isRel={!!dlg.isRel} close={() => setDlg(null)} save={ops} del={del} />}
      {dlg?.kind === "relation" && <RelationDialog r={dlg.item} close={() => setDlg(null)} save={ops} del={del} />}
    </div>
  );
}
type Save = (ops: Row[], done: string) => Promise<void>;
type Del = (id: string, name: string, n?: number) => Promise<void>;

function TableDialog({ t, close, save, del }: { t?: Row; close: () => void; save: Save; del: Del }) {
  const [d, set] = useState({ name: t?.name ?? "", description: t?.description ?? "", title_template: t?.title_template ?? "", autolink: t?.autolink ?? true });
  return <Dialog title={t ? "テーブルの設定" : "テーブルを追加"} onClose={close}><form onSubmit={(e) => (e.preventDefault(), void save([{ op: t ? "update_table" : "add_table", ...(t ? { table: t.id } : {}), ...d, title_template: d.title_template || null }], t ? "設定を保存しました" : "テーブルを追加しました"))}>
    <Text label="名前" required autoFocus v={d.name} set={(name) => set({ ...d, name })} placeholder="作品" /><Text label="説明" v={d.description} set={(description) => set({ ...d, description })} />
    <Text label="タイトルの自動生成（任意）" v={d.title_template} set={(title_template) => set({ ...d, title_template })} placeholder="{人物} / {役}（{作品}）" hint="「出演」のように関係を表すテーブル用。{ } にフィールドやリレーションの名前を入れます" />
    <Check label="名前を自動リンクに使う" v={d.autolink} set={(autolink) => set({ ...d, autolink })} />
    <footer>{t && <button type="button" className="danger" onClick={() => del(t.id, t.name, t.record_count)}>削除</button>}<button className="primary">保存</button></footer></form></Dialog>;
}
function FieldDialog({ f, owner, isRel, close, save, del }: { f?: Row; owner: Row; isRel: boolean; close: () => void; save: Save; del: Del }) {
  const [d, set] = useState({ name: f?.name ?? "", type: f?.type ?? "text", description: f?.description ?? "", required: f?.required ?? false });
  const [c, setC] = useState<Row>(f?.config ?? {});
  const [opts, setOpts] = useState<Row[]>(f?.config.options ?? []);
  const [clear, setClear] = useState(false);
  const typeChanged = !!f && d.type !== f.type;
  const num = (k: string, v: string) => setC({ ...c, [k]: v === "" ? null : Number(v) });
  const submit = () => {
    const config = { ...c, ...(d.type === "select" ? { options: opts.filter((o) => o.name.trim()) } : {}) };
    if (typeChanged && d.type === "select" && !opts.length) delete (config as Row).options; // 今の値から選択肢を作る
    void save([f ? { op: "update_field", field: f.id, ...d, config, ...(clear ? { on_invalid: "clear" } : {}) } : { op: "add_field", [isRel ? "relation" : "table"]: owner.id, ...d, config }], f ? "設定を保存しました" : "フィールドを追加しました");
  };
  return <Dialog title={f ? "フィールドの設定" : `「${owner.name}」にフィールドを追加`} onClose={close}><form onSubmit={(e) => (e.preventDefault(), submit())}>
    <Text label="名前" required autoFocus v={d.name} set={(name) => set({ ...d, name })} />
    <label className="stack">型<select value={d.type} onChange={(e) => set({ ...d, type: e.target.value })}>{Object.entries(TYPE_NAMES).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
    {typeChanged && <Check label="変換できない値は空にする" hint="選ばなければ、変換できない値があるときは変更を止めて知らせます。元の値は履歴に残ります" v={clear} set={setClear} />}
    {d.type === "select" && <fieldset><legend>選択肢</legend>{opts.map((o, i) => <div className="row" key={i}><input aria-label="選択肢" value={o.name} onChange={(e) => setOpts(opts.map((x, j) => (i === j ? { ...x, name: e.target.value } : x)))} /><button type="button" onClick={() => setOpts(opts.filter((_, j) => i !== j))}>外す</button></div>)}<button type="button" onClick={() => setOpts([...opts, { name: "" }])}>＋ 選択肢</button><Check label="複数選べる" v={!!c.multiple} set={(multiple) => setC({ ...c, multiple })} /></fieldset>}
    {d.type === "number" && <><Text label="単位" v={c.unit ?? ""} set={(unit) => setC({ ...c, unit })} placeholder="人、円、BPM" /><div className="row"><Text label="最小" v={c.min == null ? "" : String(c.min)} set={(v) => num("min", v)} /><Text label="最大" v={c.max == null ? "" : String(c.max)} set={(v) => num("max", v)} /></div><Check label="整数だけ" v={!!c.integer} set={(integer) => setC({ ...c, integer })} /></>}
    {d.type === "image" && <Check label="複数の画像を入れられる" v={!!c.multiple} set={(multiple) => setC({ ...c, multiple })} />}
    {d.type === "image" && !isRel && owner.fields.some((x: Row) => x.type === "url") && <label className="stack">URL先のページから埋める<select value={c.fill_from ?? ""} onChange={(e) => setC({ ...c, fill_from: e.target.value || null })}><option value="">埋めない</option>{owner.fields.filter((x: Row) => x.type === "url").map((x: Row) => <option key={x.id} value={x.key}>「{x.name}」のページの共有用画像</option>)}</select><small>AIに「画像を埋めて」と頼むと、まだ空の項目に入ります</small></label>}
    {["text", "url"].includes(d.type) && !isRel && <Check label="重複を禁止する" hint="型番のように、1件ごとに違う値のとき" v={!!c.unique} set={(unique) => setC({ ...c, unique })} />}
    <Check label="ネタバレとして隠す" v={!!c.spoiler} set={(spoiler) => setC({ ...c, spoiler })} />
    <Check label="必須" hint="空でも保存できますが、「要確認」に出ます" v={d.required} set={(required) => set({ ...d, required })} />
    <Text label="説明" v={d.description} set={(description) => set({ ...d, description })} hint="入力時に表示します。AIも参考にします" />
    <footer>{f && <button type="button" className="danger" onClick={() => del(f.id, f.name)}>削除</button>}<button className="primary">保存</button></footer></form></Dialog>;
}
function RelationDialog({ r, close, save, del }: { r?: Row; close: () => void; save: Save; del: Del }) {
  const db = useDb();
  const ts = db.schema.tables;
  const [d, set] = useState({ name: r?.name ?? "", inverse_name: r?.inverse_name ?? "", from: r?.from_table_id ?? ts[0].id, to: r?.to_table_id ?? (ts[1] ?? ts[0]).id, to_single: r?.to_single ?? false, from_single: r?.from_single ?? false, ordered: r?.ordered ?? false, allow_duplicates: r?.allow_duplicates ?? false });
  const [f, t] = [tableOf(db.schema, d.from)?.name, tableOf(db.schema, d.to)?.name];
  const { from, to, ...rest } = d;
  return <Dialog title={r ? "リレーションの設定" : "リレーションを追加"} onClose={close}><form onSubmit={(e) => (e.preventDefault(), void save([r ? { op: "update_relation", relation: r.id, ...rest } : { op: "add_relation", ...d }], r ? "設定を保存しました" : "リレーションを追加しました"))}>
    <div className="row"><label className="stack">起点<select disabled={!!r} value={from} onChange={(e) => set({ ...d, from: e.target.value })}>{ts.map((x: Row) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label className="stack">相手<select disabled={!!r} value={to} onChange={(e) => set({ ...d, to: e.target.value })}>{ts.map((x: Row) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label></div>
    <Text label={`「${f}」から見た名前`} required v={d.name} set={(name) => set({ ...d, name })} placeholder="演奏曲" /><Text label={`「${t}」から見た名前`} required v={d.inverse_name} set={(inverse_name) => set({ ...d, inverse_name })} placeholder="演奏されたライブ" />
    <Check label={`1件の「${f}」につなげる「${t}」は1件まで`} v={d.to_single} set={(to_single) => set({ ...d, to_single })} /><Check label={`1件の「${t}」につなげる「${f}」は1件まで`} v={d.from_single} set={(from_single) => set({ ...d, from_single })} />
    <Check label="順序を持つ" hint="曲順など" v={d.ordered} set={(ordered) => set({ ...d, ordered })} /><Check label="同じ相手を何度もつなげる" hint="同じ曲を2回演奏するなど" v={d.allow_duplicates} set={(allow_duplicates) => set({ ...d, allow_duplicates })} />
    <footer>{r && <button type="button" className="danger" onClick={() => del(r.id, r.name)}>削除</button>}<button className="primary">保存</button></footer></form></Dialog>;
}

// ---------------------------------------------------------------- ビュー

export function ViewsPage() {
  const db = useDb();
  const { act } = useAct();
  const s = useLoad(() => op("get_design", { database_id: db.id }), [db.id, db.schema]);
  const [e, setE] = useState<Row | null>(null);
  const t = e && tableOf(db.schema, e.table_id);
  const columns = (x: Row) => [...x.fields.map((f: Row) => [f.id, f.name]), ...relationsFor(db.schema, x).map((r) => [`${r.rel.id}:${r.dir}`, r.label])] as [string, string][];
  const cfg = (p: Row) => setE({ ...e, config: JSON.parse(JSON.stringify({ ...e!.config, ...p })) });
  const clean = (c: Row) => ({ ...c, filters: c.filters?.filter((f: Row) => f.field && (["empty", "not_empty"].includes(f.op) || (f.value ?? "") !== "")) });
  const first = (x: Row) => columns(x).slice(0, 3).map(([k]) => k);
  const shift = (list: Row[], i: number) => { const ids = list.map((x) => x.id); [ids[i], ids[i - 1]] = [ids[i - 1], ids[i]]; void act("update_views", { database_id: db.id, order: ids }, { done: "並べ替えました", after: db.reload }); };
  return (
    <div><div className="bar"><h1>一覧の見せ方</h1><A className="btn" href={`${db.base}/edit/design`}>色、トップ、詳細ページ</A>{db.schema.tables.length > 0 && <button className="primary" onClick={() => setE({ table_id: db.schema.tables[0].id, name: "", kind: "card", config: { fields: first(db.schema.tables[0]) } })}>ビューを追加</button>}</div>
      <p>テーブルごとの見せ方を保存します。最初のビューが、閲覧画面で最初に開きます。</p>
      <State s={s}>{db.schema.tables.map((x: Row) => { const vs = (s.data?.views ?? []).filter((v: Row) => v.table === x.key); return vs.length > 0 && <section key={x.id} className="panel"><h2>{x.name}</h2><table className="grid"><tbody>{vs.map((v: Row, i: number) => <tr key={v.id}><th scope="row"><button className="link" onClick={() => setE({ id: v.id, table_id: x.id, name: v.name, kind: v.kind, config: structuredClone(v.raw) })}>{v.name}</button></th><td>{KINDS.find(([k]) => k === v.kind)?.[1]}</td><td className="act"><button aria-label="上へ" disabled={!i} onClick={() => shift(vs, i)}>↑</button> <A href={`${db.base}/t/${encodeURIComponent(v.table)}?v=${v.id}`}>見る</A></td></tr>)}</tbody></table></section>; })}</State>
      {e && t && <Dialog title={e.id ? "ビューの設定" : "ビューを追加"} onClose={() => setE(null)}><form onSubmit={async (ev) => { ev.preventDefault(); if (await act("update_views", { database_id: db.id, save: [{ id: e.id, table: t.id, name: e.name, kind: e.kind, config: clean(e.config) }] }, { done: "見せ方を保存しました", after: db.reload })) setE(null); }}>
        <Text label="名前" required autoFocus v={e.name} set={(name) => setE({ ...e, name })} placeholder="公開順" />
        <label className="stack">テーブル<select disabled={!!e.id} value={t.id} onChange={(x) => { const n = tableOf(db.schema, x.target.value)!; setE({ ...e, table_id: n.id, config: { fields: first(n) } }); }}>{db.schema.tables.map((x: Row) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="stack">形<select value={e.kind} onChange={(x) => setE({ ...e, kind: x.target.value })}>{KINDS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        {["table", "card", "list", "timeline"].includes(e.kind) && <Many label="表示する項目" v={e.config.fields} opts={columns(t)} set={(fields) => cfg({ fields })} />}
        <ViewOptions t={t} kind={e.kind} c={e.config} up={cfg} />
        <fieldset><legend>絞り込み</legend>{(e.config.filters ?? []).map((f: Row, i: number) => { const up = (p: Row) => cfg({ filters: e.config.filters.map((y: Row, j: number) => (i === j ? { ...y, ...p } : y)) }); const fd = t.fields.find((y: Row) => y.id === f.field); return <div className="row" key={i}><select aria-label="項目" value={f.field} onChange={(x) => up({ field: x.target.value, value: "" })}><option value="">選ぶ</option>{columns(t).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select><select aria-label="条件" value={f.op} onChange={(x) => up({ op: x.target.value })}>{[...(fd ? [["eq", "が次と同じ"], ["neq", "が次と違う"], ["contains", "が次を含む"], ["gte", "が次以上"], ["lte", "が次以下"]] : []), ["empty", "が未入力"], ["not_empty", "が入力済み"]].map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>{!["empty", "not_empty"].includes(f.op) && (fd?.config.options ? <select aria-label="値" value={f.value ?? ""} onChange={(x) => up({ value: x.target.value })}><option value="">選ぶ</option>{fd.config.options.map((o: Row) => <option key={o.id} value={o.id}>{o.name}</option>)}</select> : <input aria-label="値" value={f.value ?? ""} onChange={(x) => up({ value: x.target.value })} />)}<button type="button" onClick={() => cfg({ filters: e.config.filters.filter((_: Row, j: number) => i !== j) })}>外す</button></div>; })}<button type="button" onClick={() => cfg({ filters: [...(e.config.filters ?? []), { field: "", op: "eq", value: "" }] })}>＋ 条件</button></fieldset>
        <ViewPreview t={t} name={e.name} kind={e.kind} config={clean(e.config)} />
        <footer>{e.id && <button type="button" className="danger" onClick={async () => { if (await act("update_views", { database_id: db.id, delete_ids: [e.id] }, { done: "ビューを削除しました", after: db.reload })) setE(null); }}>削除</button>}<button className="primary">保存</button></footer></form></Dialog>}
    </div>
  );
}

// ---------------------------------------------------------------- 履歴・要確認・出典・ごみ箱・設定

const ACTOR: Record<string, string> = { human: "人", ai: "AI", import: "取り込み" };
const KIND: Record<string, string> = { created: "追加", updated: "変更", deleted: "削除", restored: "復元" };

export function HistoryPage({ target, source }: { target: string | null; source: string | null }) {
  const db = useDb();
  const { act } = useAct();
  const [more, setMore] = useState<Row[]>([]);
  const q = { database_id: db.id, ...(target ? { target_id: target } : {}), ...(source ? { source_id: source } : {}) };
  const s = useLoad(async () => { setMore([]); return op("list_changes", q); }, [db.id, target, source]);
  const after = async () => { await s.reload(); await db.reload(); };
  const last = more.at(-1) ?? s.data;
  return (
    <div><h1>履歴</h1>{(target || source) && <p>一部だけを表示しています。<A href={`${db.base}/edit/history`}>すべて見る</A></p>}
      <State s={s}>{!s.data?.change_sets.length && <p className="empty">まだ変更がありません。</p>}
        <ul className="history">{[...(s.data?.change_sets ?? []), ...more.flatMap((m) => m.change_sets)].map((c: Row) => <ChangeSet key={c.id} c={c} undo={(p) => act("revert_changes", { database_id: db.id, change_set_id: c.id, ...p }, { done: "取り消しました", after })} />)}</ul>
        {last?.next_before && <button className="more" onClick={async () => { const d = await op("list_changes", { ...q, before: last.next_before }); setMore((m) => [...m, d]); }}>さらに表示</button>}</State></div>
  );
}
function ChangeSet({ c, undo }: { c: Row; undo: (p?: Row) => Promise<unknown> }) {
  const db = useDb();
  const [d, set] = useState<Row | null>(null);
  return (
    <li><header><button className="link" aria-expanded={!!d} onClick={async () => set(d ? null : await op("list_changes", { database_id: db.id, change_set_id: c.id }))}>{c.summary}</button><small>{when(c.created_at)}・{c.user_name}・{ACTOR[c.actor]}{c.via === "mcp" && `（${c.client_name ?? "MCP"}）`}{c.change_count > 0 && `・${c.change_count}件`}{c.reverted && "・取り消し済み"}</small>{!c.reverted && c.change_count > 0 && <button onClick={() => undo()}>取り消す</button>}</header>
      {d && <div className="diff">{d.changes.slice(0, 200).map((x: Row) => <div key={x.id + x.kind}><p><b>{KIND[x.kind]}</b> {x.type === "record" ? <A href={`${db.base}/edit/r/${x.id}`}>{x.name}</A> : x.name} {d.changes.length > 1 && !c.reverted && <button onClick={() => undo({ target_ids: [x.id] })}>これだけ取り消す</button>}</p>
        <table><tbody>{x.fields.filter((f: Row) => !["deleted_at", "position"].includes(f.key)).map((f: Row) => <tr key={f.key}><th>{f.label}</th><td>{f.before !== null && <del>{String(f.before).slice(0, 400)}</del>} {f.after !== null && <ins>{String(f.after).slice(0, 400)}</ins>}</td><td className="act">{x.kind === "updated" && x.fields.length > 1 && !c.reverted && <button onClick={() => undo({ target_ids: [x.id], fields: [f.key.replace(/^props\./, "")] })}>戻す</button>}</td></tr>)}</tbody></table></div>)}</div>}</li>
  );
}

const REVIEW: Record<string, string> = { maybe_duplicate: "重複かもしれないもの", name_only: "名前だけで同じと判断したもの", value_conflict: "値の食い違い", unverified: "出典を照合できていないもの", field_candidate: "合う項目がなかった値" };
export function ReviewPage() {
  const db = useDb();
  const { act } = useAct();
  const s = useLoad(() => op("list_review_items", { database_id: db.id }), [db.id]);
  const items: Row[] = s.data?.items ?? [];
  const done = (ids: string[]) => act("resolve_review_items", { database_id: db.id, ids }, { after: s.reload });
  const link = (r: Row) => <A href={`${db.base}/edit/r/${r.id}`}>{r.title}</A>;
  return (
    <div><h1>要確認</h1><p>AIの取り込みで気になった点です。放置しても、そのまま使い続けられます。</p>
      <State s={s}>{!items.length && !s.data?.missing_required.length && <p className="empty">確認するものはありません。</p>}
        {Object.keys(REVIEW).map((k) => { const xs = items.filter((i) => i.kind === k); return xs.length > 0 && <section className="panel" key={k}><header><h2>{REVIEW[k]}<small>{xs.length}</small></h2><button onClick={() => done(xs.map((x) => x.id))}>すべて済みにする</button></header>
          <ul className="review">{xs.map((i) => <li key={i.id}>{i.record && link(i.record)}
            {db.schema.role === "owner" && k === "maybe_duplicate" && (i.detail.candidates ?? []).map((c: Row) => <span key={c.id}> ↔ {link(c)} <button onClick={() => act("merge_records", { database_id: db.id, keep_id: c.id, drop_id: i.record.id }, { done: "統合しました", after: async () => { await s.reload(); await db.reload(); } })}>「{c.title}」に統合</button></span>)}
            {k === "value_conflict" && <span>：{i.detail.label}{i.detail.candidate && ` の候補「${i.detail.candidate}」`}（{i.detail.source}）</span>}
            {k === "field_candidate" && <span>{(i.detail.items ?? []).map((x: Row) => `${tableOf(db.schema, x.owner)?.name ?? x.owner}の「${x.field}」${x.option !== undefined ? `に選択肢「${x.option}」` : ""}`).filter((x: string, j: number, a: string[]) => a.indexOf(x) === j).join("、")}（{i.detail.source}） <A href={`${db.base}/edit/schema`}>構造を変える</A></span>}
            {k === "unverified" && <small> {i.detail.source}：{i.detail.error}</small>}
            {k === "name_only" && <small> {i.detail.source}</small>} <button onClick={() => done([i.id])}>済み</button></li>)}</ul></section>; })}
        {s.data?.missing_required.map((m: Row) => <section className="panel" key={m.table + m.field}><header><h2>「{m.name}」が未入力<small>{m.records.length}{m.records.length === 50 && "+"}</small></h2></header><p>{m.records.map((r: Row, i: number) => <span key={r.id}>{i > 0 && "、"}{link(r)}</span>)}</p></section>)}</State></div>
  );
}

export function SourcesPage() {
  const db = useDb();
  const { act } = useAct();
  const s = useLoad(() => op("list_sources", { database_id: db.id }), [db.id]);
  return (
    <div><h1>出典</h1><State s={s}>{!s.data?.sources.length && <p className="empty">まだ出典がありません。AIにURLを渡して登録を頼むと、ここに並びます。</p>}
      <div className="scroll"><table className="grid"><tbody>{s.data?.sources.map((x: Row) => <tr key={x.id}><th scope="row">{x.url ? <Ext href={x.url}>{x.title}</Ext> : x.title}</th>
        <td><select aria-label="信頼度" value={x.trust} onChange={(e) => act("update_source", { database_id: db.id, source_id: x.id, trust: e.target.value }, { done: "信頼度を変えました", after: s.reload })}><option value="official">公式</option><option value="general">一般</option><option value="personal">個人</option></select></td>
        <td>採用 {x.adopted}・候補 {x.not_adopted}</td><td>{when(x.fetched_at)}</td><td className="act"><A href={`${db.base}/edit/history?source=${x.id}`}>履歴</A> <button onClick={() => confirm(`「${x.title}」から入った値をすべて取り消しますか？`) && act("revert_changes", { database_id: db.id, source_id: x.id }, { done: "この出典から入った値を取り消しました", after: async () => { await s.reload(); await db.reload(); } })}>すべて取り消す</button></td></tr>)}</tbody></table></div></State></div>
  );
}

const TYPE: Record<string, string> = { record: "レコード", table: "テーブル", field: "フィールド", relation_type: "リレーション", view: "ビュー" };
export function TrashPage() {
  const db = useDb();
  const { act } = useAct();
  const s = useLoad(() => op("list_trash", { database_id: db.id }), [db.id]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const owner = db.schema.role === "owner";
  const pick = (id: string, on: boolean) => setSel((c) => { const n = new Set(c); if (on) n.add(id); else n.delete(id); return n; });
  const purge = async () => {
    const xs = s.data!.items.filter((x: Row) => sel.has(x.id));
    if (!confirm(`${xs.slice(0, 5).map((x: Row) => `「${x.name}」`).join("")}${xs.length > 5 ? `ほか${xs.length - 5}件` : ""}を完全に削除しますか？\n\n履歴、出典、参加者それぞれの記録、使われなくなった画像も消えます。テーブルを消すと、中のレコードもすべて消えます。元には戻せません。`)) return;
    if (await act("purge_items", { database_id: db.id, ids: xs.slice(0, 200).map((x: Row) => x.id) }, { done: "完全に削除しました", after: async () => { await s.reload(); await db.reload(); } })) setSel(new Set());
  };
  return <div><div className="bar"><h1>ごみ箱</h1>{sel.size > 0 && <button className="danger" onClick={purge}>{sel.size}件を完全に削除</button>}</div>{owner && !!s.data?.items.length && <p className="hint">完全に削除しても、復旧用の控えには最大60日残ります。</p>}<State s={s}>{!s.data?.items.length && <p className="empty">ごみ箱は空です。</p>}<table className="grid"><tbody>{s.data?.items.map((x: Row) => <tr key={x.id}>{owner && <td><input type="checkbox" aria-label={`${x.name}を選ぶ`} checked={sel.has(x.id)} onChange={(e) => pick(x.id, e.target.checked)} /></td>}<th scope="row">{x.name}</th><td>{TYPE[x.type]}{x.parent && `（${x.parent}）`}{x.merged_into && "・統合済み"}</td><td>{when(x.deleted_at)}</td><td className="act">{(owner || x.type === "record") && <button onClick={() => act("restore_items", { database_id: db.id, ids: [x.id] }, { done: `「${x.name}」を戻しました`, after: async () => { await s.reload(); await db.reload(); } })}>戻す</button>}</td></tr>)}</tbody></table></State></div>;
}

export function SettingsPage() {
  const db = useDb();
  const { act, busy } = useAct();
  const { database } = db.schema;
  const [d, set] = useState({ name: database.name, description: database.description, slug: database.slug ?? "" });
  const owner = db.schema.role === "owner";
  return (
    <div><h1>設定</h1>
      {owner && <form className="panel" onSubmit={(e) => (e.preventDefault(), void act("update_database", { database_id: db.id, name: d.name, description: d.description, ...(owner ? { slug: d.slug.trim() || null } : {}) }, { done: "設定を保存しました", after: db.reload }))}>
        <Text label="名前" required v={d.name} set={(name) => set({ ...d, name })} /><Text label="説明" v={d.description} set={(description) => set({ ...d, description })} />
        {owner && <><Text label="URLの名前（半角の英小文字、数字、ハイフン。例：lisa）" v={d.slug} set={(slug) => set({ ...d, slug })} /><p className="hint">{location.origin}/{d.slug.trim().toLowerCase() || db.id}　変えると、前の名前のURLでは開けなくなります。IDのURLはずっと使えます。</p></>}
        <p className="hint">色、書体、アイコンは「<A href={`${db.base}/edit/design`}>見せ方</A>」で変えます。</p>
        <footer><button className="primary" disabled={busy}>保存</button></footer></form>}
      <Members />
      <section className="panel"><h2>書き出し</h2><p>定義、データ、出典、画像、自分の記録をまとめたZIPです。ホームの「書き出しから作る」で読み込めます。ほかの参加者の記録は入りません。</p><a className="btn" href={`/api/export/${db.id}`}>ZIPをダウンロード</a></section>
      {db.schema.system && <section className="panel"><h2>削除</h2><p>データベース全体をごみ箱に入れます。ホームから戻せます。</p><button className="danger" onClick={async () => { const n = prompt(`確認のため「${database.name}」と入力してください`); if (n && (await act("delete_database", { database_id: db.id, confirm_name: n }, { done: "ごみ箱に入れました" }))) navigate("/"); }}>データベースを削除</button></section>}</div>
  );
}

const ROLES: Record<string, string> = { owner: "DB 管理者 (admin)", editor: "編集者 (editor)", viewer: "閲覧者 (member)" };
export function Members() {
  const db = useDb();
  const { act, busy } = useAct();
  const s = useLoad(() => op("list_members", { database_id: db.id }), [db.id]);
  const [d, set] = useState({ role: "viewer", days: 7 });
  const [url, setUrl] = useState("");
  const toast = useToast();
  const owner = db.schema.role === "owner";
  const run = (name: string, input: Row, done: string, after: () => unknown = s.reload) => act(name, { database_id: db.id, ...input }, { done, after });
  const owners = s.data?.members.filter((m: Row) => m.role === "owner").length;
  const setRole = (m: Row, role: string) => {
    if (!confirm(`${m.name}さんの役割を「${ROLES[role]}」に変更しますか？`)) return;
    void run("update_member", { user_id: m.id, role }, "役割を変えました", async () => { await s.reload(); if (m.me) await db.reload(); });
  };
  return (
    <section className="panel"><h2>参加者</h2><State s={s}>
      <p className="hint">DB 管理者は構造を編集し、編集者・閲覧者を管理できます。編集者はデータを追加・編集でき、閲覧者はデータを閲覧できます。DB 管理者の任命はシステム管理者が行います。</p>
      <table className="grid"><tbody>{s.data?.members.map((m: Row) => { const last = m.role === "owner" && owners === 1; const canChange = owner && !last && (db.schema.system || m.role !== "owner"); return <tr key={m.id}><th scope="row">{m.name}{m.me && "（自分）"}</th><td>{canChange ? <select aria-label={`${m.name}の役割`} value={m.role} onChange={(e) => setRole(m, e.target.value)}>{Object.entries(ROLES).filter(([key]) => db.schema.system || key !== "owner").map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select> : ROLES[m.role]}</td>
        <td className="act">{canChange && !m.me && <button className="danger" onClick={() => confirm(`${m.name}さんを参加者から外しますか？`) && run("remove_member", { user_id: m.id }, "参加者から外しました")}>外す</button>}{m.me && !last && (db.schema.system || m.role !== "owner") && <button className="danger" onClick={async () => { if (confirm("このデータベースへの参加をやめますか？もう一度見るには、新しい招待が必要です。") && (await run("leave_database", {}, "参加をやめました", () => undefined))) navigate("/"); }}>参加をやめる</button>}</td></tr>; })}</tbody></table>
      {owner && <><h3>招待</h3><p>1回だけ使えるリンクを作り、招待したい人に送ります。Wagaya Auth でログインすると参加できます。</p>
        <form className="row" onSubmit={async (e) => { e.preventDefault(); const r = await run("create_invite", d, "招待リンクを作りました"); if (r) setUrl(r.url); }}><label>役割 <select value={d.role} onChange={(e) => set({ ...d, role: e.target.value })}><option value="viewer">閲覧者</option><option value="editor">編集者</option></select></label><label>期限 <select value={d.days} onChange={(e) => set({ ...d, days: Number(e.target.value) })}><option value={1}>1日</option><option value={7}>7日</option><option value={30}>30日</option></select></label><button className="primary" disabled={busy}>招待リンクを作る</button></form>
        {url && <div className="copy"><code>{url}</code> <button onClick={() => navigator.clipboard.writeText(url).then(() => toast({ text: "コピーしました" }))}>コピー</button><p className="hint">このリンクは今だけ表示します。リンクを知った人は誰でも参加できるので、本人だけに送ってください。</p></div>}
        {s.data?.invites?.length > 0 && <table className="grid"><tbody>{s.data!.invites.map((i: Row) => <tr key={i.id}><th scope="row">{ROLES[i.role]}</th><td>{when(i.expires_at)}まで</td><td className="act"><button onClick={() => { setUrl(""); void run("revoke_invite", { invite_id: i.id }, "招待を取り消しました"); }}>取り消す</button></td></tr>)}</tbody></table>}</>}
    </State></section>
  );
}
