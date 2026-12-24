import { beforeAll, expect, it } from "vitest";
import type { Ctx, Row } from "../src/core/base";
import { ogImage } from "../src/core/fetch";
import { asAi, env, makeCtx, run, setup } from "./helpers";

let c: Ctx, ai: Ctx, db: string, calls: string[] = [];
const og = (u: string) => `<html><head><meta property="og:image" content="${u}"></head></html>`;
const web = (async (u: string) => {
  calls.push(u);
  const html = (h: string, status = 200) => new Response(h, { status, headers: { "content-type": "text/html" } });
  if (u.includes("none")) return html("<title>なし</title>");
  if (u.includes("refused")) return html("", 403);
  if (u.includes("empty")) return html(`<html><head><title></title><script>challenge()</script></head><body><div id="c"></div><noscript>JavaScript を有効にしてください</noscript></body></html>`);
  if (u.includes("inner")) return html(og("https://localhost/a.png"));
  if (u.includes("hotlink.example")) return new Response("", { status: 403 });
  if (u.includes("blocked")) return html(og("https://hotlink.example/a.jpg"));
  if (u.startsWith("https://img.example.com")) return new Response("x", { headers: { "content-type": "image/jpeg" } });
  return html(og(`https://img.example.com/${u.split("/").pop()}.jpg`));
}) as unknown as typeof fetch;

beforeAll(async () => { await setup(); c = await makeCtx({ fetch: web }); ai = asAi(c); });
async function make(titles: string[]): Promise<Row> {
  calls = [];
  db = (await run(c, "create_database", { name: "記事" })).database_id;
  await run(c, "update_schema", { database_id: db, operations: [{ op: "add_table", key: "news", name: "記事", fields: [
    { key: "pic", name: "画像", type: "image", config: { fill_from: "url" } }, { key: "url", name: "URL", type: "url" }] }] });
  return run(ai, "write_records", { database_id: db, records: titles.map((t) => ({ table: "news", title: t, values: { url: `https://site.example.com/${t}` } })) });
}
const get = async (title: string): Promise<Row> => (await run(c, "search_records", { database_id: db, query: title })).records[0];
const fill = (o: Row = {}) => run(ai, "fill_from_url", { database_id: db, table: "news", ...o });

it("og:image を、書き方の違いによらず読む", () => {
  const b = "https://a.example.com/x/y";
  expect(ogImage(`<META content='/i.png?a=1&amp;b=2' Property=og:image />`, b)).toBe("https://a.example.com/i.png?a=1&b=2");
  expect(ogImage(`<meta name="og:image" content="http://i.example.com/a>b.png">`, b)).toBe("https://i.example.com/a%3Eb.png");
  expect(ogImage(`<!-- ${og("https://x.example.com/1")} --><script>'${og("https://x.example.com/2")}'</script><meta property="og:image" content="">`, b)).toBeNull();
  expect(ogImage(`<meta property="og:image" content="data:image/png;base64,AA">`, b)).toBeNull();
});

it("登録の応答で残りを知らせ、理由を分けて記録し、同じページを二度見に行かない", async () => {
  const w = await make(["ok", "none", "refused", "empty", "inner", "blocked"]);
  expect(w.pending_fill).toEqual([{ table: "news", field: "pic", count: 6 }]);
  expect((await run(ai, "get_schema", { database_id: db })).tables[0].fields[0].config.fill_from).toBe("url");
  const r = await fill();
  expect(r.remaining).toBe(0);
  expect(r.filled.map((x: Row) => x.title).sort()).toEqual(["blocked", "ok"]);
  expect(r.filled.find((x: Row) => x.title === "blocked").note).toContain("403");
  expect(Object.fromEntries(r.not_filled.map((x: Row) => [x.title, x.status]))).toEqual({ none: "none", refused: "refused", empty: "refused", inner: "failed" });
  expect((await get("ok")).values.pic).toEqual([{ url: "https://img.example.com/ok.jpg", alt: "" }]);
  calls = [];
  expect(await fill()).toMatchObject({ filled: [], not_filled: [], remaining: 0, change_set_id: null });
  expect(await fill({ retry: true })).toMatchObject({ remaining: 0 });
  expect(calls).toEqual([]);
  await env.DB.prepare("UPDATE page_fetches SET fetched_at = '2020' WHERE database_id = ?").bind(db).run();
  expect((await fill({ retry: true })).not_filled).toHaveLength(4);
});

it("入力済みの画像を変えず、URLが変われば見直し、取り消せる", async () => {
  await make(["a", "b"]);
  const mine = "https://img.example.com/mine.png", a = await get("a");
  await run(c, "write_records", { database_id: db, records: [{ id: a.id, values: { pic: mine } }] });
  const r = await fill();
  expect(r.filled.map((x: Row) => x.title)).toEqual(["b"]);
  expect((await fill({ ids: [a.id] })).filled).toEqual([]);
  expect((await get("a")).values.pic[0].url).toBe(mine);
  await run(c, "revert_changes", { database_id: db, change_set_id: r.change_set_id });
  expect((await get("b")).values.pic).toBeUndefined();
  expect((await fill()).filled).toEqual([]);
  const b = await get("b");
  const w = await run(ai, "write_records", { database_id: db, records: [{ id: b.id, values: { url: "https://site.example.com/b2" } }] });
  expect(w.pending_fill[0].count).toBe(1);
  expect((await fill()).filled[0].image).toBe("https://img.example.com/b2.jpg");
});

it("件数が多ければ分けて進める", async () => {
  await make(Array.from({ length: 20 }, (_, i) => `n${i}`));
  expect(await fill()).toMatchObject({ remaining: 5, next: expect.any(String) });
  expect((await fill()).filled).toHaveLength(5);
});

it("設定を確かめ、書き出しと読み戻しでも保つ", async () => {
  await make(["z"]);
  const set = (config: Row) => run(c, "update_schema", { database_id: db, operations: [{ op: "update_field", field: "news.pic", config }] });
  await expect(set({ fill_from: "ない" })).rejects.toMatchObject({ code: "invalid" });
  await expect(set({ fill_from: "pic" })).rejects.toThrow();
  const data = await run(c, "export_database", { database_id: db });
  const copy = (await run(c, "import_database", { data })).database_id;
  expect((await run(ai, "fill_from_url", { database_id: copy, table: "news" })).filled).toHaveLength(1);
  await set({ fill_from: null });
  await expect(fill()).rejects.toMatchObject({ code: "invalid" });
  const viewer = await makeCtx({ fetch: web, via: "mcp", actor: "ai" });
  await expect(run(viewer, "fill_from_url", { database_id: copy, table: "news" })).rejects.toThrow();
});

it("詳細ページの画像は、取得元のURLを開く。URLがないか、ネタバレ扱いなら画像そのもの", async () => {
  await make(["ok"]);
  await fill();
  const { id } = await get("ok");
  const link = async () => { const p = (await run(c, "load_page", { database_id: db, page: "record", record_id: id })); return [...p.main, ...p.side].find((x: Row) => x.type === "images").cells[0].link; };
  expect(await link()).toEqual({ url: "https://site.example.com/ok", label: "URL" });
  await run(c, "update_schema", { database_id: db, operations: [{ op: "update_field", field: "news.url", config: { spoiler: true } }] });
  expect(await link()).toBeUndefined();
  await run(c, "update_schema", { database_id: db, operations: [{ op: "update_field", field: "news.url", config: { spoiler: false } }] });
  await run(c, "write_records", { database_id: db, records: [{ id, values: { url: null } }] });
  expect(await link()).toBeUndefined();
});
