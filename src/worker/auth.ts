/**
 * ログインはすべて Wagaya Auth（OIDC）に任せる。
 * - 画面：/auth/login → /auth/callback でこのサービスのセッションを作る
 * - MCP：このWorkerがOAuthゲートウェイになり、/oauth/callback で本人確認してから専用トークンを発行する
 * Wagaya Auth のトークンはこのファイルの外に出さない。
 */
import type { AuthRequest, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import * as oidc from "openid-client";
import { AppError, newId, now, sha256, type Env, type Row, type Scope } from "../core/base";
import { findInvite, useInvite } from "../core/members";
import { esc, notInvited, page, SERVICE } from "./pages";
import { admit, toUser, userById, type Identity, type User } from "./users";

export type WorkerEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };
export interface McpProps {
  userId: string;
  connectionId: string;
}
export const SCOPES: Scope[] = ["read", "write", "schema", "destructive"];
const SESSION_DAYS = 30;

const configs = new Map<string, Promise<oidc.Configuration>>();
function wagaya(env: Env): Promise<oidc.Configuration> {
  if (!env.WAGAYA_CLIENT_ID || !env.WAGAYA_CLIENT_SECRET) return Promise.reject(new Error("Wagaya Auth is not configured"));
  const key = `${env.WAGAYA_ISSUER}\n${env.WAGAYA_CLIENT_ID}`;
  let p = configs.get(key);
  if (!p) {
    p = oidc.discovery(new URL(env.WAGAYA_ISSUER), env.WAGAYA_CLIENT_ID, undefined, oidc.ClientSecretBasic(env.WAGAYA_CLIENT_SECRET)).then((c) => (oidc.enableNonRepudiationChecks(c), c));
    p.catch(() => configs.delete(key));
    configs.set(key, p);
  }
  return p;
}
async function upstreamUrl(env: Env, path: string, t: { state: string; nonce: string; verifier: string }): Promise<string> {
  return oidc.buildAuthorizationUrl(await wagaya(env), {
    redirect_uri: `${env.APP_ORIGIN}${path}`, scope: "openid profile email", state: t.state, nonce: t.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(t.verifier), code_challenge_method: "S256",
  }).href;
}
async function identify(env: Env, request: Request, path: string, t: { state: string; nonce: string; verifier: string }): Promise<Identity> {
  const config = await wagaya(env);
  const url = new URL(`${env.APP_ORIGIN}${path}`);
  url.search = new URL(request.url).search;
  const tokens = await oidc.authorizationCodeGrant(config, url, { pkceCodeVerifier: t.verifier, expectedState: t.state, expectedNonce: t.nonce, idTokenExpected: true });
  const c = tokens.claims()!;
  let info: Row = c;
  // メールアドレスがIDトークンになければUserInfoで確かめる（sub の一致はライブラリが検証する）
  if (c.email === undefined && config.serverMetadata().userinfo_endpoint) info = { ...(await oidc.fetchUserInfo(config, tokens.access_token, c.sub)) };
  return { iss: c.iss, sub: c.sub, name: info.name, email: info.email, email_verified: info.email_verified };
}

// ---------------------------------------------------------------- 画面のセッション

const secure = (env: Env) => env.APP_ORIGIN.startsWith("https:");
const cookieName = (env: Env, n: string) => (secure(env) ? `__Host-${n}` : n);
const setCookie = (env: Env, n: string, v: string, maxAge: number) => `${cookieName(env, n)}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(env) ? "; Secure" : ""}`;
function getCookie(env: Env, request: Request, n: string): string | undefined {
  const name = cookieName(env, n);
  for (const c of (request.headers.get("cookie") ?? "").split(/;\s*/)) if (c.startsWith(`${name}=`)) return c.slice(name.length + 1);
}
const token = () => oidc.randomState();
const redirect = (to: string, headers = new Headers()) => {
  headers.set("location", to);
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers });
};

export async function currentUser(env: Env, request: Request): Promise<User | null> {
  const t = getCookie(env, request, "session");
  if (!t) return null;
  const u = await env.DB.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?").bind(await sha256(t), Date.now()).first<Row>();
  return u ? toUser(u) : null;
}
async function startSession(env: Env, user: User, to: string): Promise<Response> {
  const t = token();
  await env.DB.prepare("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?,?,?)").bind(await sha256(t), user.id, Date.now() + SESSION_DAYS * 86400_000).run();
  const h = new Headers();
  h.append("set-cookie", setCookie(env, "session", t, SESSION_DAYS * 86400));
  h.append("set-cookie", setCookie(env, "login", "", 0));
  return redirect(to, h);
}
const safePath = (p: string | null) => (p && /^\/(?![/\\])/.test(p) && !p.startsWith("/auth/") ? p : "/");

export async function login(env: Env, request: Request): Promise<Response> {
  const to = safePath(new URL(request.url).searchParams.get("to"));
  if (devLogin(env, request)) {
    // 招待の確認用に、?as=guest で別の人としても入れる
    const user = await admit(env, new URL(request.url).searchParams.get("as") === "guest" ? DEV_GUEST : { iss: "dev", sub: "dev", name: "開発者", email: env.OWNER_EMAIL, email_verified: true });
    return user ? startSession(env, user, to) : notInvited();
  }
  return startLogin(env, { to });
}
const DEV_GUEST: Identity = { iss: "dev", sub: "guest", name: "ゲスト" };
/** 招待から来たときは、招待のIDだけを控える（トークンは保存しない） */
async function startLogin(env: Env, data: { to: string; invite?: string }): Promise<Response> {
  const t = { state: token(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
  const bind = token();
  let url: string;
  try {
    url = await upstreamUrl(env, "/auth/callback", t);
  } catch (e) {
    console.error("wagaya discovery failed", (e as Error).message);
    return page("ログインできません", "<p>Wagaya Auth に接続できません。しばらくしてからお試しください。</p>", 503);
  }
  await env.DB.prepare("INSERT INTO login_states (id_hash, data, expires_at) VALUES (?,?,?)").bind(await sha256(bind), JSON.stringify({ ...t, ...data }), Date.now() + 600_000).run();
  const h = new Headers();
  h.append("set-cookie", setCookie(env, "login", bind, 600));
  return redirect(url, h);
}
/** 開発用ログイン。自分の端末（localhost）で、明示的に有効にしたときだけ働く。 */
export function devLogin(env: Env, request: Request): boolean {
  return env.DEV_LOGIN === "1" && new URL(request.url).hostname === "localhost" && new URL(env.APP_ORIGIN).hostname === "localhost";
}

export async function loginCallback(env: Env, request: Request): Promise<Response> {
  const bind = getCookie(env, request, "login");
  // 使い捨てにするため、読むと同時に消す
  const row = bind && (await env.DB.prepare("DELETE FROM login_states WHERE id_hash = ? AND expires_at > ? RETURNING data").bind(await sha256(bind), Date.now()).first<Row>());
  const retry = '<p><a class="b" href="/auth/login">もう一度ログイン</a></p>';
  if (!row) return page("ログインをやり直してください", `<p>有効期限が切れたか、別のブラウザーで開かれました。</p>${retry}`, 400);
  const t = JSON.parse(row.data);
  let who: Identity;
  try {
    who = await identify(env, request, "/auth/callback", t);
  } catch (e) {
    console.warn("login failed", (e as Error).name, (e as Error).message);
    return page("ログインできませんでした", retry, 400);
  }
  if (t.invite) return joinWith(env, t.invite, who);
  const user = await admit(env, who);
  return user ? startSession(env, user, t.to) : notInvited();
}

const badInvite = () => page("この招待は使えません", "<p>期限が切れたか、取り消されたか、既に使われています。招待した人に、新しいリンクを頼んでください。</p>", 410);
async function joinWith(env: Env, inviteId: string, who: Identity): Promise<Response> {
  try {
    const r = await useInvite(env.DB, inviteId, who);
    return startSession(env, (await userById(env, r.user_id))!, `/${r.database_id}`);
  } catch (e) {
    if (e instanceof AppError) return badInvite();
    throw e;
  }
}
/** 招待リンク。開いただけでは使わず、ボタンを押して初めて参加する */
export async function invite(env: Env, request: Request, token: string): Promise<Response> {
  const inv = await findInvite(env.DB, { token });
  if (!inv) return badInvite();
  const user = await currentUser(env, request);
  if (request.method === "GET") {
    const role = inv.role === "editor" ? "見ることと、編集すること" : "見ることと、自分だけの記録を付けること";
    return page(`「${inv.name}」への招待`, `<p>参加すると、このデータベースを${role}ができます。</p><form method="post"><button>${user ? `${esc(user.name)}として参加する` : "Wagaya Auth でログインして参加する"}</button></form>${user ? "" : "<p><small>ログインに使うのは名前とIDだけです。メールアドレスは保存しません。</small></p>"}`);
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (request.headers.get("origin") !== env.APP_ORIGIN) return page("参加できませんでした", "<p>招待リンクを開き直してください。</p>", 403);
  if (user) {
    try {
      const r = await useInvite(env.DB, inv.id, user);
      return redirect(`/${r.database_id}`);
    } catch (e) {
      if (e instanceof AppError) return badInvite();
      throw e;
    }
  }
  return devLogin(env, request) ? joinWith(env, inv.id, DEV_GUEST) : startLogin(env, { to: "/", invite: inv.id });
}

export async function logout(env: Env, request: Request): Promise<Response> {
  const t = getCookie(env, request, "session");
  if (t) await env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await sha256(t)).run();
  return new Response(null, { status: 204, headers: { "set-cookie": setCookie(env, "session", "", 0) } });
}

// ---------------------------------------------------------------- MCPのOAuthゲートウェイ

const SCOPE_TEXT: Record<Scope, [string, string]> = {
  read: ["読む", "データベースの中身と履歴を読みます（必須）"],
  write: ["書く", "レコードの追加・更新、取り込み、取り消しをします"],
  schema: ["構造を変える", "データベース、テーブル、フィールドを追加・変更します"],
  destructive: ["削除する", "レコードや定義を削除します（ごみ箱から戻せます）"],
};
const consentScript = `
  const statusLine = document.getElementById("consent-status");
  const buttons = document.querySelectorAll("form button");
  function setPending(message) {
    statusLine.textContent = message;
    for (const button of buttons) button.disabled = !!message;
  }
  document.addEventListener("submit", (event) => {
    if (statusLine.textContent) return event.preventDefault();
    setPending(event.target.elements.mode.value === "allow" ? "接続中…" : "拒否しています…");
  });
  window.addEventListener("pageshow", () => setPending(""));
`;

const failed = (m: string, headers?: Headers, status = 400) => page("接続できませんでした", `<p>${esc(m)}</p><p>AIクライアントから接続をやり直してください。</p>`, status, headers);
const withHeaders = (res: Response, from: Headers) => (from.forEach((v, k) => k !== "location" && res.headers.append(k, v)), res);

export async function authorize(env: WorkerEnv, request: Request): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    let req: AuthRequest;
    try {
      req = await oauth.parseAuthRequest(request);
    } catch {
      return failed("認可リクエストが不正です。");
    }
    const d = await oauth.describeConsent(req);
    const { handle, headers } = await oauth.beginConsent(req);
    const h = `<input type="hidden" name="handle" value="${esc(handle)}">`;
    const boxes = SCOPES.map((s) => `<label><input type="checkbox" name="scope" value="${s}"${s === "destructive" ? "" : " checked"}${s === "read" ? " disabled" : ""}> ${SCOPE_TEXT[s][0]}<small>${SCOPE_TEXT[s][1]}</small></label>`).join("");
    return withHeaders(
      page(`${SERVICE}への接続`, `<p><strong>${esc(d.clientName ?? req.clientId)}</strong>（${esc(d.redirectHost)}）が、${SERVICE}にあるあなたのデータベースへの接続を求めています。心当たりがなければ拒否してください。</p>
        <form method="post">${h}<input type="hidden" name="mode" value="allow">${boxes}<button>Wagaya Auth でログインして許可</button></form>
        <form method="post">${h}<input type="hidden" name="mode" value="deny"><button class="sub">拒否</button></form>
        <p id="consent-status" role="status"></p>`, 200, undefined, consentScript),
      headers,
    );
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  try {
    if (form.get("mode") !== "allow") return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
    const picked = new Set(form.getAll("scope").map(String));
    const scope = SCOPES.filter((s) => s === "read" || picked.has(s));
    const approved = await oauth.approveConsent(request, handle, { scope });
    if (devLogin(env, request)) {
      const user = await admit(env, { iss: "dev", sub: "dev", name: "開発者", email: env.OWNER_EMAIL, email_verified: true });
      return user ? complete(env, approved.request, user, scope, approved.headers) : notInvited();
    }
    const t = { nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() };
    const { state, headers } = await oauth.beginUpstream(approved.request, { data: { ...t, scope }, headers: approved.headers });
    return redirect(await upstreamUrl(env, "/oauth/callback", { ...t, state }), new Headers(headers));
  } catch (e) {
    console.warn("consent failed", (e as Error).name, (e as Error).message);
    return failed("画面の有効期限が切れたか、Wagaya Auth に接続できませんでした。");
  }
}

export async function oauthCallback(env: WorkerEnv, request: Request): Promise<Response> {
  type Data = { nonce: string; verifier: string; scope: Scope[] };
  let up: Awaited<ReturnType<typeof env.OAUTH_PROVIDER.finishUpstream<Data>>>;
  try {
    up = await env.OAUTH_PROVIDER.finishUpstream<Data>(request);
  } catch (e) {
    console.warn("upstream state rejected", (e as Error).message);
    return failed("ログインの有効期限が切れたか、別のブラウザーで開かれました。");
  }
  let who: Identity;
  try {
    who = await identify(env, request, "/oauth/callback", { ...up.data, state: new URL(request.url).searchParams.get("state") ?? "" });
  } catch (e) {
    console.warn("mcp login failed", (e as Error).name, (e as Error).message);
    return failed("ログインを完了できませんでした。", new Headers(up.headers));
  }
  const user = await admit(env, who);
  return user ? complete(env, up.request, user, up.data.scope, up.headers) : notInvited(new Headers(up.headers));
}

async function complete(env: WorkerEnv, req: AuthRequest, user: User, scope: Scope[], headers: Headers): Promise<Response> {
  const id = newId("mcp");
  const client = await env.OAUTH_PROVIDER.lookupClient(req.clientId);
  await env.DB.prepare("INSERT INTO mcp_connections (id, user_id, client_name, scopes, created_at) VALUES (?,?,?,?,?)").bind(id, user.id, (client?.clientName ?? "MCPクライアント").slice(0, 100), scope.join(" "), now()).run();
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({ request: req, userId: user.id, metadata: { connectionId: id }, scope, props: { userId: user.id, connectionId: id } satisfies McpProps });
  return redirect(redirectTo, new Headers(headers));
}
