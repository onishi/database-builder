/** 項目の設定 fill_from に従い、URL先のページの og:image から画像の項目を埋める */
import { AppError, invalid, now, type Ctx, type Row } from "./base";
import { htmlToText, ogImage, readHtml, safeFetch } from "./fetch";
import { TYPES, type FieldDef } from "./fieldtypes";
import { assign } from "./records";
import { fieldsOf, findTable } from "./schema";
import { active, loadSchema, runTx, type Schema } from "./tx";

/** 1回で開くページの数。画像の確認とリダイレクトを含めても、Workersの取得回数の上限に収まるようにする */
export const BATCH = 15;
const HOSTS = 5;
/** これを過ぎたら新しいページを開かず、残りは次の呼び出しに回す（接続元の待ち時間切れを防ぐ） */
const BUDGET_MS = 20_000;
const RETRY_AFTER_MS = 3600_000;

export interface Fill { table: Row; image: FieldDef; url: FieldDef }
type Status = "found" | "blocked" | "none" | "refused" | "failed";
interface Outcome { id: string; title: string; page: string; status: Status; image?: string; error?: string }

/** 埋め方が決まっている項目。取得元の項目が消えていれば除く */
export function fillsOf(s: Schema, tableId?: string): Fill[] {
  return active(s.tables as any[]).filter((t) => !tableId || t.id === tableId).flatMap((table: Row) => {
    const fields = fieldsOf(s, table.id);
    return fields.flatMap((image) => {
      const url = image.type === "image" && fields.find((f) => f.id === image.config.fill_from && f.type === "url");
      return url ? [{ table, image, url }] : [];
    });
  });
}

function pendingSql(databaseId: string, f: Fill, retry = false): { where: string; binds: unknown[] } {
  const [u, i] = [`$."${f.url.id}"`, `$."${f.image.id}"`];
  return {
    where: `FROM records r LEFT JOIN page_fetches p ON p.record_id = r.id AND p.field_id = ?
      WHERE r.database_id = ? AND r.table_id = ? AND r.deleted_at IS NULL AND json_type(r.props, ?) IS NOT NULL AND json_type(r.props, ?) IS NULL
      AND (p.url IS NULL OR p.url <> json_extract(r.props, ?) OR (? AND p.status IN ('none','refused','failed') AND p.fetched_at < ?))`,
    binds: [f.image.id, databaseId, f.table.id, u, i, u, Number(retry), new Date(Date.now() - RETRY_AFTER_MS).toISOString()],
  };
}
/** まだ見に行っていない件数。埋め方の決まった項目がなければ何も読まない */
export async function pendingFills(db: D1Database, s: Schema): Promise<{ table: string; field: string; count: number }[]> {
  const fills = fillsOf(s);
  if (!fills.length) return [];
  const res = await db.batch<Row>(fills.map((f) => { const q = pendingSql(s.database.id, f); return db.prepare(`SELECT count(*) AS n ${q.where}`).bind(...q.binds); }));
  return fills.map((f, i) => ({ table: f.table.key as string, field: f.image.key, count: res[i].results[0].n as number })).filter((x) => x.count);
}

const statusOf = (e: unknown): Status => (e instanceof AppError && [401, 403, 429, 451].includes((e.details as Row | undefined)?.status) ? "refused" : "failed");
const messageOf = (e: unknown) => (e instanceof Error ? e.message.slice(0, 200) : "取得できませんでした");

async function look(ctx: Ctx, r: Row, f: Fill): Promise<Outcome> {
  const base = { id: r.id as string, title: r.title as string, page: r.url as string };
  let image: string;
  try {
    const page = await readHtml(ctx, r.url);
    const found = ogImage(page.html, page.url);
    // 自動の取得を断るのに、エラーではなく、題名も文字もないページを返すサイトがある。「指定がない」と取り違えない
    if (!found && !htmlToText(page.html).trim()) return { ...base, status: "refused", error: "中身のないページが返りました。サイトが自動の取得を断っている可能性があります" };
    if (!found) return { ...base, status: "none", error: "og:image がありません" };
    image = (TYPES.image.parse(found, f.image.config) as Row[])[0].url;
  } catch (e) {
    return { ...base, status: statusOf(e), error: messageOf(e) };
  }
  try {
    await safeFetch(ctx, image, { maxBytes: 0, accept: "image/*", headOnly: true });
    return { ...base, status: "found", image };
  } catch (e) {
    // 断られても、読む人のブラウザーでは出ることがあるため、URLは登録する
    return { ...base, status: "blocked", image, error: `画像を直接表示できないかもしれません：${messageOf(e)}` };
  }
}

/** 同じサイトには1件ずつ、別のサイトには並行して見に行く */
async function lookAll(ctx: Ctx, rows: Row[], f: Fill): Promise<Outcome[]> {
  const hosts = new Map<string, Row[]>();
  for (const r of rows) {
    const h = URL.parse(r.url)?.host ?? "";
    hosts.set(h, [...(hosts.get(h) ?? []), r]);
  }
  const queue = [...hosts.values()];
  const until = Date.now() + BUDGET_MS;
  const out: Outcome[] = [];
  const worker = async () => {
    for (let g = queue.shift(); g; g = queue.shift()) for (const r of g) {
      if (Date.now() > until) return;
      out.push(await look(ctx, r, f));
    }
  };
  await Promise.all(Array.from({ length: HOSTS }, worker));
  return out;
}

export async function fillFromUrl(ctx: Ctx, i: { database_id: string; table: string; field?: string; ids?: string[]; retry?: boolean }): Promise<Row> {
  const { DB } = ctx.env;
  const s = await loadSchema(DB, i.database_id);
  const table = findTable(s, i.table);
  const fills = fillsOf(s, table.id).filter((f) => !i.field || [f.image.id, f.image.key, f.image.name].includes(i.field));
  if (!fills.length) throw invalid(`「${table.name}」に、URLから埋める設定の画像の項目がありません。update_schema で、image 型の項目の config に fill_from（同じテーブルの url 型の項目の key）を指定してください`);
  if (fills.length > 1) throw invalid(`field を指定してください：${fills.map((f) => f.image.key).join("、")}`);
  const f = fills[0];
  const q = pendingSql(i.database_id, f, i.retry);
  const [u, im] = [`$."${f.url.id}"`, `$."${f.image.id}"`];
  // IDを指定されたら、前の結果にかかわらず見に行く。入力済みの画像は、どちらでも変えない
  const rows = i.ids
    ? (await DB.prepare("SELECT id, title, json_extract(props, ?) AS url FROM records WHERE database_id = ? AND table_id = ? AND deleted_at IS NULL AND json_type(props, ?) IS NOT NULL AND json_type(props, ?) IS NULL AND id IN (SELECT value FROM json_each(?))").bind(u, i.database_id, table.id, u, im, JSON.stringify(i.ids)).all<Row>()).results
    : (await DB.prepare(`SELECT r.id, r.title, json_extract(r.props, ?) AS url ${q.where} ORDER BY r.created_at DESC, r.id LIMIT ?`).bind(u, ...q.binds, BATCH).all<Row>()).results;

  const seen = await lookAll(ctx, rows, f);
  const at = now();
  const log = seen.map((o) =>
    DB.prepare("INSERT INTO page_fetches (record_id, field_id, database_id, url, status, error, fetched_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (record_id, field_id) DO UPDATE SET url = excluded.url, status = excluded.status, error = excluded.error, fetched_at = excluded.fetched_at")
      .bind(o.id, f.image.id, i.database_id, o.page, o.status, o.error ?? null, at));
  const got = seen.filter((o) => o.image);
  let saved: Row = { filled: [], change_set_id: null };
  if (got.length) {
    saved = await runTx(ctx, i.database_id, { summary: (r) => `「${table.name}」の「${f.image.name}」をURL先から登録（${r.filled.length}件）`, origin: "import" }, async (t) => {
      const recs = new Map((await t.load("record", got.map((o) => o.id))).map((r) => [r.id, r]));
      const filled: Row[] = [];
      for (const o of got) {
        const r = recs.get(o.id);
        // 見に行っている間に、消された、URLが変わった、画像が入った、のどれかなら触らない
        if (!r || r.deleted_at || r.props[f.url.id] !== o.page || r.props[f.image.id]) continue;
        if (assign(t, r, `props.${f.image.id}`, TYPES.image.parse(o.image, f.image.config), f.image.name)) filled.push({ id: o.id, title: o.title, image: o.image, ...(o.status === "blocked" && { note: o.error }) });
      }
      return { filled };
    });
  }
  if (log.length) await DB.batch(log);
  const remaining = i.ids ? rows.length - seen.length : ((await DB.prepare(`SELECT count(*) AS n ${q.where}`).bind(...q.binds).first<Row>())!.n as number);
  return {
    ...saved, field: f.image.key,
    not_filled: seen.filter((o) => !o.image).map((o) => ({ id: o.id, title: o.title, url: o.page, status: o.status, reason: o.error })),
    remaining,
    ...(remaining && { next: "残りがあります。remaining が 0 になるまで、同じ引数でもう一度呼んでください" }),
  };
}
