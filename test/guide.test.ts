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
  await run(ai, "update_guide", { database_id: db, guide: "要約は80〜150字", goals: [rule] });
  return (await run(ai, "write_records", { database_id: db, records: [
    { ref: "p", table: "people", title: "山田" },
    { table: "news", title: "済み", summary: "要約", values: { at: "2025-03-01", pic: "https://i.example.com/a.png" }, links: [{ relation: "話し手", to: "p" }] },
    { table: "news", title: "未完", values: { at: "2026-01-01", url: "https://a.example.com/1" }, links: [{ relation: "話し手", to: "p" }] },
    { table: "news", title: "古い", values: { at: "2024-12-31" } }] })).records;
}
const todo = (o: Row = {}, x = ai) => run(x, "get_todo", { database_id: db, ...o });

it("ルールとタスクを定義と一緒に渡し、足りない項目を挙げ、埋めると減る", async () => {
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
  const skip = (o: Row) => run(ai, "skip_todo", { database_id: db, goal: "2025年以降", ids: [id], ...o });
  await expect(skip({})).rejects.toThrow("理由");
  await expect(skip({ ids: ["rec_x"], reason: "x" })).rejects.toThrow();
  await skip({ reason: "元のページが読めない" });
  expect((await todo()).goals[0]).toMatchObject({ remaining: 0, skipped: 1 });
  expect((await todo({ skipped: true })).items).toMatchObject([{ id, reason: "元のページが読めない" }]);
  const copy = await importData(c, await exportData(env.DB, db));
  expect(await run(ai, "get_todo", { database_id: copy.database_id })).toMatchObject({ guide: "要約は80〜150字", goals: [{ remaining: 0, skipped: 1, total: 2 }] });
  await skip({ undo: true });
  expect((await todo()).goals[0].remaining).toBe(1);
});

it("所有者だけが変えられ、取り消しでも編集者には戻せない。履歴から戻せる", async () => {
  await make();
  const ed = await makeCtx();
  await env.DB.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,'editor')").bind(db, ed.user.id).run();
  await expect(run(asAi(ed), "update_guide", { database_id: db, guide: "乗っ取り" })).rejects.toThrow("DB 管理者");
  const w = await run(ai, "update_guide", { database_id: db, guide: "新しい決まり" });
  expect((await todo()).goals).toHaveLength(1);
  await expect(run(ed, "revert_changes", { database_id: db, change_set_id: w.change_set_id })).rejects.toThrow("DB 管理者");
  await run(ai, "revert_changes", { database_id: db, change_set_id: w.change_set_id });
  expect((await todo()).guide).toBe("要約は80〜150字");
});

it("使っている項目が消えたら、範囲を広げずに知らせる。条件を直してもIDは変わらない", async () => {
  await make();
  const s = await run(c, "get_schema", { database_id: db });
  const at = s.tables[0].fields.find((f: Row) => f.key === "at").id;
  const [before] = (await todo()).goals;
  const saved = await run(ai, "update_guide", { database_id: db, goals: [{ ...rule, id: before.id, name: "要約だけ", require: ["summary"] }] });
  expect(saved.goals).toMatchObject([{ id: before.id, name: "要約だけ", remaining: 1 }]);
  await run(c, "delete_schema_items", { database_id: db, ids: [at] });
  const t = await todo();
  expect(t.goals[0].problem).toContain("数えられません");
  expect(t.goals[0].remaining).toBeUndefined();
  expect(t.items).toEqual([]);
  await expect(run(ai, "update_guide", { database_id: db, goals: [{ ...rule, require: ["ない項目"] }] })).rejects.toThrow();
  await expect(run(ai, "update_guide", { database_id: db, goals: [{ ...rule, id: "rule_x" }] })).rejects.toThrow();
});

it("ルーチンの手順は頼まれたときだけ渡し、実行の記録を残す", async () => {
  await make();
  const save = (routines: Row[], x = ai) => run(x, "update_guide", { database_id: db, routines });
  const [{ id }] = (await save([{ name: "日々の更新", steps: "一覧を見て、新しい記事を登録する" }])).routines;
  expect((await run(ai, "get_schema", { database_id: db })).routines).toEqual([{ id, name: "日々の更新", last_run: null }]);
  // 触れていないルールとゴールは変わらない
  expect(await todo()).toMatchObject({ guide: "要約は80〜150字", goals: [{ name: "2025年以降" }], routines: [{ steps: "一覧を見て、新しい記事を登録する" }] });
  const finish = (routine: string, x = ai) => run(x, "finish_routine", { database_id: db, routine, note: "3件登録" });
  await expect(finish("ない")).rejects.toThrow("ルーチン");
  await finish("日々の更新");
  const viewer = await makeCtx();
  await env.DB.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,'viewer')").bind(db, viewer.user.id).run();
  await expect(finish(id, viewer)).rejects.toThrow();
  // 名前を変えても前回の実行は残り、書き出しにも含む
  await save([{ id, name: "新着の確認", steps: "一覧を見る" }]);
  const last = { note: "3件登録", at: expect.any(String) };
  expect((await todo()).routines).toMatchObject([{ id, name: "新着の確認", last_run: last }]);
  const copy = await importData(c, await exportData(env.DB, db));
  expect((await run(ai, "get_todo", { database_id: copy.database_id })).routines).toMatchObject([{ name: "新着の確認", last_run: last }]);
  await expect(save([{ name: "A", steps: "x" }, { name: "a", steps: "y" }])).rejects.toThrow("重複");
  await expect(save([{ id: "rtn_x", name: "A", steps: "x" }])).rejects.toThrow("ルーチン");
});

it("DB 管理者が定義を変えると、ルールの見直しを促す", async () => {
  await make();
  const guest = asAi(await makeCtx());
  await env.DB.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,'editor')").bind(db, guest.user.id).run();
  const add = (x: Ctx, key: string, o: Row = {}) => run(x, "update_schema", { database_id: db, operations: [{ op: "add_field", table: "news", key, name: `項目${key}`, type: "text" }], ...o });
  expect((await add(ai, "a1")).next).toContain("update_guide");
  await expect(add(guest, "a2")).rejects.toMatchObject({ code: "forbidden" });
  expect((await add(ai, "a3", { dry_run: true })).next).toBeUndefined();
  expect((await add(c, "a4")).next).toBeUndefined();
});
