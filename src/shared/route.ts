/** 画面のURLから、load_page に渡す入力を作る。サーバー（最初の読み込み）と画面（移動、先読み）で同じものを使う */
export const splitPath = (path: string): string[] => path.split("/").filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });

/** データベースのURLに使う短い名前。IDは「db_」で始まり「_」を含むので、混ざらない */
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/;
/** サービス自身のURLに使う（使うかもしれない）ので、データベースの名前にはできないもの */
const RESERVED = new Set("about account accounts admin admins api app assets auth authorize edit files help home icon index invite login logout mcp new oauth public register search settings static token www".split(" "));
export const reserved = (name: string): boolean => RESERVED.has(name);
/** データベースのページのURLなら、その名前かIDと残り。前の形（/d/lisa/…）も受ける */
export function dbRoute(path: string): { ref: string; rest: string[]; old: boolean } | null {
  const [a, ...rest] = splitPath(path);
  if (a === "d") return rest.length ? { ref: rest[0], rest: rest.slice(1), old: true } : null;
  return a && (/^db_[a-z0-9]+$/.test(a) || (SLUG.test(a) && !reserved(a))) ? { ref: a, rest, old: false } : null;
}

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
