import { beforeAll, expect, it } from "vitest";
import type { Ctx, Row } from "../src/core/base";
import { asAi, makeCtx, mcu, run, setup } from "./helpers";

let c: Ctx, db: string;
const U = "https://img.example.com/a,b.jpg?w=1";
beforeAll(async () => {
  await setup(); c = await makeCtx(); db = await mcu(c);
  await run(c, "update_schema", { database_id: db, operations: [{ op: "add_field", table: "works", key: "pic", name: "画像", type: "image", config: { multiple: true } }] });
});
const get = async (title: string): Promise<Row> => (await run(c, "search_records", { database_id: db, table: "works", query: title })).records.find((r: Row) => r.title === title);

it("URLのままの画像と、保存した画像を一緒に持て、一覧や詳細に出る", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const { asset_id } = await run({ ...c, fetch: (async () => new Response(png)) as unknown as typeof fetch }, "add_image", { database_id: db, url: "https://img.example.com/x.png" });
  await run(asAi(c), "write_records", { database_id: db, records: [{ table: "works", title: "両方", values: { pic: [U, { asset: asset_id, alt: "ポスター" }] } }] });
  const r = await get("両方");
  expect(r.values.pic).toEqual([{ url: U, alt: "" }, { asset: asset_id, alt: "ポスター" }]);
  expect(r.image).toBe(U);
  expect((await run(c, "preview_page", { database_id: db, page: "record", record_id: r.id })).text).toContain(U);
  const v = await run(c, "load_page", { database_id: db, page: "view", table: "works", view: "card" });
  expect(v.items.find((x: Row) => x.title === "両方").image).toBe(U);
});

it("表の形で書き出して読み戻しても、カンマを含むURLが壊れない", async () => {
  const t = await run(c, "read_table", { database_id: db, table: "works" });
  const row = t.rows.find((r: Row) => r.id && r.cells.includes("両方")), k = t.columns.findIndex((x: Row) => x.name === "画像");
  const before = (await get("両方")).values.pic.map((x: Row) => x.asset ?? x.url);
  await run(c, "write_table", { database_id: db, table: "works", rows: [{ cells: { 名前: "写し", 画像: row.cells[k] } }] });
  expect((await get("写し")).values.pic.map((x: Row) => x.asset ?? x.url)).toEqual(before);
});

it("埋め込めないURLを断る", async () => {
  for (const pic of ["http://img.example.com/a.jpg", "javascript:alert(1)", "data:image/png;base64,AAAA", "https://localhost/a.png", "https://u:p@img.example.com/a.png", "ast_x", ""])
    await expect(run(c, "write_records", { database_id: db, records: [{ table: "works", title: "だめ", values: { pic: [pic] } }] }), pic).rejects.toMatchObject({ code: "invalid" });
});
