import { createContext, useCallback, useContext, useEffect, useRef, useState, type AnchorHTMLAttributes, type ChangeEvent, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { mediaOf } from "../shared/media";
import { dbRoute } from "../shared/route";
import { aim, ApiError, arrived, call, freshState, load, op, origins, unaim, useOp, type Loaded, type Row } from "./data";
export { ApiError, call, load, op, useOp, type Loaded, type Row };

// ---------------------------------------------------------------- 画面の移動

let blocker: (() => boolean) | null = null;
export function navigate(to: string, replace = false) {
  if (blocker && !blocker()) return;
  blocker = null;
  history[replace ? "replaceState" : "pushState"](replace ? history.state : freshState(), "", to);
  arrived();
  dispatchEvent(new Event("nav"));
  if (!replace) scrollTo(0, 0);
}
export function usePath(): URL {
  const [href, set] = useState(location.href);
  useEffect(() => {
    const f = () => set(location.href);
    addEventListener("popstate", f);
    addEventListener("nav", f);
    f(); // 最初の表示の中でURLが直されていたら（前の形や、IDで開いたとき）、それに合わせる
    return () => (removeEventListener("popstate", f), removeEventListener("nav", f));
  }, []);
  return new URL(href);
}
export function useUnsaved(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    blocker = () => confirm("保存していない変更があります。移動しますか？");
    addEventListener("beforeunload", stop);
    return () => ((blocker = null), removeEventListener("beforeunload", stop));
  }, [dirty]);
}
export const clearUnsaved = () => (blocker = null);
/** このサービスのページを指すURLなら、そのパス。外部なら null */
export const ownPath = (url: string): string | null => {
  const u = URL.parse(url, location.origin);
  return u && origins.has(u.origin) && dbRoute(u.pathname) ? u.pathname + u.search + u.hash : null;
};
/** 登録されたURLへのリンク。外部なら新しいタブで開く（印は style.css が a[target=_blank] に付ける） */
export function Ext({ href, children }: { href: string; children: ReactNode }) {
  const own = ownPath(href);
  return own ? <A href={own}>{children}</A> : <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/** 狭い画面では1行で横に送れる並び。選ばれているものが隠れていたら、見える位置まで送る */
export function Slide({ as: Tag = "div", ...p }: HTMLAttributes<HTMLElement> & { as?: "div" | "nav" }) {
  const ref = useRef<HTMLElement>(null);
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const box = ref.current, on = box?.querySelector("[aria-current=page], [aria-pressed=true]") ?? null;
    if (!box || on === last.current) return;
    last.current = on;
    if (!on || box.scrollWidth <= box.clientWidth) return;
    const [a, b] = [on.getBoundingClientRect(), box.getBoundingClientRect()];
    if (a.left < b.left || a.right > b.right) box.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
  });
  return <Tag {...p} ref={ref as RefObject<HTMLDivElement>} className={`slide ${p.className ?? ""}`} />;
}

export function A({ href, ...p }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return (
    <a
      href={href}
      {...p}
      onClick={(e) => {
        p.onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
        e.preventDefault();
        navigate(href);
      }}
      onPointerEnter={(e) => e.pointerType === "mouse" && aim(href)}
      onPointerDown={() => aim(href, 30)}
      onPointerLeave={unaim}
      onPointerCancel={unaim}
    />
  );
}

// ---------------------------------------------------------------- 読み込みと通知

export function useLoad<T = Row>(fn: () => Promise<T>, deps: unknown[]): { data?: T; error?: ApiError; reload: () => Promise<void>; loading: boolean } {
  const [s, set] = useState<{ data?: T; error?: ApiError; loading: boolean }>({ loading: true });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const n = ++seq.current;
    set((x) => ({ ...x, loading: true }));
    try {
      const data = await fn();
      if (n === seq.current) set({ data, loading: false });
    } catch (e) {
      if (n === seq.current) set({ error: e as ApiError, loading: false });
    }
    // eslint-disable-next-line
  }, deps);
  useEffect(() => void run(), [run]);
  return { ...s, reload: run };
}

interface Toast { id: number; text: string; error?: boolean; undo?: () => Promise<void> }
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function Toasts({ children }: { children: ReactNode }) {
  const [list, set] = useState<Toast[]>([]);
  const add = useCallback((t: Omit<Toast, "id">) => {
    const id = Math.random();
    set((l) => [...l.slice(-2), { ...t, id }]);
    setTimeout(() => set((l) => l.filter((x) => x.id !== id)), t.error ? 10000 : 7000);
  }, []);
  return (
    <ToastCtx.Provider value={add}>
      {children}
      <div className="toasts" role="status">
        {list.map((t) => (
          <div key={t.id} className={t.error ? "toast err" : "toast"}>
            {t.text}
            {t.undo && <button onClick={() => (set((l) => l.filter((x) => x.id !== t.id)), t.undo!())}>元に戻す</button>}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
/** 保存系の操作を実行し、結果を知らせる。変更セットがあれば［元に戻す］を付ける。 */
export function useAct() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (name: string, input: Row, o: { done?: string; after?: () => unknown } = {}): Promise<Row | undefined> => {
    setBusy(true);
    try {
      const r = await op(name, input);
      const undo = r.change_set_id
        ? async () => {
            try {
              const u = await op("revert_changes", { database_id: input.database_id, change_set_id: r.change_set_id });
              toast({ text: u.kept ? `元に戻しました（${u.kept.length}件は後の変更を残しました）` : "元に戻しました" });
              await o.after?.();
            } catch (e) {
              toast({ text: (e as Error).message, error: true });
            }
          }
        : undefined;
      if (o.done) toast({ text: o.done, undo });
      for (const w of r.warnings ?? []) toast({ text: w.message });
      await o.after?.();
      return r;
    } catch (e) {
      const d = (e as ApiError).details;
      const extra = Array.isArray(d) ? `：${d.slice(0, 3).map((x: Row) => x.message ?? `${x.title ?? ""} ${x.reason ?? ""}`).join(" / ")}` : "";
      toast({ text: (e as Error).message + extra, error: true });
    } finally {
      setBusy(false);
    }
  };
  return { act, busy };
}

export const Skeleton = () => <div className="skel" role="status" aria-label="読み込み中"><i /><i /><i /><i /></div>;
export function State({ s, children }: { s: { data?: unknown; error?: ApiError; waiting?: boolean; reload?: () => unknown }; children: ReactNode }) {
  if (s.error) return <div className="empty err"><p>{s.error.message}</p>{s.reload && !["not_found", "forbidden"].includes(s.error.code) && <button onClick={() => s.reload!()}>もう一度読み込む</button>}</div>;
  if (!s.data) return <Skeleton />;
  return s.waiting ? <div className="waiting" aria-busy>{children}</div> : <>{children}</>;
}

/** 続きの読み込み。近くまで来たら自動で読み、失敗したら押して読み直せる */
export function LoadMore({ next, load: get }: { next: string; load: (cursor: string) => Promise<void> }) {
  const ref = useRef<HTMLButtonElement>(null);
  const busy = useRef("");
  const toast = useToast();
  const go = async () => {
    if (busy.current === next) return;
    busy.current = next;
    try { await get(next); } catch (e) { busy.current = ""; toast({ text: (e as Error).message, error: true }); }
  };
  useEffect(() => {
    const o = new IntersectionObserver((x) => { if (x.some((y) => y.isIntersecting)) { o.disconnect(); void go(); } }, { rootMargin: "800px" });
    o.observe(ref.current!);
    return () => o.disconnect();
  }, [next]);
  return <button ref={ref} className="more" onClick={go}>さらに表示</button>;
}

/** 入力しながらURLへ反映する検索欄。日本語の変換中は待つ */
export function useTyped(value: string, commit: (v: string) => void) {
  const [text, set] = useState(value);
  const [composing, setComposing] = useState(false);
  const sent = useRef(value);
  useEffect(() => { if (value !== sent.current) { sent.current = value; set(value); } }, [value]);
  const flush = () => { const v = text.trim(); if (v !== sent.current) { sent.current = v; commit(v); } };
  useEffect(() => { if (composing) return; const h = setTimeout(flush, 250); return () => clearTimeout(h); }, [text, composing]);
  return { flush, input: { type: "search", value: text, onChange: (e: ChangeEvent<HTMLInputElement>) => set(e.target.value), onCompositionStart: () => setComposing(true), onCompositionEnd: () => setComposing(false) } };
}

// ---------------------------------------------------------------- データベースの文脈

export interface Db { id: string; /** /lisa のような、このデータベースのURL */ base: string; schema: Row; reload: () => Promise<void> }
export const DbCtx = createContext<Db>(null as unknown as Db);
export const useDb = () => useContext(DbCtx);
export const tableOf = (s: Row, k?: string): Row | undefined => s.tables.find((t: Row) => t.key === k || t.id === k);
/** あるテーブルから見えるリレーション。両端が同じテーブルなら両方の向きを返す */
export const relationsFor = (s: Row, table: Row): { rel: Row; dir: "out" | "in"; label: string; other: Row }[] =>
  s.relations.flatMap((r: Row) => [
    ...(r.from_table_id === table.id ? [{ rel: r, dir: "out" as const, label: r.name, other: tableOf(s, r.to)! }] : []),
    ...(r.to_table_id === table.id ? [{ rel: r, dir: "in" as const, label: r.inverse_name, other: tableOf(s, r.from)! }] : []),
  ]);
/** 保存した画像のIDか、ほかのサイトの画像のURL */
export const fileUrl = (db: string, ref: string) => (ref.startsWith("https://") ? ref : `/files/${db}/${ref}`);
export const imageRef = (x: Row): string => x.asset ?? x.url ?? "";
/** 画像。ほかのサイトの画像は消えることがあるので、読めなければそう表示する。文が入らない小さな枠では、代わりに出すものを instead で渡す */
export function Img({ of, alt = "", className, lazy, first, instead }: { of: string; alt?: string; className?: string; lazy?: boolean; /** 開いてすぐ見える大きな画像。ほかより先に取りに行く */ first?: boolean; instead?: ReactNode }) {
  const db = useDb();
  const [bad, setBad] = useState("");
  if (bad === of && instead) return <>{instead}</>;
  if (bad === of) return <span className={`broken ${className ?? ""}`} role="img" aria-label={alt || "画像"}>画像を読み込めません</span>;
  // 属性は書いた順に付く。src を後ろに置かないと、loading などが効く前に取りに行くブラウザーがある
  return <img className={className} loading={lazy ? "lazy" : undefined} fetchPriority={first ? "high" : undefined} decoding="async" referrerPolicy="no-referrer" src={fileUrl(db.id, of)} alt={alt} onError={() => setBad(of)} />;
}
/** 一覧の小さな画像。画像がないか、読み込めなければ、名前の頭文字を出す */
export function Cover({ x }: { x: Row }) {
  const head = /[\p{L}\p{N}]/u.exec(x.title)?.[0] ?? [...x.title][0]; // 「や【で始まる名前は、その次の文字
  const letter = (title?: string) => <span className={x.color ? "noimg painted" : "noimg"} title={title} aria-hidden>{head}</span>;
  return x.image ? <Img of={x.image} lazy instead={letter("画像を読み込めません")} /> : letter();
}
export const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("ja-JP", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
export const duration = (v: number) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return v >= 3600 ? `${Math.floor(v / 3600)}:${p(Math.floor((v % 3600) / 60))}:${p(v % 60)}` : `${Math.floor(v / 60)}:${p(v % 60)}`;
};
export const mapUrl = (v: Row) => `https://www.openstreetmap.org/?mlat=${v.lat}&mlon=${v.lng}#map=16/${v.lat}/${v.lng}`;
export const TYPE_NAMES: Record<string, string> = { text: "短文", markdown: "長文（Markdown）", number: "数値", duration: "長さ（時間）", date: "日付", datetime: "日時", boolean: "はい/いいえ", select: "選択肢", url: "リンク", image: "画像", media: "音楽・動画（再生できる）", location: "場所（地図）" };

export function Value({ f, v }: { f: Row; v: any }): ReactNode {
  if (v === undefined) return null;
  switch (f.type) {
    case "number": return <>{Number(v).toLocaleString("ja-JP", { useGrouping: !!f.config.unit, maximumFractionDigits: 10 })}{f.config.unit ?? ""}</>;
    case "duration": return <>{duration(v)}</>;
    case "date": {
      const [y, m, d] = String(v).split("-").map(Number);
      return <>{y}年{m ? `${m}月` : ""}{d ? `${d}日` : ""}</>;
    }
    case "datetime": return <>{v.value.replace("T", " ")}{v.tz !== "Asia/Tokyo" ? `（${v.tz}）` : ""}</>;
    case "boolean": return <>{v ? f.config.true_label || "はい" : f.config.false_label || "いいえ"}</>;
    case "select": return <>{(Array.isArray(v) ? v : [v]).map((x) => <span key={x} className="chip">{x}</span>)}</>;
    case "url": return <Ext href={v}>{v.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 50)}</Ext>;
    case "image": return <>{v.map((x: Row) => <Img key={imageRef(x)} className="thumb" of={imageRef(x)} alt={x.alt} lazy />)}</>;
    case "media": return <>{v.map((x: Row, i: number) => <span key={x.url}>{i > 0 && "、"}<Ext href={x.url}>{x.title || mediaOf(x.url)?.service || x.url}</Ext></span>)}</>;
    case "location": return <a href={mapUrl(v)} target="_blank" rel="noopener noreferrer">{v.address || `${v.lat}, ${v.lng}`}</a>;
    default: return <>{String(v)}</>;
  }
}
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  // 編集フォームの中から開いても入れ子のフォームにならないよう、外に描き、送信やキー操作も外へ伝えない
  return createPortal(<dialog className={wide ? "wide" : undefined} ref={(e) => { if (e && !e.open) e.showModal(); }} onClose={onClose} onSubmit={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><header><h2>{title}</h2><button type="button" aria-label="閉じる" onClick={onClose}>×</button></header>{children}</dialog>, document.body);
}
export function Spoiler({ on, children }: { on: boolean; children: ReactNode }) {
  const [open, set] = useState(false);
  if (!on || open) return <>{children}</>;
  return <button type="button" className="spoiler" onClick={(e) => (e.preventDefault(), e.stopPropagation(), set(true))}>ネタバレを表示</button>;
}
