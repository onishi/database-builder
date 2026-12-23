import { beforeAll, describe, expect, it } from "vitest";
import { diffOrder, meanOrder } from "../src/core/compare";
import { asAi, makeCtx, music, run, setup } from "./helpers";

beforeAll(setup);
describe("並びの比較", () => {
  it("増減と、順番の変わったものだけを示す", () => {
    expect(diffOrder(["a", "b", "c", "d"], ["a", "c", "d", "b"])).toEqual({ in: [], out: [], moved: ["b"] });
    expect(diffOrder(["a", "b", "c"], ["x", "a", "c"])).toEqual({ in: ["x"], out: ["b"], moved: [] }); // 前に1つ入っただけでは、動いたとしない
    expect(diffOrder(["a", "b"], ["a", "b"])).toEqual({ in: [], out: [], moved: [] });
    expect(diffOrder(["a", "b", "a"], ["a", "b"])).toEqual({ in: [], out: [], moved: [] });
    expect(diffOrder(["a", "b", "c"], ["c", "b", "a"]).moved).not.toContain("b"); // 番号が同じものを残す
    expect(diffOrder(["x", "y", "p", "q"], ["x", "q", "p"])).toEqual({ in: [], out: ["y"], moved: ["q"] });
    expect(diffOrder([], ["a"])).toEqual({ in: ["a"], out: [], moved: [] });
  });
  it("行は、平均した位置の順", () => expect(meanOrder([["a", "b", "z"], ["a", "n", "b", "z"]])).toEqual(["a", "n", "b", "z"]));
  it("ツアーの公演ごとのセットリストを、日付順に比べる", async () => {
    const c = await makeCtx();
    const db = await music(c);
    await run(c, "update_schema", { database_id: db, operations: [{ op: "add_table", key: "tours", name: "ツアー" }, { op: "add_relation", key: "tour_lives", name: "公演", inverse_name: "ツアー", from: "tours", to: "lives" }] });
    const live = (ref: string, date: string, songs: string[]) => ({ ref, table: "lives", title: ref, values: { date }, links: songs.map((to, i) => ({ relation: "setlist", to, position: i + 1 })) });
    const r = await run(c, "write_records", { database_id: db, records: [
      ...["s1", "s2", "s3"].map((ref) => ({ ref, table: "songs", title: `曲${ref}` })),
      live("後", "2026-02-02", ["s3", "s1"]), live("先", "2026-01-01", ["s1", "s2"]), live("未登録", "2026-03-03", []),
      { ref: "t", table: "tours", title: "ツアーA", links: ["後", "先", "未登録"].map((to) => ({ relation: "tour_lives", to })) },
    ] });
    const id = r.records.find((x: any) => x.ref === "t").id;
    const block = { type: "links", title: "変化", path: ["公演", "演奏曲"], as: "compare", sort: { by: "via:開催日" } };
    await run(c, "update_design", { database_id: db, pages: [{ table: "tours", page: { main: [block] } }] });
    const m = await run(c, "load_page", { database_id: db, page: "record", record_id: id });
    const x = m.main.find((y: any) => y.as === "compare");
    expect(x.cols.map((y: any) => [y.title, y.size])).toEqual([["先", 2], ["後", 2]]);
    expect(x.missing).toBe(1);
    expect(x.cols[1].diff.in).toHaveLength(1);
    expect(x.rows.find((y: any) => y.title === "曲s1").at).toEqual([[1], [2]]);
    expect((await run(asAi(c), "preview_page", { database_id: db, page: "record", record_id: id })).text).toContain("後：2件、増＝曲s3、減＝曲s2、順番の変化＝0件");
  });
});
