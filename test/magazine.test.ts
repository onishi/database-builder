import { beforeAll, expect, it } from "vitest";
import { asAi, makeCtx, mcu, run, setup } from "./helpers";

beforeAll(setup);
it("新着を先頭が大きい形にし、項目を添え、順位表を小さくできる", async () => {
  const c = await makeCtx();
  const db = await mcu(c);
  const ai = asAi(c);
  await run(c, "update_schema", { database_id: db, operations: [
    { op: "add_table", key: "posts", name: "記事" }, { op: "add_table", key: "talkers", name: "話した人" },
    { op: "add_field", table: "posts", key: "at", name: "掲載日", type: "date" }, { op: "add_field", table: "posts", key: "secret", name: "秘密", type: "text", config: { spoiler: true } },
    { op: "add_relation", key: "speaker", name: "話し手", inverse_name: "記事", from: "posts", to: "talkers" },
  ] });
  await run(c, "write_records", { database_id: db, records: [{ ref: "a", table: "talkers", title: "山田" }, { table: "posts", title: "古い記事", values: { at: "2020-01-01" } }, { table: "posts", title: "日付のない記事" }, { table: "posts", title: "新しい記事", summary: "短い説明", values: { at: "2021-01-01", secret: "ひみつ" }, links: [{ relation: "speaker", to: "a" }] }] });
  await run(c, "update_views", { database_id: db, save: [{ table: "記事", name: "記事の新着", kind: "list", config: {} }, { table: "話した人", name: "人の一覧", kind: "table", config: {} }] });
  await run(ai, "update_design", { database_id: db, top: [{ type: "recent", view: "記事の新着", date: "掲載日", as: "magazine", with: ["話し手", "秘密"] }, { type: "recent", view: "記事の新着", date: "掲載日" }, { type: "ranking", view: "人の一覧", by: "記事", compact: true }] });
  const [mag, plain, rank] = (await run(c, "load_page", { database_id: db, page: "top" })).blocks;
  expect(mag).toMatchObject({ as: "magazine", all: { table: "posts", total: 3 } }); // 日付のない記事も、開く一覧と同じく数える
  expect(mag.items.map((x: any) => [x.title, x.cells.length])).toEqual([["新しい記事", 2], ["古い記事", 1]]);
  expect(mag.items[0].cells[1].items[0].title).toBe("山田");
  expect(JSON.stringify(mag)).not.toContain("ひみつ");
  expect(plain.as).toBeUndefined();
  expect(rank).toMatchObject({ compact: true, items: [{ title: "山田", count: 1 }] });
  expect((await run(ai, "get_design", { database_id: db })).design.top[0]).toMatchObject({ as: "magazine", with: ["話し手", "secret"] });
  await expect(run(ai, "update_design", { database_id: db, top: [{ type: "recent", view: "記事の新着", date: "掲載日", with: ["ない項目"] }] })).rejects.toThrow();
});

it("一覧を記事向きの行にし、絞り込みを1行にまとめる設定を残せる", async () => {
  const c = await makeCtx();
  const db = await mcu(c);
  const config = { fields: ["公開日"], article: true, controls: { compact: true, kinds: ["list", "table"], sorts: [{ label: "新しい順", sort: [{ field: "公開日", dir: "desc" }] }] } };
  const id = (await run(asAi(c), "update_views", { database_id: db, save: [{ table: "作品", name: "記事ふう", kind: "list", config }] })).views[0].id;
  const m = await run(c, "load_page", { database_id: db, page: "view", table: "作品", view: id });
  expect(m.view.article).toBe(true);
  expect(m.controls).toMatchObject({ compact: true, sorts: ["新しい順"] });
  expect((await run(asAi(c), "get_design", { database_id: db })).views.find((x: any) => x.id === id).config).toMatchObject({ article: true, controls: { compact: true } });
  const plain = await run(c, "load_page", { database_id: db, page: "view", table: "作品", view: "table" });
  expect(plain.view.article ?? plain.controls.compact).toBeUndefined();
});
