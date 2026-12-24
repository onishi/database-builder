/**
 * 返信のように、同じ並びの中の親を指すものを、親のすぐ下に子が来る順に並べる。
 * 兄弟は元の順。親が並びの中にないものは根にし、輪になったものは先に出たものを根にして、どれも1回だけ出す。
 */
export function treeOrder(ids: string[], parentsOf: (i: number) => string[]): { i: number; depth: number }[] {
  const at = new Map<string, number>();
  ids.forEach((id, i) => { if (!at.has(id)) at.set(id, i); });
  const kids = new Map<number, number[]>();
  const roots: number[] = [];
  ids.forEach((_, i) => {
    const p = parentsOf(i).map((id) => at.get(id)).find((x) => x !== undefined && x !== i);
    if (p === undefined) roots.push(i);
    else (kids.get(p) ?? kids.set(p, []).get(p)!).push(i);
  });
  const seen = new Set<number>();
  const out: { i: number; depth: number }[] = [];
  const walk = (root: number) => {
    const stack = [{ i: root, depth: 0 }];
    for (let x = stack.pop(); x; x = stack.pop()) {
      if (seen.has(x.i)) continue;
      seen.add(x.i);
      out.push(x);
      for (const i of [...(kids.get(x.i) ?? [])].reverse()) stack.push({ i, depth: x.depth + 1 });
    }
  };
  roots.forEach(walk);
  ids.forEach((_, i) => { if (!seen.has(i)) walk(i); });
  return out;
}
