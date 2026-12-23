import { describe, expect, it } from "vitest";
import { Dictionary, renderMarkdown, type DictRow, type Pin } from "../src/shared/links";

const row = (id: string, title: string, o: Partial<DictRow> = {}): DictRow => ({ id, title, table_id: "t1", aliases: [], autolink: true, ...o });
const tables = [{ id: "t1", name: "作品", key: "works" }, { id: "t2", name: "人物", key: "people" }];
const dict = (...rows: DictRow[]) => new Dictionary(rows, tables);
const run = (text: string, d: Dictionary, pins: Pin[] = [], selfId?: string) => renderMarkdown(text, d, { field: "body", pins, selfId });
const targets = (r: { hits: { to: string[] }[] }) => r.hits.map((h) => h.to.join("|"));

describe("自動リンク", () => {
  const d = dict(row("im", "アイアンマン"), row("im2", "アイアンマン2"), row("thor", "ソー"), row("cap", "Captain America", { aliases: [{ name: "キャップ", autolink: true }] }));
  it("長い名前を優先する", () => expect(targets(run("次はアイアンマン2です", d))).toEqual(["im2"]));
  it("カタカナ語の途中では一致させない", () => {
    expect(targets(run("ソースコードとソーダとリソー", d))).toEqual([]);
    expect(targets(run("雷神ソーが来た", d))).toEqual(["thor"]);
  });
  it("登録のない続編へ誤ってつながない", () => expect(targets(run("アイアンマン3", d))).toEqual([]));
  it("全角半角と大文字小文字を区別しない", () => {
    const r = run("ＣＡＰＴＡＩＮ america と ｱｲｱﾝﾏﾝ", d);
    expect(targets(r)).toEqual(["cap", "im"]);
    expect(r.html).toContain(">ＣＡＰＴＡＩＮ america</a>");
  });
  it("最初の1回だけ、自分自身は除く", () => {
    expect(targets(run("アイアンマンとアイアンマン", d))).toEqual(["im"]);
    expect(targets(run("アイアンマンとソー", d, [], "im"))).toEqual(["thor"]);
  });
  it("コード・見出し・既存リンクの中は対象外", () => {
    expect(targets(run("# アイアンマン\n\n`アイアンマン` [アイアンマン](https://a.example)\n\n```\nソー\n```", d))).toEqual([]);
  });
  it("1文字と除外設定は対象外", () => {
    expect(targets(run("空と海", dict(row("a", "空"), row("b", "海辺", { autolink: false }))))).toEqual([]);
    expect(targets(run("海辺", dict(row("b", "海辺", { autolink: false }))))).toEqual([]);
  });
});

describe("同名と手動リンク", () => {
  const d = dict(row("w", "アイアンマン"), row("p", "アイアンマン", { table_id: "t2" }), row("e", "Avengers: Endgame"));
  it("同名は勝手に選ばない", () => {
    const r = run("アイアンマン", d);
    expect(targets(r)).toEqual(["w|p"]);
    expect(r.html).toContain('data-candidates="w,p"');
  });
  it("固定した行き先を使う", () => {
    expect(targets(run("アイアンマン", d, [{ field: "body", surface: "アイアンマン", manual: false, to: "p", by: "human" }]))).toEqual(["p"]);
  });
  it("テーブル指定、表示名、コロンを含む題名", () => {
    const r = run("[[人物:アイアンマン|トニー]] [[Avengers: Endgame]] [[未登録]]", d);
    expect(targets(r)).toEqual(["p", "e", ""]);
    expect(r.html).toContain(">トニー</a>");
    expect(r.html).toContain("missing");
  });
});

it("危険なHTMLとURLを無害化する", () => {
  const d = dict(row("x", '"><img src=x onerror=alert(1)>'));
  const r = run('<script>alert(1)</script> [a](javascript:alert(1)) ![x](https://evil.example/a.png) [["><img src=x onerror=alert(1)>]]', d);
  expect(r.html).not.toMatch(/<script|<img|href="javascript/);
});
