import MarkdownIt, { type Token } from "markdown-it";
import { normalizeWithMap, normalize } from "./text";

export interface DictRow {
  id: string;
  table_id: string;
  title: string;
  aliases: { name: string; autolink: boolean }[];
  /** レコードとテーブルの両方で自動リンクが有効か */
  autolink: boolean;
}
/** 行き先の固定。文章（body またはフィールドID）と表記ごとに1つ。 */
export interface Pin {
  field: string;
  surface: string;
  manual: boolean;
  to: string;
  by: "human" | "ai" | "save";
}
export interface LinkHit {
  surface: string;
  manual: boolean;
  /** 1件なら確定、複数なら同名の候補、0件なら未作成 */
  to: string[];
  pinned: boolean;
}

const KATAKANA = /[ァ-ヺー]/;
const ALNUM = /[a-z0-9]/;
const DIGIT = /[0-9]/;

export class Dictionary {
  private exact = new Map<string, Set<string>>();
  private auto = new Map<string, Map<string, Set<string>>>();
  private lengths = new Map<string, number[]>();
  private rows = new Map<string, DictRow>();

  constructor(rows: DictRow[], private tables: { id: string; name: string; key: string }[]) {
    for (const r of rows) {
      this.rows.set(r.id, r);
      this.add(r.title, r.id, r.autolink);
      for (const a of r.aliases) this.add(a.name, r.id, r.autolink && a.autolink);
    }
    for (const [head, m] of this.auto) {
      this.lengths.set(head, [...new Set([...m.keys()].map((k) => k.length))].sort((a, b) => b - a));
    }
  }

  private add(name: string, id: string, autolink: boolean) {
    const n = normalize(name);
    if (!n) return;
    (this.exact.get(n) ?? this.exact.set(n, new Set()).get(n)!).add(id);
    if (!autolink || [...n].length < 2) return;
    const m = this.auto.get(n[0]) ?? this.auto.set(n[0], new Map()).get(n[0])!;
    (m.get(n) ?? m.set(n, new Set()).get(n)!).add(id);
  }

  has(id: string): boolean {
    return this.rows.has(id);
  }

  get(id: string): DictRow | undefined {
    return this.rows.get(id);
  }

  /** `[[名前]]` または `[[テーブル:名前]]`。まず全体を名前として探す。 */
  lookup(target: string): string[] {
    const whole = this.exact.get(normalize(target));
    if (whole) return [...whole];
    const i = target.search(/[:：]/);
    if (i < 0) return [];
    const t = normalize(target.slice(0, i));
    const ids = this.exact.get(normalize(target.slice(i + 1)));
    const tableIds = this.tables.filter((x) => normalize(x.name) === t || normalize(x.key) === t).map((x) => x.id);
    return ids ? [...ids].filter((id) => tableIds.includes(this.rows.get(id)!.table_id)) : [];
  }

  /** 本文中の自動リンク候補。長い名前を優先し、語の途中では一致させない。 */
  scan(source: string, pinned: string[] = []): { start: number; end: number; surface: string; ids: string[] }[] {
    const { text, map } = normalizeWithMap(source);
    const out: { start: number; end: number; surface: string; ids: string[] }[] = [];
    for (let i = 0; i < text.length; ) {
      // 行き先を固定した表記は、相手の改名で辞書から消えてもリンクのまま保つ
      const own = pinned.filter((p) => p[0] === text[i]);
      const known = this.lengths.get(text[i]) ?? [];
      const lens = own.length ? [...new Set([...known, ...own.map((p) => p.length)])].sort((a, b) => b - a) : known;
      let hit = 0;
      if (lens.length) {
        const m = this.auto.get(text[i]);
        for (const len of lens) {
          const s = text.slice(i, i + len);
          const ids = s.length === len && (m?.get(s) ?? (own.includes(s) ? [] : undefined));
          if (!ids || !boundary(text, i, i + len)) continue;
          out.push({ start: map[i], end: map[i + len], surface: s, ids: [...ids] });
          hit = len;
          break;
        }
      }
      i += hit || 1;
    }
    return out;
  }
}

function boundary(text: string, start: number, end: number): boolean {
  const before = text[start - 1] ?? "";
  const after = text[end] ?? "";
  const first = text[start];
  const last = text[end - 1];
  for (const cls of [KATAKANA, ALNUM]) {
    if (cls.test(first) && cls.test(before)) return false;
    if (cls.test(last) && cls.test(after)) return false;
  }
  // 「アイアンマン2」しか文中にないとき「アイアンマン」へ誤ってつながない
  return !(KATAKANA.test(last) && DIGIT.test(after));
}

export interface RenderResult {
  html: string;
  hits: LinkHit[];
}

const MANUAL = /^\[\[([^[\]|\n]{1,200})(?:\|([^[\]\n]{1,200}))?\]\]/;

/** 固定済みの手動リンクで `to` を指しているか。本文に同じ表記が残っているときだけ true。本文全体の解析を省くために使う。 */
export function pinnedManually(text: string, field: string, pins: Pin[], to: string): boolean {
  const want = pins.filter((p) => p.manual && p.field === field && p.to === to).map((p) => p.surface);
  if (!want.length) return false;
  for (const m of text.matchAll(/\[\[([^[\]|\n]{1,200})(?:\|[^[\]\n]{1,200})?\]\]/g)) if (want.includes(normalize(m[1].trim()))) return true;
  return false;
}

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
md.inline.ruler.before("link", "wikilink", (state, silent) => {
  if (!state.src.startsWith("[[", state.pos)) return false;
  const m = MANUAL.exec(state.src.slice(state.pos, state.pos + 420));
  if (!m) return false;
  if (!silent) {
    const t = state.push("wikilink", "", 0);
    t.meta = { target: m[1].trim(), label: (m[2] ?? m[1]).trim() };
  }
  state.pos += m[0].length;
  return true;
});
md.renderer.rules.wikilink = (tokens, i) => String((tokens[i].meta as Meta).html);
type Meta = { html?: string; target: string; label: string };
const openLink = md.renderer.rules.link_open ?? ((t, i, o, _e, self) => self.renderToken(t, i, o));
md.renderer.rules.link_open = (tokens, i, o, e, self) => {
  tokens[i].attrSet("target", "_blank");
  tokens[i].attrSet("rel", "noopener noreferrer nofollow");
  return openLink(tokens, i, o, e, self);
};
// 外部画像は閲覧者の情報が漏れるため埋め込まず、リンクにする
md.renderer.rules.image = (tokens, i) => {
  const src = md.utils.escapeHtml(String(tokens[i].attrGet("src") ?? ""));
  return `<a href="${src}" target="_blank" rel="noopener noreferrer nofollow">${md.utils.escapeHtml(tokens[i].content || "画像")}</a>`;
};

/** Markdownを安全なHTMLにし、手動・自動リンクを解決する。原文は変更しない。 */
export function renderMarkdown(
  source: string,
  dict: Dictionary,
  opts: { field: string; pins?: Pin[]; selfId?: string; href?: (id: string) => string; /** リンクだけを調べ、HTMLは作らない */ hitsOnly?: boolean },
): RenderResult {
  const env = {};
  const tokens = md.parse(source, env);
  const hits: LinkHit[] = [];
  const linked = new Set<string>();
  const pins = (opts.pins ?? []).filter((p) => p.field === opts.field && dict.has(p.to));
  const pinnedAuto = pins.filter((p) => !p.manual).map((p) => p.surface);
  const href = opts.href ?? ((id) => `#${id}`);

  const anchor = (hit: LinkHit, label: string): string => {
    const l = md.utils.escapeHtml(label);
    if (hit.to.length === 1) return `<a class="wl" href="${md.utils.escapeHtml(href(hit.to[0]))}" data-rec="${hit.to[0]}">${l}</a>`;
    const s = md.utils.escapeHtml(hit.surface);
    if (hit.to.length === 0) return `<a class="wl missing" data-missing="${s}">${l}</a>`;
    return `<a class="wl ambiguous" role="button" tabindex="0" data-surface="${s}" data-manual="${hit.manual ? 1 : 0}" data-field="${opts.field}" data-candidates="${hit.to.join(",")}">${l}</a>`;
  };
  const resolve = (surface: string, manual: boolean, ids: string[]): LinkHit => {
    const pin = pins.find((p) => p.manual === manual && p.surface === surface);
    return pin ? { surface, manual, to: [pin.to], pinned: true } : { surface, manual, to: ids, pinned: false };
  };

  // 手動リンクを先に解決し、同じ相手への自動リンクを重ねない
  const inlines = tokens.filter((t) => t.type === "inline");
  for (const t of inlines) {
    for (const c of t.children ?? []) {
      if (c.type !== "wikilink") continue;
      const meta = c.meta as unknown as Meta;
      const hit = resolve(normalize(meta.target), true, dict.lookup(meta.target));
      hits.push(hit);
      if (hit.to.length === 1) linked.add(hit.to[0]);
      meta.html = anchor(hit, meta.label);
    }
  }
  const seen = new Set<string>();
  tokens.forEach((t, idx) => {
    if (t.type !== "inline" || tokens[idx - 1]?.type === "heading_open") return;
    let depth = 0;
    const next: Token[] = [];
    for (const c of t.children ?? []) {
      if (c.type === "link_open") depth++;
      if (c.type === "link_close") depth--;
      if (c.type !== "text" || depth > 0) {
        next.push(c);
        continue;
      }
      let pos = 0;
      for (const f of dict.scan(c.content, pinnedAuto)) {
        const hit = resolve(f.surface, false, f.ids);
        // 自分自身は対象外。同名の中に自分が含まれるときも、文脈上は自分のことなのでつながない
        if (opts.selfId && !hit.pinned && hit.to.includes(opts.selfId)) continue;
        if (hit.to[0] === opts.selfId || seen.has(f.surface)) continue;
        if (hit.to.length === 1 && linked.has(hit.to[0])) continue;
        seen.add(f.surface);
        if (hit.to.length === 1) linked.add(hit.to[0]);
        hits.push(hit);
        if (f.start > pos) next.push(textToken(c, c.content.slice(pos, f.start)));
        const a = new (c.constructor as new (type: string, tag: string, n: 0) => Token)("wikilink", "", 0);
        a.meta = { html: anchor(hit, c.content.slice(f.start, f.end)) };
        next.push(a);
        pos = f.end;
      }
      if (pos === 0) next.push(c);
      else if (pos < c.content.length) next.push(textToken(c, c.content.slice(pos)));
    }
    t.children = next;
  });
  return { html: opts.hitsOnly ? "" : md.renderer.render(tokens, md.options, env), hits };
}

function textToken(like: Token, content: string): Token {
  const t = new (like.constructor as new (type: string, tag: string, n: 0) => Token)("text", "", 0);
  t.content = content;
  return t;
}
