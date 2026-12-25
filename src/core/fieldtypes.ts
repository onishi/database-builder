import { newId, invalid, type Row } from "./base";
import { assertPublicUrl } from "./fetch";
import { MEDIA_SERVICES, mediaOf } from "../shared/media";
import { normalize } from "../shared/text";

export const FIELD_TYPES = ["text", "markdown", "number", "duration", "date", "datetime", "boolean", "select", "url", "image", "media", "location"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldDef {
  id: string;
  database_id: string;
  table_id: string | null;
  relation_type_id: string | null;
  key: string;
  name: string;
  description: string;
  type: FieldType;
  required: number;
  config: Row;
  position: number;
  deleted_at: string | null;
}

interface TypeModule {
  /** 入力を保存形にする。直せない値は理由つきで拒否する。 */
  parse(v: unknown, config: Row): unknown;
  /** 画面とMCPで見せる形 */
  present?(v: any, config: Row): unknown;
  /** 検索と、別の型への変換に使う文字列 */
  text(v: any, config: Row): string;
  /** 並べ替えと比較に使うJSONの場所 */
  sortPath?: string;
}

const str = (v: unknown): string => {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  throw invalid("文字列を指定してください");
};
const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function parseDate(v: unknown): { value: string; precision: "year" | "month" | "day" } {
  const raw = v && typeof v === "object" && "value" in v ? (v as Row).value : v;
  const m = /^(\d{4})(?:[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?|年)?$/.exec(str(raw).normalize("NFKC").replace(/\s/g, ""));
  if (!m) throw invalid("日付は 2008、2008-05、2008-05-02 のいずれかの形で指定してください");
  const [y, mo, d] = [Number(m[1]), m[2] ? Number(m[2]) : 0, m[3] ? Number(m[3]) : 0];
  if (m[2] && (mo < 1 || mo > 12)) throw invalid("存在しない月です");
  if (m[3] && (d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate())) throw invalid("存在しない日です");
  if (d) return { value: `${pad(y, 4)}-${pad(mo)}-${pad(d)}`, precision: "day" };
  if (mo) return { value: `${pad(y, 4)}-${pad(mo)}`, precision: "month" };
  return { value: pad(y, 4), precision: "year" };
}

function localToUtc(local: string, tz: string): string {
  const guess = Date.parse(`${local}Z`);
  const wall = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
        .formatToParts(t)
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  };
  let t = guess - (wall(guess) - guess);
  t = guess - (wall(t) - t);
  return new Date(t).toISOString();
}

const number = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(str(v).normalize("NFKC").replace(/,/g, "") || NaN);
  if (!Number.isFinite(n)) throw invalid("数値を指定してください");
  return n;
};

const findOption = (config: Row, v: unknown) => {
  const s = str(v);
  const o = (config.options ?? []).find((x: Row) => x.id === s) ?? (config.options ?? []).find((x: Row) => normalize(x.name) === normalize(s));
  if (!o) throw invalid(`選択肢に「${s}」がありません。使えるもの：${(config.options ?? []).map((x: Row) => x.name).join("、") || "なし"}。必要なら update_schema で選択肢を足してください`);
  return o as Row;
};

/** 画面にそのまま埋め込むので、https の公開URLだけを通す */
function imageUrl(raw: string): string {
  if (!/^https?:/i.test(raw)) throw invalid("画像は、https:// で始まる画像のURLか、add_image が返す ast_ で始まるIDで指定してください");
  const u = assertPublicUrl(raw);
  if (u.protocol !== "https:") throw invalid("http:// の画像は画面に表示できません。https:// のURLを指定するか、コピーを保存してください");
  if (u.href.length > 2000) throw invalid("URLが長すぎます");
  return u.href;
}

export const TYPES: Record<FieldType, TypeModule> = {
  text: {
    parse(v, c) {
      const s = str(v);
      const max = c.max_length ?? 500;
      if (s.length > max) throw invalid(`${max}文字以内にしてください（長い文章には markdown 型を使います）`);
      return s;
    },
    text: (v) => v,
  },
  markdown: {
    parse(v) {
      if (typeof v !== "string") throw invalid("文字列を指定してください");
      if (v.length > 200_000) throw invalid("20万文字以内にしてください");
      return v;
    },
    text: (v) => v,
  },
  number: {
    parse(v, c) {
      const n = number(v);
      if (c.integer && !Number.isInteger(n)) throw invalid("整数を指定してください");
      if (c.min != null && n < c.min) throw invalid(`${c.min}以上にしてください`);
      if (c.max != null && n > c.max) throw invalid(`${c.max}以下にしてください`);
      return n;
    },
    text: String,
  },
  duration: {
    parse(v) {
      if (typeof v === "string" && v.includes(":")) {
        const p = v.normalize("NFKC").trim().split(":");
        if (p.length > 3 || !p.every((x) => /^\d+$/.test(x))) throw invalid("長さは 4:05 や 2:05:00 の形、または秒数で指定してください");
        return p.reduce((a, x) => a * 60 + Number(x), 0);
      }
      const n = number(v);
      if (n < 0) throw invalid("0以上にしてください");
      return Math.round(n);
    },
    text: (v) => (v >= 3600 ? `${Math.floor(v / 3600)}:${pad(Math.floor((v % 3600) / 60))}:${pad(v % 60)}` : `${Math.floor(v / 60)}:${pad(v % 60)}`),
  },
  date: { parse: parseDate, present: (v) => v.value, text: (v) => v.value, sortPath: ".value" },
  datetime: {
    parse(v, c) {
      const o = v && typeof v === "object" ? (v as Row) : { value: v };
      const tz = o.tz ?? c.timezone ?? "Asia/Tokyo";
      const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(str(o.value));
      if (!m) throw invalid("日時は 2026-12-23T18:00 の形で指定してください");
      const day = parseDate(`${m[1]}-${m[2]}-${m[3]}`).value;
      if (+m[4] > 23 || +m[5] > 59) throw invalid("存在しない時刻です");
      const local = `${day}T${pad(+m[4])}:${m[5]}`;
      try {
        const utc = m[6] ? new Date(`${local}:00${m[6]}`).toISOString() : localToUtc(`${local}:00`, tz);
        const shown = m[6] ? new Date(utc).toLocaleString("sv-SE", { timeZone: tz }).slice(0, 16).replace(" ", "T") : local;
        return { value: shown, tz, utc };
      } catch {
        throw invalid(`タイムゾーン「${tz}」を解釈できません`);
      }
    },
    present: (v) => ({ value: v.value, tz: v.tz }),
    text: (v) => v.value.replace("T", " "),
    sortPath: ".utc",
  },
  boolean: {
    parse(v) {
      if (typeof v === "boolean") return v;
      const s = str(v).toLowerCase();
      if (["true", "1", "はい", "yes"].includes(s)) return true;
      if (["false", "0", "いいえ", "no"].includes(s)) return false;
      throw invalid("true か false を指定してください");
    },
    text: String,
  },
  select: {
    parse(v, c) {
      const list = (Array.isArray(v) ? v : c.multiple && typeof v === "string" ? v.split(/[、,]/) : [v]).filter((x) => x !== "");
      const ids = [...new Set(list.map((x) => findOption(c, x).id as string))];
      if (!c.multiple && ids.length > 1) throw invalid("1つだけ選んでください");
      return ids;
    },
    present(v: string[], c) {
      const names = v.map((id) => (c.options ?? []).find((o: Row) => o.id === id)?.name ?? "（削除された選択肢）");
      return c.multiple ? names : names[0];
    },
    text: (v: string[], c) => v.map((id) => (c.options ?? []).find((o: Row) => o.id === id)?.name ?? "").join("、"),
    sortPath: "[0]",
  },
  url: {
    parse(v) {
      const s = str(v);
      const u = URL.parse(s);
      if (!u || !/^https?:$/.test(u.protocol)) throw invalid("http:// か https:// で始まるURLを指定してください");
      return s;
    },
    text: (v) => v,
  },
  // 保存した画像（asset）か、ほかのサイトにある画像のURL（url）のどちらか
  image: {
    parse(v, c) {
      const list = (Array.isArray(v) ? v : [v]).map((x) => {
        const ref = String((typeof x === "string" ? x : (x?.asset ?? x?.url)) ?? "").trim();
        const alt = typeof x === "string" ? "" : String(x?.alt ?? "");
        return /^ast_[a-z0-9]{16}$/.test(ref) ? { asset: ref, alt } : { url: imageUrl(ref), alt };
      });
      if (!c.multiple && list.length > 1) throw invalid("画像は1枚だけ指定できます");
      return list;
    },
    text: (v: Row[]) => v.map((x) => x.alt).join(" "),
  },
  // 音楽や動画の再生プレイヤー。文字列なら「曲名 URL 曲名 URL」のように、いくつでも書ける
  media: {
    parse(v) {
      const list = (Array.isArray(v) ? v : [v]).flatMap((x): Row[] => {
        if (x && typeof x === "object") return [{ url: String(x.url ?? ""), title: String(x.title ?? "") }];
        const s = str(x);
        const found = [...s.matchAll(/([^]*?)(https?:\/\/[^\s、]+)[\s、]*/g)].map((m) => ({ url: m[2], title: m[1] }));
        return found.length ? found : s ? [{ url: s, title: "" }] : [];
      });
      const out = new Map<string, Row>();
      for (const x of list) {
        const m = mediaOf(x.url);
        if (!m) throw invalid(`「${x.url.slice(0, 200)}」は再生できるURLではありません。使えるのは ${MEDIA_SERVICES} の、曲・アルバム・動画・プレイリストなどのURLです（短縮URLは、開いた先のURLにしてください）。ほかのサイトには url 型を使います`);
        const title = x.title.replace(/\s+/g, " ").trim().slice(0, 200);
        if (!out.has(m.url)) out.set(m.url, { url: m.url, ...(title ? { title } : {}) });
      }
      if (out.size > 30) throw invalid("30件以内にしてください");
      return [...out.values()];
    },
    text: (v: Row[]) => v.map((x) => (x.title ? `${x.title} ${x.url}` : x.url)).join(" "),
  },
  location: {
    parse(v) {
      const s = typeof v === "string" ? /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*(?:[,(（]\s*(.*?)\s*[)）]?)?\s*$/.exec(v.normalize("NFKC")) : null;
      if (typeof v === "string" && !s) throw invalid("緯度と経度を 34.9949,135.7850 の形で指定してください");
      const o = s ? { lat: s[1], lng: s[2], address: s[3] } : (v as Row);
      const [lat, lng] = [number(o?.lat), number(o?.lng)];
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw invalid("緯度は-90〜90、経度は-180〜180で指定してください");
      const address = String(o.address ?? "").trim().slice(0, 300);
      return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, ...(address ? { address } : {}) };
    },
    text: (v) => `${v.lat},${v.lng}${v.address ? `（${v.address}）` : ""}`,
    sortPath: ".lat",
  },
};

/** 空文字・null・空の選択は「未入力」を意味する。false と 0 は値として残す。 */
export function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
}

export function parseConfig(type: FieldType, input: Row | undefined, prev: Row = {}): Row {
  const c: Row = { ...prev, ...input };
  const allowed: Record<FieldType, string[]> = {
    text: ["max_length", "unique"], markdown: ["spoiler"], number: ["integer", "unit", "min", "max"], duration: [], date: [],
    datetime: ["timezone"], boolean: ["true_label", "false_label"], select: ["options", "multiple"], url: ["unique"], image: ["multiple", "fill_from"], media: [], location: [],
  };
  for (const k of Object.keys(c)) if (![...allowed[type], "spoiler"].includes(k)) delete c[k];
  if (!c.fill_from) delete c.fill_from;
  if (type === "select") {
    const old: Row[] = prev.options ?? [];
    const seen = new Set<string>();
    c.options = (c.options ?? []).map((o: any) => {
      const name = str(typeof o === "string" ? o : o.name);
      if (!name || seen.has(normalize(name))) throw invalid(`選択肢「${name}」が空か、重複しています`);
      seen.add(normalize(name));
      const same = old.find((x) => (o.id ? x.id === o.id : normalize(x.name) === normalize(name)));
      return { id: same?.id ?? newId("opt"), name };
    });
  }
  return c;
}
