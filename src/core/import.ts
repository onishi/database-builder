import { z } from "zod";
import { AppError, invalid, newId, notFound, type Row } from "./base";
import type { Page } from "./fetch";
import { isEmpty, type FieldDef } from "./fieldtypes";
import { addRelation, assign, COMMON, findByName, findUnique, finish, newRecord, originKey, parseValue, resolveRelation } from "./records";
import { findField, findTable } from "./schema";
import { same, setPath, type Tx } from "./tx";
import { normalize, squash } from "../shared/text";

const quote = z.string().trim().min(1).max(1000).describe("ページからそのまま写した根拠の文。言い換えない");
const quoted = z.record(z.string(), z.object({ value: z.any(), quote }));
export const importInput = {
  source: z.object({
    url: z.string().max(2000).optional().describe("ページのURL。本や冊子なら省略"),
    title: z.string().min(1).max(300),
    trust: z.enum(["official", "general", "personal"]).optional().describe("公式 / 一般 / 個人"),
  }),
  records: z
    .array(
      z.object({
        ref: z.string().max(60).optional(),
        id: z.string().optional().describe("既存レコードだと分かっているとき。先に search_records で探して指定するのが確実"),
        table: z.string().optional(),
        title: z.string().max(300).optional(),
        reading: z.string().max(300).optional(),
        aliases: z.array(z.string().max(300)).max(30).optional(),
        summary: z.string().max(500).optional(),
        body: z.string().max(200_000).optional(),
        quotes: z.object({ title: quote, reading: quote, summary: quote, body: quote }).partial().optional().describe("title の根拠は省略するとタイトルそのもの。summary と body を書くなら根拠が必須"),
        values: quoted.optional().describe("{フィールドkey: {value, quote}}"),
        links: z
          .array(z.object({ relation: z.string(), to: z.string().optional().describe("既存レコードのID、または ref"), to_title: z.string().max(300).optional(), direction: z.enum(["out", "in"]).optional(), position: z.number().optional(), quote: quote.optional().describe("省略すると相手の名前"), values: z.record(z.string(), z.any()).optional() }))
          .max(300)
          .optional(),
      }),
    )
    .min(1)
    .max(200),
};
type ImportInput = { source: z.infer<typeof importInput.source>; records: z.infer<typeof importInput.records> };
type Verification = "verified" | "unverified" | "mismatch";
const RANK: Record<string, number> = { official: 3, general: 2, personal: 1 };

export async function importWithSources(tx: Tx, input: ImportInput, page: Page): Promise<Row> {
  const { db, schema: s, extra } = tx;
  const url = input.source.url ? new URL(input.source.url) : undefined;
  if (url) url.hash = "";
  let source = url ? await db.prepare("SELECT * FROM sources WHERE database_id = ? AND url = ?").bind(tx.databaseId, url.href).first<Row>() : null;
  if (!source) {
    source = { id: newId("src"), url: url?.href ?? null, title: input.source.title, trust: input.source.trust ?? "general" };
    extra.push(db.prepare("INSERT INTO sources (id, database_id, url, title, trust, created_at) VALUES (?,?,?,?,?,?)").bind(source.id, tx.databaseId, source.url, source.title, source.trust, tx.at));
  }
  const src: Row = source;
  const snapshot = newId("snp");
  extra.push(db.prepare("INSERT INTO source_snapshots (id, source_id, fetched_at, content_hash, fetched_by, error) VALUES (?,?,?,?,?,?)").bind(snapshot, src.id, tx.at, page.hash, tx.ctx.via, page.error));
  const trustOf = new Map((await db.prepare("SELECT id, trust FROM sources WHERE database_id = ?").bind(tx.databaseId).all<Row>()).results.map((x) => [x.id, x.trust]));
  trustOf.set(src.id, src.trust);

  const verify = (q: string): Verification => (page.text === null ? "unverified" : page.text.includes(squash(q)) ? "verified" : "mismatch");
  const rejected: Row[] = [];
  const kept: Row[] = [];
  const candidates: Row[] = [];
  let reviews = 0;
  const cite = (t: { record?: string; relation?: string }, key: string, q: string, value: unknown, v: Verification, adopted: boolean) =>
    extra.push(
      db
        .prepare("INSERT INTO citations (id, database_id, source_id, snapshot_id, change_set_id, record_id, relation_id, target_key, quote, value, verification, adopted, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(newId("cit"), tx.databaseId, src.id, snapshot, tx.changeSetId, t.record ?? null, t.relation ?? null, key, q, value === undefined ? null : JSON.stringify(value), v, Number(adopted), tx.at),
    );
  const review = (kind: string, t: { record?: string; relation?: string; key?: string }, detail: Row) => {
    reviews++;
    extra.push(
      db.prepare("INSERT INTO review_items (id, database_id, record_id, relation_id, target_key, kind, detail, change_set_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
        .bind(newId("rev"), tx.databaseId, t.record ?? null, t.relation ?? null, t.key ?? null, kind, JSON.stringify(detail), tx.changeSetId, tx.at),
    );
  };

  /** SPEC 7.2 の決まりに沿って値を1つ反映する */
  const apply = (row: Row, isRelation: boolean, path: string, label: string, value: unknown, q: string) => {
    const t = isRelation ? { relation: row.id } : { record: row.id };
    const key = path.replace(/^props\./, "");
    const v = verify(q);
    if (v === "mismatch") {
      rejected.push({ record: row.title, field: label, reason: "引用がページ内に見つかりません。ページの文をそのまま写してください", quote: q });
      cite(t, key, q, value, v, false);
      return;
    }
    const cur = path.startsWith("props.") ? row.props[key] : row[path];
    if (isEmpty(cur) || same(cur, value)) {
      assign(tx, row, path, value, label, src.id);
      cite(t, key, q, value, v, true);
      return;
    }
    const o = row.origins[key];
    const better = o?.by !== "human" && (RANK[src.trust] ?? 0) > (o?.s ? (RANK[trustOf.get(o.s)] ?? 0) : 0) && !!o?.s;
    if (better) {
      extra.push(db.prepare(`UPDATE citations SET adopted = 0 WHERE ${isRelation ? "relation_id" : "record_id"} = ? AND target_key = ?`).bind(row.id, key));
      assign(tx, row, path, value, label, src.id);
      cite(t, key, q, value, v, true);
      return;
    }
    cite(t, key, q, value, v, false);
    kept.push({ record: row.title, field: label, current: cur, candidate: value, reason: o?.by === "human" ? "人が入力した値を保ちました" : "今の値を保ちました" });
    review("value_conflict", { ...t, key }, { label, source: src.title });
  };
  /** 定義に合わない値は、勝手に項目を足さず候補として返す */
  const parse = (owner: string, k: string, value: unknown, title: string): { f: FieldDef; v: unknown } | undefined => {
    const f = findField(s, owner, k);
    if (!f) {
      candidates.push({ owner: tx.get(owner)!.key, field: k, example: value, record: title });
      return;
    }
    try {
      const v = parseValue(f, value);
      return v === undefined ? undefined : { f, v };
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      if (f.type === "select") candidates.push({ owner: tx.get(owner)!.key, field: f.key, option: value, record: title });
      else rejected.push({ record: title, field: f.name, reason: e.message });
    }
  };

  const refs = new Map<string, string>();
  const rejectedRefs = new Set<string>();
  const results: Row[] = [];
  const work: { inp: ImportInput["records"][number]; row: Row; parsed: { f: FieldDef; v: unknown; q: string }[] }[] = [];
  const flagged = new Set<string>();

  /** 名前だけで既存の1件につなぐか、新しく作る（SPEC 7.3） */
  const target = async (tableId: string, title: string, q: string): Promise<Row | undefined> => {
    const found = await findByName(tx, tableId, title);
    if (found.length === 1) {
      if (!tx.isNew(found[0].id) && !flagged.has(found[0].id)) {
        flagged.add(found[0].id);
        review("name_only", { record: found[0].id }, { name: title, source: src.title });
      }
      return found[0];
    }
    const v = verify(q);
    if (v === "mismatch") {
      rejected.push({ record: title, reason: "名前がページ内に見つかりません", quote: q });
      return;
    }
    const r = newRecord(tx, tableId, "");
    assign(tx, r, "title", title, "タイトル", src.id);
    cite({ record: r.id }, "title", q, title, v, true);
    if (found.length) review("maybe_duplicate", { record: r.id }, { candidates: found.map((x) => x.id) });
    results.push({ id: r.id, title, status: "created", table: tx.get(tableId)!.key });
    return r;
  };

  // 関係を表すテーブルは、相手が決まってから照合するため後に回す
  const isTempl = (i: ImportInput["records"][number]) => !!(i.table && !i.id && findTable(s, i.table).title_template);
  for (const inp of [...input.records.filter((r) => !isTempl(r)), ...input.records.filter(isTempl)]) {
    const title = inp.title?.trim() ?? "";
    let row: Row | undefined;
    if (inp.id) {
      row = (await tx.load("record", [inp.id]))[0];
      if (!row || row.deleted_at) throw notFound(`レコード ${inp.id}`);
    }
    if (!row && !inp.table) throw invalid(`「${title}」に table か id が必要です`);
    const table = row ? tx.get(row.table_id)! : findTable(s, inp.table!);
    const parsed = Object.entries(inp.values ?? {}).flatMap(([k, x]) => {
      const p = parse(table.id, k, x.value, title);
      return p ? [{ ...p, q: x.quote }] : [];
    });
    if (!row && table.title_template) {
      row = await matchByLinks(tx, table, inp.links ?? [], refs);
    } else if (!row) {
      if (!title) throw invalid("新規レコードには title が必要です");
      const q = inp.quotes?.title ?? title;
      const v = verify(q);
      if (v === "mismatch") {
        rejected.push({ record: title, reason: "タイトルの根拠がページ内に見つからないため、このレコードを登録しませんでした", quote: q });
        if (inp.ref) rejectedRefs.add(inp.ref);
        continue;
      }
      for (const p of parsed.filter((p) => p.f.config.unique)) row ??= await findUnique(tx, p.f, p.v);
      const found = row ? [] : await findByName(tx, table.id, title);
      const only = found.length === 1 ? found[0] : undefined;
      if (only) {
        const known = parsed.filter((p) => p.f.id in only.props);
        const agree = known.some((p) => same(only.props[p.f.id], p.v)) || (await sharesLink(tx, only, table.id, inp.links ?? [], refs));
        const differ = known.some((p) => !same(only.props[p.f.id], p.v));
        const bare = !parsed.length && !inp.links?.length && !inp.body && !inp.summary;
        if (tx.isNew(only.id) || (agree && !differ)) row = only;
        else if (bare) row = await target(table.id, title, q);
      }
      if (!row) {
        row = newRecord(tx, table.id, "");
        assign(tx, row, "title", title, "タイトル", src.id);
        cite({ record: row.id }, "title", q, title, v, true);
        if (found.length) review("maybe_duplicate", { record: row.id }, { candidates: found.map((x) => x.id) });
      }
    }
    row ??= newRecord(tx, table.id, "");
    if (inp.ref) refs.set(inp.ref, row.id);
    if (!results.some((r) => r.id === row.id)) results.push({ ref: inp.ref, id: row.id, table: table.key, status: tx.isNew(row.id) ? "created" : "matched" });
    work.push({ inp, row, parsed });

    for (const k of COMMON.slice(1)) {
      const v = inp[k]?.trim();
      if (!v) continue;
      const q = inp.quotes?.[k];
      if (!q) rejected.push({ record: title, field: k, reason: "根拠の引用がありません（quotes に入れてください）" });
      else apply(row, false, k, k, v, q);
    }
    for (const a of inp.aliases ?? []) {
      if (verify(a) === "mismatch") rejected.push({ record: title, field: "aliases", reason: "別名がページ内に見つかりません", quote: a });
      else if (normalize(row.title) !== normalize(a) && !row.aliases.some((x: Row) => normalize(x.name) === normalize(a))) row.aliases = [...row.aliases, { name: a.trim(), autolink: true }];
    }
    for (const p of parsed) apply(row, false, `props.${p.f.id}`, p.f.name, p.v, p.q);
    await linksOf(inp, row, table);
  }

  async function linksOf(inp: ImportInput["records"][number], row: Row, table: Row) {
    const used = new Set<string>();
    for (const l of inp.links ?? []) {
      const { rt, dir, otherTable } = resolveRelation(s, table.id, l);
      if (l.to && rejectedRefs.has(l.to)) continue;
      let other: Row | undefined;
      if (l.to) {
        other = (await tx.load("record", [refs.get(l.to) ?? l.to]))[0];
        if (!other || other.deleted_at) throw invalid(`links.to「${l.to}」が見つかりません。ref は参照する側より前の records に置いてください`);
      } else if (l.to_title?.trim()) other = await target(otherTable, l.to_title.trim(), l.quote ?? l.to_title);
      else throw invalid("links には to か to_title が必要です");
      if (!other) continue;
      const q = l.quote ?? l.to_title ?? other.title;
      const v = verify(q);
      if (v === "mismatch") {
        rejected.push({ record: row.title, field: rt.name, reason: "つながりの根拠がページ内に見つかりません", quote: q });
        continue;
      }
      const [f, t] = dir === "out" ? [row.id, other.id] : [other.id, row.id];
      const mine = (await tx.relationsOf([f])).filter((r) => r.relation_type_id === rt.id && r.from_id === f);
      let rel = mine.find((r) => r.to_id === t && !used.has(r.id) && (!rt.allow_duplicates || l.position === undefined || r.position === l.position));
      if (!rel) {
        const block = (rt.to_single && mine[0]) || (rt.from_single && (await tx.relationsOf([t])).find((r) => r.relation_type_id === rt.id && r.to_id === t));
        if (block) {
          kept.push({ record: row.title, field: rt.name, candidate: other.title, reason: "既に別の相手につながっているため、今のつながりを保ちました" });
          review("value_conflict", { record: row.id, key: rt.id }, { label: rt.name, candidate: other.title, candidate_id: other.id, source: src.title });
          continue;
        }
        rel = await addRelation(tx, rt, f, t, { position: l.position, sourceId: src.id });
      }
      used.add(rel.id);
      cite({ relation: rel.id }, "_", q, undefined, v, true);
      for (const [k, value] of Object.entries(l.values ?? {})) {
        const p = parse(rt.id, k, value, row.title || other.title);
        if (p) apply(rel, true, `props.${p.f.id}`, p.f.name, p.v, q);
      }
    }
  }

  const ambiguous = await finish(tx);
  for (const r of results) r.title = tx.get(r.id)!.title;
  if (page.text === null) for (const r of results) review("unverified", { record: r.id }, { source: src.title, error: page.error });
  if (candidates.length) review("field_candidate", {}, { source: src.title, items: candidates.slice(0, 50) });
  const count = (st: string) => results.filter((r) => r.status === st).length;
  return {
    source_id: src.id,
    page: page.text === null ? { fetched: false, error: page.error, note: "引用を照合できなかったため「未照合」として登録しました" } : { fetched: true },
    created_count: count("created"), matched_count: count("matched"), records: results,
    ...(rejected.length ? { rejected } : {}), ...(kept.length ? { kept } : {}),
    ...(candidates.length ? { field_candidates: candidates, hint: "合うフィールドや選択肢がなく、反映していません。必要なら update_schema で追加してから、もう一度取り込んでください" } : {}),
    ...(ambiguous.length ? { ambiguous_links: ambiguous } : {}), review_count: reviews,
  };
}

async function linkedIds(tx: Tx, tableId: string, links: Row[], refs: Map<string, string>): Promise<{ rt: Row; dir: string; id: string }[] | undefined> {
  const out = [];
  for (const l of links) {
    const { rt, dir, otherTable } = resolveRelation(tx.schema, tableId, l as any);
    const id = l.to ? (refs.get(l.to) ?? l.to) : await findByName(tx, otherTable, l.to_title ?? "").then((x) => (x.length === 1 ? x[0].id : undefined));
    if (!id) return undefined;
    out.push({ rt, dir, id });
  }
  return out;
}
/** 「出演」のようなテーブルは、同じ相手の組み合わせなら同じレコードとみなす */
async function matchByLinks(tx: Tx, table: Row, links: Row[], refs: Map<string, string>): Promise<Row | undefined> {
  const ends = await linkedIds(tx, table.id, links, refs);
  if (!ends?.length) return;
  const rels = await tx.relationsOf(ends.map((e) => e.id));
  const sets = ends.map((e) => new Set(rels.filter((r) => r.relation_type_id === e.rt.id && (e.dir === "out" ? r.to_id : r.from_id) === e.id).map((r) => (e.dir === "out" ? r.from_id : r.to_id) as string)));
  const ids = [...sets[0]].filter((id) => sets.every((x) => x.has(id)));
  return (await tx.load("record", ids)).find((r) => !r.deleted_at);
}
async function sharesLink(tx: Tx, rec: Row, tableId: string, links: Row[], refs: Map<string, string>): Promise<boolean> {
  const mine = await tx.relationsOf([rec.id]);
  for (const l of links) {
    const e = (await linkedIds(tx, tableId, [l], refs))?.[0];
    if (e && mine.some((r) => r.relation_type_id === e.rt.id && (e.dir === "out" ? r.from_id === rec.id && r.to_id === e.id : r.to_id === rec.id && r.from_id === e.id))) return true;
  }
  return false;
}

/** 今入っている値に、後から根拠を付ける。値は変えない */
export async function addCitation(tx: Tx, i: { record_id: string; field: string; quote: string; source: ImportInput["source"] }, page: Page): Promise<Row> {
  const r = (await tx.load("record", [i.record_id]))[0];
  if (!r || r.deleted_at) throw notFound("レコード");
  const f = findField(tx.schema, r.table_id, i.field);
  const key = f?.id ?? i.field;
  if (!f && !(COMMON as readonly string[]).includes(key)) throw notFound(`フィールド「${i.field}」`);
  const value = f ? r.props[f.id] : r[key];
  if (isEmpty(value)) throw invalid("値が入っていない項目には、根拠を付けられません。先に値を入れてください");
  const url = i.source.url ? new URL(i.source.url) : undefined;
  if (url) url.hash = "";
  const v: Verification = page.text === null ? "unverified" : page.text.includes(squash(i.quote)) ? "verified" : "mismatch";
  if (v === "mismatch") throw invalid("引用がページ内に見つかりません。ページの文をそのまま写してください");
  const { db, extra } = tx;
  const known = url ? await db.prepare("SELECT id FROM sources WHERE database_id = ? AND url = ?").bind(tx.databaseId, url.href).first<Row>() : await db.prepare("SELECT id FROM sources WHERE database_id = ? AND url IS NULL AND title = ?").bind(tx.databaseId, i.source.title).first<Row>();
  const src = (known?.id as string) ?? newId("src");
  if (!known) extra.push(db.prepare("INSERT INTO sources (id, database_id, url, title, trust, created_at) VALUES (?,?,?,?,?,?)").bind(src, tx.databaseId, url?.href ?? null, i.source.title, i.source.trust ?? "general", tx.at));
  const snp = newId("snp");
  extra.push(
    db.prepare("INSERT INTO source_snapshots (id, source_id, fetched_at, content_hash, fetched_by, error) VALUES (?,?,?,?,?,?)").bind(snp, src, tx.at, page.hash, tx.ctx.via, page.error),
    db.prepare("INSERT INTO citations (id, database_id, source_id, snapshot_id, change_set_id, record_id, relation_id, target_key, quote, value, verification, adopted, created_at) VALUES (?,?,?,?,?,?,NULL,?,?,?,?,1,?)").bind(newId("cit"), tx.databaseId, src, snp, tx.changeSetId, r.id, key, i.quote, JSON.stringify(value), v, tx.at),
  );
  return { record: { id: r.id, title: r.title }, verification: v, source_id: src };
}

/** 採用しなかった値に切り替える */
export async function adoptCitation(tx: Tx, id: string): Promise<Row> {
  const c = await tx.db.prepare("SELECT * FROM citations WHERE id = ? AND database_id = ?").bind(id, tx.databaseId).first<Row>();
  if (!c || c.value === null) throw notFound("出典つきの値");
  if (c.verification === "mismatch") throw invalid("引用がページ内に見つからなかった値なので、切り替えられません。正しければ手で入力してください");
  const isRel = !!c.relation_id;
  const row = (await tx.load(isRel ? "relation" : "record", [c.relation_id ?? c.record_id]))[0];
  if (!row || row.deleted_at) throw notFound("対象のレコード");
  const f = tx.schema.fields.find((x) => x.id === c.target_key);
  if (f?.deleted_at) throw invalid("このフィールドは削除されています");
  const path = f ? `props.${f.id}` : c.target_key;
  const stored = JSON.parse(c.value);
  const value = f ? parseValue(f, stored) : stored;
  const cur = f ? row.props[f.id] : row[path];
  if (!same(cur, value)) {
    if (!assign(tx, row, path, value, f?.name ?? path, c.source_id)) return { adopted: false };
  }
  setPath(row, originKey(path), { by: tx.origin, cs: tx.changeSetId, s: c.source_id });
  const col = isRel ? "relation_id" : "record_id";
  tx.extra.push(
    tx.db.prepare(`UPDATE citations SET adopted = (value = ?) WHERE ${col} = ? AND target_key = ?`).bind(c.value, row.id, c.target_key),
    tx.db.prepare(`UPDATE review_items SET resolved_at = ?, resolved_by = ? WHERE ${col} = ? AND target_key = ? AND kind = 'value_conflict' AND resolved_at IS NULL`).bind(tx.at, tx.ctx.user.id, row.id, c.target_key),
  );
  await finish(tx);
  return { adopted: true, record: { id: row.id, title: row.title } };
}

