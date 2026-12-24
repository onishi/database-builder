import { beforeAll, expect, it } from "vitest";
import { asAi, makeCtx, mcu, run, setup } from "./helpers";

beforeAll(setup);
it("一覧の中のつながる相手を、並べ替えて数を決められる", async () => {
  const c = await makeCtx();
  const db = await mcu(c);
  await run(c, "update_schema", { database_id: db, operations: [
    { op: "add_table", key: "boards", name: "板" }, { op: "add_table", key: "threads", name: "スレッド" },
    { op: "add_field", table: "threads", key: "last", name: "最終投稿日時", type: "datetime" },
    { op: "add_field", table: "threads", key: "secret", name: "秘密", type: "number", config: { spoiler: true } },
    { op: "add_relation", key: "board", name: "板", inverse_name: "スレッド", from: "threads", to: "boards" },
  ] });
  const thread = (n: number, at?: string) => ({ table: "threads", title: `話題${n}`, values: at ? { last: { value: at, tz: "Asia/Tokyo" } } : {}, links: [{ relation: "board", to: "b" }] });
  await run(c, "write_records", { database_id: db, records: [{ ref: "b", table: "boards", title: "雑談" }, thread(1, "2026-12-01T10:00"), thread(2), thread(3, "2026-12-03T10:00"), thread(4, "2026-12-02T10:00"), ...[5, 6, 7, 8].map((n) => thread(n, `2026-11-0${n}T10:00`))] });
  const save = (linked: unknown) => run(asAi(c), "update_views", { database_id: db, save: [{ table: "板", name: "一覧", kind: "table", config: { fields: ["スレッド"], linked } }] });
  const cell = async (view: string) => { const x = (await run(c, "load_page", { database_id: db, page: "view", table: "板", view })).items[0].cells[0]; return [x.total, x.items.map((y: any) => y.title.slice(2)).join("")]; };
  const add = async (linked?: unknown) => cell((await save(linked)).views[0].id);
  expect(await add()).toEqual([8, "123456"]);
  expect(await add([{ path: "スレッド", sort: { by: "最終投稿日時", dir: "desc" } }])).toEqual([8, "341876"]);
  // 値のないものは、向きによらず最後
  expect(await add([{ path: "スレッド", sort: { by: "最終投稿日時", dir: "desc" }, limit: 30 }])).toEqual([8, "34187652"]);
  expect(await add([{ path: "スレッド", sort: { by: "title", dir: "desc" }, limit: 2 }])).toEqual([8, "87"]);
  const v = (await run(asAi(c), "get_design", { database_id: db })).views.find((x: any) => x.config.linked?.[0].limit === 30);
  expect(v.config.linked).toEqual([{ path: "スレッド", sort: { by: "last", dir: "desc" }, limit: 30 }]);
  await expect(save([{ path: "スレッド", sort: { by: "秘密" } }])).rejects.toThrow("ネタバレ");
  await expect(save([{ path: "スレッド", sort: { by: "ない項目" } }])).rejects.toThrow();
  await expect(save([{ path: "スレッド", limit: 31 }])).rejects.toThrow();
});
