/** 参加者と招待。画面だけで行い、MCPには出さない（SPEC 8.4） */
import { AppError, invalid, newId, notFound, now, sha256, type Ctx, type Row } from "./base";

export async function listMembers(ctx: Ctx, databaseId: string): Promise<Row> {
  const { DB } = ctx.env;
  const [m, i] = await DB.batch<Row>([
    DB.prepare("SELECT u.id, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.database_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, u.name").bind(databaseId),
    DB.prepare("SELECT id, role, created_at, expires_at FROM invites WHERE database_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC").bind(databaseId, now()),
  ]);
  const members = m.results.map((x) => ({ ...x, me: x.id === ctx.user.id }) as Row);
  return { members, ...(members.some((x) => x.me && x.role === "owner") ? { invites: i.results } : {}) };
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
/** 所有者は必ず1人。所有者自身の役割は、引き継ぎでだけ変わる */
export async function setMember(ctx: Ctx, databaseId: string, userId: string, role: "editor" | "viewer" | null): Promise<Row> {
  const q = role ? ctx.env.DB.prepare("UPDATE members SET role = ? WHERE database_id = ? AND user_id = ? AND role <> 'owner'").bind(role, databaseId, userId) : ctx.env.DB.prepare("DELETE FROM members WHERE database_id = ? AND user_id = ? AND role <> 'owner'").bind(databaseId, userId);
  if (!(await q.run()).meta.changes) throw notFound("変更できる参加者");
  return role ? { user_id: userId, role } : { removed: true };
}
export async function transferOwner(ctx: Ctx, databaseId: string, userId: string): Promise<Row> {
  if (userId === ctx.user.id) throw invalid("自分以外の参加者を選んでください");
  // 1つのUPDATEで入れ替え、所有者が0人や2人になる瞬間を作らない
  const r = await ctx.env.DB.prepare(
    `UPDATE members SET role = CASE WHEN user_id = ?1 THEN 'owner' ELSE 'editor' END WHERE database_id = ?3 AND user_id IN (?1, ?2)
     AND EXISTS (SELECT 1 FROM members WHERE database_id = ?3 AND user_id = ?1) AND EXISTS (SELECT 1 FROM members WHERE database_id = ?3 AND user_id = ?2 AND role = 'owner')`,
  ).bind(userId, ctx.user.id, databaseId).run();
  if (!r.meta.changes) throw notFound("引き継ぐ参加者");
  return { owner: userId };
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
