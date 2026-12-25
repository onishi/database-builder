import { beforeAll, expect, it } from "vitest";
import type { Ctx, Row } from "../src/core/base";
import { exportData, importData } from "../src/core/portable";
import { asAi, env, makeCtx, run, setup } from "./helpers";

let c: Ctx, ai: Ctx, db: string;
beforeAll(async () => { await setup(); c = await makeCtx(); ai = asAi(c); });
const rule = { name: "2025年以降", table: "記事", filters: [{ field: "公開日", op: "gte", value: "2025" }], require: ["summary", "画像", "話し手"], how: "記事を読んで書く" };
async function make(): Promise<Row[]> {
  db = (await run(c, "create_database", { name: "記事" })).database_id;
  await run(c, "update_schema", { database_id: db, operations: [
    { op: "add_table", key: "news", name: "記事", fields: [{ key: "at", name: "公開日", type: "date" }, { key: "url", name: "URL", type: "url" }, { key: "pic", name: "画像", type: "image" }] },
    { op: "add_table", key: "people", name: "人物" }, { op: "add_relation", key: "by", name: "話し手", inverse_name: "記事", from: "news", to: "people" }] });
  await run(ai, "update_guide", { database_id: db, guide: "要約は80〜150字", rules: [rule] });
  return (await run(ai, "write_records", { database_id: db, records: [
    { ref: "p", table: "people", title: "山田" },
    { table: "news", title: "済み", summary: "要約", values: { at: "2025-03-01", pic: "https://i.example.com/a.png" }, links: [{ relation: "話し手", to: "p" }] },
    { table: "news", title: "未完", values: { at: "2026-01-01", url: "https://a.example.com/1" }, links: [{ relation: "話し手", to: "p" }] },
    { table: "news", title: "古い", values: { at: "2024-12-31" } }] })).records;
}
const todo = (o: Row = {}, x = ai) => run(x, "get_todo", { database_id: db, ...o });

it("手引きと残りを定義と一緒に渡し、足りない項目を挙げ、埋めると減る", async () => {
  const recs = await make();
  const s = await run(ai, "get_schema", { database_id: db });
  expect(s).toMatchObject({ guide: "要約は80〜150字", todo: [{ name: "2025年以降", table: "news", total: 2, remaining: 1, skipped: 0 }] });
  expect((await run(c, "get_schema", { database_id: db })).todo).toBeUndefined();
  const t = await todo();
  expect(t.items).toMatchObject([{ title: "未完", missing: ["summary", "pic"], sources: { url: "https://a.example.com/1" } }]);
  const id = recs.find((r) => r.title === "未完")!.id;
  const half = await run(ai, "write_records", { database_id: db, records: [{ id, summary: "書いた" }] });
  expect(half.todo).toMatchObject([{ remaining: 1, saved: 1 }]);
  expect(half.next).toContain("get_todo");
  const other = await run(ai, "write_records", { database_id: db, records: [{ table: "people", title: "鈴木" }] });
  expect(other.todo[0].saved).toBeUndefined();
  expect(other.next).toBeUndefined();
  const done = await run(ai, "write_records", { database_id: db, records: [{ id, values: { pic: "https://i.example.com/b.png" } }] });
  expect(done.todo).toBeUndefined();
  expect((await todo()).items).toEqual([]);
});

it("埋められないものを理由つきで外し、戻せる。書き出しにも残る", async () => {
  const id = (await make()).find((r) => r.title === "未完")!.id;
  const skip = (o: Row) => run(ai, "skip_todo", { database_id: db, rule: "2025年以降", ids: [id], ...o });
  await expect(skip({})).rejects.toThrow("理由");
  await expect(skip({ ids: ["rec_x"], reason: "x" })).rejects.toThrow();
  await skip({ reason: "元のページが読めない" });
  expect((await todo()).rules[0]).toMatchObject({ remaining: 0, skipped: 1 });
  expect((await todo({ skipped: true })).items).toMatchObject([{ id, reason: "元のページが読めない" }]);
  const copy = await importData(c, await exportData(env.DB, db));
  expect(await run(ai, "get_todo", { database_id: copy.database_id })).toMatchObject({ guide: "要約は80〜150字", rules: [{ remaining: 0, skipped: 1, total: 2 }] });
  await skip({ undo: true });
  expect((await todo()).rules[0].remaining).toBe(1);
});

it("所有者だけが変えられ、取り消しでも編集者には戻せない。履歴から戻せる", async () => {
  await make();
  const ed = await makeCtx();
  await env.DB.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,'editor')").bind(db, ed.user.id).run();
  await expect(run(asAi(ed), "update_guide", { database_id: db, guide: "乗っ取り" })).rejects.toThrow("所有者");
  const w = await run(ai, "update_guide", { database_id: db, guide: "新しい決まり" });
  expect((await todo()).rules).toHaveLength(1);
  await expect(run(ed, "revert_changes", { database_id: db, change_set_id: w.change_set_id })).rejects.toThrow("所有者");
  await run(ai, "revert_changes", { database_id: db, change_set_id: w.change_set_id });
  expect((await todo()).guide).toBe("要約は80〜150字");
});

it("使っている項目が消えたら、範囲を広げずに知らせる。条件を直してもIDは変わらない", async () => {
  await make();
  const s = await run(c, "get_schema", { database_id: db });
  const at = s.tables[0].fields.find((f: Row) => f.key === "at").id;
  const [before] = (await todo()).rules;
  const saved = await run(ai, "update_guide", { database_id: db, rules: [{ ...rule, id: before.id, name: "要約だけ", require: ["summary"] }] });
  expect(saved.rules).toMatchObject([{ id: before.id, name: "要約だけ", remaining: 1 }]);
  await run(c, "delete_schema_items", { database_id: db, ids: [at] });
  const t = await todo();
  expect(t.rules[0].problem).toContain("数えられません");
  expect(t.rules[0].remaining).toBeUndefined();
  expect(t.items).toEqual([]);
  await expect(run(ai, "update_guide", { database_id: db, rules: [{ ...rule, require: ["ない項目"] }] })).rejects.toThrow();
  await expect(run(ai, "update_guide", { database_id: db, rules: [{ ...rule, id: "rule_x" }] })).rejects.toThrow();
});
