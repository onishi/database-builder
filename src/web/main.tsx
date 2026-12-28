import { lazy, Suspense, useEffect, useMemo, useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import { keepScroll, origins, slugs, takeBoot } from "./data";
import { A, call, DbCtx, navigate, op, Skeleton, Slide, State, Toasts, useAct, useLoad, useOp, usePath, useToast, when, type Row } from "./lib";
import { NotesPage } from "./note";
import { dbRoute, splitPath } from "../shared/route";
import { menuHref, TableView } from "./page";
import { RecordView, Search, Top } from "./view";

type Editing = typeof import("./editing");
const editing = () => import("./editing");
const late = <K extends keyof Editing>(k: K) => lazy(async () => ({ default: (await editing())[k] as ComponentType<any> })) as unknown as Editing[K];
const DesignPage = late("DesignPage"), EditRecord = late("EditRecord"), EditTable = late("EditTable"), GuidePage = late("GuidePage"), HistoryPage = late("HistoryPage"), Members = late("Members"), ReviewPage = late("ReviewPage"), SchemaPage = late("SchemaPage"), SettingsPage = late("SettingsPage"), SourcesPage = late("SourcesPage"), TrashPage = late("TrashPage"), ViewsPage = late("ViewsPage");
// 開いている間に新しい版が出て、前の版の部品がなくなっていたら、読み直して新しい版に移る
addEventListener("vite:preloadError", () => { if (Date.now() - Number(sessionStorage.getItem("renewed") ?? 0) > 60_000) { sessionStorage.setItem("renewed", String(Date.now())); location.reload(); } });

function Home({ me }: { me: Row }) {
  const s = useOp("list_databases", {});
  const { act, busy } = useAct();
  const toast = useToast();
  const [name, setName] = useState("");
  const [up, setUp] = useState(false);
  useEffect(() => void (document.title = "database-builder"), []);
  return (
    <main className="read"><div className="bar"><h1>データベース</h1>{me.user.is_owner && <A className="btn" href="/admins">サービス権限</A>}<A className="btn" href="/account">AIの接続</A></div>
      <State s={s}>
        <nav className="shelf big">{s.data?.databases.map((d: Row) => <A key={d.id} href={`/${d.slug ?? d.id}`} style={{ ["--accent" as string]: d.theme.accent }}><strong>{d.theme.icon} {d.name}</strong><small>{d.description}</small><span>{d.record_count}件</span></A>)}</nav>
        {!s.data?.databases.length && !s.data?.can_create && <p className="empty">参加しているデータベースはありません。</p>}
        {s.data?.can_create && <form className="row new" onSubmit={async (e) => { e.preventDefault(); const r = await act("create_database", { name }); if (r) navigate(`/${r.database_id}/edit/schema`); }}>
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="新しいデータベースの名前（例：MCU辞典）" aria-label="新しいデータベースの名前" /><button className="primary" disabled={busy}>作る</button>
          <label className="btn">{up ? "読み込み中…" : "書き出しから作る"}<input type="file" hidden accept=".zip,.json" disabled={up} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setUp(true); try { const r = await call("/api/import", { method: "POST", body: f }); navigate(`/${r.database_id}`); } catch (x) { toast({ text: (x as Error).message, error: true }); } finally { setUp(false); } }} /></label></form>}
        {s.data?.deleted && <details><summary>ごみ箱（{s.data.deleted.length}）</summary><ul>{s.data.deleted.map((d: Row) => <li key={d.id}>{d.name} <button onClick={() => act("restore_database", { database_id: d.id }, { done: "戻しました", after: s.reload })}>戻す</button> <button className="danger" onClick={async () => { const n = prompt(`「${d.name}」を完全に削除します。画像、履歴、参加者の記録も消え、元に戻せません。\n（復旧用の控えには最大60日残ります）\n\n確認のため、名前を入力してください`); if (n) await act("purge_database", { database_id: d.id, confirm_name: n }, { done: "完全に削除しました", after: s.reload }); }}>完全に削除</button></li>)}</ul></details>}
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

/** データベースを作れる人を決める。最初の管理者だけが開ける */
function Admins() {
  const s = useLoad(() => op("list_users", {}), []);
  const { act, busy } = useAct();
  const set = (u: Row, allow: boolean) => {
    if (!confirm(allow ? `${u.name}さんにデータベースの作成を許可しますか？\n作成したデータベースでは DB 管理者になります。` : `${u.name}さんのデータベース作成許可を取り消しますか？\n参加中のデータベースでの役割はそのままです。`)) return;
    void act("set_admin", { user_id: u.id, admin: allow }, { done: allow ? "作成を許可しました" : "作成許可を取り消しました", after: s.reload });
  };
  const roles: Record<string, string> = { system: "システム管理者", database: "DB 作成権限あり", none: "DB 作成権限なし" };
  return (
    <main className="read"><h1>サービス権限</h1><p>データベースを作成した人は、そのデータベースの DB 管理者になります。既存のデータベースでの役割は、各データベースの「設定」で確認できます。</p>
      <State s={s}>
        <div className="scroll"><table className="grid">
          <thead><tr>
            <th scope="col">利用者</th>
            {Object.entries(roles).map(([role, label]) => <th key={role} scope="col" className="service-role">{label}</th>)}
            <th scope="col">参加状況</th>
            <th scope="col">DB 管理者として参加</th>
          </tr></thead>
          <tbody>{s.data?.users.map((u: Row) => {
            const databases: Row[] = u.owned_databases;
            const shown = databases.slice(0, 3);
            const remaining = databases.slice(3);
            const dbLink = (d: Row) => <div key={d.id}><A href={`/${d.slug ?? d.id}/edit/settings`}>{d.name}</A></div>;
            return <tr key={u.id}>
              <th scope="row">{u.name}{u.first && "（自分）"}</th>
              {Object.entries(roles).map(([role, label]) => <td key={role} className="service-role">
                <input type="radio" name={`service-role-${u.id}`} value={role} aria-label={`${u.name}さんの権限 ${label}`}
                  checked={u.role === role} disabled={busy || u.role === "system" || role === "system"}
                  onChange={() => set(u, role === "database")} />
              </td>)}
              <td>参加 {u.databases}件・{when(u.created_at)}から</td>
              <td>{shown.length ? shown.map(dbLink) : "なし"}
                {remaining.length > 0 && <details><summary>ほか {remaining.length} 件</summary>{remaining.map(dbLink)}</details>}
              </td>
            </tr>;
          })}</tbody>
        </table></div>
        <p className="hint">ここには、一度でも招待から参加して、今も使える人が並びます。新しい人は、先にどれかのデータベースへ招待してください。</p></State></main>
  );
}

function Database({ id, at, rest, url }: { id: string; at: string; rest: string[]; url: URL }) {
  const s = useOp("get_schema", { database_id: id });
  const slug: string | null = s.data?.database.slug ?? null;
  const base = `/${slug ?? id}`;
  if (slug) slugs.set(slug, id);
  const ctx = useMemo(() => s.data && { id, base, schema: s.data, reload: s.reload }, [s.data, id, base]);
  // IDや前の名前、前の形（/d/…）で開いたときは、今の名前のURLに直す
  useEffect(() => { if (s.data && (at !== (slug ?? id) || dbRoute(url.pathname)?.old)) navigate(base + location.pathname.replace(/^(\/d)?\/[^/]+/, "") + location.search + location.hash, true); }, [s.data, at, base, url.pathname]);
  const theme = useMemo(() => s.data?.database.theme ?? {}, [JSON.stringify(s.data?.database.theme)]);
  useEffect(() => {
    const r = document.documentElement;
    const vars: Row = { "--accent": theme.accent, "--paper": theme.paper, "--head": theme.heading };
    for (const [k, v] of Object.entries(vars)) if (v) r.style.setProperty(k, v);
    const data: Row = { font: theme.font, headfont: theme.heading_font, radius: theme.radius, density: theme.density };
    for (const [k, v] of Object.entries(data)) if (v) r.dataset[k] = v;
    return () => { for (const k of Object.keys(vars)) r.style.removeProperty(k); for (const k of Object.keys(data)) delete r.dataset[k]; };
  }, [theme]);
  const [a, b] = rest;
  const edit = a === "edit";
  useEffect(() => { if (s.data && a !== "r") document.title = s.data.database.name; }, [s.data, a]);
  const canManage = ctx?.schema.role === "owner";
  const managementPages = ["schema", "design", "views"];
  const canEdit = !!ctx && ctx.schema.role !== "viewer";
  // 編集の部品は、手が空いたときに読んでおく
  useEffect(() => { if (canEdit) { const h = setTimeout(() => void editing().catch(() => {}), 2500); return () => clearTimeout(h); } }, [canEdit]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || (e.target as Element).closest?.("input, textarea, select, [contenteditable], dialog")) return;
      e.preventDefault();
      navigate(`${base}/search`);
    };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, [base]);
  if (!ctx) return <><header className="top"><A href="/" aria-label="データベース一覧">☰</A><span className="name" /></header><main className="read"><State s={s}>{null}</State></main></>;
  const q = url.searchParams;
  let page;
  if (!a) page = <Top />;
  else if (a === "t") page = <TableView tableKey={b} url={url} />;
  else if (a === "r") page = <RecordView id={b} />;
  else if (a === "search") page = <Search q={q.get("q") ?? ""} />;
  else if (a === "notes") page = <NotesPage />;
  else if (a === "members") page = <main className="read"><Members /></main>;
  else if (!edit) page = <p className="empty">ページが見つかりません。</p>;
  else if (!canEdit) page = <p className="empty">閲覧者なので、編集はできません。</p>;
  else if (!canManage && managementPages.includes(b ?? "")) page = <p className="empty">この画面は DB 管理者が使えます。</p>;
  else page = b === "r" ? <EditRecord key={rest[2]} id={rest[2]} /> : b === "new" ? <EditRecord key={`new${rest[2]}`} tableKey={rest[2]} initialTitle={q.get("title") ?? ""} /> : b === "schema" ? <SchemaPage /> : b === "design" ? <DesignPage key={rest[2]} tab={rest[2] ?? "theme"} /> : b === "views" ? <ViewsPage /> : b === "guide" ? <GuidePage /> : b === "history" ? <HistoryPage target={q.get("target")} source={q.get("source")} /> : b === "review" ? <ReviewPage /> : b === "sources" ? <SourcesPage /> : b === "trash" ? <TrashPage /> : b === "settings" ? <SettingsPage /> : <EditTable tableKey={b === "t" ? rest[2] : undefined} newTitle={q.get("new")} />;
  const other = edit ? (b === "r" ? `${base}/r/${rest[2]}` : b === "t" ? `${base}/t/${encodeURIComponent(rest[2])}` : base) : a === "r" ? `${base}/edit/r/${b}` : a === "t" ? `${base}/edit/t/${encodeURIComponent(b)}` : `${base}/edit`;
  return (
    <DbCtx.Provider value={ctx}><Suspense fallback={<main className="read"><Skeleton /></main>}>
      <header className="top"><A href="/" aria-label="データベース一覧">☰</A><A className="name" href={edit ? `${base}/edit` : base}>{theme.icon} {ctx.schema.database.name}</A>
        <A className="find" href={`${base}/search`} aria-label="検索" title="検索（/ キーでも開く）"><svg viewBox="0 0 24 24" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg><span>検索</span></A>{canEdit ? <span className="mode"><A href={edit ? other : url.pathname} aria-current={edit ? undefined : "page"}>見る</A><A href={edit ? url.pathname : other} aria-current={edit ? "page" : undefined}>編集</A></span> : <><A className="find wide-only" href={`${base}/notes`}>自分の記録</A><A className="find wide-only" href={`${base}/members`}>参加者</A></>}</header>
      {!edit && (ctx.schema.menu.length > 0 || !canEdit) && <Slide as="nav" className={ctx.schema.menu.length ? "menu" : "menu narrow-only"} aria-label="メニュー">{ctx.schema.menu.map((m: Row, i: number) => <A key={i} href={menuHref(base, m)} aria-current={(m.record ? a === "r" && b === m.record : a === "t" && b === m.table && (m.view ? q.get("v") === m.view : !ctx.schema.menu.some((x: Row) => x.view && x.view === q.get("v")))) ? "page" : undefined}>{m.label}</A>)}{!canEdit && <><A className="narrow-only" href={`${base}/notes`} aria-current={a === "notes" ? "page" : undefined}>自分の記録</A><A className="narrow-only" href={`${base}/members`} aria-current={a === "members" ? "page" : undefined}>参加者</A></>}</Slide>}
      {edit && canEdit ? <div className="editor"><Slide as="nav" className="side" aria-label="編集メニュー">{ctx.schema.tables.map((t: Row) => <A key={t.id} href={`${base}/edit/t/${encodeURIComponent(t.key)}`} aria-current={(b === "t" || b === "new") && rest[2] === t.key ? "page" : undefined}>{t.name}<small>{t.record_count}</small></A>)}<hr />
        {[["schema", "構造"], ["design", "見せ方"], ["views", "一覧の形"], ["guide", "運用"], ["review", "要確認"], ["sources", "出典"], ["history", "履歴"], ["trash", "ごみ箱"], ["settings", "設定"]].filter(([k]) => canManage || !managementPages.includes(k)).map(([k, n]) => <A key={k} href={`${base}/edit/${k}`} aria-current={b === k ? "page" : undefined}>{n}</A>)}</Slide><main>{page}</main></div> : page}
    </Suspense></DbCtx.Provider>
  );
}

function App() {
  const url = usePath();
  const got = useLoad(async () => booted ?? call("/api/me"), []);
  const me = { ...got, data: got.data ?? booted };
  const [a] = splitPath(url.pathname);
  const to = dbRoute(url.pathname);
  if (!me.data) return <main className="read"><State s={me}>{null}</State></main>;
  for (const o of me.data.origins as string[]) origins.add(o);
  for (const [k, v] of Object.entries(me.data.slugs as Record<string, string>)) if (!slugs.has(k)) slugs.set(k, v);
  if (to) return <Database key={slugs.get(to.ref) ?? to.ref} id={slugs.get(to.ref) ?? to.ref} at={to.ref} rest={to.rest} url={url} />;
  return <><header className="top"><A className="name" href="/">database-builder</A><button onClick={() => fetch("/auth/logout", { method: "POST" }).then(() => (location.href = "/auth/login"))}>ログアウト</button></header>{a === "account" ? <Account me={me.data} /> : a === "admins" && me.data.user.is_owner ? <Admins /> : a ? <p className="empty">ページが見つかりません。</p> : <Home me={me.data} />}</>;
}
const booted = takeBoot();
keepScroll();
createRoot(document.getElementById("root")!).render(<Toasts><App /></Toasts>);
