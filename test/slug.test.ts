import { beforeAll, expect, it } from "vitest";
import type { Ctx } from "../src/core/base";
import { dbRoute } from "../src/shared/route";
import { asAi, env, makeCtx, mcu, run, setup } from "./helpers";

let c: Ctx;
beforeAll(async () => { await setup(); c = await makeCtx(); });
const join = async (db: string, role: string) => { const x = await makeCtx(); await env.DB.prepare("INSERT INTO members (database_id, user_id, role) VALUES (?,?,?)").bind(db, x.user.id, role).run(); return x; };

it("短い名前を付けると、その名前でも元のIDでも操作でき、URLも短くなる", async () => {
  const db = await mcu(c);
  const r = await run(asAi(c), "update_database", { database_id: db, slug: "MCU-1" });
  expect(r.url).toMatch(/[^/]\/mcu-1$/);
  await run(c, "write_records", { database_id: "mcu-1", records: [{ table: "works", title: "アイアンマン" }, { table: "works", title: "続編", body: "[[アイアンマン]]の続き" }] });
  const found = (await run(c, "search_records", { database_id: "mcu-1", query: "続編" })).records[0];
  expect(found.url).toContain(`/mcu-1/r/${found.id}`);
  const [page] = (await run(c, "get_records", { database_id: db, ids: [found.id], render: true })).records;
  expect(page.html.body).toContain('href="/mcu-1/r/');
  expect((await run(c, "preview_page", { database_id: db, page: "top" })).url).toMatch(/[^/]\/mcu-1$/);
  expect((await run(c, "list_databases")).databases.find((d: { id: string }) => d.id === db).slug).toBe("mcu-1");
  // 参加していない人には、名前を知っていても見えない
  await expect(run(await makeCtx(), "get_schema", { database_id: "mcu-1" })).rejects.toMatchObject({ code: "not_found" });
});

it("使えない名前、重複、所有者以外の変更を断る", async () => {
  const [a, b] = [await mcu(c), await mcu(c)];
  await run(c, "update_database", { database_id: a, slug: "first" });
  await expect(run(c, "update_database", { database_id: b, slug: "first" })).rejects.toMatchObject({ code: "conflict" });
  for (const slug of ["", "a", "-ab", "ab-", "a b", "日本", "db_abc", "a/b", "x".repeat(41), "account", "api", "mcp"]) await expect(run(c, "update_database", { database_id: b, slug })).rejects.toMatchObject({ code: "invalid" });
  const ed = await join(a, "editor");
  await expect(run(ed, "update_database", { database_id: a, slug: "mine" })).rejects.toMatchObject({ code: "forbidden" });
  await expect(run(ed, "update_database", { database_id: a, name: "名前だけ変える" })).rejects.toMatchObject({ code: "forbidden" });
});

it("変更を取り消せる。元の名前がほかで使われていれば断り、編集者は取り消しでも変えられない", async () => {
  const [a, b] = [await mcu(c), await mcu(c)];
  await run(c, "update_database", { database_id: a, slug: "before" });
  const r = await run(c, "update_database", { database_id: a, slug: "after" });
  await expect(run(await join(a, "editor"), "revert_changes", { database_id: a, change_set_id: r.change_set_id })).rejects.toMatchObject({ code: "forbidden" });
  await run(c, "update_database", { database_id: b, slug: "before" });
  await expect(run(c, "revert_changes", { database_id: a, change_set_id: r.change_set_id })).rejects.toMatchObject({ code: "conflict" });
  const cleared = await run(c, "update_database", { database_id: b, slug: null });
  expect(cleared.url).toMatch(new RegExp(`[^/]/${b}$`));
  await run(c, "revert_changes", { database_id: a, change_set_id: r.change_set_id });
  expect((await run(c, "get_schema", { database_id: "before" })).database.id).toBe(a);
});

it("URLの名前とIDを読み取る。前の形も受け、サービス自身のURLとは混ざらない", () => {
  expect(dbRoute("/lisa/t/song")).toEqual({ ref: "lisa", rest: ["t", "song"], old: false });
  expect(dbRoute("/db_abc234")).toEqual({ ref: "db_abc234", rest: [], old: false });
  expect(dbRoute("/d/lisa/r/rec_1")).toEqual({ ref: "lisa", rest: ["r", "rec_1"], old: true });
  for (const p of ["/", "/d", "/account", "/admins", "/api/me", "/files/db_a/x", "/assets/a.js", "/icon.svg", "/auth/login", "/invite/abc", "/mcp"]) expect(dbRoute(p)).toBeNull();
});
