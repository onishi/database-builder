import { beforeAll, describe, expect, it } from "vitest";
import { treeOrder } from "../src/core/tree";
import { asAi, makeCtx, mcu, run, setup } from "./helpers";

beforeAll(setup);
const order = (ids: string, parents: Record<string, string>) => treeOrder([...ids], (i) => [...(parents[ids[i]] ?? "")]).map((x) => `${ids[x.i]}${x.depth}`).join(" ");
describe("返信のツリー", () => {
  it("親のすぐ下に、元の順で並べる", () => {
    expect(order("abcde", { c: "a", d: "b", e: "c" })).toBe("a0 c1 e2 b0 d1");
    expect(order("cba", { c: "a", b: "a" })).toBe("a0 c1 b1"); // 親が後ろにあっても、下に置く
  });
  it("親が並びにないものや輪も、1回ずつ出す", () => {
    expect(order("ab", { b: "z" })).toBe("a0 b0");
    expect(order("abc", { a: "a", b: "c", c: "b" })).toBe("a0 b0 c1");
    expect(order("abc", { c: "ab" })).toBe("a0 c1 b0"); // 親が複数なら、最初のもの
    const long = Array.from({ length: 20000 }, (_, i) => `${i}`);
    expect(treeOrder(long, (i) => (i ? [`${i - 1}`] : [])).at(-1)).toEqual({ i: 19999, depth: 19999 });
  });
  it("スレッドのレスを、返信先の下に並べる", async () => {
    const c = await makeCtx();
    const db = await mcu(c);
    await run(c, "update_schema", { database_id: db, operations: [
      { op: "add_table", key: "threads", name: "スレッド" }, { op: "add_table", key: "posts", name: "投稿" },
      { op: "add_field", table: "posts", key: "no", name: "番号", type: "number" },
      { op: "add_relation", key: "post_thread", name: "スレッド", inverse_name: "投稿", from: "posts", to: "threads" },
      { op: "add_relation", key: "reply_to", name: "返信先", inverse_name: "返信", from: "posts", to: "posts" },
    ] });
    const post = (n: number, thread: string, to?: number) => ({ ref: `p${n}`, table: "posts", title: `レス${n}`, values: { no: n }, links: [{ relation: "post_thread", to: thread }, ...(to ? [{ relation: "reply_to", to: `p${to}` }] : [])] });
    const r = await run(c, "write_records", { database_id: db, records: [{ ref: "t", table: "threads", title: "雑談" }, { ref: "u", table: "threads", title: "別" }, post(9, "u"), post(1, "t"), post(2, "t"), post(3, "t", 1), post(4, "t", 3), post(5, "t", 1), post(6, "t", 9)] });
    const id = r.records.find((x: any) => x.ref === "t").id;
    const tree = { type: "links", title: "ツリー", path: ["投稿"], as: "tree", parent: "返信先", sort: { by: "番号" } };
    await run(c, "update_design", { database_id: db, pages: [{ table: "スレッド", page: { main: [tree] } }] });
    const m = await run(c, "load_page", { database_id: db, page: "record", record_id: id });
    expect(m.main.find((x: any) => x.as === "tree").groups[0].items.map((x: any) => [x.title, x.depth])).toEqual([["レス1", 0], ["レス3", 1], ["レス4", 2], ["レス5", 1], ["レス2", 0], ["レス6", 0]]);
    expect((await run(asAi(c), "preview_page", { database_id: db, page: "record", record_id: id })).text).toContain("\n      - レス4");
    expect((await run(asAi(c), "get_design", { database_id: db })).design.pages.find((x: any) => ["threads", "スレッド"].includes(x.table)).page.main[0]).toMatchObject({ as: "tree", parent: "返信先" });
    // 親を指さないつながりや、指定のないツリーは受け付けない
    const bad = (x: object) => run(c, "update_design", { database_id: db, pages: [{ table: "スレッド", page: { main: [{ ...tree, ...x }] } }] });
    await expect(bad({ parent: "スレッド" })).rejects.toThrow(/返信先/);
    await expect(bad({ parent: undefined })).rejects.toThrow(/parent/);
  });
});
