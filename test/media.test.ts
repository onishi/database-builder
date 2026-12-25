import { beforeAll, expect, it } from "vitest";
import type { Ctx, Row } from "../src/core/base";
import { MEDIA_ORIGINS, mediaOf } from "../src/shared/media";
import { asAi, makeCtx, mcu, run, setup } from "./helpers";

let c: Ctx, db: string;
beforeAll(async () => {
  await setup(); c = await makeCtx(); db = await mcu(c);
  await run(c, "update_schema", { database_id: db, operations: [{ op: "add_field", table: "works", key: "listen", name: "聴く", type: "media" }, { op: "add_field", table: "works", key: "link", name: "動画URL", type: "url" }] });
});
const get = async (title: string): Promise<Row> => (await run(c, "search_records", { database_id: db, table: "works", query: title })).records.find((r: Row) => r.title === title);
const YT = "https://www.youtube.com/watch?v=M7lc1UVf-VE", SP = "https://open.spotify.com/track/0Lr4kGOYn9l83EjuK6cZFQ", AM = "https://music.apple.com/jp/album/x/1708308989?i=1708309002";

it("いろいろな形のURLを、共有用のURLと埋め込み先に直す", () => {
  for (const [raw, url, shape] of [
    ["https://youtu.be/M7lc1UVf-VE?si=abc", YT, "video"], ["https://m.youtube.com/watch?v=M7lc1UVf-VE&list=PLabcdefghijk&t=1m5s", `${YT}&t=65s`, "video"], ["https://music.youtube.com/watch?v=M7lc1UVf-VE", YT, "video"],
    ["https://youtube.com/shorts/M7lc1UVf-VE", "https://www.youtube.com/shorts/M7lc1UVf-VE", "short"], ["https://www.youtube.com/playlist?list=PLabcdefghijk", "https://www.youtube.com/playlist?list=PLabcdefghijk", "video"],
    ["https://open.spotify.com/intl-ja/track/0Lr4kGOYn9l83EjuK6cZFQ?si=1", SP, 152], ["https://open.spotify.com/album/0Lr4kGOYn9l83EjuK6cZFQ", "https://open.spotify.com/album/0Lr4kGOYn9l83EjuK6cZFQ", 352],
    [`${AM}&uo=4`, AM, 175], ["https://music.apple.com/jp/album/x/1708308989", "https://music.apple.com/jp/album/x/1708308989", 450], ["https://music.apple.com/jp/playlist/y/pl.f4d106fed2bd", "https://music.apple.com/jp/playlist/y/pl.f4d106fed2bd", 450],
    ["https://nico.ms/sm9", "https://www.nicovideo.jp/watch/sm9", "video"],
  ] as const) {
    const m = mediaOf(raw)!;
    expect(m, raw).toMatchObject({ url, shape });
    expect(MEDIA_ORIGINS).toContain(new URL(m.src).origin);
    expect(mediaOf(m.url), "直したURLをもう一度渡しても同じ").toEqual(m);
  }
  for (const raw of ["https://youtube.com.evil.example/watch?v=M7lc1UVf-VE", "https://www.youtube.com/@channel", "https://www.youtube.com/watch?v=\"><script>", "https://music.apple.com/jp/artist/x/1", "javascript:alert(1)", "https://u:p@youtu.be/M7lc1UVf-VE", "x"]) expect(mediaOf(raw), raw).toBeUndefined();
});

it("登録すると、詳細ページにプレイヤーの部品が出る。表の形でも往復できる", async () => {
  await run(asAi(c), "write_records", { database_id: db, records: [{ table: "works", title: "曲", values: { listen: [{ url: "https://youtu.be/M7lc1UVf-VE?si=z", title: "MV、完全版" }, SP, SP] } }] });
  const r = await get("曲");
  const want = [{ url: YT, title: "MV、完全版" }, { url: SP }];
  expect(r.values.listen).toEqual(want);
  const p = await run(c, "load_page", { database_id: db, page: "record", record_id: r.id });
  expect(p.main[0]).toMatchObject({ type: "media", cells: [{ key: "listen", v: want }] });
  expect(p.side.flatMap((x: Row) => x.cells ?? []).some((x: Row) => x?.key === "listen")).toBe(false);
  expect((await run(c, "preview_page", { database_id: db, page: "record", record_id: r.id })).text).toContain(SP);

  const t = await run(c, "read_table", { database_id: db, table: "works" });
  const k = t.columns.findIndex((x: Row) => x.name === "聴く");
  await run(c, "write_table", { database_id: db, table: "works", rows: [{ cells: { 名前: "写し", 聴く: t.rows.find((x: Row) => x.id === r.id).cells[k] } }] });
  expect((await get("写し")).values.listen).toEqual(want);
});

it("置き場所を選べ、選んだ項目は自動では足さない", async () => {
  await run(c, "update_design", { database_id: db, pages: [{ table: "works", page: { bottom: [{ type: "media", field: "listen", title: "聴く" }] } }] });
  const p = await run(c, "load_page", { database_id: db, page: "record", record_id: (await get("曲")).id });
  expect(p.main.some((x: Row) => x.type === "media")).toBe(false);
  expect(p.bottom.find((x: Row) => x.type === "media")).toMatchObject({ title: "聴く" });
});

it("再生できないURLを断り、リンクの項目からは型を変えて移せる", async () => {
  for (const listen of ["https://example.com/a.mp3", [{ url: "https://spotify.link/abc" }], "曲名だけ"])
    await expect(run(c, "write_records", { database_id: db, records: [{ table: "works", title: "だめ", values: { listen } }] })).rejects.toMatchObject({ code: "invalid" });
  await run(c, "write_records", { database_id: db, records: [{ table: "works", title: "移す", values: { link: "https://youtu.be/M7lc1UVf-VE" } }] });
  await run(c, "update_schema", { database_id: db, operations: [{ op: "update_field", field: "works.link", type: "media" }] });
  expect((await get("移す")).values.link).toEqual([{ url: YT }]);
});
