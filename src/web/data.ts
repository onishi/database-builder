/** 通信と、読んだものの控え。見たことのあるページはすぐ出し、裏で最新にする */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { dbRoute, pageInput } from "../shared/route";

export type Row = Record<string, any>;
export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: any) {
    super(message);
  }
}
const READS = /^\/api\/op\/(get_|list_|search_|load_page|query_view|match_titles|render_markdown|preview_)/;
export async function call(path: string, init: RequestInit = {}): Promise<Row> {
  const writes = !!init.method && init.method !== "GET" && !READS.test(path);
  const res = await fetch(path, init).catch(() => {
    throw new ApiError("network", "通信できませんでした。接続を確かめてください");
  }).finally(() => writes && forget());
  const body: Row = await res.json<Row>().catch(() => ({}));
  if (res.status === 401) {
    location.href = `/auth/login?to=${encodeURIComponent(location.pathname + location.search)}`;
    return new Promise(() => {});
  }
  if (!res.ok) throw new ApiError(body.error?.code ?? "internal", body.error?.message ?? "エラーが起きました", body.error?.details);
  return body;
}
export const op = (name: string, input: Row = {}) => call(`/api/op/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });

// ---------------------------------------------------------------- 控え

interface Entry { data?: Row; text?: string; at: number; p?: Promise<Row>; /** 「続き」で読んだ分 */ more?: Row[] }
const FRESH = 10_000; // この間は、読み直さずにそのまま使う（先読みと、直後の表示のため）
const store = new Map<string, Entry>();
let epoch = 0;
/** 何かを書き込んだら、控えはすべて捨てる */
export function forget() {
  epoch++;
  store.clear();
}
const keyOf = (name: string, input: Row) => name + JSON.stringify(input);
function put(k: string, d: Row): Row {
  const old = store.get(k);
  const text = JSON.stringify(d);
  const same = old?.text === text;
  store.delete(k);
  store.set(k, { data: same ? old!.data : d, text, at: Date.now(), more: same ? old!.more : undefined });
  if (store.size > 80) store.delete(store.keys().next().value!);
  return store.get(k)!.data!;
}
export function load(name: string, input: Row, force = false): Promise<Row> {
  const k = keyOf(name, input);
  const e = store.get(k);
  if (!force && e?.p) return e.p;
  if (!force && e?.data && Date.now() - e.at < FRESH) return Promise.resolve(e.data);
  const n = epoch;
  const p: Promise<Row> = op(name, input).then(
    (d) => (n === epoch ? put(k, d) : d),
    (x) => {
      const now = store.get(k);
      if (now?.p === p) now.data ? delete now.p : store.delete(k);
      throw x;
    },
  );
  store.set(k, { ...e, at: e?.at ?? 0, p });
  return p;
}

export interface Loaded { data?: Row; error?: ApiError; /** 前の結果を出したまま、読み込んでいる */ waiting: boolean; more: Row[]; addMore: (d: Row) => void; reload: () => Promise<void> }
/** 読む操作の結果。input が null の間は読まない。hold が同じなら、次の結果が届くまで前のものを出しておく */
export function useOp(name: string, input: Row | null, o: { dep?: unknown; hold?: string } = {}): Loaded {
  const key = input ? keyOf(name, input) : "";
  const [, draw] = useReducer((x: number) => x + 1, 0);
  const st = useRef<{ key: string; hold?: string; data?: Row; error?: ApiError; waiting: boolean }>({ key: "", waiting: true });
  if (st.current.key !== key) {
    const known = store.get(key)?.data;
    const prev = st.current;
    st.current = { key, hold: o.hold, data: known ?? (o.hold !== undefined && prev.hold === o.hold ? prev.data : undefined), waiting: !known };
  }
  const run = useCallback(async (force: boolean) => {
    if (!input) return;
    const got = await load(name, input, force).then((data) => ({ data }), (error: ApiError) => ({ error }));
    const cur = st.current;
    if (cur.key !== key) return;
    if ("error" in got) {
      if (cur.data && !cur.waiting) return; // 裏での読み直しに失敗しても、出ているものは残す
      st.current = { key, hold: cur.hold, error: got.error, waiting: false };
    } else if (cur.data === got.data && !cur.waiting && !cur.error) return;
    else st.current = { key, hold: cur.hold, data: got.data, waiting: false };
    draw();
    // eslint-disable-next-line
  }, [key]);
  useEffect(() => void run(false), [run, o.dep]);
  const reload = useCallback(() => run(true), [run]);
  const addMore = useCallback((d: Row) => { const e = store.get(key); if (e) { e.more = [...(e.more ?? []), d]; draw(); } }, [key]);
  return { ...st.current, more: store.get(key)?.more ?? [], addMore, reload };
}

// ---------------------------------------------------------------- 最初の読み込みと、先読み

/** URLの短い名前から、データベースのIDを引く。名前を変えた後も、開いている画面は同じデータベースとして扱う */
export const slugs = new Map<string, string>();
/** このサービスのURL。別のホスト名で書かれたリンクも、サービス内のリンクとして扱う */
export const origins = new Set<string>([location.origin]);
/** サーバーがページに添えた、最初の表示に要るもの（src/worker/index.ts の boot） */
export function takeBoot(): Row | undefined {
  const el = document.getElementById("boot");
  if (!el) return;
  const b: Row = JSON.parse(el.textContent!);
  el.remove();
  // サーバーでかかった時間。ブラウザーの開発ツールの「パフォーマンス」で見られる
  for (const [k, duration] of Object.entries((b.ms ?? {}) as Record<string, number>)) performance.measure(`server:${k}`, { start: 0, duration });
  for (const o of b.me.origins as string[]) origins.add(o);
  for (const [k, v] of Object.entries(b.me.slugs as Record<string, string>)) slugs.set(k, v);
  if (b.databases) put(keyOf("list_databases", {}), b.databases);
  if (b.schema) {
    const id: string = b.schema.database.id;
    put(keyOf("get_schema", { database_id: id }), b.schema);
    const i = pageInput(id, dbRoute(location.pathname)?.rest ?? [], new URLSearchParams(location.search));
    if (b.page && i) put(keyOf("load_page", i), b.page);
  }
  return b.me;
}
export function prefetch(href: string) {
  const u = URL.parse(href, location.origin);
  const to = dbRoute(u?.pathname ?? "");
  if (!u || u.origin !== location.origin || !to || (navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const i = pageInput(slugs.get(to.ref) ?? to.ref, to.rest, u.searchParams);
  if (i) load("load_page", i).catch(() => {});
}
let timer: ReturnType<typeof setTimeout>;
/** 押す直前（触れた、指した）に読み始める。通り過ぎただけなら読まない */
export const aim = (href: string, wait = 60) => { clearTimeout(timer); timer = setTimeout(() => prefetch(href), wait); };
export const unaim = () => clearTimeout(timer);

// ---------------------------------------------------------------- 戻ったときのスクロール位置

const spots = new Map<string, number>(Object.entries((() => { try { return JSON.parse(sessionStorage.getItem("spots") ?? "{}"); } catch { return {}; } })()));
let here = "";
let restoring = 0;
export const freshState = () => ({ k: Math.random().toString(36).slice(2) });
export const arrived = () => { here = history.state?.k ?? ""; };
function restore(y: number) {
  const id = ++restoring;
  const until = performance.now() + 2500;
  const step = () => {
    if (id !== restoring) return;
    scrollTo(0, y);
    if (Math.abs(scrollY - y) < 2 || performance.now() > until) restoring = 0;
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
export function keepScroll() {
  history.scrollRestoration = "manual";
  if (!history.state?.k) history.replaceState(freshState(), "");
  arrived();
  const y = spots.get(here);
  if (y) restore(y);
  addEventListener("scroll", () => { if (!restoring) spots.set(here, Math.round(scrollY)); }, { passive: true });
  for (const e of ["wheel", "touchstart", "keydown"]) addEventListener(e, () => { restoring = 0; }, { passive: true });
  addEventListener("pagehide", () => { try { sessionStorage.setItem("spots", JSON.stringify(Object.fromEntries([...spots].slice(-50)))); } catch { /* 保存できなくても、位置を覚えないだけ */ } });
  addEventListener("popstate", () => {
    if (!history.state?.k) { history.replaceState(freshState(), ""); return arrived(); } // ページ内の目次
    arrived();
    restore(spots.get(here) ?? 0);
  });
}
