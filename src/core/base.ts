import { SLUG } from "../shared/route";

export type Scope = "read" | "write" | "schema" | "destructive";
export type Role = "owner" | "editor" | "viewer";
export type Row = Record<string, any>;

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  OAUTH_KV: KVNamespace;
  /** このサービスのURL。リクエストの間は、開かれているホスト名のものになる（withOrigin） */
  APP_ORIGIN: string;
  /** ほかに受け付けるURL。空白区切り */
  ALT_ORIGINS?: string;
  WAGAYA_ISSUER: string;
  WAGAYA_CLIENT_ID: string;
  WAGAYA_CLIENT_SECRET?: string;
  OWNER_EMAIL?: string;
  DEV_LOGIN?: string;
  /** 公開した版。wrangler.jsonc の version_metadata */
  VERSION?: WorkerVersionMetadata;
}

export interface Ctx {
  env: Env;
  user: { id: string; name: string; can_create_database: boolean; /** 最初の管理者。ほかの管理者を決められる */ is_owner?: boolean };
  actor: "human" | "ai";
  via: "web" | "mcp";
  connectionId?: string;
  scopes: ReadonlySet<Scope>;
  /** 1回の表示の中で使い回す定義。読むだけの操作で使い、書き込みでは使わない */
  schemas?: Map<string, Promise<unknown>>;
  /** テストで差し替える */
  fetch?: typeof fetch;
}

/** このサービスが受け付けるURL。先頭が、いま使っているもの */
export const originsOf = (env: Env): string[] => [env.APP_ORIGIN, ...(env.ALT_ORIGINS ?? "").split(/\s+/).filter(Boolean)];
/** 開かれたホスト名に合わせる。設定にないホスト名なら、主なURLのまま */
export function withOrigin<E extends Env>(env: E, request: Request): E {
  const all = originsOf(env), { host } = new URL(request.url);
  const now = all.find((o) => new URL(o).host === host);
  return !now || now === env.APP_ORIGIN ? env : { ...env, APP_ORIGIN: now, ALT_ORIGINS: all.filter((o) => o !== now).join(" ") };
}

/** 利用者やAIが直せるエラー。対象と直し方を必ず伝える。 */
export class AppError extends Error {
  constructor(
    public code: "not_found" | "forbidden" | "invalid" | "conflict" | "too_large" | "busy",
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}
export const invalid = (m: string, d?: unknown) => new AppError("invalid", m, d);
export const notFound = (what: string) => new AppError("not_found", `${what}が見つかりません`);

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
export function newId(prefix: string): string {
  return `${prefix}_${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => ALPHABET[b % 32]).join("")}`;
}
export const now = () => new Date().toISOString();

export async function sha256(s: string | ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", typeof s === "string" ? new TextEncoder().encode(s) : s);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const dbPath = (d: Row): string => `/${d.slug ?? d.id}`;
/** 短い名前で指定されたデータベースのID。見つからなければ、参加していないときと同じく「見つかりません」になる */
export async function databaseId(db: D1Database, ref: string): Promise<string> {
  return SLUG.test(ref) ? ((await db.prepare("SELECT id FROM databases WHERE slug = ?").bind(ref).first<{ id: string }>())?.id ?? ref) : ref;
}
export async function dbUrl(ctx: Ctx, id: string): Promise<string> {
  return `${ctx.env.APP_ORIGIN}${dbPath((await ctx.env.DB.prepare("SELECT id, slug FROM databases WHERE id = ?").bind(id).first<Row>()) ?? { id })}`;
}

export function requireSystem(ctx: Ctx): void {
  if (!ctx.user.is_owner) throw new AppError("forbidden", "この操作にはシステム管理者（system）の権限が必要です");
}

export const ROLE_NAMES: Record<Role, string> = { owner: "DB 管理者", editor: "編集者", viewer: "閲覧者" };
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

/** システム管理者は参加先にかかわらず DB 管理者として扱う。 */
export function effectiveRole(user: Ctx["user"], role: Role | null): Role | null {
  return user.is_owner ? "owner" : role;
}

/** 全操作の入口で、データベースの有効な役割を確認する。 */
export async function requireRole(ctx: Ctx, databaseId: string, need: Role, opts: { allowDeleted?: boolean } = {}): Promise<Role> {
  const row = await ctx.env.DB.prepare(
    `SELECT m.role, d.deleted_at
     FROM databases d LEFT JOIN members m ON m.database_id = d.id AND m.user_id = ?
     WHERE d.id = ?`,
  )
    .bind(ctx.user.id, databaseId)
    .first<{ role: Role | null; deleted_at: string | null }>();
  if (!row || (row.deleted_at && (!opts.allowDeleted || (!row.role && !ctx.user.is_owner)))) throw notFound("データベース");
  const role = effectiveRole(ctx.user, row.role);
  if (!role) throw notFound("データベース");
  if (RANK[role] < RANK[need]) throw new AppError("forbidden", `この操作には${ROLE_NAMES[need]}（${need}）の役割が必要です`);
  return role;
}
