import { type Row } from "./base";
import { TYPES } from "./fieldtypes";
import { activeRelations, findField } from "./schema";
import { type Tx } from "./tx";

/**
 * title_template を持つテーブルのタイトルを作り直す。
 * 自分の値・つながりが変わったとき、参照先の名前が変わったときの両方で呼ぶ。
 */
export async function fixTitles(tx: Tx, all = false): Promise<void> {
  const templ = new Map(tx.schema.tables.filter((t) => t.title_template && !t.deleted_at).map((t) => [t.id, t.title_template as string]));
  if (!templ.size) return;
  const targets = new Set<string>();
  if (all) for (const r of tx.all("record")) targets.add(r.id);
  const changedTitles: string[] = [];
  for (const c of tx.diff()) {
    if (c.type === "record") {
      targets.add(c.id);
      if (c.before && "title" in c.before) changedTitles.push(c.id);
    }
    if (c.type === "relation") {
      targets.add(c.row.from_id);
      targets.add(c.row.to_id);
    }
  }
  if (changedTitles.length) for (const r of await tx.relationsOf(changedTitles)) targets.add(r.from_id).add(r.to_id);
  if (!targets.size) return;
  const recs = (await tx.load("record", [...targets])).filter((r) => !r.deleted_at && templ.has(r.table_id));
  if (!recs.length) return;
  const rels = await tx.relationsOf(recs.map((r) => r.id));
  const others = new Map((await tx.load("record", rels.flatMap((r) => [r.from_id, r.to_id]))).map((r) => [r.id, r]));
  const types = activeRelations(tx.schema);
  for (const rec of recs) {
    const value = (k: string): string => {
      const out = types.find((t) => t.from_table_id === rec.table_id && (t.key === k || t.name === k));
      const inn = out ? undefined : types.find((t) => t.to_table_id === rec.table_id && t.inverse_name === k);
      if (out || inn) {
        return rels
          .filter((r) => (out ? r.relation_type_id === out.id && r.from_id === rec.id : r.relation_type_id === inn!.id && r.to_id === rec.id))
          .sort((a: Row, b: Row) => a.position - b.position)
          .map((r) => others.get(out ? r.to_id : r.from_id))
          .filter((o) => o && !o.deleted_at)
          .map((o) => o!.title)
          .join("・");
      }
      const f = findField(tx.schema, rec.table_id, k);
      return f && f.id in rec.props ? TYPES[f.type].text(rec.props[f.id], f.config) : "";
    };
    const title = templ.get(rec.table_id)!.replace(/\{([^{}]+)\}/g, (_, k) => value(k) || "？").slice(0, 300);
    rec.title = title;
  }
}
