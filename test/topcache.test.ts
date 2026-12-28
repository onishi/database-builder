import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Ctx, Row } from "../src/core/base";
import { asAi, env, makeCtx, mcu, run, setup } from "./helpers";

beforeAll(setup);
afterEach(() => vi.useRealTimers());

async function sample() {
  const c = await makeCtx();
  const db = await mcu(c);
  const r = await run(c, "write_records", { database_id: db, records: [{ table: "works", title: "一作目", values: { released: "2020-01-01" } }, { table: "works", title: "二作目", values: { released: "2021-01-01" } }] });
  await run(c, "update_views", { database_id: db, save: [{ table: "works", name: "公開順", kind: "list", config: { sort: [{ field: "released", dir: "desc" }] } }] });
  await run(c, "update_design", { database_id: db, top: [{ type: "recent", view: "公開順", date: "公開日", when: "past" }] });
  return { c, db, ids: r.records.map((x: Row) => x.id as string) };
}
const top = async (c: Ctx, db: string) => (await run(c, "load_page", { database_id: db, page: "top" })).blocks[0].items.map((x: Row) => x.title);
const kept = (db: string) => env.DB.prepare("SELECT * FROM top_cache WHERE database_id = ?").bind(db).first<Row>();
/** 応答のあとに控えるので、書き終わるのを待つ */
const settled = (db: string, revision?: number) => vi.waitFor(async () => { const r = await kept(db); expect(r).toBeTruthy(); if (revision !== undefined) expect(r!.revision).toBe(revision); return r!; });
const revisionOf = async (db: string) => (await env.DB.prepare("SELECT revision FROM databases WHERE id = ?").bind(db).first<Row>())!.revision as number;
/** 控えを使ったかどうかが分かるよう、控えの中身に印を付ける */
const mark = (db: string) => env.DB.prepare("UPDATE top_cache SET page = replace(page, '二作目', '控えの二作目') WHERE database_id = ?").bind(db).run();

describe("トップの控え", () => {
  it("2回目は控えを使い、書き込んだ直後は新しい内容を出す", async () => {
    const { c, db, ids } = await sample();
    const first = await run(c, "load_page", { database_id: db, page: "top" });
    await settled(db);
    expect(await run(c, "load_page", { database_id: db, page: "top" })).toEqual(JSON.parse(JSON.stringify(first)));
    await mark(db);
    expect(await top(c, db)).toEqual(["控えの二作目", "一作目"]);
    // 画面からの変更も、AIからの変更も、削除も、取り消しも、すぐ反映する
    await run(c, "write_records", { database_id: db, records: [{ id: ids[1], title: "改題" }] });
    expect(await top(c, db)).toEqual(["改題", "一作目"]);
    await run(asAi(c), "write_records", { database_id: db, records: [{ table: "works", title: "三作目", values: { released: "2022-01-01" } }] });
    expect(await top(c, db)).toEqual(["三作目", "改題", "一作目"]);
    const { change_set_id } = await run(c, "delete_records", { database_id: db, ids: [ids[0]] });
    expect(await top(c, db)).toEqual(["三作目", "改題"]);
    await run(c, "revert_changes", { database_id: db, change_set_id });
    expect(await top(c, db)).toEqual(["三作目", "改題", "一作目"]);
    await run(c, "update_design", { database_id: db, top: [{ type: "recent", view: "公開順", date: "公開日", when: "past", limit: 1 }] });
    expect(await top(c, db)).toEqual(["三作目"]);
  });
  it("参加していない人と、参加を外れた人には、控えがあっても出さない", async () => {
    const { c, db } = await sample();
    const guest = await makeCtx(), other = await makeCtx();
    await env.DB.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,'viewer')").bind(db, guest.user.id).run();
    await top(c, db);
    await settled(db);
    await mark(db);
    expect(await top(guest, db)).toEqual(["控えの二作目", "一作目"]);
    for (const x of [other, asAi(other)]) await expect(run(x, x.via === "web" ? "load_page" : "preview_page", { database_id: db, page: "top" })).rejects.toMatchObject({ code: "not_found" });
    await run(c, "remove_member", { database_id: db, user_id: guest.user.id });
    await expect(top(guest, db)).rejects.toMatchObject({ code: "not_found" });
    c.user.is_owner = true;
    await run(c, "delete_database", { database_id: db, confirm_name: "MCU辞典" });
    await expect(top(c, db)).rejects.toMatchObject({ code: "not_found" });
  });
  it("日付か、公開した版が変わったら使わない", async () => {
    const { c, db } = await sample();
    await top(c, db);
    await settled(db);
    await mark(db);
    expect(await top({ ...c, env: { ...env, VERSION: { id: "次の版", tag: "", timestamp: "" } } }, db)).toEqual(["二作目", "一作目"]);
    await vi.waitFor(async () => expect((await kept(db))!.version).toBe("次の版"));
    await run(c, "write_records", { database_id: db, records: [{ table: "works", title: "明日", values: { released: new Date(Date.now() + 33 * 3600_000).toISOString().slice(0, 10) } }] });
    expect(await top(c, db)).toEqual(["二作目", "一作目"]);
    await settled(db, await revisionOf(db));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 24 * 3600_000 });
    expect(await top(c, db)).toEqual(["明日", "二作目", "一作目"]);
  });
  it("保存前のプレビューは控えず、完全に削除したら控えも消す", async () => {
    const { c, db, ids } = await sample();
    const draft = { design: { top: [{ type: "recent", view: "公開順", date: "公開日", when: "past", limit: 1 }] } };
    expect((await run(c, "load_page", { database_id: db, page: "top", draft })).blocks[0].items).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(await kept(db)).toBeNull();
    await top(c, db);
    await settled(db);
    await run(c, "delete_records", { database_id: db, ids: [ids[0]] });
    await run(c, "purge_items", { database_id: db, ids: [ids[0]] });
    expect(await kept(db)).toBeNull();
    await top(c, db);
    await settled(db);
    c.user.is_owner = true;
    await run(c, "delete_database", { database_id: db, confirm_name: "MCU辞典" });
    await run(c, "purge_database", { database_id: db, confirm_name: "MCU辞典" });
    expect(await kept(db)).toBeNull();
  });
});
