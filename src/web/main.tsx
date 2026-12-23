import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import { EditRecord, EditTable } from "./edit";
import { A, call, DbCtx, navigate, op, State, Toasts, useAct, useLoad, usePath, useToast, when, type Row } from "./lib";
import { HistoryPage, ReviewPage, SchemaPage, SettingsPage, SourcesPage, TrashPage, ViewsPage } from "./manage";
import { RecordView, Search, TableView, Top } from "./view";

function Home() {
  const s = useLoad(() => op("list_databases"), []);
  const { act, busy } = useAct();
  const toast = useToast();
  const [name, setName] = useState("");
  const [up, setUp] = useState(false);
  useEffect(() => void (document.title = "database-builder"), []);
  return (
    <main className="read"><div className="bar"><h1>データベース</h1><A className="btn" href="/account">AIの接続</A></div>
      <State s={s}>
        <nav className="shelf big">{s.data?.databases.map((d: Row) => <A key={d.id} href={`/d/${d.id}`} style={{ ["--accent" as string]: d.theme.accent }}><strong>{d.theme.icon} {d.name}</strong><small>{d.description}</small><span>{d.record_count}件</span></A>)}</nav>
        {s.data?.can_create && <form className="row new" onSubmit={async (e) => { e.preventDefault(); const r = await act("create_database", { name }); if (r) navigate(`/d/${r.database_id}/edit/schema`); }}>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="新しいデータベースの名前（例：MCU辞典）" aria-label="新しいデータベースの名前" /><button className="primary" disabled={busy}>作る</button>
          <label className="btn">{up ? "読み込み中…" : "書き出しから作る"}<input type="file" hidden accept=".zip,.json" disabled={up} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setUp(true); try { const r = await call("/api/import", { method: "POST", body: f }); navigate(`/d/${r.database_id}`); } catch (x) { toast({ text: (x as Error).message, error: true }); } finally { setUp(false); } }} /></label></form>}
        {s.data?.deleted && <details><summary>ごみ箱（{s.data.deleted.length}）</summary><ul>{s.data.deleted.map((d: Row) => <li key={d.id}>{d.name} <button onClick={() => act("restore_database", { database_id: d.id }, { done: "戻しました", after: s.reload })}>戻す</button></li>)}</ul></details>}
      </State></main>
  );
}

const SCOPES: [string, string][] = [["read", "読む"], ["write", "書く"], ["schema", "構造を変える"], ["destructive", "削除する"]];
function Account({ me }: { me: Row }) {
  const s = useLoad(() => call("/api/connections"), []);
  const toast = useToast();
  const run = async (f: () => Promise<unknown>, text: string) => { try { await f(); toast({ text }); await s.reload(); } catch (e) { toast({ text: (e as Error).message, error: true }); } };
  return (
    <main className="read"><h1>AIの接続</h1>
      <section className="panel"><h2>つなぎ方</h2><p>Claudeなど、リモートMCPに対応したAIに次のURLを追加し、Wagaya Auth でログインします。</p>
        <p className="copy"><code>{me.mcp_url}</code> <button onClick={() => navigator.clipboard.writeText(me.mcp_url).then(() => toast({ text: "コピーしました" }))}>コピー</button></p><p>Claude Code の場合：<code>claude mcp add --transport http database-builder {me.mcp_url}</code></p></section>
      <State s={s}>{!s.data?.connections.length && <p className="empty">接続中のAIはありません。</p>}
        {s.data?.connections.map((c: Row) => { const have = c.scopes.split(" "); return <section className="panel" key={c.id}><header><h2>{c.client_name}</h2><button className="danger" onClick={() => confirm(`「${c.client_name}」の接続を切りますか？`) && run(() => call(`/api/connections/${c.id}`, { method: "DELETE" }), "接続を切りました")}>接続を切る</button></header>
          <p><small>接続：{when(c.created_at)}　最後に使用：{when(c.last_used_at) || "まだ"}</small></p><div className="checks">{SCOPES.map(([k, n]) => <label key={k}><input type="checkbox" checked={have.includes(k)} disabled={k === "read" || !have.includes(k)} onChange={() => run(() => call(`/api/connections/${c.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ scopes: have.filter((x: string) => x !== k) }) }), `「${n}」の権限を外しました`)} />{n}</label>)}</div></section>; })}
        <p className="hint">権限を増やすときは、接続を切ってからつなぎ直してください。Wagaya Auth からログアウトしても、AIの接続は切れません。</p></State></main>
  );
}

function Database({ id, rest, url }: { id: string; rest: string[]; url: URL }) {
  const s = useLoad(() => op("get_schema", { database_id: id }), [id]);
  const ctx = useMemo(() => s.data && { id, schema: s.data, reload: s.reload }, [s.data, id]);
  const theme = s.data?.database.theme ?? {};
  useEffect(() => {
    const r = document.documentElement;
    r.style.setProperty("--accent", theme.accent ?? "#31506b");
    r.dataset.font = theme.font ?? "sans";
    return () => (r.style.removeProperty("--accent"), void delete r.dataset.font);
  }, [theme.accent, theme.font]);
  const [a, b] = rest;
  const edit = a === "edit";
  useEffect(() => { if (s.data && a !== "r") document.title = s.data.database.name; }, [s.data, a]);
  if (!ctx) return <State s={s}>{null}</State>;
  const base = `/d/${id}`;
  const q = url.searchParams;
  let page;
  if (!a) page = <Top />;
  else if (a === "t") page = <TableView tableKey={b} view={q.get("v")} />;
  else if (a === "r") page = <RecordView id={b} />;
  else if (a === "search") page = <Search q={q.get("q") ?? ""} />;
  else if (!edit) page = <p className="empty">ページが見つかりません。</p>;
  else page = b === "r" ? <EditRecord key={rest[2]} id={rest[2]} /> : b === "new" ? <EditRecord key={`new${rest[2]}`} tableKey={rest[2]} initialTitle={q.get("title") ?? ""} /> : b === "schema" ? <SchemaPage /> : b === "views" ? <ViewsPage /> : b === "history" ? <HistoryPage target={q.get("target")} source={q.get("source")} /> : b === "review" ? <ReviewPage /> : b === "sources" ? <SourcesPage /> : b === "trash" ? <TrashPage /> : b === "settings" ? <SettingsPage /> : <EditTable tableKey={b === "t" ? rest[2] : undefined} newTitle={q.get("new")} />;
  const other = edit ? (b === "r" ? `${base}/r/${rest[2]}` : b === "t" ? `${base}/t/${encodeURIComponent(rest[2])}` : base) : a === "r" ? `${base}/edit/r/${b}` : a === "t" ? `${base}/edit/t/${encodeURIComponent(b)}` : `${base}/edit`;
  return (
    <DbCtx.Provider value={ctx}>
      <header className="top"><A href="/" aria-label="データベース一覧">☰</A><A className="name" href={edit ? `${base}/edit` : base}>{theme.icon} {ctx.schema.database.name}</A>
        <A className="find" href={`${base}/search`}>検索</A><span className="mode"><A href={edit ? other : url.pathname} aria-current={edit ? undefined : "page"}>見る</A><A href={edit ? url.pathname : other} aria-current={edit ? "page" : undefined}>編集</A></span></header>
      {edit ? <div className="editor"><nav className="side">{ctx.schema.tables.map((t: Row) => <A key={t.id} href={`${base}/edit/t/${encodeURIComponent(t.key)}`} aria-current={(b === "t" || b === "new") && rest[2] === t.key ? "page" : undefined}>{t.name}<small>{t.record_count}</small></A>)}<hr />
        {[["schema", "構造"], ["views", "見せ方"], ["review", "要確認"], ["sources", "出典"], ["history", "履歴"], ["trash", "ごみ箱"], ["settings", "設定"]].map(([k, n]) => <A key={k} href={`${base}/edit/${k}`} aria-current={b === k ? "page" : undefined}>{n}</A>)}</nav><main>{page}</main></div> : page}
    </DbCtx.Provider>
  );
}

function App() {
  const url = usePath();
  const me = useLoad(() => call("/api/me"), []);
  const [a, id, ...rest] = url.pathname.split("/").filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  if (!me.data) return <State s={me}>{null}</State>;
  if (a === "d" && id) return <Database key={id} id={id} rest={rest} url={url} />;
  return <><header className="top"><A className="name" href="/">database-builder</A><button onClick={() => fetch("/auth/logout", { method: "POST" }).then(() => (location.href = "/auth/login"))}>ログアウト</button></header>{a === "account" ? <Account me={me.data} /> : a ? <p className="empty">ページが見つかりません。</p> : <Home />}</>;
}
createRoot(document.getElementById("root")!).render(<Toasts><App /></Toasts>);
