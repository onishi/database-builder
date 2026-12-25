import { requireRole, notFound, type Row } from "./base";
import { TYPES } from "./fieldtypes";
import { fixTitles } from "./titles";
import { checkRelations, checkUnique } from "./records";
import { flatten, getPath, same, setPath, type EntityType, type Schema, type Tx } from "./tx";

const LABELS: Record<string, string> = {
  slug: "URLの名前", title: "タイトル", reading: "ふりがな", summary: "短い説明", body: "本文", aliases: "別名", pins: "リンクの行き先", autolink: "自動リンク", deleted_at: "削除", merged_into: "統合先",
  name: "名前", description: "説明", key: "key", type: "型", config: "設定", required: "必須", position: "並び順", title_template: "タイトルの自動生成", theme: "テーマ", settings: "設定", "settings.guide": "ルール", "settings.rules": "ゴール", "settings.routines": "ルーチン", "design.menu": "メニュー", "design.top": "トップの構成",
  from_id: "起点", to_id: "相手", kind: "種類", inverse_name: "逆からの名前", to_single: "相手は1件まで", from_single: "起点は1件まで", ordered: "順序つき", allow_duplicates: "重複を許可",
};
const labelOf = (s: Schema, k: string) => (k.startsWith("props.") ? (s.fields.find((f) => f.id === k.slice(6))?.name ?? "削除されたフィールド") : k.startsWith("design.page.") ? `ページの構成（${s.tables.find((t) => t.id === k.slice(12))?.name ?? "削除されたテーブル"}）` : k.startsWith("design.colors.") ? `色分け（${s.fields.find((f) => f.id === k.slice(14))?.name ?? "削除されたフィールド"}）` : (LABELS[k] ?? k));

/** 設定に入っているIDを、読める名前に置き換える */
const withNames = (s: Schema, text: string) => {
  const names = new Map([...s.tables, ...s.fields, ...s.relationTypes, ...s.views, ...s.fields.flatMap((f) => f.config.options ?? [])].map((x: Row) => [x.id, x.name]));
  return text.replace(/\b[a-z]{3,4}_[a-z0-9]{16}\b/g, (id) => names.get(id) ?? id);
};

export async function listChanges(db: D1Database, databaseId: string, q: { target_id?: string; source_id?: string; before?: string; limit: number }): Promise<Row> {
  const where = ["c.database_id = ?"];
  const binds: unknown[] = [databaseId];
  if (q.target_id) {
    where.push("(c.id IN (SELECT change_set_id FROM changes WHERE target_id = ?) OR c.id IN (SELECT change_set_id FROM changes WHERE target_id IN (SELECT id FROM relations WHERE from_id = ? OR to_id = ?)))");
    binds.push(q.target_id, q.target_id, q.target_id);
  }
  if (q.source_id) (where.push("c.source_id = ?"), binds.push(q.source_id));
  if (q.before) (where.push("c.created_at < ?"), binds.push(q.before));
  const { results } = await db
    .prepare(
      `SELECT c.id, c.actor, c.via, c.summary, c.source_id, c.reverts, c.created_at, u.name AS user_name, m.client_name,
       (SELECT count(*) FROM changes x WHERE x.change_set_id = c.id) AS change_count,
       EXISTS (SELECT 1 FROM change_sets r WHERE r.database_id = c.database_id AND instr(r.reverts, c.id) > 0) AS reverted
       FROM change_sets c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN mcp_connections m ON m.id = c.mcp_connection_id
       WHERE ${where.join(" AND ")} ORDER BY c.created_at DESC LIMIT ?`,
    )
    .bind(...binds, q.limit)
    .all<Row>();
  return { change_sets: results.map((r) => ({ ...r, reverted: !!r.reverted, reverts: r.reverts ? JSON.parse(r.reverts) : null })), ...(results.length === q.limit ? { next_before: results.at(-1)!.created_at } : {}) };
}

export async function getChange(db: D1Database, s: Schema, id: string): Promise<Row> {
  const cs = await db.prepare("SELECT id, actor, via, summary, source_id, created_at FROM change_sets WHERE id = ? AND database_id = ?").bind(id, s.database.id).first<Row>();
  if (!cs) throw notFound("変更");
  const { results } = await db.prepare("SELECT * FROM changes WHERE change_set_id = ? ORDER BY id LIMIT 2000").bind(id).all<Row>();
  const recIds = new Set<string>();
  const relIds = results.filter((c) => c.target_type === "relation").map((c) => c.target_id);
  for (const c of results) {
    if (c.target_type === "record") recIds.add(c.target_id);
    for (const j of [c.before, c.after]) {
      const v = j ? JSON.parse(j) : {};
      for (const k of ["from_id", "to_id", "merged_into"]) if (v[k]) recIds.add(v[k]);
    }
  }
  const rels = new Map((await db.prepare("SELECT id, relation_type_id, from_id, to_id FROM relations WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(relIds)).all<Row>()).results.map((r) => [r.id, r]));
  for (const r of rels.values()) recIds.add(r.from_id).add(r.to_id);
  const titles = new Map((await db.prepare("SELECT id, title FROM records WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify([...recIds])).all<Row>()).results.map((r) => [r.id, r.title]));
  const show = (k: string, v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    if (k.startsWith("props.")) {
      const f = s.fields.find((x) => x.id === k.slice(6));
      try {
        return f ? TYPES[f.type].text(v, f.config) || JSON.stringify(v) : JSON.stringify(v);
      } catch {
        return JSON.stringify(v);
      }
    }
    if (["from_id", "to_id", "merged_into"].includes(k)) return titles.get(v as string) ?? v;
    if (k === "aliases") return (v as Row[]).map((a) => a.name).join("、");
    return typeof v === "object" ? withNames(s, JSON.stringify(v)) : v;
  };
  return {
    ...cs,
    changes: results.map((c) => {
      const before: Row | null = c.before && JSON.parse(c.before);
      const after: Row = JSON.parse(c.after);
      const rel = rels.get(c.target_id);
      const def = [...s.tables, ...s.fields, ...s.relationTypes, ...s.views].find((x) => x.id === c.target_id);
      const name = rel ? `${titles.get(rel.from_id)} ─ ${s.relationTypes.find((t) => t.id === rel.relation_type_id)?.name} → ${titles.get(rel.to_id)}` : (titles.get(c.target_id) ?? def?.name ?? after.name ?? s.database.name);
      const HIDE = new Set(["database_id", "table_id", "relation_type_id", "created_at", "id"]);
      const keys = Object.keys(after).filter((k) => !k.startsWith("origins.") && !HIDE.has(k) && !(c.before === null && (after[k] === null || after[k] === "" || same(after[k], []) || same(after[k], {}))));
      return {
        type: c.target_type, id: c.target_id, name, kind: !before ? "created" : "deleted_at" in after ? (after.deleted_at ? "deleted" : "restored") : "updated",
        fields: keys.map((k) => ({ key: k, label: labelOf(s, k), before: before ? show(k, before[k]) : null, after: show(k, after[k]) })),
      };
    }),
  };
}

/**
 * 変更セットを取り消す。後から直された値は残し、戻せなかったものを知らせる。
 * 取り消しそのものも新しい変更セットになる。
 */
export async function revertChanges(tx: Tx, sets: string[], only?: { ids?: string[]; keys?: string[] }): Promise<Row> {
  const { results } = await tx.db
    .prepare("SELECT c.* FROM changes c JOIN change_sets s ON s.id = c.change_set_id WHERE c.database_id = ? AND c.change_set_id IN (SELECT value FROM json_each(?)) ORDER BY c.id DESC")
    .bind(tx.databaseId, JSON.stringify(sets))
    .all<Row>();
  const keyIds = only?.keys?.map((k) => tx.schema.fields.find((f) => f.id === k)?.id ?? k);
  const targets = results.filter((c) => !only?.ids || only.ids.includes(c.target_id));
  if (!targets.length) throw notFound("取り消す変更");
  await tx.load("record", targets.filter((c) => c.target_type === "record").map((c) => c.target_id));
  await tx.load("relation", targets.filter((c) => c.target_type === "relation").map((c) => c.target_id));
  const createdHere = new Set(targets.filter((c) => c.before === null).map((c) => c.target_id as string));
  const kept: Row[] = [];
  let reverted = 0;

  for (const c of targets) {
    const type = c.target_type as EntityType;
    const row = tx.get(c.target_id);
    if (!row) continue;
    const name = row.title ?? row.name ?? (type === "relation" ? "つながり" : row.id);
    const after: Row = JSON.parse(c.after);
    if (c.before === null) {
      if (keyIds) {
        for (const k of keyIds.map((k) => (k.startsWith("fld_") ? `props.${k}` : k))) {
          if (!(k in after) || k === "title") continue;
          if (!same(getPath(type, row, k), after[k])) kept.push({ id: row.id, name, field: labelOf(tx.schema, k), reason: "後から変更されています" });
          else (clear(row, k), reverted++);
        }
        continue;
      }
      if (row.deleted_at) continue;
      const reason = await usedLater(tx, type, row, after, createdHere, sets);
      if (!reason) {
        row.deleted_at = tx.at;
        reverted++;
        continue;
      }
      // 後から手が入ったレコードは残し、この変更で入ったままの値だけを空に戻す
      if (type === "record" && reason === "edited") {
        for (const k of Object.keys(after)) if ((k.startsWith("props.") || ["summary", "body", "reading"].includes(k)) && same(getPath(type, row, k), after[k])) clear(row, k);
        reverted++;
      }
      kept.push({ id: row.id, name, reason: reason === "edited" ? "後から編集されたため、レコードを残しました" : "後からほかのデータで使われているため残しました" });
      continue;
    }
    const before: Row = JSON.parse(c.before);
    for (const k of Object.keys(after)) {
      if (k.startsWith("origins.") || (keyIds && !keyIds.includes(k.replace(/^props\./, "")))) continue;
      const cur = getPath(type, row, k);
      if (!same(cur, after[k])) {
        if (!same(cur, before[k])) kept.push({ id: row.id, name, field: labelOf(tx.schema, k), reason: "後から変更されたため、今の値を残しました" });
        continue;
      }
      if (type === "database" && (k === "slug" || k.startsWith("settings."))) await requireRole(tx.ctx, row.id, "owner");
      setPath(row, k, k === "aliases" || k === "pins" ? (before[k] ?? []) : (before[k] ?? null));
      const o = `origins.${k.replace(/^props\./, "")}`;
      if (o in after || o in before) setPath(row, o, before[o] ?? null);
      reverted++;
    }
  }
  await checkRelations(tx);
  await checkUnique(tx);
  await fixTitles(tx);
  if (!only) tx.extra.push(tx.db.prepare("UPDATE review_items SET resolved_at = ?, resolved_by = ? WHERE resolved_at IS NULL AND change_set_id IN (SELECT value FROM json_each(?))").bind(tx.at, tx.ctx.user.id, JSON.stringify(sets)));
  // 今の値の根拠でなくなった引用は「採用」から外す
  const citeWhere = only?.ids ? " AND (record_id IN (SELECT value FROM json_each(?)) OR relation_id IN (SELECT value FROM json_each(?)))" : "";
  const keyWhere = keyIds ? " AND target_key IN (SELECT value FROM json_each(?))" : "";
  tx.extra.push(
    tx.db
      .prepare(`UPDATE citations SET adopted = 0 WHERE change_set_id IN (SELECT value FROM json_each(?))${citeWhere}${keyWhere}`)
      .bind(JSON.stringify(sets), ...(only?.ids ? [JSON.stringify(only.ids), JSON.stringify(only.ids)] : []), ...(keyIds ? [JSON.stringify(keyIds)] : [])),
  );
  return { reverted_count: reverted, ...(kept.length ? { kept } : {}) };
}

function clear(row: Row, k: string) {
  setPath(row, k, k.startsWith("props.") ? null : k === "aliases" || k === "pins" ? [] : "");
  setPath(row, `origins.${k.replace(/^props\./, "")}`, null);
}

/** この変更で作られたものが、後から編集・利用されているか */
async function usedLater(tx: Tx, type: EntityType, row: Row, after: Row, createdHere: Set<string>, sets: string[]): Promise<"edited" | "used" | undefined> {
  if (type === "record") {
    const now = flatten(type, row);
    const auto = !!tx.get(row.table_id)?.title_template;
    const changed = [...new Set([...Object.keys(now), ...Object.keys(after)])].some((k) => !k.startsWith("origins.") && k !== "position" && !(auto && k === "title") && !(k === "pins") && !same(now[k], after[k]));
    if (changed) return "edited";
    const rels = await tx.relationsOf([row.id]);
    const foreign = rels.filter((r) => !createdHere.has(r.id));
    const others = await tx.load("record", foreign.map((r) => (r.from_id === row.id ? r.to_id : r.from_id)));
    return others.some((o) => !o.deleted_at) ? "used" : undefined;
  }
  if (type === "table") {
    const rows = await tx.query("record", "table_id = ? AND deleted_at IS NULL", row.id);
    return rows.some((r) => !r.deleted_at && !createdHere.has(r.id)) ? "used" : undefined;
  }
  if (type === "relation") {
    const now = flatten(type, row);
    return Object.keys({ ...now, ...after }).some((k) => !k.startsWith("origins.") && k !== "deleted_at" && !same(now[k], after[k])) && sets.length > 0 ? "edited" : undefined;
  }
  return undefined;
}
