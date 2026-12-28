import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { sha256, type Ctx, type Row } from "../src/core/base";
import { useInvite } from "../src/core/members";
import { OPS } from "../src/core/ops";
import { exportData } from "../src/core/portable";
import type { WorkerEnv } from "../src/worker/auth";
import worker, { nightly } from "../src/worker/index";
import { admit } from "../src/worker/users";
import { asAi, env, makeCtx, mcu, music, pageFetch, run, setup } from "./helpers";
import { Matcher, parseList, parseTable, toCsv, unguard } from "../src/shared/paste";

let c: Ctx;
beforeAll(async () => {
  await setup();
  c = await makeCtx();
});
const write = (x: Ctx, database_id: string, ...records: Row[]) => run(x, "write_records", { database_id, records });
const wenv = env as unknown as WorkerEnv;
async function req(path: string, init: RequestInit = {}, over: Partial<WorkerEnv> = {}, host = "https://app.test"): Promise<Response> {
  const e = createExecutionContext();
  const r = await worker.fetch(new Request(`${host}${path}`, { redirect: "manual", ...init }), { ...wenv, ...over }, e);
  await waitOnExecutionContext(e);
  return r;
}
async function session(id: string): Promise<Record<string, string>> {
  await env.DB.prepare("INSERT OR IGNORE INTO sessions VALUES (?,?,?)").bind(await sha256(`s-${id}`), id, Date.now() + 60_000).run();
  return { cookie: `__Host-session=s-${id}`, origin: "https://app.test" };
}
const join = async (owner: Ctx, database_id: string, role: string): Promise<Ctx> => {
  const x = await makeCtx();
  const { invite } = await run(owner, "create_invite", { database_id, role });
  await useInvite(env.DB, invite.id, x.user);
  return x;
};

describe("招待と役割", () => {
  it("リンクは1回だけ使え、トークンの原文は保存しない", async () => {
    const db = await mcu(c);
    const { url, invite } = await run(c, "create_invite", { database_id: db, role: "viewer" });
    const token = url.split("/").at(-1);
    expect(JSON.stringify((await env.DB.prepare("SELECT * FROM invites").all()).results)).not.toContain(token);
    const guest = { iss: "https://auth.test", sub: "guest-1", name: "ゲスト" };
    expect(await admit(env, guest)).toBeNull();
    // 同時に2人が使っても、参加できるのは1人
    const two = await Promise.allSettled([useInvite(env.DB, invite.id, guest), useInvite(env.DB, invite.id, { ...guest, sub: "guest-2" })]);
    expect(two.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM users WHERE sub LIKE 'guest-%'").first<Row>())!.n).toBe(1);
    expect((await run(c, "list_members", { database_id: db })).members.map((m: Row) => m.role)).toEqual(["owner", "viewer"]);
    expect((await req(`/invite/${token}`)).status).toBe(410);
  });
  it("外された人は、画面にもMCPにもログインできなくなる", async () => {
    const db = await mcu(c);
    const { invite } = await run(c, "create_invite", { database_id: db, role: "editor" });
    const who = { iss: "https://auth.test", sub: "leaver", name: "L" };
    const { user_id } = await useInvite(env.DB, invite.id, who);
    expect((await admit(env, who))?.can_create_database).toBe(false);
    await run(c, "remove_member", { database_id: db, user_id });
    expect(await admit(env, who)).toBeNull();
  });
  it("期限切れと取り消した招待は使えない。参加済みの人が開いても減らない", async () => {
    const db = await mcu(c);
    const a = (await run(c, "create_invite", { database_id: db, role: "viewer" })).invite;
    await run(c, "revoke_invite", { database_id: db, invite_id: a.id });
    const b = (await run(c, "create_invite", { database_id: db, role: "viewer" })).invite;
    await useInvite(env.DB, b.id, c.user);
    expect((await run(c, "list_members", { database_id: db })).invites.map((i: Row) => i.id)).toEqual([b.id]);
    await env.DB.prepare("UPDATE invites SET expires_at = '2020-01-01' WHERE id = ?").bind(b.id).run();
    for (const i of [a, b]) await expect(useInvite(env.DB, i.id, { iss: "x", sub: "late" })).rejects.toThrow(/使えません/);
    expect(await env.DB.prepare("SELECT 1 FROM users WHERE sub = 'late'").first()).toBeNull();
  });
  it("役割どおりに使え、招待や権限はAIから変えられない", async () => {
    const db = await mcu(c);
    const w = (await write(c, db, { table: "works", title: "アイアンマン" })).records[0].id;
    const [v, e] = [await join(c, db, "viewer"), await join(c, db, "editor")];
    expect((await run(v, "load_page", { database_id: db, page: "record", record_id: w })).record.title).toBe("アイアンマン");
    await expect(write(v, db, { table: "works", title: "X" })).rejects.toThrow(/editor/);
    await expect(run(v, "update_design", { database_id: db, theme: { accent: "#112233" } })).rejects.toThrow(/owner/);
    await write(e, db, { table: "works", title: "ハルク" });
    const changed = await run(c, "update_design", { database_id: db, theme: { accent: "#112233" } });
    await expect(run(asAi(e), "update_design", { database_id: db, theme: { accent: "#223344" } })).rejects.toThrow(/owner/);
    await expect(run(e, "revert_changes", { database_id: db, change_set_id: changed.change_set_id })).rejects.toThrow(/owner/);
    await expect(run(e, "delete_records", { database_id: db, ids: [w] })).rejects.toThrow(/owner/);
    for (const x of [v, e]) {
      for (const [name, input] of Object.entries({ create_invite: { role: "editor" }, update_member: { user_id: x.user.id, role: "editor" }, remove_member: { user_id: c.user.id }, purge_items: { ids: [w] }, purge_database: { confirm_name: "MCU辞典" }, delete_database: { confirm_name: "MCU辞典" } })) await expect(run(x, name, { database_id: db, ...input }), name).rejects.toThrow(/owner|system/);
      expect((await run(x, "list_members", { database_id: db })).invites).toBeUndefined();
    }
    for (const o of ["list_members", "create_invite", "revoke_invite", "update_member", "remove_member", "leave_database", "purge_items", "purge_database"]) {
      expect(OPS.get(o)!.webOnly).toBe(true);
      await expect(run(asAi(c), o, { database_id: db })).rejects.toThrow(/画面だけ/);
    }
  });
  it("所有者は何人でも置けるが、最後の1人は外せない", async () => {
    const db = await mcu(c);
    const e = await join(c, db, "viewer");
    const role = (x: Ctx, user_id: string, r: string) => run(x, "update_member", { database_id: db, user_id, role: r });
    const system = await makeCtx();
    system.user.is_owner = true;
    await expect(run(c, "leave_database", { database_id: db })).rejects.toThrow(/system/);
    await expect(role(c, e.user.id, "owner")).rejects.toThrow(/system/);
    await expect(role(system, c.user.id, "editor")).rejects.toThrow(/1人もいなくなる/);
    await expect(role(system, "usr_nobody", "owner")).rejects.toThrow(/見つかりません/);
    await role(system, e.user.id, "owner");
    expect((await run(system, "list_members", { database_id: db })).members.map((x: Row) => x.role)).toEqual(["owner", "owner"]);
    await run(e, "create_invite", { database_id: db, role: "viewer" });
    await expect(run(e, "remove_member", { database_id: db, user_id: c.user.id })).rejects.toThrow(/system/);
    const two = await Promise.allSettled([role(system, c.user.id, "editor"), role(system, e.user.id, "editor")]);
    expect(two.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
  it("最初の管理者は全データベースを編集でき、通常の管理者を任命できる", async () => {
    const db = await mcu(c);
    const { invite } = await run(c, "create_invite", { database_id: db, role: "viewer" });
    const who = { iss: "https://auth.test", sub: "new-admin", name: "A" };
    const { user_id } = await useInvite(env.DB, invite.id, who);
    const boss = await makeCtx();
    boss.user.is_owner = true;
    const asWho = async (): Promise<Ctx> => ({ ...c, user: (await admit(env, who))! });
    for (const x of [c, await asWho()]) {
      await expect(run(x, "list_users")).rejects.toThrow(/system/);
      await expect(run(x, "set_admin", { user_id, admin: true })).rejects.toThrow(/system/);
    }
    await expect(run(asAi(boss), "set_admin", { user_id, admin: true })).rejects.toThrow(/画面だけ/);
    await expect(run(await asWho(), "create_database", { name: "X" })).rejects.toThrow(/作成権限/);
    await run(boss, "set_admin", { user_id, admin: true });
    const listedUser = async () => (await run(boss, "list_users")).users.find((u: Row) => u.id === user_id);
    expect(await listedUser()).toMatchObject({ admin: true, first: false, databases: 1, owned_databases: [] });
    const a = await asWho();
    const { database_id } = await run(a, "create_database", { name: "A の" });
    expect((await run(boss, "list_databases")).databases.find((d: Row) => d.id === database_id)).toMatchObject({ role: "owner" });
    expect((await run(boss, "get_schema", { database_id })).role).toBe("owner");
    await run(a, "update_database", { database_id, slug: "a-db" });
    expect((await listedUser()).owned_databases).toEqual([{ id: database_id, slug: "a-db", name: "A の" }]);
    await run(boss, "update_design", { database_id, theme: { accent: "#112233" } });
    await expect(run(boss, "create_invite", { database_id, role: "editor" })).resolves.toHaveProperty("invite");
    await expect(run(a, "delete_database", { database_id, confirm_name: "A の" })).rejects.toThrow(/system/);
    await run(boss, "delete_database", { database_id, confirm_name: "A の" });
    expect((await run(boss, "list_databases")).deleted).toContainEqual({ id: database_id, name: "A の" });
    expect((await listedUser()).owned_databases).toEqual([]);
    await run(boss, "restore_database", { database_id });
    await expect(run(c, "get_schema", { database_id })).rejects.toThrow(/見つかりません/);
    await expect(run(a, "get_schema", { database_id: db })).resolves.toMatchObject({ role: "viewer" });
    // 参加先がなくなっても、管理者は入れる。外されて参加先もなければ入れず、一覧にも出ない
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?").bind(user_id).run();
    expect(await admit(env, who)).not.toBeNull();
    await run(boss, "set_admin", { user_id, admin: false });
    expect(await admit(env, who)).toBeNull();
    await expect(run(boss, "set_admin", { user_id, admin: true })).rejects.toThrow(/見つかりません/);
    // 最初の管理者は外せない
    const first = await makeCtx();
    const cur = await env.DB.prepare("SELECT id FROM users WHERE is_owner = 1").first<{ id: string }>();
    if (!cur) await env.DB.prepare("UPDATE users SET is_owner = 1 WHERE id = ?").bind(first.user.id).run();
    await expect(run(boss, "set_admin", { user_id: cur?.id ?? first.user.id, admin: false })).rejects.toThrow(/見つかりません/);
  });
  it("招待の画面は開いただけでは使わず、別サイトからの送信を拒む", async () => {
    const db = await mcu(c);
    const { url } = await run(c, "create_invite", { database_id: db, role: "editor" });
    const path = new URL(url).pathname;
    expect(await (await req(path)).text()).toContain("Wagaya Auth でログインして参加する");
    const x = await makeCtx();
    const h = await session(x.user.id);
    expect((await req(path, { method: "POST", headers: { ...h, origin: "https://evil.example" } })).status).toBe(403);
    const ok = await req(path, { method: "POST", headers: h });
    expect([ok.status, ok.headers.get("location")]).toEqual([302, `/${db}`]);
    expect((await run(x, "get_schema", { database_id: db })).role).toBe("editor");
    expect((await req(path, { method: "POST", headers: h })).status).toBe(410);
    expect((await req(`/invite/${"0".repeat(64)}`)).status).toBe(410);
  });
});

describe("個人の記録", () => {
  it("本人だけが読め、ほかの人の画面・一覧・書き出しに出ない", async () => {
    const db = await mcu(c);
    const w = (await write(c, db, { table: "works", title: "アイアンマン" })).records[0].id;
    const viewer = await join(c, db, "viewer");
    await expect(run(viewer, "write_my_note", { database_id: db, record_id: w, memo: "閲覧のみ" })).rejects.toThrow(/editor/);
    const v = await join(c, db, "editor");
    await run(v, "write_my_note", { database_id: db, record_id: w, rating: 5, dates: ["2008-09-27", "2019"], memo: "ひみつの感想" });
    await run(c, "write_my_note", { database_id: db, record_id: w, memo: "所有者のメモ" });
    expect((await run(asAi(v), "get_my_notes", { database_id: db, record_id: w })).note).toMatchObject({ rating: 5, dates: ["2008-09-27", "2019"], memo: "ひみつの感想" });
    // 読み取りの操作すべてで、所有者に他人の記録が出ないことを確かめる
    const reads: Record<string, Row> = { get_records: { ids: [w], backlinks: true, render: true }, load_page: { page: "record", record_id: w }, preview_page: { page: "record", record_id: w }, search_records: { query: "ひみつ" }, get_my_notes: {}, list_changes: {}, export_database: {}, read_table: { table: "works" }, get_schema: {}, list_members: {}, get_design: {} };
    for (const [n, i] of Object.entries(reads)) expect(JSON.stringify(await run(c, n, { database_id: db, ...i })), n).not.toContain("ひみつの感想");
    const mine = await run(c, "export_database", { database_id: db });
    expect(mine.my_notes.map((n: Row) => n.memo)).toEqual(["所有者のメモ"]);
    expect(JSON.stringify(await exportData(env.DB, db))).not.toContain("メモ\"");
    const copy = await run(c, "import_database", { data: mine });
    expect((await run(c, "get_my_notes", { database_id: copy.database_id })).notes[0]).toMatchObject({ record: { title: "アイアンマン" }, memo: "所有者のメモ" });
    await run(v, "write_my_note", { database_id: db, record_id: w, rating: null, dates: [], memo: "" });
    expect((await run(v, "get_my_notes", { database_id: db })).total).toBe(0);
    await expect(run(await makeCtx(), "get_my_notes", { database_id: db })).rejects.toThrow(/見つかりません/);
  });
  it("レコードを統合しても記録を失わず、控えは別のファイルに分ける", async () => {
    const db = await mcu(c);
    const r = (await write(c, db, { table: "works", title: "A" }, { table: "works", title: "B" })).records;
    await run(c, "write_my_note", { database_id: db, record_id: r[1].id, memo: "Bの記録" });
    await run(c, "merge_records", { database_id: db, keep_id: r[0].id, drop_id: r[1].id });
    expect((await run(c, "get_my_notes", { database_id: db, record_id: r[0].id })).merged[0]).toMatchObject({ title: "B", memo: "Bの記録" });
    await nightly(wenv);
    const day = new Date().toISOString().slice(0, 10);
    expect(await (await env.FILES.get(`backups/${day}/${db}.json`))!.text()).not.toContain("Bの記録");
    expect(await (await env.FILES.get(`backups/${day}/user_notes.json`))!.text()).toContain("Bの記録");
  });
});

describe("完全削除", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const everything = async () => {
    const names = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").all<Row>()).results.map((r) => r.name);
    return JSON.stringify(await Promise.all(names.map(async (n) => (await env.DB.prepare(`SELECT * FROM ${n}`).all()).results)));
  };
  it("レコードの内容が、履歴、出典、個人の記録、画像も含めてどこにも残らない", async () => {
    const db = await mcu(c);
    await run(c, "update_schema", { database_id: db, operations: [{ op: "add_field", table: "works", key: "pic", name: "画像", type: "image" }] });
    const h = await session(c.user.id);
    const up = async () => (await (await req(`/api/files/${db}`, { method: "POST", headers: h, body: png })).json<Row>()).asset_id;
    const [p1, p2] = [await up(), await up()];
    const r = (await write(c, db, { ref: "w", table: "works", title: "消える作品ゼータ", body: "消える本文ゼータ", values: { pic: p1 } }, { table: "works", title: "残る作品", values: { pic: p2 } }, { table: "casts", links: [{ relation: "cast_work", to: "w" }, { relation: "cast_person", to_title: "俳優" }] })).records;
    await run(asAi(c, { fetch: pageFetch("消える作品ゼータの説明") }), "add_citation", { database_id: db, record_id: r[0].id, field: "title", quote: "消える作品ゼータ", source: { url: "https://example.com/z", title: "資料" } });
    await run(c, "write_my_note", { database_id: db, record_id: r[0].id, memo: "ゼータの感想" });
    await expect(run(c, "purge_items", { database_id: db, ids: [r[0].id] })).rejects.toThrow(/ごみ箱/);
    await run(c, "delete_records", { database_id: db, ids: [r[0].id] });
    const out = await run(c, "purge_items", { database_id: db, ids: [r[0].id] });
    expect(out.purged).toMatchObject({ records: 1, images: 1 });
    // 題名は、それを含むほかのレコードの自動の題名の履歴に残ることがあるため、本文と記録で確かめる
    const all = await everything();
    expect(all.match(/.{0,60}(消える本文ゼータ|ゼータの感想).{0,20}/g)).toBeNull();
    expect((await env.DB.prepare("SELECT count(*) AS n FROM relations WHERE from_id = ?1 OR to_id = ?1").bind(r[0].id).first<Row>())!.n).toBe(0);
    expect([await env.FILES.head(`${db}/${p1}`), !!(await env.FILES.head(`${db}/${p2}`))]).toEqual([null, true]);
    const left = await run(c, "list_changes", { database_id: db });
    expect(left.change_sets[0].summary).toBe("ごみ箱の1件を完全に削除");
    expect((await run(c, "search_records", { database_id: db, table: "works" })).total).toBe(1);
  });
  it("フィールドを消すと、値も検索も履歴からも消え、残りは無事", async () => {
    const db = await mcu(c);
    const w = (await write(c, db, { table: "works", title: "T", values: { code: "HIMITSU-1", phase: 3 } })).records[0].id;
    const f = (await run(c, "get_schema", { database_id: db })).tables[0].fields.find((x: Row) => x.key === "code").id;
    await run(c, "delete_schema_items", { database_id: db, ids: [f] });
    await run(c, "purge_items", { database_id: db, ids: [f] });
    expect((await everything()).toLowerCase()).not.toContain("himitsu-1");
    expect((await run(c, "get_records", { database_id: db, ids: [w] })).records[0].values).toEqual({ phase: 3 });
    expect((await run(c, "search_records", { database_id: db, query: "himitsu" })).total).toBe(0);
  });
  it("テーブルを消すと中身も消え、その前の変更を取り消しても壊れない", async () => {
    const db = await mcu(c);
    const made = await write(c, db, { ref: "w", table: "works", title: "W" }, { table: "casts", links: [{ relation: "cast_work", to: "w" }, { relation: "cast_person", to_title: "P" }] });
    const t = (await run(c, "get_schema", { database_id: db })).tables.find((x: Row) => x.key === "casts").id;
    await run(c, "delete_schema_items", { database_id: db, ids: [t] });
    await run(c, "purge_items", { database_id: db, ids: [t] });
    const s = await run(c, "get_schema", { database_id: db });
    expect([s.tables.map((x: Row) => x.key), s.relations]).toEqual([["works", "chars", "people"], []]);
    await run(c, "revert_changes", { database_id: db, change_set_id: made.change_set_id });
    expect((await run(c, "search_records", { database_id: db })).total).toBe(0);
  });
  it("データベースごと消すと、ほかのデータベースには触れずにすべて消える", async () => {
    const [a, b] = [await mcu(c), await mcu(c)];
    await write(c, a, { table: "works", title: "オメガ" });
    await write(c, b, { table: "works", title: "残る" });
    const system = await makeCtx();
    system.user.is_owner = true;
    await expect(run(system, "purge_database", { database_id: a, confirm_name: "MCU辞典" })).rejects.toThrow(/先に/);
    await run(system, "delete_database", { database_id: a, confirm_name: "MCU辞典" });
    await expect(run(system, "purge_database", { database_id: a, confirm_name: "違う" })).rejects.toThrow(/一致/);
    await run(system, "purge_database", { database_id: a, confirm_name: "MCU辞典" });
    expect(await everything()).not.toContain(a);
    expect((await run(c, "search_records", { database_id: b })).total).toBe(1);
  });
});

describe("まとめて入力", () => {
  it("セットリストの番号、長さ、見出しを読み分ける", () => {
    expect(parseList("【本編】\n01. Overture 4:05\nM2 Anthem of the Trinity\n③ Destiny (3:20)\n・21 Guns\n---\nEncore\nEN1. 99 Luftballons\n")).toEqual([
      { title: "Overture", heading: "本編" }, { title: "Anthem of the Trinity", heading: "本編" }, { title: "Destiny", heading: "本編" }, { title: "21 Guns", heading: "本編" }, { title: "99 Luftballons", heading: "Encore" }]);
    expect(parseList("1 あ\n2 い").map((x) => x.title)).toEqual(["あ", "い"]);
    expect(parseList("21 Guns\n恋").map((x) => x.title)).toEqual(["21 Guns", "恋"]);
  });
  it("CSVは、改行や引用符、数式に見える値も元に戻る", () => {
    const rows = [["名前", "メモ"], ['a"b', "1行目\n2行目"], ["=SUM(A1)", "-5"], ["'=x", "a,b"], ["-あ", "\t"]];
    expect(parseTable(toCsv(rows)).map((r) => r.map(unguard))).toEqual(rows);
    expect(toCsv([["=1+1"]])).toContain("'=1+1");
    expect(parseTable("a\tb\n1\t2\n\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("20曲を照合して一度に登録し、既存の曲と重複しない", async () => {
    const db = await music(c);
    const known = Array.from({ length: 12 }, (_, i) => `既存の曲その${i + 1}番`);
    await write(c, db, ...known.map((title) => ({ table: "songs", title })), { table: "songs", title: "Destiny", aliases: ["デスティニー"] });
    const names = [...known, "デスティニー", "DESTINY", ...Array.from({ length: 6 }, (_, i) => `まったく別の歌${"甲乙丙丁戊己"[i]}`)];
    const { results } = await run(asAi(c), "match_titles", { database_id: db, table: "songs", titles: names });
    expect(results.slice(0, 14).every((r: Row) => r.status === "match")).toBe(true);
    expect(results.slice(14).map((r: Row) => r.status)).toEqual(Array(6).fill("new"));
    expect((await run(c, "match_titles", { database_id: db, table: "songs", titles: ["Destiny (Live ver.)"] })).results[0]).toMatchObject({ status: "candidates", candidates: [{ title: "Destiny" }] });
    const r = await write(c, db, { table: "lives", title: "公演", links: results.map((x: Row, i: number) => ({ relation: "setlist", ...(x.record ? { to: x.record.id } : { to_title: x.title }), position: i + 1 })) });
    expect(r.created_count).toBe(7);
    expect((await run(c, "search_records", { database_id: db, table: "songs" })).total).toBe(19);
    expect((await run(c, "get_records", { database_id: db, ids: [r.records[0].id] })).records[0].links).toHaveLength(20);
  });
  it("似た名前の照合は、5,000件でも速い", () => {
    const m = new Matcher(Array.from({ length: 5000 }, (_, i) => ({ title: `楽曲の名前${i}`, names: [`楽曲の名前${i}`] })));
    const t = performance.now();
    for (let i = 0; i < 50; i++) m.match(`楽曲の名前${i} (Remix)`);
    expect(performance.now() - t).toBeLessThan(3000);
  });
  const table = (db: string, name: string, x: Ctx = c) => run(x, "read_table", { database_id: db, table: name });
  it("表として書き出して読み戻すと何も変わらず、変えたところだけが変わる", async () => {
    const db = await mcu(c);
    await write(c, db, { table: "works", title: "A", summary: "説明", aliases: ["えー", { name: "ええ", autolink: false }], values: { released: "2008-05", media: "映画", phase: 1, plot: "長い\n話" } }, { table: "works", title: "B" });
    const d = await table(db, "works");
    const rows = d.rows.map((r: Row) => ({ cells: Object.fromEntries(d.columns.map((k: Row, i: number) => [k.name, r.cells[i]])) }));
    expect(await run(c, "write_table", { database_id: db, table: "works", rows })).toMatchObject({ created: 0, updated: 0, unchanged: 2, change_set_id: null });
    rows[0].cells["フェーズ"] = "2";
    rows[1].cells["媒体"] = "ドラマ";
    const r = await run(c, "write_table", { database_id: db, table: "works", rows: [...rows, { cells: { 名前: "C", 公開日: "2010年" } }] });
    expect(r).toMatchObject({ created: 1, updated: 2, unchanged: 0 });
    const list = (await run(c, "search_records", { database_id: db, table: "works" })).records;
    expect(list.map((x: Row) => [x.title, x.values.phase, x.values.media, x.values.released])).toEqual([["A", 2, "映画", "2008-05"], ["B", undefined, "ドラマ", undefined], ["C", undefined, undefined, "2010"]]);
    await run(c, "revert_changes", { database_id: db, change_set_id: r.change_set_id });
    expect((await run(c, "search_records", { database_id: db, table: "works" })).total).toBe(2);
    await expect(run(c, "write_table", { database_id: db, table: "works", rows: [{ cells: { 名前: "D", ない列: "x" } }] })).rejects.toThrow(/ない列/);
    await expect(run(c, "write_table", { database_id: db, table: "works", rows: [{ cells: { 名前: "A" } }, { cells: { 名前: "A" } }] })).rejects.toThrow(/2行目/);
  });
  it("つながりの列は、相手を1つだけ作り、曲順と曲ごとの値を保つ", async () => {
    const db = await music(c);
    const r = await run(c, "write_table", { database_id: db, table: "lives", rows: [{ cells: { 名前: "初日", 演奏曲: "春 | 夏 | 春" } }, { cells: { 名前: "2日目", 演奏曲: "夏｜秋" } }] });
    expect(r.also_created.map((x: Row) => x.title)).toEqual(["春", "夏", "秋"]);
    const id = (await run(c, "search_records", { database_id: db, table: "lives", query: "初日" })).records[0].id;
    const links = async () => (await run(c, "get_records", { database_id: db, ids: [id] })).records[0].links.sort((a: Row, b: Row) => a.position - b.position);
    const first = await links();
    await write(c, db, { id, links: [{ relation: "setlist", relation_id: first[1].relation_id, values: { encore: true } }] });
    await run(c, "write_table", { database_id: db, table: "lives", rows: [{ cells: { 名前: "初日", 演奏曲: "夏 | 秋 | 春" } }] });
    const now = await links();
    expect(now.map((l: Row) => l.record.title)).toEqual(["夏", "秋", "春"]);
    expect([now[0].relation_id, now[0].values.encore]).toEqual([first[1].relation_id, true]);
    expect((await run(c, "search_records", { database_id: db, table: "songs" })).total).toBe(3);
  });
  it("曲の側から取り込んでも、同じ公演で2回演奏した記録を減らさない", async () => {
    const db = await music(c);
    await run(c, "write_table", { database_id: db, table: "lives", rows: [{ cells: { 名前: "初日", 演奏曲: "春 | 夏 | 春" } }] });
    await run(c, "write_table", { database_id: db, table: "songs", rows: [{ cells: { 名前: "春", BPM: "100", 演奏されたライブ: "初日 | 2日目" } }] });
    const l = (await run(c, "read_table", { database_id: db, table: "lives" }));
    const k = l.columns.findIndex((x: Row) => x.name === "演奏曲");
    expect(l.rows.map((r: Row) => r.cells[k])).toEqual(["春", "春 | 夏 | 春"]);
  });
  it("300行を1回で保存できる", async () => {
    const db = await music(c);
    const rows = Array.from({ length: 300 }, (_, i) => ({ cells: { 名前: `公演${i}`, 開催日: "2024-01-02", 演奏曲: `曲${i % 40} | 曲${(i + 1) % 40} | 曲${(i * 7) % 40}` } }));
    expect(await run(c, "write_table", { database_id: db, table: "lives", rows })).toMatchObject({ created: 300 });
    expect((await run(c, "search_records", { database_id: db, table: "songs" })).total).toBe(40);
  });
});

describe("出典と場所", () => {
  it("今の値に後から出典を付け、見つからない引用は断る", async () => {
    const db = await mcu(c);
    const id = (await write(c, db, { table: "works", title: "アイアンマン", values: { released: "2008-05-02" } })).records[0].id;
    const x = asAi(c, { fetch: pageFetch("<p>『アイアンマン』は 2008年5月2日に公開</p>") });
    const cite = (o: Row) => run(x, "add_citation", { database_id: db, record_id: id, field: "released", quote: "2008年5月2日に公開", source: { url: "https://example.com/im", title: "資料" }, ...o });
    await cite({});
    await cite({ field: "title", quote: "アイアンマン" });
    await expect(cite({ quote: "2009年に公開" })).rejects.toThrow(/見つかりません/);
    await expect(cite({ field: "phase" })).rejects.toThrow(/値が入っていない/);
    const r = (await run(c, "get_records", { database_id: db, ids: [id] })).records[0];
    expect(r.citations.map((q: Row) => [q.field, q.verification, q.adopted])).toEqual(expect.arrayContaining([["released", "verified", true], ["title", "verified", true]]));
    expect(r.origins.released).toBe("human");
    expect((await run(c, "list_sources", { database_id: db })).sources).toHaveLength(1);
  });
  it("場所を保存でき、住所検索の壊れた結果や範囲外の値を拒む", async () => {
    const db = await mcu(c);
    await run(c, "update_schema", { database_id: db, operations: [{ op: "add_field", table: "works", key: "loc", name: "ロケ地", type: "location" }] });
    const id = (await write(c, db, { table: "works", title: "W", values: { loc: { lat: 34.689117, lng: 135.534195, address: "大阪城" } } })).records[0].id;
    const m = await run(c, "load_page", { database_id: db, page: "record", record_id: id });
    expect([...m.main, ...m.side, ...m.bottom].find((b: Row) => b.type === "map").cells[0].v.address).toBe("大阪城");
    await expect(write(c, db, { id, values: { loc: "100,200" } })).rejects.toThrow(/緯度/);
    const gsi = JSON.stringify([{ geometry: { coordinates: [135.5, 34.6] }, properties: { title: "大阪府" } }, { geometry: {}, properties: { title: "壊れた行" } }]);
    expect((await run({ ...c, fetch: pageFetch(gsi) }, "search_address", { database_id: db, query: "大阪" })).places).toEqual([{ address: "大阪府", lat: 34.6, lng: 135.5 }]);
    await expect(run({ ...c, fetch: pageFetch("<html>") }, "search_address", { database_id: db, query: "大阪" })).rejects.toThrow(/読めません/);
    await expect(run(await join(c, db, "viewer"), "search_address", { database_id: db, query: "大阪" })).rejects.toThrow(/editor/);
  });
});
