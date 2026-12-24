const COMBINING = /[\uFF9E\uFF9F\u3099\u309A]/;
// 同じ文字が何度も出るので、1文字ごとの変換結果を覚えておく
const folded = new Map<string, string>();
function fold(c: string): string {
  let n = folded.get(c);
  if (n === undefined) {
    n = c.normalize("NFKC").toLowerCase().replace(/\s/g, " ");
    if (folded.size > 20000) folded.clear();
    folded.set(c, n);
  }
  return n;
}

/** 照合・検索用の正規化。元の文字列の位置へ戻せるよう、対応表も返す。 */
export function normalizeWithMap(s: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  const marks = COMBINING.test(s);
  for (let i = 0; i < s.length; ) {
    let c = s[i];
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) c = String.fromCodePoint(s.codePointAt(i)!);
    // 濁点が別の文字になっているときは、前の文字と合わせて1文字として扱う
    if (marks && COMBINING.test(s[i + c.length] ?? "")) c += s[i + c.length];
    const n = fold(c);
    for (let k = 0; k < n.length; k++) map.push(i);
    text += n;
    i += c.length;
  }
  map.push(s.length);
  return { text, map };
}

export function normalize(s: string): string {
  return normalizeWithMap(s).text.replace(/ +/g, " ").trim();
}

/** 引用の照合用。空白・改行・全角半角の違いをすべて吸収する。 */
export function squash(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[\s\u200b\u00ad]+/g, "");
}

/** 回数の表示。全体の数が分かるときは「6/8公演」とし、まだ分からないものがあれば添える */
export const countText = (x: { count?: number; of?: { n: number; unit: string; rest?: number; lack?: string } }): string =>
  x.of ? `${x.count}/${x.of.n}${x.of.unit}${x.of.rest ? `（ほか${x.of.rest}${x.of.unit}は${x.of.lack}なし）` : ""}` : `${x.count}`;
