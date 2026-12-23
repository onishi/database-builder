/** 並びどうしの比較。前の並びから、何が増え、何が減り、何の順番が変わったか */
export interface Diff { in: string[]; out: string[]; moved: string[] }

export function diffOrder(prev: string[], next: string[]): Diff {
  const [a, b] = [new Set(prev), new Set(next)];
  const at = new Map([...a].map((x, i) => [x, i]));
  const both = [...b].filter((x) => a.has(x));
  // 順番を保っている最長の並び（最長増加部分列）に入らないものだけを、動いたとみなす。同じ長さなら、番号も同じものを残す
  const own = (x: string) => (prev.indexOf(x) === next.indexOf(x) ? 1.001 : 1);
  const best: number[] = [];
  const from: number[] = [];
  let end = -1;
  both.forEach((x, i) => {
    best[i] = own(x);
    from[i] = -1;
    for (let j = 0; j < i; j++) if (at.get(both[j])! < at.get(x)! && best[j] + own(x) > best[i]) (best[i] = best[j] + own(x)), (from[i] = j);
    if (end < 0 || best[i] > best[end]) end = i;
  });
  const still = new Set<string>();
  for (let i = end; i >= 0; i = from[i]) still.add(both[i]);
  return { in: [...b].filter((x) => !a.has(x)), out: [...a].filter((x) => !b.has(x)), moved: both.filter((x) => !still.has(x)) };
}

/** 行の順番。各列の中での位置の平均で並べる */
export function meanOrder(cols: string[][]): string[] {
  const pos = new Map<string, number[]>();
  for (const c of cols) [...new Set(c)].forEach((x) => pos.set(x, [...(pos.get(x) ?? []), c.indexOf(x) / Math.max(1, c.length - 1)]));
  const mean = (x: number[]) => x.reduce((n, y) => n + y, 0) / x.length;
  return [...pos].map(([k, v]) => ({ k, m: mean(v) })).sort((x, y) => x.m - y.m).map((x) => x.k);
}
