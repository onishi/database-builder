import { pageInput } from "../src/shared/route";
import { countText } from "../src/shared/text";
import { beforeAll, describe, expect, it } from "vitest";
import type { Ctx, Row } from "../src/core/base";
import { asAi, env, makeCtx, mcu, run, setup } from "./helpers";

beforeAll(setup);

/** 作品 ← クレジット → 人物・役 の、中間テーブルがある題材 */
async function sample(): Promise<{ c: Ctx; ai: Ctx; db: string; id: Record<string, string>; view: string }> {
  const c = await makeCtx();
  const db = await mcu(c);
  await run(c, "update_schema", { database_id: db, operations: [
    { op: "add_field", table: "casts", key: "job", name: "役職", type: "select", config: { options: ["監督", "出演"] } },
    { op: "add_field", table: "casts", key: "role_name", name: "役名", type: "text" },
    { op: "add_field", table: "works", key: "arc", name: "章", type: "select", config: { options: ["第1章", "第2章"] } },
    { op: "add_field", table: "works", key: "secret", name: "犯人", type: "text", config: { spoiler: true } },
    { op: "add_field", table: "works", key: "old_id", name: "元ID", type: "text" },
    { op: "add_field", table: "works", key: "twist", name: "どんでん返し", type: "select", config: { options: ["あり", "なし"], spoiler: true } },
    { op: "add_table", key: "series", name: "シリーズ" },
    { op: "add_relation", key: "members", name: "シリーズ作品", inverse_name: "シリーズ", from: "series", to: "works", ordered: true, fields: [{ key: "place", name: "位置づけ", type: "select", config: { options: ["本編", "関連作"] } }] },
    { op: "add_relation", key: "appears", name: "登場作品", inverse_name: "登場キャラクター", from: "chars", to: "works" },
  ] });
  const cast = (job: string, w: string, p: string, ch?: string, role?: string) => ({ table: "casts", values: { job, ...(role ? { role_name: role } : {}) }, links: [{ relation: "cast_work", to: w }, { relation: "cast_person", to: p }, ...(ch ? [{ relation: "cast_char", to: ch }] : [])] });
  const r = await run(c, "write_records", { database_id: db, records: [
    { ref: "w1", table: "works", title: "一作目", body: "はじまり。", values: { released: "2008-05-02", arc: "第1章", secret: "執事だった", old_id: "W1", twist: "あり" } },
    { ref: "w2", table: "works", title: "二作目", values: { released: "2010", arc: "第1章" } },
    { ref: "w3", table: "works", title: "三作目", values: { released: "2099-01-01", arc: "第2章" } },
    { ref: "p1", table: "people", title: "監督さん" }, { ref: "p2", table: "people", title: "俳優A" }, { ref: "p3", table: "people", title: "俳優B" },
    { ref: "c1", table: "chars", title: "主役", links: [{ relation: "appears", to: "w1" }, { relation: "appears", to: "w2" }, { relation: "appears", to: "w3" }] },
    { ref: "c2", table: "chars", title: "相棒", links: [{ relation: "appears", to: "w1" }, { relation: "appears", to: "w2" }] },
    { ref: "c3", table: "chars", title: "敵役", links: [{ relation: "appears", to: "w1" }] },
    cast("監督", "w1", "p1"), cast("出演", "w1", "p2", "c1"), cast("出演", "w2", "p2", "c1"), cast("出演", "w1", "p3", undefined, "通行人"),
    { ref: "s1", table: "series", title: "本シリーズ", links: [{ relation: "members", to: "w1", position: 1, values: { place: "本編" } }, { relation: "members", to: "w3", position: 2, values: { place: "関連作" } }, { relation: "members", to: "w2", position: 3, values: { place: "本編" } }] },
  ] });
  const id = Object.fromEntries(r.records.filter((x: Row) => x.ref).map((x: Row) => [x.ref, x.id]));
  const v = await run(c, "update_views", { database_id: db, save: [{ table: "works", name: "公開順", kind: "shelf", config: { sort: [{ field: "released" }], size: "登場キャラクター", controls: { filters: ["章"], sorts: [{ label: "人数順", sort: [{ field: "登場キャラクター", dir: "desc" }] }] } } }] });
  return { c, ai: asAi(c), db, id, view: v.views[0].id };
}
const WORK_PAGE = {
  color: "章", header: ["公開日"], hidden: ["元ID"],
  main: [
    { type: "links", title: "配役", path: ["出演者", "キャラクター"], with: ["人物"], where: [{ by: "役職", in: ["出演"] }], fallback: "役名" },
    { type: "links", title: "並び", path: ["シリーズ", "シリーズ作品"], group_by: "via", as: "tiles", number: { by: "位置づけ", in: ["本編"] } },
  ],
  side: [{ type: "links", title: "監督", path: ["出演者", "人物"], where: [{ by: "役職", in: ["監督"] }], as: "inline" }, { type: "neighbors", views: ["公開順"] }],
};
const CHAR_PAGE = { main: [
  { type: "links", title: "共演", path: ["登場作品", "登場キャラクター"], show_count: true, sort: { by: "count", dir: "desc" } },
  { type: "links", title: "時期", path: ["登場作品"], as: "strip", strip_view: "公開順" },
] };
const block = (m: Row, title: string): Row => [...m.main, ...m.side, ...m.bottom].find((x: Row) => x.title === title);
const load = (c: Ctx, db: string, page: Row) => run(c, "load_page", { database_id: db, ...page });

describe("詳細ページの組み立て", () => {
  it("中間のレコードを飛ばし、演じた人を添えて並べる", async () => {
    const { ai, c, db, id } = await sample();
    await run(ai, "update_design", { database_id: db, colors: [{ field: "作品.章", options: { 第1章: "#c0392b" } }], pages: [{ table: "作品", page: WORK_PAGE }, { table: "キャラクター", page: CHAR_PAGE }] });
    const m = await load(c, db, { page: "record", record_id: id.w1 });
    expect(m.color).toBe("#c0392b");
    expect(m.header.map((x: Row) => x.v)).toEqual(["2008-05-02"]);
    const cast = block(m, "配役").groups[0].items;
    expect(cast.map((x: Row) => x.title).sort()).toEqual(["主役", "通行人"]);
    expect(cast.find((x: Row) => x.title === "主役").cells[0].items[0].title).toBe("俳優A");
    expect(block(m, "監督").groups[0].items.map((x: Row) => x.title)).toEqual(["監督さん"]);
    // 番号は本編だけに付き、今のページに印が付く
    expect(block(m, "並び").groups[0]).toMatchObject({ label: "本シリーズ", items: [{ title: "一作目", no: 1, current: true }, { title: "三作目" }, { title: "二作目", no: 2 }] });
    expect(m.side.find((x: Row) => x.type === "neighbors").rows[0]).toMatchObject({ no: 1, total: 3, prev: null, next: { title: "二作目" } });
    // 元IDは消え、配置していない項目は残る
    const shown = JSON.stringify([m.main, m.side, m.bottom]);
    expect(shown).not.toContain("W1");
    expect(shown).toContain("犯人");
  });
  it("回数に全体の数を添え、つながりのない中間は分けて数える", async () => {
    const c = await makeCtx();
    const { database_id } = await run(c, "create_database", { name: "音楽" });
    await run(c, "update_schema", { database_id, operations: [
      ...[["song", "曲"], ["show", "公演"], ["tour", "ツアー"]].map(([key, name]) => ({ op: "add_table", key, name })),
      { op: "add_relation", key: "setlist", from: "show", to: "song", name: "セットリスト", inverse_name: "披露した公演", ordered: true, allow_duplicates: true },
      { op: "add_relation", key: "tour_shows", from: "tour", to: "show", name: "公演一覧", inverse_name: "ツアー" },
    ] });
    const r = (await run(c, "write_records", { database_id, records: [
      { ref: "a", table: "song", title: "曲A" }, { ref: "b", table: "song", title: "曲B" },
      { ref: "s1", table: "show", title: "1日目", links: [{ relation: "setlist", to: "a" }, { relation: "setlist", to: "b" }, { relation: "setlist", to: "a" }] },
      { ref: "s2", table: "show", title: "2日目", links: [{ relation: "setlist", to: "b" }] },
      { ref: "s3", table: "show", title: "3日目" },
      { ref: "s4", table: "show", title: "単発", links: [{ relation: "setlist", to: "a" }] },
      { table: "tour", title: "春", links: ["s1", "s2", "s3"].map((to) => ({ relation: "tour_shows", to })) },
      { table: "tour", title: "夏", links: [{ relation: "tour_shows", to: "s4" }] },
    ] })).records;
    await run(c, "update_design", { database_id, pages: [{ table: "song", page: { main: [{ type: "links", title: "T", path: ["披露した公演", "ツアー"], show_total: true, sort: { by: "title" } }] } }] });
    const items = block(await load(c, database_id, { page: "record", record_id: r[0].id }), "T").groups[0].items;
    // 同じ公演で2回歌っても1公演
    expect(items.map((x: Row) => [x.title, countText(x as any)])).toEqual([["夏", "1/1公演"], ["春", "1/2公演（ほか1公演はセットリストなし）"]]);
    expect((await run(asAi(c), "preview_page", { database_id, page: "record", record_id: r[0].id })).text).toContain("春［1/2公演（ほか1公演はセットリストなし）］");
  });
  it("共演の回数と、出ている時期の帯を数える", async () => {
    const { c, db, id } = await sample();
    await run(c, "update_design", { database_id: db, pages: [{ table: "キャラクター", page: CHAR_PAGE }] });
    const m = await load(c, db, { page: "record", record_id: id.c1 });
    expect(block(m, "共演").groups[0].items.map((x: Row) => [x.title, x.count])).toEqual([["相棒", 2], ["敵役", 1]]);
    const m2 = await load(c, db, { page: "record", record_id: id.c2 });
    expect(block(m2, "時期").strip.map((x: Row) => x.on)).toEqual([true, true, false]);
  });
  it("名前を変えても、項目を消しても壊れない", async () => {
    const { c, db, id } = await sample();
    await run(c, "update_design", { database_id: db, pages: [{ table: "作品", page: WORK_PAGE }], colors: [{ field: "作品.章", options: { 第1章: "#c0392b" } }] });
    const s = await run(c, "get_schema", { database_id: db });
    const casts = s.tables.find((t: Row) => t.key === "casts");
    const job = casts.fields.find((f: Row) => f.key === "job");
    await run(c, "update_schema", { database_id: db, operations: [
      { op: "update_field", field: job.id, key: "work", name: "仕事", config: { options: [{ id: job.config.options[0].id, name: "演出" }, job.config.options[1]] } },
      { op: "update_relation", relation: "cast_person", key: "who", name: "誰" }, { op: "update_table", table: "works", key: "titles", name: "タイトル" },
    ] });
    const m = await load(c, db, { page: "record", record_id: id.w1 });
    expect(block(m, "監督").groups[0].items[0].title).toBe("監督さん");
    const d = await run(c, "get_design", { database_id: db });
    const page = d.design.pages[0];
    expect(page.table).toBe("titles");
    expect(page.page.side[0]).toMatchObject({ path: ["出演者", "誰"], where: [{ by: "work", in: ["演出"] }] });
    // 表示された設定は、そのまま保存し直せる
    await run(c, "update_design", { database_id: db, ...d.design });
    // 使っていたものを消すと、その部品だけが外れる
    await run(c, "delete_schema_items", { database_id: db, ids: [job.id] });
    const after = await load(c, db, { page: "record", record_id: id.w1 });
    expect(block(after, "監督")).toBeUndefined();
    expect(block(after, "並び")).toBeTruthy();
    expect((await run(c, "get_design", { database_id: db })).problems.length).toBeGreaterThan(0);
  });
  it("設定がなくても、すべての項目が標準の場所に出る", async () => {
    const { c, db, id } = await sample();
    const m = await load(c, db, { page: "record", record_id: id.w1 });
    expect(m.main.map((x: Row) => x.type)).toEqual(["body"]);
    expect(m.side.find((x: Row) => x.type === "fields").cells.map((x: Row) => x.label)).toContain("元ID");
    expect(m.bottom.filter((x: Row) => x.type === "links").map((x: Row) => x.title)).toEqual(["出演者", "シリーズ", "登場キャラクター"]);
  });
});

describe("設定の安全", () => {
  it("ない項目、危ない値、ネタバレの項目を受け付けない", async () => {
    const { ai, db } = await sample();
    const page = (p: Row) => run(ai, "update_design", { database_id: db, pages: [{ table: "作品", page: p }] });
    await expect(page({ color: "ない項目" })).rejects.toThrow("使えるもの");
    await expect(page({ color: "どんでん返し" })).rejects.toThrow("ネタバレ");
    await expect(page({ main: [{ type: "links", path: ["ない"] }] })).rejects.toThrow("リレーション「ない」");
    await expect(page({ side: [{ type: "links", path: ["出演者", "人物"], where: [{ by: "役職", in: ["社長"] }] }] })).rejects.toThrow("社長");
    await expect(page({ main: [{ type: "html", html: "<script>" }] })).rejects.toThrow();
    await expect(run(ai, "update_design", { database_id: db, theme: { accent: "red;background:url(//evil)" } })).rejects.toThrow();
    await expect(run(ai, "update_design", { database_id: db, colors: [{ field: "作品.章", options: { 第1章: "url(x)" } }] })).rejects.toThrow();
    await expect(run(ai, "update_views", { database_id: db, save: [{ table: "作品", name: "x", kind: "tiles", config: { group_by: "どんでん返し" } }] })).rejects.toThrow("ネタバレ");
    await expect(run({ ...ai, scopes: new Set(["read"]) }, "update_design", { database_id: db, theme: {} })).rejects.toThrow("権限");
  });
  it("トップの文章からHTMLを取り除く", async () => {
    const { c, db, id } = await sample();
    await run(c, "update_design", { database_id: db, top: [{ type: "text", text: "<img src=x onerror=alert(1)> 一作目と[x](javascript:alert(1))" }] });
    const h = (await load(c, db, { page: "top" })).blocks[0].html;
    expect(h).not.toMatch(/<img|href="javascript/);
    expect(h).toContain(id.w1);
  });
  it("AIに見せる文章に、ネタバレの値を出さない", async () => {
    const { ai, db, id } = await sample();
    const t = (await run(ai, "preview_page", { database_id: db, page: "record", record_id: id.w1 })).text;
    expect(t).toContain("犯人：〔ネタバレ〕");
    expect(t).not.toContain("執事だった");
    await run(ai, "update_views", { database_id: db, save: [{ table: "作品", name: "犯人一覧", kind: "table", config: { fields: ["犯人"] } }] });
    expect((await run(ai, "preview_page", { database_id: db, page: "view", view: "犯人一覧" })).text).not.toContain("執事だった");
  });
  it("別の人のデータベースの設定は、読むことも変えることもできない", async () => {
    const { db } = await sample();
    const other = await makeCtx();
    for (const [n, i] of [["get_design", {}], ["update_design", { theme: {} }], ["preview_page", { page: "top" }], ["load_page", { page: "top" }]] as const) await expect(run(other, n, { database_id: db, ...i })).rejects.toThrow("見つかりません");
  });
});

describe("履歴と書き出し", () => {
  it("見せ方だけを部分ごとに取り消せ、データは変わらない", async () => {
    const { ai, db, id } = await sample();
    const w = { ...ai, scopes: new Set(["read", "write"] as const) };
    const a = await run(w, "update_design", { database_id: db, pages: [{ table: "作品", page: WORK_PAGE }], theme: { accent: "#aa0000" } });
    await run(w, "update_design", { database_id: db, menu: [{ table: "作品", label: "映画" }] });
    await run(w, "write_records", { database_id: db, records: [{ id: id.w2, summary: "後から" }], user_directed: true });
    await run(w, "revert_changes", { database_id: db, change_set_id: a.change_set_id });
    const d = (await run(w, "get_design", { database_id: db })).design;
    expect(d.pages).toBeUndefined();
    expect(d.theme).toEqual({});
    expect(d.menu).toEqual([{ table: "works", label: "映画" }]);
    expect((await run(w, "get_records", { database_id: db, ids: [id.w2] })).records[0].summary).toBe("後から");
    const h = await run(w, "list_changes", { database_id: db, change_set_id: a.change_set_id });
    expect(h.changes[0].fields.map((f: Row) => f.label)).toContain("ページの構成（作品）");
  });
  it("dry_runでは保存せず、警告を返す", async () => {
    const { ai, db } = await sample();
    const r = await run(ai, "update_design", { database_id: db, dry_run: true, theme: { heading: "#ffff00", paper: "#222222" }, top: [{ type: "recent", view: "公開順", date: "公開日", when: "future" }], colors: [{ field: "作品.章", options: { 第1章: "#aa0000", 第2章: "#aa0505" } }] });
    expect(r.warnings.map((w: Row) => w.message).join()).toMatch(/地の色.*見分けにくい/s);
    expect((await run(ai, "get_design", { database_id: db })).design).toEqual({ theme: {} });
  });
  it("書き出しから作ったデータベースでも、同じ見せ方になる", async () => {
    const { c, db, view } = await sample();
    await run(c, "update_design", { database_id: db, pages: [{ table: "作品", page: WORK_PAGE }], top: [{ type: "view", view }], colors: [{ field: "作品.章", options: { 第1章: "#c0392b" } }] });
    const data = await run(c, "export_database", { database_id: db });
    const n = await run(c, "import_database", { data });
    const w = (await run(c, "search_records", { database_id: n.database_id, query: "一作目", table: "作品" })).records[0];
    const m = await load(c, n.database_id, { page: "record", record_id: w.id });
    expect(m.color).toBe("#c0392b");
    expect(block(m, "監督").groups[0].items[0].title).toBe("監督さん");
    expect((await load(c, n.database_id, { page: "top" })).blocks[0].items).toHaveLength(3);
    // 書き換えられたファイルの、危ない設定は捨てる
    data.database.design.top = [{ type: "html", html: "<script>" }];
    data.database.theme = { accent: "url(//evil)", font: "serif" };
    const e = await run(c, "import_database", { data });
    const d = (await run(c, "get_design", { database_id: e.database_id })).design;
    expect(d.top).toBeUndefined();
    expect(d.theme).toEqual({ font: "serif" });
  });
});

describe("一覧とトップ", () => {
  it("棚の高さ、読者の絞り込みと並び順", async () => {
    const { c, db, view } = await sample();
    const m = await load(c, db, { page: "view", table: "作品", view });
    expect(m.items.map((x: Row) => [x.title, x.size])).toEqual([["一作目", 3], ["二作目", 2], ["三作目", 1]]);
    const f = m.controls.filters[0];
    const picked = await load(c, db, { page: "view", table: "作品", view, choose: { [f.key]: f.options[1].value } });
    expect(picked.items.map((x: Row) => x.title)).toEqual(["三作目"]);
    const by = await load(c, db, { page: "view", table: "作品", view, order: 0 });
    expect(by.items[0].title).toBe("一作目");
    expect((await load(c, db, { page: "view", table: "作品", view, choose: { どんでん返し: "あり" } })).total).toBe(3); // ネタバレの項目では絞れない
  });
  it("読者が、検索や並び順を保ったまま、許した形だけに切り替えられる", async () => {
    const { c, ai, db, view } = await sample();
    const old = await load(c, db, { page: "view", view, kind: "table" });
    expect([old.view.kind, old.controls.kinds]).toEqual(["shelf", []]); // 設定がなければ切り替わらない
    const v = await run(ai, "update_views", { database_id: db, save: [{ table: "作品", name: "一覧", kind: "card", config: { fields: ["公開日"], ratio: "portrait", density: "compact", sort: [{ field: "公開日" }], controls: { kinds: ["table", "list", "table"], sorts: [{ label: "新しい順", sort: [{ field: "公開日", dir: "desc" }] }] } } }] });
    const id = v.views[0].id;
    const base = await load(c, db, { page: "view", view: id });
    expect(base.view).toMatchObject({ kind: "card", ratio: "portrait", density: "compact" });
    expect(base.controls).toMatchObject({ kinds: ["card", "table", "list"], kind: "card" });
    const q = pageInput(db, ["t", "作品"], new URLSearchParams(`v=${id}&k=list&q=作目&o=0`))!;
    const m = await run(c, "load_page", q);
    expect(m.view.kind).toBe("list");
    expect(m.items.map((x: Row) => x.title)).toEqual((await run(c, "load_page", { ...q, kind: "table" })).items.map((x: Row) => x.title));
    expect(m.items.at(-1).title).toBe("一作目");
    expect(m.items[0].cells[0].label).toBe("公開日");
    for (const kind of ["timeline", "<x>"]) expect((await load(c, db, { page: "view", view: id, kind })).view.kind).toBe("card");
    expect((await run(ai, "preview_page", { database_id: db, page: "view", view: "一覧" })).text).toContain("形の切り替え：card、table、list");
    await expect(run(ai, "update_views", { database_id: db, save: [{ id, config: { ratio: "9/16" } }] })).rejects.toThrow();
    // 書き出しと取り消しにも乗る
    const { database_id } = await run(c, "import_database", { data: await run(c, "export_database", { database_id: db }) });
    expect((await load(c, database_id, { page: "view", view: "一覧", kind: "list" })).view).toMatchObject({ kind: "list", ratio: "portrait" });
  });
  it("年ごとの行、シリーズごとの行、年表", async () => {
    const { c, db } = await sample();
    await run(c, "update_views", { database_id: db, save: [
      { table: "作品", name: "年", kind: "rows", config: { group_by: "公開日", sort: [{ field: "公開日", dir: "desc" }] } },
      { table: "シリーズ", name: "列", kind: "rows", config: { items: { path: "シリーズ作品", number: { by: "位置づけ", in: ["本編"] } } } },
      { table: "作品", name: "年表", kind: "timeline", config: { group_by: "章", time: "公開日" } } ] });
    expect((await load(c, db, { page: "view", view: "年" })).items.map((x: Row) => x.group)).toEqual(["2099年", "2010年", "2008年"]);
    expect((await load(c, db, { page: "view", view: "列" })).items[0].children.map((x: Row) => x.no)).toEqual([1, undefined, 2]);
    expect((await load(c, db, { page: "view", view: "年表" })).items.map((x: Row) => x.group)).toEqual(["第1章", "第1章", "第2章"]);
    await expect(run(c, "update_views", { database_id: db, save: [{ table: "作品", name: "x", kind: "rows", config: {} }] })).rejects.toThrow("group_by");
  });
  it("短い説明は、標準では名前の下に出し、部品で置いたらそこだけに出す", async () => {
    const { c, ai, db, id } = await sample();
    await run(c, "write_records", { database_id: db, records: [{ id: id.w1, summary: "始まりの物語" }] });
    const open = (r: string) => load(c, db, { page: "record", record_id: r });
    const text = async () => (await run(ai, "preview_page", { database_id: db, page: "record", record_id: id.w1 })).text;
    expect((await open(id.w1)).lead).toBe(true);
    expect(await text()).toContain("短い説明：始まりの物語");
    await run(ai, "update_design", { database_id: db, pages: [{ table: "作品", page: { main: [{ type: "links", path: ["登場キャラクター"] }, { type: "summary", title: "あらすじ" }] } }] });
    const m = await open(id.w1);
    expect([m.lead, m.main.filter((x: Row) => x.type === "summary")]).toEqual([false, [{ type: "summary", title: "あらすじ" }]]);
    expect(await text()).toContain("■ あらすじ（summary）：始まりの物語");
    expect((await open(id.w2)).main.some((x: Row) => x.type === "summary")).toBe(false);
  });
  it("外した選択肢の色は、警告に出さず、色を設定し直すと消える。取り消せば色も戻る", async () => {
    const { c, db } = await sample();
    const field = "作品.章";
    await run(c, "update_schema", { database_id: db, operations: [{ op: "update_field", field: "works.arc", config: { options: ["第1章", "第2章", "第3章"] } }] });
    await run(c, "update_design", { database_id: db, colors: [{ field, options: { 第1章: "#aa0000", 第3章: "#aa0505" } }] });
    const colors = async () => (await run(c, "get_design", { database_id: db })).design.colors[0].options;
    const saved = async () => Object.keys(Object.entries(JSON.parse((await env.DB.prepare("SELECT design FROM databases WHERE id = ?").bind(db).first<Row>())!.design)).find(([k]) => k.startsWith("colors."))![1] as Row).length;
    const cut = () => run(c, "update_schema", { database_id: db, operations: [{ op: "update_field", field: "works.arc", config: { options: ["第1章", "第2章"] } }] });
    const { change_set_id } = await cut();
    expect(await colors()).toEqual({ 第1章: "#aa0000" });
    await run(c, "revert_changes", { database_id: db, change_set_id });
    expect(await colors()).toEqual({ 第1章: "#aa0000", 第3章: "#aa0505" });
    await cut();
    expect(await saved()).toBe(2);
    const r = await run(c, "update_design", { database_id: db, colors: [{ field, options: { 第1章: "#aa0000" } }] });
    expect((r.warnings ?? []).map((w: Row) => w.message).join()).not.toMatch(/色が近く|undefined/);
    expect(await saved()).toBe(1);
  });
  it("トップの部品と、メニュー", async () => {
    const { c, db, id } = await sample();
    await run(c, "update_design", { database_id: db, menu: [{ table: "作品" }, { record: id.c1, label: "主役の紹介" }], top: [
      { type: "recent", view: "公開順", date: "公開日", when: "past" }, { type: "recent", view: "公開順", date: "公開日", when: "future" },
      { type: "ranking", view: "公開順", by: "登場キャラクター", limit: 2 }, { type: "choices", table: "作品", field: "章" }, { type: "tables" }] });
    const [past, future, rank, choices, tables] = (await load(c, db, { page: "top" })).blocks;
    expect(past.items.map((x: Row) => x.title)).toEqual(["二作目", "一作目"]);
    expect(future.items.map((x: Row) => x.title)).toEqual(["三作目"]);
    expect(rank.items.map((x: Row) => x.count)).toEqual([3, 2]);
    expect(choices.items.map((x: Row) => [x.name, x.count])).toEqual([["第1章", 2], ["第2章", 1]]);
    expect(tables.items.map((x: Row) => x.label)).toEqual(["作品", "主役の紹介"]);
  });
  it("つながりの多い順に、ごみ箱の相手を数えず、つながりのないものは並べない", async () => {
    const { c, db, id } = await sample();
    await run(c, "write_records", { database_id: db, records: [{ table: "chars", title: "出番なし" }] });
    await run(c, "update_views", { database_id: db, save: [{ table: "chars", name: "人物", kind: "table", config: { sort: [{ field: "登場作品", dir: "desc" }], counts: ["登場作品"] } }] });
    await run(c, "update_design", { database_id: db, top: [{ type: "ranking", view: "人物", by: "登場作品", limit: 10 }] });
    const rank = async () => (await load(c, db, { page: "top" })).blocks[0].items.map((x: Row) => [x.title, x.count]);
    expect(await rank()).toEqual([["主役", 3], ["相棒", 2], ["敵役", 1]]);
    await run(c, "delete_records", { database_id: db, ids: [id.w1, id.w3] });
    // 主役と相棒は同じ1件になり、名前の順。敵役は相手がなくなって消える
    expect((await rank()).sort()).toEqual([["主役", 1], ["相棒", 1]].sort());
    const list = (await load(c, db, { page: "view", table: "chars", view: "人物" })).items;
    expect(list.map((x: Row) => x.counts[0])).toEqual([1, 1, 0, 0]);
  });
  it("前後のレコードは、一覧の並びと絞り込みに従う", async () => {
    const { c, db, id, view } = await sample();
    await run(c, "update_views", { database_id: db, save: [{ table: "works", name: "第1章だけ", kind: "table", config: { sort: [{ field: "released", dir: "desc" }], filters: [{ field: "章", op: "eq", value: "第1章" }] } }] });
    await run(c, "update_design", { database_id: db, pages: [{ table: "作品", page: { side: [{ type: "neighbors", views: ["公開順", "第1章だけ"] }] } }] });
    const rows = async (x: string) => (await load(c, db, { page: "record", record_id: x })).side.find((y: Row) => y.type === "neighbors").rows.map((y: Row) => [y.label, y.no, y.total, y.prev?.title, y.next?.title]);
    expect(await rows(id.w2)).toEqual([["公開順", 2, 3, "一作目", "三作目"], ["第1章だけ", 1, 2, undefined, "一作目"]]);
    expect(await rows(id.w3)).toEqual([["公開順", 3, 3, "二作目", undefined]]);
    const all = (await load(c, db, { page: "view", table: "works", view })).items.map((x: Row) => x.title);
    expect(all).toEqual(["一作目", "二作目", "三作目"]);
  });
  it("つながりの多い順を、最近の分だけで数える", async () => {
    const { c, ai, db } = await sample();
    const day = (n: number) => new Date(Date.now() + 9 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);
    await run(c, "write_records", { database_id: db, records: [
      { ref: "a", table: "works", title: "今日", values: { released: day(0) } }, { ref: "b", table: "works", title: "範囲の端", values: { released: day(29) } },
      { ref: "x", table: "works", title: "範囲の外", values: { released: day(30) } }, { ref: "y", table: "works", title: "明日", values: { released: day(-1) } },
      { table: "chars", title: "新人", links: ["a", "b", "x", "y"].map((to) => ({ relation: "appears", to })) },
      { table: "chars", title: "端だけ", links: [{ relation: "appears", to: "b" }] }, { table: "chars", title: "今日だけ", links: [{ relation: "appears", to: "a" }] }] });
    await run(c, "update_views", { database_id: db, save: [{ table: "chars", name: "人物", kind: "table", config: {} }] });
    const rank = { type: "ranking", view: "人物", by: "登場作品" };
    const top = async (o: Row) => { await run(ai, "update_design", { database_id: db, top: [{ ...rank, ...o }] }); return (await load(c, db, { page: "top" })).blocks[0]; };
    const r = await top({ date: "公開日" });
    expect(r.title).toBe("最近30日で登場作品の多いキャラクター");
    expect(r.items.map((x: Row) => [x.title, x.count])).toEqual([["新人", 2], ["今日だけ", 1], ["端だけ", 1]]);
    expect((await top({ date: "公開日", days: 31, limit: 1 })).items.map((x: Row) => [x.title, x.count])).toEqual([["新人", 3]]);
    expect((await run(ai, "get_design", { database_id: db })).design.top[0]).toMatchObject({ date: "released", days: 31 });
    await expect(top({ days: 7 })).rejects.toThrow("date");
    await expect(top({ date: "章" })).rejects.toThrow("date 型");
  });
  it("詳細ページのタブ。空のタブは出さず、置いた部品を下の段に重ねない", async () => {
    const { c, ai, db, id } = await sample();
    const tabs = [{ title: "配役", blocks: [WORK_PAGE.main[0]] }, { title: "シリーズ", blocks: [{ type: "links", path: ["シリーズ"] }] }, { title: "本文", blocks: [{ type: "body" }] }];
    const save = (t: Row[]) => run(ai, "update_design", { database_id: db, pages: [{ table: "作品", page: { tabs: t } }] });
    const { change_set_id } = await save(tabs);
    const m = await load(c, db, { page: "record", record_id: id.w1 });
    expect(m.tabs.map((x: Row) => x.title)).toEqual(["配役", "シリーズ", "本文"]);
    expect(m.main.some((x: Row) => x.type === "body")).toBe(false);
    expect((await load(c, db, { page: "record", record_id: id.w2 })).tabs.map((x: Row) => x.title)).toEqual(["配役", "シリーズ"]);
    expect((await run(ai, "preview_page", { database_id: db, page: "record", record_id: id.w1 })).text).toContain("タブ「配役」");
    expect((await run(ai, "get_design", { database_id: db })).design.pages[0].page.tabs.map((x: Row) => x.title)).toEqual(["配役", "シリーズ", "本文"]);
    await expect(save([tabs[0], tabs[0]])).rejects.toThrow("重なって");
    const { database_id } = await run(c, "import_database", { data: await run(c, "export_database", { database_id: db }) });
    expect((await run(c, "get_design", { database_id })).design.pages[0].page.tabs).toHaveLength(3);
    await run(c, "revert_changes", { database_id: db, change_set_id });
    expect((await load(c, db, { page: "record", record_id: id.w1 })).tabs).toEqual([]);
  });
  it("検索の入口と特集", async () => {
    const { c, ai, db, id } = await sample();
    const top = [
      { type: "search", targets: [{ table: "作品", view: "公開順" }, { table: "作品", field: "公開日", label: "公開年" }, { table: "作品", field: "章" }] },
      { type: "feature", title: "はじめに", items: [{ record: id.w2, note: "ここから" }, { record: id.c1 }] }];
    await run(ai, "update_design", { database_id: db, top });
    const [find, feature] = (await load(c, db, { page: "top" })).blocks;
    expect(find.targets.map((x: Row) => [x.label, x.kind])).toEqual([["作品", "text"], ["公開年", "year"], ["作品の章", "choice"]]);
    expect(feature.items.map((x: Row) => [x.title, x.sub])).toEqual([["二作目", "ここから"], ["主役", undefined]]);
    const { text } = await run(ai, "preview_page", { database_id: db, page: "top" });
    expect(text).toContain("公開年（年）");
    expect(text).toContain("ここから");
    // 入口が作るURLで、その年だけの一覧が開く
    const m = await run(c, "load_page", pageInput(db, ["t", "works"], new URLSearchParams(`f=${find.targets[1].field}:2010`))!);
    expect(m.items.map((x: Row) => x.title)).toEqual(["二作目"]);
    const bad = (b: Row) => expect(run(ai, "update_design", { database_id: db, top: [b] })).rejects.toThrow();
    await bad({ type: "search", targets: [{ table: "作品", field: "どんでん返し" }] });
    await bad({ type: "feature", items: [{ record: "rec_aaaaaaaaaaaaaaaa" }] });
    // 別のデータベースのレコードは、載せられない
    const other = await sample();
    const theirs = await run(other.c, "search_records", { database_id: other.db, query: "一作目" });
    await bad({ type: "feature", items: [{ record: theirs.records[0].id }] });
    // 削除したものは、特集から消える
    await run(c, "delete_records", { database_id: db, ids: [id.w2] });
    expect((await load(c, db, { page: "top" })).blocks[1].items.map((x: Row) => x.title)).toEqual(["主役"]);
  });
  it("絞り込みの件数は、今の検索とほかの絞り込みに合わせて数える", async () => {
    const { c, db } = await sample();
    await run(c, "update_views", { database_id: db, save: [{ table: "作品", name: "探す", kind: "table", config: { controls: { filters: ["章", "公開日"], counts: true } } }] });
    const at = (q: string) => run(c, "load_page", pageInput(db, ["t", "works"], new URLSearchParams(`v=探す&${q}`))!);
    const counts = (m: Row) => m.controls.filters.map((f: Row) => Object.fromEntries(f.options.map((o: Row) => [o.name, o.n])));
    const m = await at("");
    expect(counts(m)).toEqual([{ 第1章: 2, 第2章: 1 }, { "2099年": 1, "2010年": 1, "2008年": 1 }]);
    expect(counts(await at("q=二作目"))).toEqual([{ 第1章: 1, 第2章: 0 }, { "2010年": 1 }]);
    // 自分の絞り込みは数に影響せず、ほかの項目の数だけが変わる
    const [arc] = m.controls.filters;
    const f = await at(`f=${arc.key}:${arc.options[0].value}`);
    expect(f.total).toBe(2);
    expect(counts(f)).toEqual([{ 第1章: 2, 第2章: 1 }, { "2010年": 1, "2008年": 1 }]);
    // 件数を頼まなければ、これまでどおり付けない
    expect((await load(c, db, { page: "view", view: "公開順" })).controls.filters[0].options[0].n).toBeUndefined();
  });
  it("ネタバレの中身を、検索の件数、絞り込み、並び順から推測できない", async () => {
    const { c, db } = await sample();
    await run(c, "update_views", { database_id: db, save: [{ table: "作品", name: "探す", kind: "table", config: { controls: { filters: ["章"], counts: true } } }] });
    const m = await load(c, db, { page: "view", view: "探す", query: "執事" });
    expect(m.total).toBe(0);
    expect(m.controls.filters[0].options.map((o: Row) => o.n)).toEqual([0, 0]);
    // 見えている言葉と組み合わせても同じ。見えている言葉だけなら見つかる
    expect((await load(c, db, { page: "view", view: "探す", query: "一作目 執事" })).total).toBe(0);
    expect((await load(c, db, { page: "view", view: "探す", query: "一作目" })).total).toBe(1);
    const hit = (o: Row) => run(c, "search_records", { database_id: db, query: "執事", ...o });
    expect((await hit({ hide_spoilers: true })).total).toBe(0);
    expect((await hit({})).total).toBe(1);
    const schema = await run(c, "get_schema", { database_id: db });
    const works = schema.tables.find((t: Row) => t.key === "works");
    const fid = (k: string) => works.fields.find((f: Row) => f.key === k).id;
    const all = (await load(c, db, { page: "view", view: "探す" })).items.map((x: Row) => x.title);
    for (const dir of ["asc", "desc"]) expect((await load(c, db, { page: "view", view: "探す", sort: [{ field: fid("secret"), dir }] })).items.map((x: Row) => x.title)).toEqual(all);
    expect((await load(c, db, { page: "view", view: "探す", choose: { [fid("twist")]: "あり" } })).total).toBe(3);
    await expect(run(c, "update_views", { database_id: db, save: [{ table: "作品", name: "x", kind: "table", config: { controls: { filters: ["どんでん返し"], counts: true } } }] })).rejects.toThrow("ネタバレ");
  });
  it("保存する前の設定を、そのままプレビューできる", async () => {
    const { c, db, id } = await sample();
    const m = await load(c, db, { page: "record", record_id: id.w1, draft: { design: { pages: [{ table: "作品", page: WORK_PAGE }] } } });
    expect(block(m, "監督")).toBeTruthy();
    const v = await load(c, db, { page: "view", table: "作品", draft: { view: { kind: "tiles", config: { numbered: true } } } });
    expect(v.items.map((x: Row) => x.no)).toEqual([1, 2, 3]);
    expect((await env.DB.prepare("SELECT design FROM databases WHERE id = ?").bind(db).first<Row>())!.design).toBe("{}");
  });
});
