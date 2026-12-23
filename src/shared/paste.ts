/** 貼り付けた一覧や表計算のデータを読む。画面とサーバーの両方で使う */
import { normalize } from "./text";

export interface PastedLine { title: string; heading?: string }
/** 1行1件の一覧。番号、箇条書き、曲の長さを除き、見出しの行は続く行の区分として扱う */
export function parseList(text: string): PastedLine[] {
  const out: PastedLine[] = [];
  let heading: string | undefined;
  // 「1 曲名」の形は、半分以上の行がそうなっているときだけ番号とみなす（「21 Guns」のような題名を守る）
  const lines = text.split(/\r?\n/).filter((x) => x.trim());
  const bare = lines.filter((x) => /^\s*\d{1,3}\s+\D/.test(x)).length >= Math.max(2, lines.length / 2);
  for (const raw of text.split(/\r?\n/)) {
    let s = raw.normalize("NFC").replace(/[\u200b\ufeff]/g, "").replace(/\t+/g, " ").trim();
    if (!s || /^[-=＝―─ー_*・~〜\s]{2,}$/.test(s)) continue;
    const h = /^(?:[【［[<＜■◆▼]+\s*(.+?)\s*[】］\]>＞]*|(.+?)[:：])$/.exec(s);
    if (h && (/^[【［[<＜■◆▼]/.test(s) || h[2])) { heading = (h[1] ?? h[2]).trim(); continue; }
    if (/^(?:encore|アンコール|en|wアンコール|ダブルアンコール|本編|double encore)\s*\d*$/i.test(s)) { heading = s; continue; }
    s = s.replace(/^(?:(?:M|W?EN)[-.\s]?\d{1,2}[.．:：)）、\s-]+|(?:[(（]?\d{1,3}[.．:：)）、]|[①-⑳])\s*|[・･•●○*＊-]\s*)/i, "").replace(bare ? /^\d{1,3}\s+(?=\D)/ : "", "").replace(/\s*[(（[]?\d{1,2}:\d{2}(?::\d{2})?[)）\]]?$/, "").trim();
    if (s) out.push({ title: s, ...(heading ? { heading } : {}) });
  }
  return out;
}

/** CSVかTSV。表計算ソフトからの貼り付けはタブ区切りになる */
export function parseTable(text: string): string[][] {
  text = text.replace(/^\ufeff/, "");
  const first = text.slice(0, text.search(/[\r\n]|$/));
  const sep = first.includes("\t") || (!first.includes(",") && text.includes("\t")) ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') (cell += '"', i++);
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) (row.push(cell), (cell = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      [row, cell] = [[], ""];
    } else cell += c;
  }
  if (cell || row.length) (row.push(cell), rows.push(row));
  while (rows.length && rows.at(-1)!.every((x) => !x.trim())) rows.pop();
  return rows;
}
/** 表計算ソフトが数式とみなす値には ' を付け、読み込むときに外す */
const guard = (v: string) => (/^'*[=+@]/.test(v) || (/^'*-/.test(v) && !/^-[\d.]+$/.test(v)) ? `'${v}` : v);
export const unguard = (v: string) => (/^'+[=+@-]/.test(v) ? v.slice(1) : v);
export const toCsv = (rows: string[][]) => `\ufeff${rows.map((r) => r.map((c) => (/[",\r\n\t]/.test(guard(c)) ? `"${guard(c).replaceAll('"', '""')}"` : guard(c))).join(",")).join("\r\n")}\r\n`;

/** 名前の似ている順に候補を返す。2文字ずつの重なりで比べる */
export class Matcher<T extends { title: string; names: string[] }> {
  private exact = new Map<string, T[]>();
  private grams = new Map<string, number[]>();
  private keys: { item: T; n: number }[] = [];
  private static key = (s: string) => normalize(s).replace(/[\s・･,、.。!！?？'’"”“「」『』()（）〜~\-‐–—/／:：&＆]/g, "");
  private static bi = (s: string) => new Set(s.length < 2 ? [s] : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
  constructor(items: T[]) {
    for (const item of items) for (const name of new Set(item.names)) {
      const n = normalize(name);
      if (!n) continue;
      const e = this.exact.get(n) ?? [];
      if (!e.includes(item)) this.exact.set(n, [...e, item]);
      const g = Matcher.bi(Matcher.key(name));
      for (const x of g) (this.grams.get(x) ?? this.grams.set(x, []).get(x)!).push(this.keys.length);
      this.keys.push({ item, n: g.size });
    }
  }
  match(title: string, limit = 5): { exact: T[]; similar: T[] } {
    const exact = this.exact.get(normalize(title)) ?? [];
    if (exact.length === 1) return { exact, similar: [] };
    const g = Matcher.bi(Matcher.key(title));
    const hits = new Map<number, number>();
    for (const x of g) for (const i of this.grams.get(x) ?? []) hits.set(i, (hits.get(i) ?? 0) + 1);
    const best = new Map<T, number>();
    for (const [i, c] of hits) {
      const k = this.keys[i];
      // 片方がもう片方に含まれるもの（「〜 (Live ver.)」など）も拾う
      const score = Math.max((2 * c) / (k.n + g.size), c / Math.min(k.n, g.size) - 0.35);
      if (score >= 0.5 && Math.min(k.n, g.size) >= 2) best.set(k.item, Math.max(best.get(k.item) ?? 0, score));
    }
    const similar = [...best].filter(([x]) => !exact.includes(x)).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([x]) => x);
    return { exact, similar };
  }
}
