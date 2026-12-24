import { newId, now, type Env, type Row } from "../core/base";

export interface Identity {
  iss: string;
  sub: string;
  name?: string;
  email?: string;
  email_verified?: boolean;
}
export interface User {
  id: string;
  name: string;
  can_create_database: boolean;
  is_owner: boolean;
}
export const toUser = (r: Row): User => ({ id: r.id, name: r.name, can_create_database: !!r.can_create_database, is_owner: !!r.is_owner });

/**
 * 使ってよい人だけを利用者として返す。画面とMCPで同じ判定を使う。
 * 最初の管理者だけは確認済みメールアドレスで照合し、以後は (iss, sub) で識別する。
 */
export async function admit(env: Env, who: Identity): Promise<User | null> {
  const known = await env.DB.prepare("SELECT * FROM users WHERE iss = ? AND sub = ?").bind(who.iss, who.sub).first<Row>();
  if (known) {
    // 招待で参加した人は、どのデータベースからも外されたら使えなくなる
    if (known.is_owner || known.can_create_database || (await env.DB.prepare("SELECT 1 FROM members WHERE user_id = ?").bind(known.id).first())) return toUser(known);
    return null;
  }
  const owner = env.OWNER_EMAIL?.trim().toLowerCase();
  if (!owner || who.email_verified !== true || who.email?.trim().toLowerCase() !== owner) return null;
  // is_owner の一意索引により、最初の管理者が既にいれば何も起きない
  await env.DB.prepare("INSERT OR IGNORE INTO users (id, iss, sub, name, can_create_database, is_owner, created_at) VALUES (?,?,?,?,1,1,?)").bind(newId("usr"), who.iss, who.sub, who.name ?? "管理者", now()).run();
  const row = await env.DB.prepare("SELECT * FROM users WHERE iss = ? AND sub = ?").bind(who.iss, who.sub).first<Row>();
  return row ? toUser(row) : null;
}

export async function userById(env: Env, id: string): Promise<User | null> {
  const r = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<Row>();
  return r ? toUser(r) : null;
}
