import { constants, createGzip } from "node:zlib";
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { AppError, invalid, originsOf, requireRole, withOrigin, type Ctx, type Row } from "../core/base";
import { OPS, saveImage } from "../core/ops";
import { exportData, exportZip, importData } from "../core/portable";
import { authorize, currentUser, invite, login, loginCallback, logout, oauthCallback, SCOPES, type McpProps, type WorkerEnv } from "./auth";
import { mcpHandler } from "./mcp";
import { SERVICE } from "./pages";
import { MEDIA_ORIGINS } from "../shared/media";
import { dbRoute, pageInput, splitPath } from "../shared/route";

const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
/** かかった時間。Workerの時計は、データベースなどを待ったときにだけ進む */
async function timed<T>(into: Record<string, number>, name: string, p: Promise<T>): Promise<T> {
  const t = Date.now();
  try { return await p; } finally { into[name] = Date.now() - t; }
}
const STATUS = { not_found: 404, forbidden: 403, invalid: 400, conflict: 409, too_large: 413, busy: 503 } as const;

async function app(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/authorize") return authorize(env, request);
  if (path === "/oauth/callback" && request.method === "GET") return oauthCallback(env, request);
  const inv = /^\/invite\/([0-9a-f]{64})$/.exec(path);
  if (inv) return invite(env, request, inv[1]);
  if (path === "/auth/login" && request.method === "GET") return login(env, request);
  if (path === "/auth/callback" && request.method === "GET") return loginCallback(env, request);

  if (path.startsWith("/api/") || path.startsWith("/files/") || path === "/auth/logout") {
    // Cookieで認証する書き込みは、同じオリジンからのものだけを受ける
    if (request.method !== "GET" && request.headers.get("origin") !== env.APP_ORIGIN) return json({ error: { code: "forbidden", message: "許可されていない送信元です" } }, 403);
    try {
      return await api(request, env, url);
    } catch (e) {
      if (e instanceof AppError) return json({ error: { code: e.code, message: e.message, details: e.details } }, STATUS[e.code]);
      console.error(path, e);
      return json({ error: { code: "internal", message: "内部エラーが起きました" } }, 500);
    }
  }
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
  return page(request, env, url);
}

/** 画面。HTMLを先に送り始め、最初の表示に要るデータを後ろに添えるので、画面からの往復が要らない */
async function page(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const file = /\.[a-z0-9]+$/i.test(url.pathname) && !dbRoute(url.pathname);
  const wants = !file && request.method === "GET" && request.headers.has("cookie");
  const data = wants ? boot(request, env, url).catch((e) => void console.error("boot", e)) : undefined;
  const asset = await env.ASSETS.fetch(file ? request : new Request(new URL("/", url), { method: request.method }));
  let body = asset.body;
  const gzip = !!data && asset.ok && !!body && /\bgzip\b/.test(request.headers.get("accept-encoding") ?? "");
  if (data && asset.ok && body) {
    const tail = data.then((b) => (b ? `<script type="application/json" id="boot">${JSON.stringify(b).replace(/</g, "\\u003c")}</script>` : ""));
    body = gzip ? gzipped(await new Response(body).text(), tail) : joined(body, tail);
  }
  const res = new Response(body, { status: asset.status, headers: asset.headers, encodeBody: gzip ? "manual" : "automatic" });
  if (gzip) {
    res.headers.set("content-encoding", "gzip");
    res.headers.append("vary", "accept-encoding");
  }
  if (!asset.ok) res.headers.set("cache-control", "no-store");
  if (!file) {
    for (const h of ["etag", "last-modified", "content-length"]) res.headers.delete(h);
    res.headers.set("cache-control", "private, no-store");
  }
  res.headers.set("content-security-policy", `default-src 'self'; img-src 'self' data: blob: https:; frame-src ${MEDIA_ORIGINS.join(" ")}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
  res.headers.set("x-content-type-options", "nosniff");
  res.headers.set("referrer-policy", "same-origin");
  return res;
}

function joined(head: ReadableStream<Uint8Array>, tail: Promise<string>): ReadableStream<Uint8Array> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  void (async () => {
    await head.pipeTo(writable, { preventClose: true });
    const w = writable.getWriter();
    await w.write(new TextEncoder().encode(await tail));
    await w.close();
  })().catch(() => {}); // 途中で閉じられた
  return readable;
}
/** 自分で圧縮し、先頭を書いたところで押し出す。配信網の圧縮に任せると、後ろのデータが揃うまで先頭も止まり、JavaScriptとCSSを取りに行くのが遅れる */
function gzipped(head: string, tail: Promise<string>): ReadableStream<Uint8Array> {
  const z = createGzip();
  return new ReadableStream<Uint8Array>({
    start(c) {
      z.on("data", (b: Uint8Array) => c.enqueue(new Uint8Array(b)));
      z.on("end", () => c.close());
      z.on("error", (e) => c.error(e));
      z.write(head);
      z.flush(constants.Z_SYNC_FLUSH);
      void tail.then((t) => z.end(t));
    },
    cancel: () => void z.destroy(),
  });
}

const meOf = async (env: WorkerEnv, user: Ctx["user"]): Promise<Row> => {
  const { results } = await env.DB.prepare("SELECT d.slug, d.id FROM databases d LEFT JOIN members m ON m.database_id = d.id AND m.user_id = ? WHERE d.slug IS NOT NULL AND (m.user_id IS NOT NULL OR (d.deleted_at IS NULL AND ? = 1))").bind(user.id, Number(!!user.is_owner)).all<{ slug: string; id: string }>();
  return { user, mcp_url: `${env.APP_ORIGIN}/mcp`, origins: originsOf(env), slugs: Object.fromEntries(results.map((d) => [d.slug, d.id])) };
};
/** 最初の表示に要るもの。読めなかったものは入れず、画面が自分で読んでエラーを出す */
async function boot(request: Request, env: WorkerEnv, url: URL): Promise<Row | undefined> {
  const ms: Record<string, number> = {};
  const user = await timed(ms, "auth", currentUser(env, request));
  if (!user) return;
  const ctx: Ctx = { env, user, actor: "human", via: "web", scopes: new Set(SCOPES) };
  const read = (name: string, input: Row) => timed(ms, name, OPS.get(name)!.run(ctx, input)).catch(() => undefined);
  const db = dbRoute(url.pathname);
  const input = db && pageInput(db.ref, db.rest, url.searchParams);
  const [me, databases, schema, page] = await Promise.all([timed(ms, "me", meOf(env, user)), splitPath(url.pathname).length ? undefined : read("list_databases", {}), db ? read("get_schema", { database_id: db.ref }) : undefined, input ? read("load_page", input) : undefined]);
  return { me, databases, schema, page, ms };
}

async function api(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === "/auth/logout" && request.method === "POST") return logout(env, request);
  const ms: Record<string, number> = {};
  const user = await timed(ms, "auth", currentUser(env, request));
  if (!user) return json({ error: { code: "unauthenticated", message: "ログインしてください" } }, 401);
  const ctx: Ctx = { env, user, actor: "human", via: "web", scopes: new Set(SCOPES) };
  const route = `${request.method} ${path}`;
  let m: RegExpExecArray | null;

  if ((m = /^POST \/api\/op\/([a-z_]+)$/.exec(route))) {
    const op = OPS.get(m[1]);
    if (!op) return json({ error: { code: "not_found", message: "操作がありません" } }, 404);
    const body = await request.json().catch(() => {
      throw invalid("JSONとして読めません");
    });
    const res = json(await timed(ms, "op", op.run(ctx, body)));
    res.headers.set("server-timing", Object.entries(ms).map(([k, v]) => `${k};dur=${v}`).join(", "));
    return res;
  }
  if (route === "GET /api/me") {
    return json(await meOf(env, user));
  }
  if (route === "GET /api/connections") {
    const { results } = await env.DB.prepare("SELECT id, client_name, scopes, created_at, last_used_at FROM mcp_connections WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC").bind(user.id).all();
    return json({ connections: results });
  }
  if ((m = /^PATCH \/api\/connections\/(mcp_[a-z0-9]{16})$/.exec(route))) {
    const want = ((await request.json()) as Row).scopes;
    if (!Array.isArray(want)) throw invalid("scopes を指定してください");
    // 発行済みトークンの範囲を超えて広げることはできない（広げるには接続し直す）
    const cur = await env.DB.prepare("SELECT scopes FROM mcp_connections WHERE id = ? AND user_id = ?").bind(m[1], user.id).first<Row>();
    if (!cur) throw new AppError("not_found", "接続が見つかりません");
    const next = cur.scopes.split(" ").filter((s: string) => s === "read" || want.includes(s));
    await env.DB.prepare("UPDATE mcp_connections SET scopes = ? WHERE id = ? AND user_id = ?").bind(next.join(" "), m[1], user.id).run();
    return json({ scopes: next });
  }
  if ((m = /^DELETE \/api\/connections\/(mcp_[a-z0-9]{16})$/.exec(route))) {
    await env.DB.prepare("UPDATE mcp_connections SET revoked_at = ? WHERE id = ? AND user_id = ?").bind(new Date().toISOString(), m[1], user.id).run();
    const { items } = await env.OAUTH_PROVIDER.listUserGrants(user.id);
    for (const g of items) if ((g.metadata as Partial<McpProps>)?.connectionId === m[1]) await env.OAUTH_PROVIDER.revokeGrant(g.id, user.id);
    return json({ revoked: true });
  }
  if ((m = /^POST \/api\/files\/(db_[a-z0-9]{16})$/.exec(route))) {
    await requireRole(ctx, m[1], "editor");
    return json(await saveImage(ctx, m[1], new Uint8Array(await limited(request, 10_000_000))));
  }
  if ((m = /^GET \/files\/(db_[a-z0-9]{16})\/(ast_[a-z0-9]{16})$/.exec(route))) {
    await requireRole(ctx, m[1], "viewer");
    const o = await env.FILES.get(`${m[1]}/${m[2]}`);
    if (!o) return new Response(null, { status: 404 });
    return new Response(o.body, { headers: { "content-type": o.httpMetadata?.contentType ?? "application/octet-stream", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
  }
  if ((m = /^GET \/api\/export\/(db_[a-z0-9]{16})$/.exec(route))) {
    await requireRole(ctx, m[1], "viewer");
    return new Response(await exportZip(ctx, m[1]), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="database-${new Date().toISOString().slice(0, 10)}.zip"`, "cache-control": "no-store" } });
  }
  if (route === "POST /api/import") {
    if (!user.can_create_database) throw new AppError("forbidden", "データベースを作れるのは管理者だけです");
    return json(await importData(ctx, new Uint8Array(await limited(request, 70_000_000))));
  }
  return json({ error: { code: "not_found", message: "見つかりません" } }, 404);
}

async function limited(request: Request, max: number): Promise<ArrayBuffer> {
  if (Number(request.headers.get("content-length") ?? 0) > max) throw new AppError("too_large", "ファイルが大きすぎます");
  const b = await request.arrayBuffer();
  if (b.byteLength > max) throw new AppError("too_large", "ファイルが大きすぎます");
  return b;
}

const providers = new Map<string, OAuthProvider<WorkerEnv>>();
function oauth(env: WorkerEnv): OAuthProvider<WorkerEnv> {
  let p = providers.get(env.APP_ORIGIN);
  if (!p) {
    p = new OAuthProvider<WorkerEnv>({
      apiRoute: "/mcp", apiHandler: mcpHandler, defaultHandler: { fetch: (r: Request, e: WorkerEnv) => app(r, e) },
      authorizeEndpoint: "/authorize", tokenEndpoint: "/token", clientRegistrationEndpoint: "/register",
      scopesSupported: SCOPES, requiredScopes: ["read"], accessTokenTTL: 3600,
      resourceMetadata: { resource: `${env.APP_ORIGIN}/mcp`, resource_name: SERVICE },
    });
    providers.set(env.APP_ORIGIN, p);
  }
  return p;
}

/** 毎日の書き出し。D1のTime Travel（30日）とは別に、読み戻せる形でR2に残す。 */
export async function nightly(env: WorkerEnv): Promise<void> {
  const t = Date.now();
  await env.DB.batch([env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t), env.DB.prepare("DELETE FROM login_states WHERE expires_at < ?").bind(t)]);
  const { results } = await env.DB.prepare("SELECT id FROM databases WHERE deleted_at IS NULL").all<{ id: string }>();
  const day = (n: number) => new Date(t - n * 86400_000).toISOString().slice(0, 10);
  for (const { id } of results) {
    try {
      await env.FILES.put(`backups/${day(0)}/${id}.json`, JSON.stringify(await exportData(env.DB, id)), { httpMetadata: { contentType: "application/json" } });
    } catch (e) {
      console.error("backup failed", id, e);
    }
  }
  // 個人の記録は、共有データの書き出しとは別のファイルにする（復旧のときだけ使い、画面やMCPからは読めない）
  const notes = await env.DB.prepare("SELECT * FROM user_notes").all<Row>();
  if (notes.results.length) await env.FILES.put(`backups/${day(0)}/user_notes.json`, JSON.stringify(notes.results), { httpMetadata: { contentType: "application/json" } });
  const old = await env.FILES.list({ prefix: "backups/" });
  const drop = old.objects.map((o) => o.key).filter((k) => k.split("/")[1] < day(60));
  if (drop.length) await env.FILES.delete(drop);
}

export default {
  fetch: (request: Request, base: WorkerEnv, ctx: ExecutionContext) => {
    const env = withOrigin(base, request);
    // http で開かれたら https へ移す。Cookieが https だけのものなので、そのままではログインできない
    const url = new URL(request.url), own = new URL(env.APP_ORIGIN);
    if (url.protocol === "http:" && own.protocol === "https:" && url.host === own.host) return Promise.resolve(new Response(null, { status: 308, headers: { location: `${own.origin}${url.pathname}${url.search}` } }));
    return oauth(env).fetch(request, env, ctx);
  },
  scheduled: (_e: ScheduledController, env: WorkerEnv, ctx: ExecutionContext) => ctx.waitUntil(nightly(env)),
} satisfies ExportedHandler<WorkerEnv>;
