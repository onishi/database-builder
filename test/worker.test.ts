import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { originsOf, sha256, withOrigin, type Row } from "../src/core/base";
import { assertPublicUrl } from "../src/core/fetch";
import worker, { nightly } from "../src/worker/index";
import type { WorkerEnv } from "../src/worker/auth";
import { admit } from "../src/worker/users";
import { env, makeCtx, mcu, run, setup } from "./helpers";

const wenv = env as unknown as WorkerEnv;
beforeAll(setup);
async function req(path: string, init: RequestInit = {}, over: Partial<WorkerEnv> = {}): Promise<Response> {
  const c = createExecutionContext();
  const r = await worker.fetch(new Request(`https://app.test${path}`, { redirect: "manual", ...init }), { ...wenv, ...over }, c);
  await waitOnExecutionContext(c);
  return r;
}
async function session(userId: string): Promise<Record<string, string>> {
  await env.DB.prepare("INSERT INTO sessions VALUES (?,?,?)").bind(await sha256(`tok-${userId}`), userId, Date.now() + 60_000).run();
  return { cookie: `__Host-session=tok-${userId}`, origin: "https://app.test" };
}

describe("使える人", () => {
  const who = { iss: "https://auth.test/api/auth", sub: "1", email: "owner@example.com", email_verified: true };
  it("所有者以外と、未確認のメールアドレスを断る", async () => {
    expect(await admit(env, { ...who, email: "x@example.com" })).toBeNull();
    expect(await admit(env, { ...who, email_verified: false })).toBeNull();
    expect(await admit(env, { ...who, email_verified: undefined })).toBeNull();
    expect(await admit({ ...env, OWNER_EMAIL: undefined }, { ...who, email: undefined })).toBeNull();
  });
  it("所有者は1人だけで、以後はメールではなくIDで識別する", async () => {
    const u = await admit(env, { ...who, email: "Owner@Example.com" });
    expect(u?.can_create_database).toBe(true);
    expect((await admit(env, { ...who, email: "changed@example.com" }))?.id).toBe(u!.id);
    expect(await admit(env, { ...who, sub: "2" })).toBeNull(); // 同じメールの別アカウント
  });
});

describe("HTTP", () => {
  it("ブラウザーの通常遷移だけにMCP接続案内を表示する", async () => {
    const browser = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
    const r = await req("/mcp", { headers: browser });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await r.text();
    expect(html).toContain('value="https://app.test/mcp"');
    expect(html).toContain("URLをコピー");
    expect(html).not.toContain('id="boot"');
    // MCPの通常のHTTPリクエストはOAuthプロバイダーへそのまま渡す。
    const machine: Record<string, string>[] = [{}, { accept: "text/event-stream" }, { accept: "application/json, text/event-stream" }, { accept: "text/html" }, { ...browser, "sec-fetch-mode": "cors" }, { ...browser, accept: "text/html;q=0, */*" }, { ...browser, "mcp-protocol-version": "2025-11-25" }, { ...browser, "mcp-session-id": "test" }, { ...browser, authorization: "Bearer invalid" }];
    for (const headers of machine) {
      const denied = await req("/mcp", { headers });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("www-authenticate")).toContain("Bearer");
      expect(await denied.text()).not.toContain("URLをコピー");
    }
    for (const method of ["POST", "HEAD", "DELETE"]) {
      const denied = await req("/mcp", { method, headers: browser });
      expect(denied.status).toBe(401);
    }
    const ctx = createExecutionContext();
    const alt = await worker.fetch(new Request("https://alt.test/mcp", { headers: browser }), { ...wenv, ALT_ORIGINS: "https://alt.test" }, ctx);
    expect((await alt.text())).toContain('value="https://alt.test/mcp"');
    await waitOnExecutionContext(ctx);
  });
  it("AIクライアントにサービス名を伝える", async () => {
    const r = await req("/.well-known/oauth-protected-resource/mcp");
    expect(await r.json()).toMatchObject({ resource: "https://app.test/mcp", resource_name: "Database Builder" });
  });
  it("MCP接続一覧はサービス所有者も含めて本人の有効な接続だけ", async () => {
    const owner = await admit(env, { iss: "https://auth.test/api/auth", sub: "1", email: "owner@example.com", email_verified: true });
    expect(owner?.is_owner).toBe(true);
    const other = await makeCtx();
    const a = "mcp_aaaaaaaaaaaaaaaa", b = "mcp_bbbbbbbbbbbbbbbb", c = "mcp_cccccccccccccccc";
    await env.DB.prepare("INSERT INTO mcp_connections (id, user_id, client_name, scopes, created_at, last_used_at, revoked_at) VALUES (?,?,?,?,?,?,?), (?,?,?,?,?,?,?), (?,?,?,?,?,?,?)").bind(a, owner!.id, "所有者のAI", "read write", "2026-12-29", null, null, b, other.user.id, "他の利用者のAI", "read schema", "2026-12-29", null, null, c, owner!.id, "解除済みAI", "read", "2026-12-29", null, "2026-12-29").run();
    const ownerHeaders = await session(owner!.id), otherHeaders = await session(other.user.id);
    const list = async (headers: Record<string, string>) => (await (await req("/api/connections", { headers })).json<Row>()).connections;
    expect(await list(ownerHeaders)).toEqual([{ id: a, client_name: "所有者のAI", scopes: "read write", created_at: "2026-12-29", last_used_at: null }]);
    expect(await list(otherHeaders)).toEqual([{ id: b, client_name: "他の利用者のAI", scopes: "read schema", created_at: "2026-12-29", last_used_at: null }]);
    expect((await req("/api/connections")).status).toBe(401);
    const r = await req(`/api/connections/${b}`, { method: "PATCH", headers: { ...ownerHeaders, "content-type": "application/json" }, body: JSON.stringify({ scopes: ["read"] }) });
    expect(r.status).toBe(404);
    await req(`/api/connections/${b}`, { method: "DELETE", headers: ownerHeaders });
    expect((await list(otherHeaders))[0].scopes).toBe("read schema");
  });
  it("未ログイン、別オリジン、期限切れを拒む", async () => {
    expect((await req("/api/me")).status).toBe(401);
    const c = await makeCtx();
    const h = await session(c.user.id);
    const post = (headers: Record<string, string>) => req("/api/op/list_databases", { method: "POST", headers, body: "{}" });
    const ok = await post(h);
    expect([ok.status, ok.headers.get("server-timing")]).toEqual([200, expect.stringMatching(/^auth;dur=\d+, op;dur=\d+$/)]);
    expect((await post({ ...h, origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ cookie: h.cookie })).status).toBe(403);
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    expect((await post(h)).status).toBe(401);
  });
  it("ホスト名ごとに、送信元、ログイン、MCPの接続先を分ける", async () => {
    const alt = { ALT_ORIGINS: "https://alt.test" };
    const at = async (host: string, path: string, init: RequestInit = {}) => { const x = createExecutionContext(); const r = await worker.fetch(new Request(`https://${host}${path}`, { redirect: "manual", ...init }), { ...wenv, ...alt }, x); await waitOnExecutionContext(x); return r; };
    const c = await makeCtx();
    const { cookie } = await session(c.user.id);
    const post = async (host: string, origin: string) => (await at(host, "/api/op/list_databases", { method: "POST", headers: { cookie, origin }, body: "{}" })).status;
    expect(await Promise.all([post("app.test", "https://app.test"), post("alt.test", "https://alt.test"), post("alt.test", "https://app.test"), post("app.test", "https://alt.test")])).toEqual([200, 200, 403, 403]);
    for (const [host, other] of [["app.test", "alt.test"], ["alt.test", "app.test"], ["unknown.test", ""]]) {
      const own = other ? host : "app.test"; // 設定にないホスト名は、主なURLとして扱う
      const meta = await at(host, "/.well-known/oauth-protected-resource/mcp");
      expect([host, meta.status]).toEqual([host, other ? 200 : 404]);
      if (other) expect((await meta.json<Row>()).resource).toBe(`https://${own}/mcp`);
      const me = await (await at(host, "/api/me", { headers: { cookie } })).json<Row>();
      expect(me.mcp_url).toBe(`https://${own}/mcp`);
      expect([...me.origins].sort()).toEqual(["https://alt.test", "https://app.test"]);
    }
    expect(originsOf(withOrigin({ ...env, ...alt }, new Request("https://alt.test/")))).toEqual(["https://alt.test", "https://app.test"]);
    expect(() => assertPublicUrl("https://db.example.com/", ["https://x.example.com", "https://db.example.com"])).toThrow("このサービス自身");
  });
  it("http で開かれたら、同じホスト名の https へ移す。手元の http はそのまま", async () => {
    const x = createExecutionContext();
    const at = (url: string, over: Partial<WorkerEnv> = {}) => worker.fetch(new Request(url, { redirect: "manual" }), { ...wenv, ALT_ORIGINS: "https://alt.test", ...over }, x);
    for (const h of ["app.test", "alt.test"]) {
      const r = await at(`http://${h}/d/lisa?tab=a`);
      expect([r.status, r.headers.get("location")]).toEqual([308, `https://${h}/d/lisa?tab=a`]);
    }
    expect((await at("http://localhost/api/me", { APP_ORIGIN: "http://localhost" })).status).toBe(401);
    await waitOnExecutionContext(x);
  });
  it("画面のHTMLに、最初の表示に要るデータを添える。参加していない人には添えない", async () => {
    const c = await makeCtx(), other = await makeCtx();
    const id = await mcu(c);
    const w = await run(c, "write_records", { database_id: id, records: [{ table: "works", title: "</script><b>題名" }] });
    const ASSETS = { fetch: async (r: Request) => (new URL(r.url).pathname === "/" ? new Response("<html>画面</html>", { headers: { etag: "x", "content-type": "text/html" } }) : new Response(null, { status: 404, headers: { "cache-control": "immutable" } })) } as unknown as Fetcher;
    const heads = { [c.user.id]: await session(c.user.id), [other.user.id]: await session(other.user.id) };
    const open = async (path: string, user?: string) => { const r = await req(path, user ? { headers: heads[user] } : {}, { ASSETS }); return { r, text: await r.text() }; };
    const path = `/d/${id}/r/${w.records[0].id}`;
    const steady = (t: string) => t.replace(/"ms":\{[^}]*\}/, ""); // かかった時間は毎回違う
    expect(steady((await open(`/${id}/r/${w.records[0].id}`, c.user.id)).text)).toBe(steady((await open(path, c.user.id)).text));
    expect((await open("/mcp-tools")).text).toBe("<html>画面</html>"); // MCPの入口（/mcp）とは混ざらない
    const { r, text } = await open(path, c.user.id);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("etag")).toBeNull();
    expect(text.match(/<\/script>/g)).toHaveLength(1);
    const data = JSON.parse(/id="boot">(.*)<\/script>/s.exec(text)![1]);
    expect([data.me.user.id, data.schema.database.id, data.page.record.title]).toEqual([c.user.id, id, "</script><b>題名"]);
    expect(Object.keys(data.ms).sort()).toEqual(["auth", "get_schema", "load_page", "me"]);
    const no = (await open(path, other.user.id)).text;
    expect(no).toContain('id="boot"');
    expect(no).not.toContain("題名");
    expect(no).not.toContain("MCU辞典");
    expect((await open(path)).text).toBe("<html>画面</html>");
    expect((await open("/assets/old.js", c.user.id)).r.headers.get("cache-control")).toBe("no-store");
  });
  it("1ページを開くとき、定義は1回だけ読む。名前のURLでも、参加していない人には中身を添えない", async () => {
    const c = await makeCtx(), other = await makeCtx();
    const id = await mcu(c);
    const slug = `once-${Date.now()}`;
    await run(c, "update_database", { database_id: id, slug });
    const w = await run(c, "write_records", { database_id: id, records: [{ table: "works", title: "一度だけ" }] });
    const ASSETS = { fetch: async () => new Response("<html>画面</html>") } as unknown as Fetcher;
    const heads = { [c.user.id]: await session(c.user.id), [other.user.id]: await session(other.user.id) };
    let reads = 0;
    const DB = new Proxy(env.DB, { get: (t, k) => (k === "prepare" ? (q: string) => { if (/FROM relation_types WHERE database_id/.test(q)) reads++; return t.prepare(q); } : typeof (t as any)[k] === "function" ? (t as any)[k].bind(t) : (t as any)[k]) });
    const open = async (path: string, user: string) => { reads = 0; return (await req(path, { headers: heads[user] }, { ASSETS, DB })).text(); };
    for (const path of [`/${slug}`, `/${slug}/t/works`, `/${slug}/r/${w.records[0].id}`]) {
      const data = JSON.parse(/id="boot">(.*)<\/script>/s.exec(await open(path, c.user.id))![1]);
      expect([data.schema.database.id, !!data.page, reads]).toEqual([id, true, 1]);
      const no = await open(path, other.user.id);
      expect(no).not.toContain("一度だけ");
      expect(no).not.toContain("MCU辞典");
    }
  });
  it("開発用ログインは本番のホスト名では働かない", async () => {
    const r = await req("/auth/login", {}, { DEV_LOGIN: "1" });
    expect(r.headers.get("set-cookie") ?? "").not.toContain("session");
    expect(r.status).toBe(503); // テスト環境では認証サーバーに届かない
  });
  it("コールバックは、ログインを始めたブラウザー以外を拒む", async () => {
    expect((await req("/auth/callback?code=x&state=y")).status).toBe(400);
  });
  it("画像は参加者だけが見られ、中身が画像でないものは保存しない", async () => {
    const [a, b] = [await makeCtx(), await makeCtx()];
    const [ha, hb] = [await session(a.user.id), await session(b.user.id)];
    const db = await mcu(a);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const up = (h: Record<string, string>, body: BodyInit) => req(`/api/files/${db}`, { method: "POST", headers: h, body });
    const { asset_id } = await (await up(ha, png)).json<Row>();
    expect((await up(hb, png)).status).toBe(404);
    expect((await up(ha, "<svg onload=alert(1)>")).status).toBe(400);
    const ok = await req(`/files/${db}/${asset_id}`, { headers: ha });
    expect([ok.status, ok.headers.get("content-type")]).toEqual([200, "image/png"]);
    await ok.arrayBuffer();
    expect((await req(`/files/${db}/${asset_id}`, { headers: hb })).status).toBe(404);
    expect((await req(`/files/${db}/${asset_id}`)).status).toBe(401);
    // ZIPで画像ごと往復できる
    await run(a, "update_schema", { database_id: db, operations: [{ op: "add_field", table: "works", key: "pic", name: "画像", type: "image" }] });
    await run(a, "write_records", { database_id: db, records: [{ table: "works", title: "絵つき", values: { pic: asset_id } }] });
    const zip = await (await req(`/api/export/${db}`, { headers: ha })).arrayBuffer();
    const n = await (await req("/api/import", { method: "POST", headers: ha, body: zip })).json<Row>();
    const r = (await run(a, "search_records", { database_id: n.database_id, query: "絵つき" })).records[0];
    expect(r.image).not.toBe(asset_id);
    const img = await req(`/files/${n.database_id}/${r.image}`, { headers: ha });
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(png);
  });
  it("毎日の書き出しは、そのまま読み込める", async () => {
    const a = await makeCtx();
    const db = await mcu(a);
    await run(a, "write_records", { database_id: db, records: [{ table: "works", title: "W" }] });
    await nightly(wenv);
    const o = await env.FILES.get(`backups/${new Date().toISOString().slice(0, 10)}/${db}.json`);
    expect((await run(a, "import_database", { data: await o!.json<Row>() })).records).toBe(1);
  });
});

it("5,000件でも一覧・検索・記事の表示が目安に収まる", async () => {
  const c = await makeCtx();
  const db = await mcu(c);
  const body = "これは本文です。作品100と作品200に触れる。".repeat(20);
  for (let i = 0; i < 25; i++) await run(c, "write_records", { database_id: db, records: Array.from({ length: 200 }, (_, j) => ({ table: "works", title: `作品${i * 200 + j}`, body, values: { phase: j, released: `${1990 + (j % 30)}` } })) });
  const time = async (name: string, input: Row) => { const t = performance.now(); const r = await run(c, name, { database_id: db, ...input }); return [Math.round(performance.now() - t), r] as const; };
  const [list] = await time("search_records", { table: "works", sort: [{ field: "released", dir: "desc" }], filters: [{ field: "phase", op: "gte", value: 50 }] });
  const [search, r] = await time("search_records", { query: "作品4321" });
  const [page] = await time("get_records", { ids: [r.records[0].id], render: true });
  const target = (await run(c, "search_records", { database_id: db, table: "works", filters: [{ field: "title", op: "eq", value: "作品100" }] })).records[0].id;
  const [back] = await time("get_records", { ids: [target], render: true, backlinks: true });
  const [write] = await time("write_records", { records: [{ id: target, body: `${body}。` }] });
  console.log({ list, search, page, back, write });
  expect(Math.max(list, search)).toBeLessThan(1500);
}, 120_000);
