/** 照合・検索用の正規化。元の文字列の位置へ戻せるよう、対応表も返す。 */
export function normalizeWithMap(s: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  for (const m of s.matchAll(/[\s\S][\uFF9E\uFF9F\u3099\u309A]?/gu)) {
    const n = m[0].normalize("NFKC").toLowerCase().replace(/\s/g, " ");
    for (let i = 0; i < n.length; i++) map.push(m.index);
    text += n;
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
