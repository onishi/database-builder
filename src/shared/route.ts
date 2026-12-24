/** 画面のURLから、load_page に渡す入力を作る。サーバー（最初の読み込み）と画面（移動、先読み）で同じものを使う */
export const splitPath = (path: string): string[] => path.split("/").filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });

export function pageInput(database_id: string, [a, b]: string[], q: URLSearchParams): Record<string, unknown> | null {
  if (!a) return { database_id, page: "top" };
  if (a === "r" && b) return { database_id, page: "record", record_id: b };
  if (a !== "t" || !b) return null;
  const s = /^(.+):(asc|desc)$/.exec(q.get("s") ?? "");
  const o = q.get("o");
  return {
    database_id, page: "view", table: b, view: q.get("v") ?? undefined, kind: q.get("k")?.slice(0, 20) || undefined, query: q.get("q")?.trim().slice(0, 200) || undefined,
    choose: Object.fromEntries(q.getAll("f").map((x) => [x.slice(0, x.indexOf(":")), x.slice(x.indexOf(":") + 1)])),
    order: o && /^\d{1,2}$/.test(o) ? Number(o) : undefined, sort: s ? [{ field: s[1], dir: s[2] }] : undefined,
  };
}
