/**
 * 閲覧画面の設定。
 * 保存形ではテーブル、フィールド、リレーション、選択肢、レコードをIDで指し、名前を変えても壊れないようにする。
 * 入力と、AIや編集画面に見せる形では名前を使う。
 */
import { z } from "zod";
import { invalid, notFound, type Row } from "./base";
import { type FieldDef } from "./fieldtypes";
import { filterInput, resolveRelation, sortInput } from "./records";
import { activeRelations, fieldsOf, findField, findTable } from "./schema";
import { active, HEX, type Schema } from "./tx";
import { normalize } from "../shared/text";

// ---------------------------------------------------------------- 入力の形

const hex = z.string().regex(HEX, "色は #rrggbb の形で指定してください");
const ref = z.string().min(1).max(150);
const title = z.string().max(60).optional();
const cond = z.object({ by: ref.describe("フィールドかリレーション"), in: z.array(z.string().max(300)).min(1).max(30).describe("選択肢の名前、相手のレコード名、または値") });
const path = z.array(ref).min(1).max(2).describe('つながりのたどり方。["シリーズ"] は1段。["クレジット","人物"] は中間のクレジットを飛ばして、その先の人物を並べる');

export const LINK_STYLES = ["list", "cards", "tiles", "inline", "strip", "compare", "tree"] as const;
const linksBlock = z.object({
  type: z.literal("links"), title, path,
  with: z.array(ref).max(8).optional().describe("相手の横に添える項目。つながりの項目、中間のレコードの項目とつながり、相手の項目から探す。迷うときは via: か target: を前に付ける。省略すると、つながりが持つ項目を出す"),
  where: z.array(cond).max(5).optional().describe('絞り込み。例 [{"by":"役職","in":["監督"]}]'),
  fallback: ref.optional().describe("2段目の相手がないときに代わりに出す、中間レコードのフィールド（役名など）"),
  group_by: ref.optional().describe("見出しで分ける項目。via なら中間のレコードごとに分ける（シリーズごとの作品の列など）"),
  as: z.enum(LINK_STYLES).optional().describe("list 一覧、cards カード、tiles 小さな札、inline 項目名と並べる1行（脇の列向き）、strip 分布の帯、compare 比較の表（2段のたどり方で、中間を列、その先を行にし、前の列からの増減と順番の変化を示す。ツアーの公演ごとのセットリストなど。sort で列の順を決める）、tree 返信のツリー（1段のたどり方で、parent が指す相手の下に字下げして並べる。掲示板のレスなど。sort は同じ親を持つもの同士の順）"),
  parent: ref.optional().describe("tree のとき、親を指すリレーション（返信先など）。相手のテーブルから同じテーブルへのもの"),
  strip_view: ref.optional().describe("strip のとき、全体の並びに使うビュー"),
  number: z.object({ by: ref.optional(), in: z.array(z.string()).max(30).optional() }).optional().describe("tiles に番号を付ける。by と in を指定すると、当てはまるものだけに付ける"),
  sort: z.object({ by: ref.describe("count（つながりの多い順）、title、または相手の項目"), dir: z.enum(["asc", "desc"]).default("asc") }).optional(),
  show_count: z.boolean().optional().describe("中間が何件あるかを添える（共演回数など）"), show_total: z.boolean().optional().describe("2段のたどり方で、回数に全体の数を添える。曲のページに [\"公演\",\"ツアー\"] を並べると「6/8公演」になる。1段目のつながりがまだ1つもない中間（セットリスト未登録の公演など）は分母に入れず、別に示す"), limit: z.number().int().min(1).max(200).optional().describe("最初に見せる件数"), fold: z.boolean().optional().describe("最初は折りたたむ"),
});
export const pageBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("body"), title }),
  z.object({ type: z.literal("summary"), title, links: z.boolean().optional().describe("本文と同じように、登録済みの名前をリンクにする。相手のページの backlinks にも出る") }).describe("短い説明。置かなければ、名前のすぐ下に出る"),
  z.object({ type: z.literal("fields"), title, fields: z.array(ref).min(1).max(40) }),
  z.object({ type: z.literal("text"), title, field: ref, fold: z.boolean().optional() }),
  z.object({ type: z.literal("images"), field: ref.optional() }),
  z.object({ type: z.literal("media"), title, field: ref.optional() }).describe("media 型の項目の再生プレイヤー。広い列（main か tabs）に置く。field を省くとすべて"),
  linksBlock,
  z.object({ type: z.literal("neighbors"), views: z.array(ref).min(1).max(5).describe("前後の移動に使うビュー。並びとして使う") }),
  z.object({ type: z.enum(["map", "note", "backlinks", "sources"]) }),
]);
export const topBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), title, text: z.string().min(1).max(5000).describe("Markdown") }),
  z.object({ type: z.literal("tables"), title }),
  z.object({ type: z.literal("view"), title, view: ref, limit: z.number().int().min(1).max(200).optional() }),
  z.object({ type: z.literal("recent"), title, view: ref, date: ref.describe("日付のフィールド"), when: z.enum(["past", "future"]).default("past"), limit: z.number().int().min(1).max(50).optional(),
    as: z.enum(["cards", "magazine"]).optional().describe("cards 同じ大きさのカード（既定）、magazine 先頭の1件を大きな画像と短い説明で、残りを横長の画像で見せる（記事やニュース向き）"),
    with: z.array(ref).max(4).optional().describe("名前に添えるフィールドやリレーション（話し手、媒体など）。日付はいつも出る") }),
  z.object({ type: z.literal("ranking"), title, view: ref, by: ref.describe("件数を数えるリレーション"), date: ref.optional().describe("最近の分だけを数えるとき、つながる相手の日付のフィールド（記事の公開日など）"), days: z.number().int().min(1).max(3650).optional().describe("date を指定したとき、今日までの何日間を数えるか。既定は30"), limit: z.number().int().min(1).max(50).optional(), compact: z.boolean().optional().describe("小さな順位表にする。続けて置いたものは横に並ぶ"), strip_view: ref.optional().describe("相手の側のビュー。並びの中のどこにつながりがあるかを帯で見せる") }),
  z.object({ type: z.literal("choices"), title, table: ref, field: ref.describe("select のフィールド。選択肢ごとの入口を並べる"), view: ref.optional().describe("開く先のビュー") }),
  z.object({ type: z.literal("search"), title, targets: z.array(z.object({ table: ref, view: ref.optional().describe("結果を開くビュー"), field: ref.optional().describe("date なら年、select なら選択肢、boolean ならどちらかを選んで探す。省略すると言葉で探す"), label: z.string().max(30).optional() })).min(1).max(8) }).describe("探す対象を選べる検索の入口"),
  z.object({ type: z.literal("feature"), title, text: z.string().max(1000).optional().describe("紹介文"), items: z.array(z.object({ record: ref.describe("レコードID"), note: z.string().max(200).optional().describe("ひとこと") })).min(1).max(24) }).describe("レコードを選んで並べる特集の棚"),
  z.object({ type: z.literal("updated"), title, limit: z.number().int().min(1).max(50).optional() }),
]);
const area = z.array(pageBlock).max(20).optional();
const pageDesign = z.object({
  color: ref.nullish().describe("このテーブルのレコードを色分けする select フィールド"),
  header: z.array(ref).max(8).optional().describe("見出しの帯に出すフィールド"),
  main: area.describe("本文の列"), side: area.describe("脇の列"), bottom: area.describe("下の段"),
  tabs: z.array(z.object({ title: z.string().trim().min(1).max(30), blocks: z.array(pageBlock).max(20) })).max(8).optional().describe("本文の列の下に置くタブ。作品、公演などを切り替えて見せる。名前は重ねない。中身が空のタブは出ない"),
  hidden: z.array(ref).max(60).optional().describe("表示しないフィールドやリレーション。body、backlinks、sources、note、map も指定できる"),
  rest: z.boolean().optional().describe("配置していない項目を自動で足すか。既定は true"),
});
const themeInput = z.object({
  accent: hex.optional(), icon: z.string().max(8).optional(), font: z.enum(["sans", "serif", "rounded"]).optional(),
  paper: hex.nullish().describe("地の色。明るい色を選ぶ。暗い表示では自動で調整する"), heading: hex.nullish().describe("見出しの色"),
  heading_font: z.enum(["sans", "serif", "rounded", "heavy"]).nullish(), radius: z.enum(["none", "small", "large"]).nullish(), density: z.enum(["compact", "normal", "relaxed"]).nullish(),
});
const menuItem = z.object({ table: ref.optional(), view: ref.optional(), record: ref.optional().describe("レコードID"), label: z.string().max(30).optional() });
export const designInput = {
  theme: themeInput.optional(),
  colors: z.array(z.object({ field: ref.describe("テーブル.フィールド"), options: z.record(z.string(), hex.nullable()).describe('{"選択肢の名前": "#rrggbb"}') })).max(30).optional(),
  menu: z.array(menuItem).max(20).nullish().describe("画面上部のメニュー。table、view、record のどれか1つと、呼び名。null で標準に戻す"),
  top: z.array(topBlock).max(20).nullish().describe("トップページに並べる部品。null で標準に戻す"),
  pages: z.array(z.object({ table: ref, page: pageDesign.nullable().describe("null で標準に戻す") })).max(30).optional().describe("テーブルごとの詳細ページ。渡したテーブルの設定を丸ごと置き換える"),
};
export type DesignInput = z.infer<z.ZodObject<typeof designInput>>;

export const VIEW_KINDS = ["table", "card", "list", "shelf", "rows", "tiles", "timeline"] as const;
/** 同じ設定のまま、読者が切り替えられる形 */
export const SWITCH_KINDS = ["table", "card", "list"] as const;
/** つながる相手を並べ替えられる型 */
const LINKED_SORTS = ["text", "number", "date", "datetime", "duration", "select", "boolean"];
export const viewConfig = z.object({
  fields: z.array(ref).max(30).optional().describe("表示するフィールドやリレーション"), filters: z.array(filterInput).max(20).optional(), sort: z.array(sortInput).max(5).optional(),
  image: ref.optional().describe("card と list に使う image 型フィールド。省略すると最初の画像"),
  ratio: z.enum(["square", "portrait", "landscape"]).optional().describe("card の画像の縦横比。square 正方形（ジャケット。既定）、portrait 縦長（ポスター、書影）、landscape 横長（場面写真）"),
  density: z.enum(["compact", "normal", "relaxed"]).optional().describe("table の行の密度。compact は多くの行を一度に見せる"),
  group_by: ref.optional().describe("見出しで分けるフィールド。日付は年ごと。rows では1つの見出しが1行になる"),
  counts: z.array(ref).max(3).optional().describe("件数を棒で見せるリレーション"),
  size: ref.optional().describe("shelf の背の高さに使う、数値のフィールドかリレーション（件数）"),
  time: ref.optional().describe("timeline の左に出すフィールド"),
  items: z.object({ path: ref.describe("リレーション"), number: z.object({ by: ref.optional(), in: z.array(z.string()).max(30).optional() }).optional() }).optional().describe("rows で、1レコードを1行にして、つながる相手を札で並べる（シリーズと作品など）"),
  linked: z.array(z.object({
    path: ref.describe("fields か items に入れたリレーション"), limit: z.number().int().min(1).max(30).optional().describe("1件に並べる数。既定は6。残りは件数で示す。rows の items には効かない"),
    sort: z.object({ by: ref.describe("相手のフィールドか title"), dir: z.enum(["asc", "desc"]).default("asc") }).optional(),
  })).max(10).optional().describe("一覧の中に並べる、つながる相手の並び順と数。板ごとに新しいスレッドから、など"),
  numbered: z.boolean().optional().describe("tiles と rows の札に通し番号を付ける"),
  article: z.boolean().optional().describe("list を記事向きの行にする。横長の画像、選択肢、題名、短い説明、残りの項目の順に見せる"),
  controls: z.object({ compact: z.boolean().optional().describe("絞り込み、並び順、形の切り替えを、選択欄にして1行にまとめる"), counts: z.boolean().optional().describe("絞り込みの選択肢に、今の検索と絞り込みに合う件数を添える"), filters: z.array(ref).max(6).optional().describe("読者が押せる絞り込み。select、boolean、date（年ごと）のフィールド"), sorts: z.array(z.object({ label: z.string().min(1).max(30), sort: z.array(sortInput).min(1).max(3) })).max(8).optional(), kinds: z.array(z.enum(SWITCH_KINDS)).max(3).optional().describe("読者が切り替えられる形。検索、絞り込み、並び順はそのまま残る") }).optional().describe("読む人がその場で切り替えられるもの"),
});

// ---------------------------------------------------------------- 名前とIDの対応

export interface Step { r: Row; dir: "out" | "in"; from: string; table: string }
export const stepId = (x: Step) => `${x.r.id}:${x.dir}`;
export const stepLabel = (x: Step): string => (x.dir === "out" ? x.r.name : x.r.inverse_name);
export function stepOf(s: Schema, tableId: string, str: string): Step | undefined {
  try {
    const { rt, dir, otherTable } = resolveRelation(s, tableId, { relation: str });
    return { r: rt, dir, from: tableId, table: otherTable };
  } catch {
    return undefined;
  }
}
export function stepName(s: Schema, x: Step): string {
  const label = stepLabel(x);
  const back = stepOf(s, x.from, label);
  return back && stepId(back) === stepId(x) && !findField(s, x.from, label) ? label : `${x.r.key}:${x.dir}`;
}
/** 1段のつながりの先、2段のときは中間も合わせた、値を探す範囲 */
export interface Scope { path: Step[] }
export type Ref = { on: "rel" | "via" | "target"; field: FieldDef; step?: undefined } | { on: "via" | "target"; step: Step; field?: undefined };
export function refOf(s: Schema, scope: Scope, str: string): Ref | undefined {
  const m = /^(rel|via|target):(.+)$/.exec(str);
  const [on, k] = m ? [m[1], m[2]] : [null, str];
  const two = scope.path.length === 2;
  if (!on || on === "rel") for (const p of scope.path) { const field = findField(s, p.r.id, k); if (field) return { on: "rel", field }; }
  if (two && (!on || on === "via")) {
    const field = findField(s, scope.path[0].table, k);
    if (field) return { on: "via", field };
    const step = stepOf(s, scope.path[0].table, k);
    if (step) return { on: "via", step };
  }
  if (!on || on === "target") {
    const t = scope.path.at(-1)!.table;
    const field = findField(s, t, k);
    if (field) return { on: "target", field };
    const step = two ? undefined : stepOf(s, t, k);
    if (step) return { on: "target", step };
  }
}
const refId = (r: Ref) => `${r.on}:${r.field ? r.field.id : stepId(r.step!)}`;
function refName(s: Schema, scope: Scope, r: Ref): string {
  const n = r.field ? r.field.key : stepName(s, r.step!);
  const back = refOf(s, scope, n);
  return back && refId(back) === refId(r) ? n : `${r.on}:${n}`;
}
export function viewOf(s: Schema, str: string): Row | undefined {
  const live = active(s.views as any[]).filter((v) => active(s.tables as any[]).some((t) => t.id === v.table_id));
  const byId = live.find((v) => v.id === str);
  if (byId) return byId;
  const same = live.filter((v) => normalize(v.name) === normalize(str));
  return same.length === 1 ? same[0] : undefined;
}
const RESERVED = ["body", "backlinks", "sources", "note", "map"];
const PLAIN = ["title", "updated_at", "created_at"];

/**
 * 設定に出てくる参照を、ID（保存形）か名前（表示形）に揃える。
 * strict では見つからない参照をエラーにし、そうでなければ部品から外して problems に残す。
 */
export class Converter {
  problems: string[] = [];
  constructor(private s: Schema, private out: "id" | "name", private strict: boolean, private records: { titles: Map<string, string>; find?: (tableId: string, title: string) => Promise<string[]> }) {}

  private miss(what: string, use: string[]): undefined {
    const m = `${what}がありません${use.length ? `。使えるもの：${use.join("、")}` : ""}`;
    if (this.strict) throw invalid(m);
    this.problems.push(m);
  }
  private spoil(f: FieldDef, use: string): boolean {
    if (!f.config.spoiler) return true;
    const m = `「${f.name}」はネタバレ扱いのため、${use}には使えません`;
    if (this.strict) throw invalid(m);
    this.problems.push(m);
    return false;
  }
  names(tableId: string) {
    return [...fieldsOf(this.s, tableId).map((f) => f.key), ...this.steps(tableId).map((x) => stepName(this.s, x))];
  }
  steps(tableId: string): Step[] {
    return activeRelations(this.s).flatMap((r) => [
      ...(r.from_table_id === tableId ? [{ r, dir: "out" as const, from: tableId, table: r.to_table_id }] : []),
      ...(r.to_table_id === tableId ? [{ r, dir: "in" as const, from: tableId, table: r.from_table_id }] : []),
    ]);
  }
  field(tableId: string, k: string, use?: string, types?: string[]): string | undefined {
    const f = findField(this.s, tableId, k);
    if (!f) return this.miss(`フィールド「${k}」`, fieldsOf(this.s, tableId).map((x) => x.key));
    if (types && !types.includes(f.type)) return this.miss(`「${f.name}」は${use}に使えません。${types.join("、")} 型のフィールド`, fieldsOf(this.s, tableId).filter((x) => types.includes(x.type)).map((x) => x.key));
    if (use && !this.spoil(f, use)) return;
    return this.out === "id" ? f.id : f.key;
  }
  step(tableId: string, k: string): string | undefined {
    const x = stepOf(this.s, tableId, k);
    if (!x) return this.miss(`リレーション「${k}」`, this.steps(tableId).map((y) => stepName(this.s, y)));
    return this.out === "id" ? stepId(x) : stepName(this.s, x);
  }
  any(tableId: string, k: string): string | undefined {
    if (findField(this.s, tableId, k)) return this.field(tableId, k);
    if (stepOf(this.s, tableId, k)) return this.step(tableId, k);
    return this.miss(`項目「${k}」`, this.names(tableId));
  }
  list(xs: string[] | undefined, fn: (k: string) => string | undefined): string[] | undefined {
    return xs && [...new Set(xs.map(fn).filter((x): x is string => x !== undefined))];
  }
  view(k: string, tableId?: string): string | undefined {
    const v = viewOf(this.s, k);
    if (!v || (tableId && v.table_id !== tableId)) return this.miss(tableId ? `「${this.s.tables.find((t) => t.id === tableId)?.name}」のビュー「${k}」` : `ビュー「${k}」`, active(this.s.views as any[]).filter((x) => !tableId || x.table_id === tableId).map((x) => x.name));
    const unique = viewOf(this.s, v.name)?.id === v.id;
    return this.out === "id" || !unique ? v.id : v.name;
  }
  private ref(scope: Scope, k: string, use?: string): string | undefined {
    const r = refOf(this.s, scope, k);
    if (!r) return this.miss(`項目「${k}」`, scope.path.flatMap((p) => [...fieldsOf(this.s, p.r.id).map((f) => f.key), ...this.names(p.table)]));
    if (use && r.field && !this.spoil(r.field, use)) return;
    return this.out === "id" ? refId(r) : refName(this.s, scope, r);
  }
  private async values(scope: Scope, by: string, xs: string[]): Promise<string[]> {
    const r = refOf(this.s, scope, by);
    if (!r) return xs;
    const out: string[] = [];
    for (const x of xs) {
      if (r.field?.type === "select") {
        const o = (r.field.config.options ?? []).find((o: Row) => o.id === x || normalize(o.name) === normalize(x));
        if (o) out.push(this.out === "id" ? o.id : o.name);
        else this.miss(`「${r.field.name}」の選択肢「${x}」`, (r.field.config.options ?? []).map((o: Row) => o.name));
      } else if (r.step) {
        if (this.records.titles.has(x)) out.push(this.out === "id" ? x : this.records.titles.get(x)!);
        else if (this.records.find) {
          const ids = await this.records.find(r.step.table, x);
          if (ids.length !== 1) this.miss(ids.length ? `「${x}」に当たるレコードが複数あり、1つに決められるもの` : `「${this.s.tables.find((t) => t.id === r.step!.table)?.name}」のレコード「${x}」`, []);
          else out.push(this.out === "id" ? ids[0] : x);
        } else this.miss(`レコード ${x}`, []);
      } else out.push(x);
    }
    return out;
  }
  private async cond<T extends { by?: string; in?: string[] }>(scope: Scope, c: T, use: string): Promise<T | undefined> {
    if (!c.by) return {} as T;
    const by = this.ref(scope, c.by, use);
    if (!by) return;
    const xs = await this.values(scope, c.by, c.in ?? []);
    return xs.length ? { ...c, by, in: xs } : undefined;
  }

  async block(tableId: string, b: Row): Promise<Row | undefined> {
    switch (b.type) {
      case "fields": { const fields = this.list(b.fields, (k) => this.any(tableId, k)); return fields?.length ? { ...b, fields } : undefined; }
      case "text": { const field = this.field(tableId, b.field, undefined, ["markdown", "text"]); return field ? { ...b, field } : undefined; }
      case "images": case "media": { if (!b.field) return b; const field = this.field(tableId, b.field, undefined, [b.type === "images" ? "image" : "media"]); return field ? { ...b, field } : undefined; }
      case "neighbors": { const views = this.list(b.views, (k) => this.view(k, tableId)); return views?.length ? { ...b, views } : undefined; }
      case "links": {
        const steps: Step[] = [];
        const ids: string[] = [];
        for (const p of b.path) {
          const at = steps.at(-1)?.table ?? tableId;
          const id = this.step(at, p);
          if (!id) return;
          ids.push(id);
          steps.push(stepOf(this.s, at, p)!);
        }
        const scope = { path: steps };
        const o: Row = { ...b, path: ids };
        if (b.with) o.with = this.list(b.with, (k) => this.ref(scope, k));
        if (b.where) {
          const conds = [];
          for (const c of b.where) conds.push(await this.cond(scope, c, "絞り込み"));
          if (conds.some((c) => !c)) return; // 条件が欠けると余計なものまで出るので、部品ごと外す
          o.where = conds;
        }
        if (b.fallback) o.fallback = steps.length === 2 ? this.field(steps[0].table, b.fallback) : this.miss("fallback を使える2段のたどり方", []);
        if (b.show_total && steps.length !== 2) o.show_total = this.miss("show_total を使える2段のたどり方", []);
        if (b.parent) {
          const p = refOf(this.s, scope, b.parent)?.step;
          o.parent = steps.length === 1 && p && p.table === p.from ? this.ref(scope, b.parent) : this.miss("parent に使える、同じテーブルへのリレーション", steps.length === 1 ? this.steps(steps[0].table).filter((x) => x.table === x.from).map((x) => stepName(this.s, x)) : []);
        }
        if (b.as === "tree" && !o.parent) { if (!b.parent) this.miss("tree の親を指す parent", []); return; }
        if (b.group_by) o.group_by = b.group_by === "via" ? (steps.length === 2 ? "via" : this.miss("via で分けられる2段のたどり方", [])) : this.ref(scope, b.group_by, "見出し");
        if (b.sort && !["count", "title"].includes(b.sort.by)) { const by = this.ref(scope, b.sort.by, "並べ替え"); o.sort = by && { ...b.sort, by }; }
        if (b.number) o.number = await this.cond(scope, b.number, "番号");
        if (b.strip_view) o.strip_view = this.view(b.strip_view, steps.at(-1)!.table);
        if (b.as === "strip" && !o.strip_view) { this.miss("strip_view に使うビュー", []); return; }
        if (b.as === "compare" && steps.length !== 2) { this.miss("compare で比べられる2段のたどり方", []); return; }
        return JSON.parse(JSON.stringify(o));
      }
      default: return b;
    }
  }
  async page(tableId: string, p: Row): Promise<Row> {
    const o: Row = { ...p };
    if (p.color) o.color = this.field(tableId, p.color, "色分け", ["select"]);
    if (p.header) o.header = this.list(p.header, (k) => this.field(tableId, k));
    if (p.hidden) o.hidden = this.list(p.hidden, (k) => (RESERVED.includes(k) ? k : this.any(tableId, k)));
    for (const a of ["main", "side", "bottom"]) if (p[a]) {
      o[a] = [];
      for (const b of p[a]) { const x = await this.block(tableId, b); if (x) o[a].push(x); }
    }
    if (p.tabs) {
      if (this.strict && new Set(p.tabs.map((x: Row) => x.title)).size < p.tabs.length) throw invalid("タブの名前が重なっています");
      o.tabs = [];
      for (const t of p.tabs) { const blocks = []; for (const b of t.blocks) { const x = await this.block(tableId, b); if (x) blocks.push(x); } o.tabs.push({ ...t, blocks }); }
    }
    return JSON.parse(JSON.stringify(o));
  }
  top(b: Row): Row | undefined {
    const o: Row = { ...b };
    let t: string | undefined;
    if (b.type === "search") {
      o.targets = b.targets.map((x: Row) => {
        const table = this.table(x.table);
        if (!table) return;
        const field = x.field && this.field(table.id, x.field, "検索の入口", ["date", "select", "boolean"]);
        if (x.field && !field) return;
        return { ...x, table: this.out === "id" ? table.id : table.key, field, view: x.view && this.view(x.view, table.id) };
      }).filter(Boolean);
      return o.targets.length ? JSON.parse(JSON.stringify(o)) : undefined;
    }
    if (b.type === "feature") {
      o.items = b.items.filter((x: Row) => this.records.titles.has(x.record) || this.miss(`レコード ${x.record}`, []));
      return o.items.length ? o : undefined;
    }
    if (b.type === "choices") {
      const table = this.table(b.table);
      if (!table) return;
      t = table.id;
      o.table = this.out === "id" ? table.id : table.key;
      const f = this.field(table.id, b.field, "入口", ["select"]);
      if (!f) return;
      o.field = f;
    }
    if (b.view) {
      const v = this.view(b.view, t);
      if (!v) return b.type === "choices" ? { ...o, view: undefined } : undefined;
      o.view = v;
      t = viewOf(this.s, b.view)!.table_id;
    }
    if (b.type === "recent") { const d = this.field(t!, b.date, "日付", ["date"]); if (!d) return; o.date = d; if (b.with) o.with = this.list(b.with, (k) => this.any(t!, k)); }
    if (b.type === "ranking") {
      const by = this.step(t!, b.by);
      if (!by) return;
      o.by = by;
      if (b.days && !b.date) return this.miss("days で区切るための date（つながる相手の日付のフィールド）", []);
      if (b.date) {
        const d = this.field(stepOf(this.s, t!, b.by)!.table, b.date, "日付", ["date"]);
        if (!d) return;
        Object.assign(o, { date: d, days: b.days ?? 30 });
      }
      if (b.strip_view) o.strip_view = this.view(b.strip_view, stepOf(this.s, t!, b.by)!.table);
    }
    return o;
  }
  table(k: string): Row | undefined {
    try {
      return findTable(this.s, k);
    } catch (e) {
      if (this.strict) throw e;
      this.problems.push(`テーブル「${k}」がありません`);
    }
  }
  menu(m: Row): Row | undefined {
    if ([m.table, m.view, m.record].filter(Boolean).length !== 1) return this.miss("メニューの table、view、record のどれか1つの指定", []);
    if (m.table) { const t = this.table(m.table); return t && { ...m, table: this.out === "id" ? t.id : t.key }; }
    if (m.view) { const view = this.view(m.view); return view ? { ...m, view } : undefined; }
    return this.records.titles.has(m.record) ? m : this.miss(`レコード ${m.record}`, []);
  }

  viewConfig(tableId: string, c: Row): Row {
    const o: Row = { ...c };
    const sorts = (xs: Row[]) => xs.map((x) => ({ x, by: PLAIN.includes(x.field) ? x.field : this.any(tableId, x.field) })).filter((y) => y.by).map((y) => ({ ...y.x, field: y.by }));
    if (c.fields) o.fields = this.list(c.fields, (k) => this.any(tableId, k));
    if (c.sort) o.sort = sorts(c.sort);
    if (c.filters) o.filters = c.filters.map((f: Row) => {
      if (PLAIN.includes(f.field)) return f;
      const field = this.any(tableId, f.field);
      if (!field) return;
      const d = findField(this.s, tableId, f.field);
      if (d?.type !== "select" || f.value == null || ["empty", "not_empty"].includes(f.op)) return { ...f, field };
      const xs = (Array.isArray(f.value) ? f.value : [f.value]).map((v: unknown) => {
        const opt = (d.config.options ?? []).find((x: Row) => x.id === v || normalize(x.name) === normalize(String(v)));
        return opt ? (this.out === "id" ? opt.id : opt.name) : this.miss(`「${d.name}」の選択肢「${v}」`, (d.config.options ?? []).map((x: Row) => x.name));
      }).filter(Boolean);
      return xs.length ? { ...f, field, value: Array.isArray(f.value) ? xs : xs[0] } : undefined;
    }).filter(Boolean);
    if (c.image) o.image = this.field(tableId, c.image, "画像", ["image"]);
    if (c.group_by) o.group_by = this.field(tableId, c.group_by, "見出し", ["select", "date", "text", "number", "boolean"]);
    if (c.counts) o.counts = this.list(c.counts, (k) => this.step(tableId, k));
    if (c.size) o.size = findField(this.s, tableId, c.size) ? this.field(tableId, c.size, "高さ", ["number", "duration"]) : this.step(tableId, c.size);
    if (c.time) o.time = this.field(tableId, c.time, "時期");
    if (c.linked) o.linked = c.linked.map((x: Row) => {
      const path = this.step(tableId, x.path);
      const to = path && stepOf(this.s, tableId, x.path)!.table;
      const by = to && x.sort && (x.sort.by === "title" ? "title" : this.field(to, x.sort.by, "並べ替え", LINKED_SORTS));
      return path && { path, ...(x.limit ? { limit: x.limit } : {}), ...(by ? { sort: { by, dir: x.sort.dir } } : {}) };
    }).filter(Boolean);
    if (c.controls) o.controls = {
      ...(c.controls.filters ? { filters: this.list(c.controls.filters, (k) => this.field(tableId, k, "絞り込み", ["select", "boolean", "date"])) } : {}),
      ...(c.controls.sorts ? { sorts: c.controls.sorts.map((x: Row) => ({ ...x, sort: sorts(x.sort) })).filter((x: Row) => x.sort.length) } : {}),
      ...(c.controls.kinds?.length ? { kinds: [...new Set(c.controls.kinds)] } : {}),
      ...(c.controls.counts ? { counts: true } : {}),
      ...(c.controls.compact ? { compact: true } : {}),
    };
    return JSON.parse(JSON.stringify(o));
  }
  async viewItems(tableId: string, c: Row): Promise<Row> {
    if (!c.items) return c;
    const step = stepOf(this.s, tableId, c.items.path);
    const id = this.step(tableId, c.items.path);
    if (!step || !id) return { ...c, items: undefined };
    const number = c.items.number && (await this.cond({ path: [step] }, c.items.number, "番号"));
    return { ...c, items: { path: id, ...(number ? { number } : {}) } };
  }
}

// ---------------------------------------------------------------- 保存と読み出し

const recIds = (x: unknown) => [...new Set(JSON.stringify(x ?? null).match(/\brec_[a-z0-9]{16}\b/g) ?? [])];
export async function titlesOf(db: D1Database, databaseId: string, x: unknown): Promise<Map<string, string>> {
  const ids = recIds(x);
  if (!ids.length) return new Map();
  const { results } = await db.prepare("SELECT id, title FROM records WHERE database_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(databaseId, JSON.stringify(ids)).all<Row>();
  return new Map(results.map((r) => [r.id, r.title]));
}
const finder = (db: D1Database, databaseId: string) => async (tableId: string, t: string) =>
  (await db.prepare("SELECT id FROM records WHERE database_id = ? AND table_id = ? AND deleted_at IS NULL AND (title = ? OR id = ?) LIMIT 2").bind(databaseId, tableId, t, t).all<Row>()).results.map((r) => r.id as string);
export const saver = async (db: D1Database, s: Schema, input: unknown) => new Converter(s, "id", true, { titles: await titlesOf(db, s.database.id, input), find: finder(db, s.database.id) });

/** 設定を変える。schema をその場で書き換えるので、保存にも、保存前のプレビューにも使える。 */
export async function applyDesign(db: D1Database, s: Schema, input: DesignInput): Promise<string[]> {
  const c = await saver(db, s, input);
  const d = s.database;
  if (input.theme) d.theme = Object.fromEntries(Object.entries({ ...d.theme, ...input.theme }).filter(([, v]) => v !== null && v !== undefined));
  const next: Row = { ...d.design };
  const put = (k: string, v: unknown) => (v === null ? delete next[k] : (next[k] = v));
  for (const x of input.colors ?? []) {
    const i = x.field.lastIndexOf(".");
    const table = i > 0 ? findTable(s, x.field.slice(0, i)) : undefined;
    const f = table ? findField(s, table.id, x.field.slice(i + 1)) : active(s.fields).find((f) => f.id === x.field);
    if (f?.type !== "select") throw invalid(`「${x.field}」は色分けに使えません。テーブル.フィールド の形で、select 型のフィールドを指定してください`);
    // 外された選択肢の色は、ここで片づける（外した時点では、取り消しで色も戻せるように残しておく）
    const colors: Row = Object.fromEntries(Object.entries(next[`colors.${f.id}`] ?? {}).filter(([id]) => (f.config.options ?? []).some((o: Row) => o.id === id)));
    for (const [name, color] of Object.entries(x.options)) {
      const o = (f.config.options ?? []).find((o: Row) => o.id === name || normalize(o.name) === normalize(name));
      if (!o) throw invalid(`「${f.name}」に選択肢「${name}」がありません。使えるもの：${(f.config.options ?? []).map((o: Row) => o.name).join("、")}`);
      if (color) colors[o.id] = color;
      else delete colors[o.id];
    }
    put(`colors.${f.id}`, Object.keys(colors).length ? colors : null);
  }
  if (input.menu !== undefined) put("menu", input.menu && input.menu.map((m) => c.menu(m)!));
  if (input.top !== undefined) put("top", input.top && input.top.map((b) => c.top(b)!));
  for (const p of input.pages ?? []) put(`page.${findTable(s, p.table).id}`, p.page && (await c.page(findTable(s, p.table).id, p.page)));
  d.design = next;
  return [...themeWarnings(d.theme), ...colorWarnings(s, d.design)];
}

/** AIと編集画面に見せる形。今は使えない参照は外し、problems で知らせる。 */
export async function presentDesign(db: D1Database, s: Schema): Promise<{ design: Row; problems: string[] }> {
  const d: Row = s.database.design;
  const c = new Converter(s, "name", false, { titles: await titlesOf(db, s.database.id, d) });
  const design: Row = { theme: s.database.theme };
  const colors = [];
  const pages = [];
  for (const [k, v] of Object.entries(d)) {
    if (k.startsWith("colors.")) {
      const f = active(s.fields).find((f) => f.id === k.slice(7));
      const t = f && active(s.tables as any[]).find((t) => t.id === f.table_id);
      if (f && t) colors.push({ field: `${t.key}.${f.key}`, options: Object.fromEntries((f.config.options ?? []).filter((o: Row) => (v as Row)[o.id]).map((o: Row) => [o.name, (v as Row)[o.id]])) });
    } else if (k.startsWith("page.")) {
      const t = active(s.tables as any[]).find((t) => t.id === k.slice(5));
      if (t) pages.push({ table: t.key, page: await c.page(t.id, v as Row) });
    }
  }
  if (colors.length) design.colors = colors;
  if (d.menu) design.menu = d.menu.map((m: Row) => c.menu(m)).filter(Boolean);
  if (d.top) design.top = d.top.map((b: Row) => c.top(b)).filter(Boolean);
  if (pages.length) design.pages = pages;
  return { design, problems: [...new Set(c.problems)] };
}

/** ビューの設定を名前で見せる。設定を保存した後の改名や削除があっても、画面が壊れないようにする。 */
export function presentView(s: Schema, v: Row, titles: Map<string, string> = new Map()): Row {
  const c = new Converter(s, "name", false, { titles });
  const config = c.viewConfig(v.table_id, v.config);
  if (v.config.items) {
    const step = stepOf(s, v.table_id, v.config.items.path);
    config.items = step ? { ...v.config.items, path: c.step(v.table_id, v.config.items.path) } : undefined;
    if (config.items?.number?.by) {
      const r = refOf(s, { path: [step!] }, config.items.number.by);
      if (r) config.items.number = { by: refName(s, { path: [step!] }, r), in: config.items.number.in.map((x: string) => r.field?.config.options?.find((o: Row) => o.id === x)?.name ?? titles.get(x) ?? x) };
      else delete config.items.number;
    }
  }
  return JSON.parse(JSON.stringify({ config, problems: c.problems }));
}

/** 読み込んだファイルの設定は信用せず、決めた形に合うものだけを使う */
export function safeDesign(d: unknown): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries((d && typeof d === "object" ? d : {}) as Row)) {
    const schema = k === "menu" ? z.array(menuItem).max(20) : k === "top" ? z.array(topBlock).max(20) : /^page\.tbl_[a-z0-9]{16}$/.test(k) ? pageDesign : /^colors\.fld_[a-z0-9]{16}$/.test(k) ? z.record(z.string().regex(/^opt_[a-z0-9]{16}$/), hex) : null;
    const r = schema?.safeParse(v);
    if (r?.success) out[k] = r.data;
  }
  return out;
}
export const safeTheme = (t: unknown): Row => {
  const out: Row = {};
  for (const [k, v] of Object.entries((t && typeof t === "object" ? t : {}) as Row)) if (k in themeInput.shape && v !== null && themeInput.safeParse({ [k]: v }).success) out[k] = v;
  return out;
};

// ---------------------------------------------------------------- 使うとき

export interface Page { color?: FieldDef; colors: Row; header: FieldDef[]; main: Row[]; side: Row[]; bottom: Row[]; tabs: { title: string; blocks: Row[] }[]; hidden: Set<string> }
export const colorField = (s: Schema, tableId: string): { field: FieldDef; colors: Row } | undefined => {
  const id = s.database.design[`page.${tableId}`]?.color;
  const field = id && active(s.fields).find((f) => f.id === id && f.type === "select" && !f.config.spoiler);
  return field ? { field, colors: s.database.design[`colors.${id}`] ?? {} } : undefined;
};
export const hiddenOf = (s: Schema, tableId: string): Set<string> => new Set(s.database.design[`page.${tableId}`]?.hidden ?? []);

/** テーブルの詳細ページに置く部品。設定がない項目は、標準の置き場所に足す。 */
export async function pageOf(db: D1Database, s: Schema, tableId: string): Promise<Page> {
  const raw: Row = s.database.design[`page.${tableId}`] ?? {};
  const c = new Converter(s, "id", false, { titles: await titlesOf(db, s.database.id, raw) });
  const p = await c.page(tableId, raw);
  const hidden = new Set<string>(p.hidden ?? []);
  const page: Page = { header: (p.header ?? []).map((id: string) => findField(s, tableId, id)!), main: p.main ?? [], side: p.side ?? [], bottom: p.bottom ?? [], tabs: p.tabs ?? [], hidden, colors: {} };
  const all = [...page.main, ...page.side, ...page.bottom, ...page.tabs.flatMap((x) => x.blocks)];
  const has = (t: string) => hidden.has(t) || all.some((b) => b.type === t);
  const used = new Set<string>([...(p.header ?? []), ...all.flatMap((b) => [b.field, ...(b.fields ?? []), b.path?.[0]])]);
  if (!has("body")) page.main = [{ type: "body" }, ...page.main];
  if (p.rest !== false) {
    const free = fieldsOf(s, tableId).filter((f) => !used.has(f.id) && !hidden.has(f.id));
    if (!all.some((b) => b.type === "images" && !b.field) && free.some((f) => f.type === "image")) page.side = [{ type: "images", only: free.filter((f) => f.type === "image").map((f) => f.id) }, ...page.side];
    if (!all.some((b) => b.type === "media" && !b.field) && free.some((f) => f.type === "media")) page.main = [{ type: "media", only: free.filter((f) => f.type === "media").map((f) => f.id) }, ...page.main];
    const facts = free.filter((f) => !["image", "media", "markdown", "location"].includes(f.type)).map((f) => f.id);
    if (facts.length) page.side = [...page.side, { type: "fields", fields: facts }];
    if (!has("map") && free.some((f) => f.type === "location")) page.side = [...page.side, { type: "map" }];
    page.main = [...page.main, ...free.filter((f) => f.type === "markdown").map((f) => ({ type: "text", field: f.id }))];
    for (const x of c.steps(tableId)) {
      if (used.has(stepId(x)) || hidden.has(stepId(x))) continue;
      const single = x.dir === "out" ? x.r.to_single : x.r.from_single;
      if (single) page.side = [...page.side, { type: "links", path: [stepId(x)], as: "inline" }];
      else page.bottom = [...page.bottom, { type: "links", path: [stepId(x)], auto: true, ordered: !!x.r.ordered && x.dir === "out" }];
    }
  }
  for (const t of ["backlinks", "note", "sources"]) if (!has(t)) page.bottom = [...page.bottom, { type: t }];
  return page;
}
export async function topOf(db: D1Database, s: Schema): Promise<Row[]> {
  if (!s.database.design.top) return [{ type: "tables" }, { type: "updated", title: "最近の更新", limit: 12 }];
  const c = new Converter(s, "id", false, { titles: await titlesOf(db, s.database.id, s.database.design.top) });
  return s.database.design.top.map((b: Row) => c.top(b)).filter(Boolean);
}
export async function menuOf(db: D1Database, s: Schema): Promise<Row[]> {
  const tables = active(s.tables as any[]);
  const raw: Row[] = s.database.design.menu ?? tables.filter((t) => !t.title_template).map((t) => ({ table: t.id }));
  const titles = await titlesOf(db, s.database.id, raw);
  return raw.flatMap((m): Row[] => {
    const t = m.table && tables.find((t) => t.id === m.table);
    if (t) return [{ label: m.label ?? t.name, table: t.key }];
    const v = m.view && viewOf(s, m.view);
    if (v) return [{ label: m.label ?? v.name, table: tables.find((t) => t.id === v.table_id)!.key, view: v.id }];
    return m.record && titles.has(m.record) ? [{ label: m.label ?? titles.get(m.record), record: m.record }] : [];
  });
}
export function findView(s: Schema, id: string): Row {
  const v = viewOf(s, id);
  if (!v) throw notFound("ビュー");
  return v;
}

// ---------------------------------------------------------------- 読みやすさ

const lum = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
function themeWarnings(t: Row): string[] {
  const paper = t.paper ?? "#fbfbf9";
  const out = [];
  if (contrast(paper, "#22262a") < 7) out.push(`地の色 ${paper} は濃く、文字が読みにくくなります。もっと明るい色にしてください`);
  if (t.heading && contrast(paper, t.heading) < 4.5) out.push(`見出しの色 ${t.heading} は、地の色との差が小さく読みにくいです`);
  if (t.accent && contrast(paper, t.accent) < 3) out.push(`主な色 ${t.accent} は、地の色との差が小さく見分けにくいです`);
  return out;
}
function colorWarnings(s: Schema, d: Row): string[] {
  return Object.entries(d).filter(([k]) => k.startsWith("colors.")).flatMap(([k, v]) => {
    const f = s.fields.find((f) => f.id === k.slice(7));
    const name = (id: string) => f?.config.options?.find((o: Row) => o.id === id)?.name;
    const xs = Object.entries(v as Row).filter(([id]) => name(id));
    const near = xs.flatMap(([a, x], i) => xs.slice(i + 1).filter(([, y]) => [1, 3, 5].every((j) => Math.abs(parseInt(x.slice(j, j + 2), 16) - parseInt((y as string).slice(j, j + 2), 16)) < 20)).map(([b]) => [a, b]));
    return near.map(([a, b]) => `「${f?.name}」の「${name(a)}」と「${name(b)}」の色が近く、見分けにくいです`);
  });
}
