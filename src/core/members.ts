/** 参加者と招待。画面だけで行い、MCPには出さない（SPEC 8.4） */
import { AppError, invalid, newId, notFound, now, requireSystem, sha256, type Ctx, type Role, type Row } from "./base";

export async function listMembers(ctx: Ctx, databaseId: string): Promise<Row> {
  const { DB } = ctx.env;
  const [m, i] = await DB.batch<Row>([
    DB.prepare("SELECT u.id, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.database_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.name").bind(databaseId),
    DB.prepare("SELECT id, role, created_at, expires_at FROM invites WHERE database_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC").bind(databaseId, now()),
  ]);
  const members = m.results.map((x) => ({ ...x, me: x.id === ctx.user.id }) as Row);
  return { members, ...((ctx.user.is_owner || members.some((x) => x.me && x.role === "owner")) ? { invites: i.results } : {}) };
}
export async function createInvite(ctx: Ctx, databaseId: string, role: string, days: number): Promise<Row> {
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const id = newId("inv");
  const expires = new Date(Date.now() + days * 86400_000).toISOString();
  await ctx.env.DB.prepare("INSERT INTO invites (id, database_id, role, token_hash, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?)").bind(id, databaseId, role, await sha256(token), ctx.user.id, now(), expires).run();
  return { invite: { id, role, expires_at: expires }, url: `${ctx.env.APP_ORIGIN}/invite/${token}` };
}
export async function revokeInvite(ctx: Ctx, databaseId: string, id: string): Promise<Row> {
  const r = await ctx.env.DB.prepare("UPDATE invites SET revoked_at = ? WHERE id = ? AND database_id = ? AND used_at IS NULL AND revoked_at IS NULL").bind(now(), id, databaseId).run();
  if (!r.meta.changes) throw notFound("使う前の招待");
  return { revoked: true };
}
/** 所有者は何人でもよいが、最後の1人は外すことも役割を下げることもできない。同時に行われても0人にならないよう、1つの文で確かめて変える */
export async function setMember(ctx: Ctx, databaseId: string, userId: string, role: Role | null): Promise<Row> {
  const { DB } = ctx.env;
  if (role === "owner") requireSystem(ctx);
  const at = "WHERE database_id = ?1 AND user_id = ?2";
  // DB 管理者を変更できるのはシステム管理者だけ。更新時の役割で判定する。
  const canChange = ctx.user.is_owner ? "1" : "role <> 'owner'";
  const keep = "(role <> 'owner' OR EXISTS (SELECT 1 FROM members o WHERE o.database_id = ?1 AND o.role = 'owner' AND o.user_id <> ?2))";
  const q = role === "owner" ? DB.prepare(`UPDATE members SET role = 'owner' ${at}`).bind(databaseId, userId)
    : role ? DB.prepare(`UPDATE members SET role = ?3 ${at} AND ${canChange} AND ${keep}`).bind(databaseId, userId, role)
    : DB.prepare(`DELETE FROM members ${at} AND ${canChange} AND ${keep}`).bind(databaseId, userId);
  if (!(await q.run()).meta.changes) {
    const member = await DB.prepare(`SELECT role FROM members ${at}`).bind(databaseId, userId).first<{ role: Role }>();
    if (member?.role === "owner") {
      requireSystem(ctx);
      throw invalid("DB 管理者が1人もいなくなるため、先にほかの参加者を DB 管理者にしてください");
    }
    throw notFound("参加者");
  }
  return role ? { user_id: userId, role } : { removed: true };
}

const ACTIVE = "(u.can_create_database = 1 OR EXISTS (SELECT 1 FROM members m WHERE m.user_id = u.id))";
/** 今使える人と、DB 管理者として登録されている参加先の一覧。 */
export async function listUsers(ctx: Ctx): Promise<Row> {
  requireSystem(ctx);
  const { results } = await ctx.env.DB.prepare(
    `SELECT u.id, u.name, u.created_at, u.can_create_database AS admin, u.is_owner AS first,
       (SELECT count(*) FROM members m JOIN databases d ON d.id = m.database_id WHERE m.user_id = u.id AND d.deleted_at IS NULL) AS databases,
       (SELECT json_group_array(json_object('id', d.id, 'slug', d.slug, 'name', d.name) ORDER BY d.name, d.id)
        FROM members m JOIN databases d ON d.id = m.database_id
        WHERE m.user_id = u.id AND m.role = 'owner' AND d.deleted_at IS NULL) AS owned_databases
     FROM users u WHERE ${ACTIVE} ORDER BY u.is_owner DESC, u.can_create_database DESC, u.created_at`,
  ).all<Row>();
  return { users: results.map((u) => ({
    ...u, admin: !!u.admin, first: !!u.first, role: u.first ? "system" : u.admin ? "database" : "none",
    owned_databases: JSON.parse(u.owned_databases),
  })) };
}
export async function setAdmin(ctx: Ctx, userId: string, admin: boolean): Promise<Row> {
  requireSystem(ctx);
  const r = await ctx.env.DB.prepare(`UPDATE users AS u SET can_create_database = ? WHERE u.id = ? AND u.is_owner = 0 AND ${ACTIVE}`).bind(admin ? 1 : 0, userId).run();
  if (!r.meta.changes) throw notFound("変更できる利用者");
  return { user_id: userId, admin };
}

export async function findInvite(db: D1Database, by: { token?: string; id?: string }): Promise<Row | null> {
  return db.prepare(
    `SELECT i.id, i.database_id, i.role, d.name, d.theme FROM invites i JOIN databases d ON d.id = i.database_id
     WHERE i.${by.token ? "token_hash" : "id"} = ? AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ? AND d.deleted_at IS NULL`,
  ).bind(by.token ? await sha256(by.token) : by.id, now()).first<Row>();
}
/** 招待を1回だけ使う。既に参加している人が開いても、招待は減らず役割も変わらない */
export async function useInvite(db: D1Database, inviteId: string, who: { id: string } | { iss: string; sub: string; name?: string }): Promise<{ database_id: string; user_id: string }> {
  const gone = new AppError("not_found", "この招待は使えません");
  const inv = await findInvite(db, { id: inviteId });
  if (!inv) throw gone;
  const known = "id" in who ? who : await db.prepare("SELECT id FROM users WHERE iss = ? AND sub = ?").bind(who.iss, who.sub).first<{ id: string }>();
  if (known && (await db.prepare("SELECT 1 FROM members WHERE database_id = ? AND user_id = ?").bind(inv.database_id, known.id).first())) return { database_id: inv.database_id, user_id: known.id };
  const uid = known?.id ?? newId("usr");
  const at = now();
  const mine = "EXISTS (SELECT 1 FROM invites WHERE id = ? AND used_by = ? AND used_at = ?)";
  const res = await db.batch([
    db.prepare("UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?").bind(at, uid, inviteId, at),
    ...("iss" in who && !known ? [db.prepare(`INSERT INTO users (id, iss, sub, name, can_create_database, is_owner, created_at) SELECT ?, ?, ?, ?, 0, 0, ? WHERE ${mine}`).bind(uid, who.iss, who.sub, (who.name ?? "名前なし").slice(0, 100), at, inviteId, uid, at)] : []),
    db.prepare(`INSERT INTO members (database_id, user_id, role) SELECT database_id, ?, role FROM invites WHERE id = ? AND ${mine}`).bind(uid, inviteId, inviteId, uid, at),
  ]);
  if (!res[0].meta.changes) throw gone;
  return { database_id: inv.database_id, user_id: uid };
}
