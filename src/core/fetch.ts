import { invalid, originsOf, sha256, type Ctx } from "./base";
import { squash } from "../shared/text";

/** 内部向けの宛先を拒む。リダイレクト先にも毎回かける。 */
export function assertPublicUrl(raw: string, own: string[] = []): URL {
  const u = URL.parse(raw);
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) throw invalid("http:// か https:// の公開URLを指定してください");
  if (u.port && !["80", "443"].includes(u.port)) throw invalid("標準以外のポートは取得できません");
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  const privateV4 = /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(h) || /^(22[4-9]|23\d|24\d|25[0-5])\./.test(h);
  if (privateV4 || h.startsWith("[") || !h.includes(".") || /(^|\.)(localhost|local|internal|intranet|lan|home|arpa|test)$/.test(h)) throw invalid("内部向けのアドレスは取得できません");
  if (own.some((o) => h === new URL(o).hostname)) throw invalid("このサービス自身のURLは取得できません");
  return u;
}

export async function safeFetch(ctx: Ctx, raw: string, o: { maxBytes: number; accept: string }): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string; url: string }> {
  const f = ctx.fetch ?? fetch;
  let u = assertPublicUrl(raw, originsOf(ctx.env));
  const signal = AbortSignal.timeout(12_000);
  for (let hop = 0; hop < 6; hop++) {
    const res = await f(u.href, { redirect: "manual", signal, headers: { accept: o.accept, "user-agent": "Mozilla/5.0 (compatible; database-builder)" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      u = assertPublicUrl(new URL(res.headers.get("location")!, u).href, originsOf(ctx.env));
      await res.body?.cancel();
      continue;
    }
    if (!res.ok) throw invalid(`ページを取得できませんでした（HTTP ${res.status}）`);
    const chunks: Uint8Array[] = [];
    let n = 0;
    for await (const c of (res.body ?? new Blob([]).stream()) as unknown as AsyncIterable<Uint8Array>) {
      n += c.byteLength;
      if (n > o.maxBytes) throw invalid("ページが大きすぎます");
      chunks.push(c);
    }
    const bytes = new Uint8Array(n);
    let p = 0;
    for (const c of chunks) (bytes.set(c, p), (p += c.byteLength));
    return { bytes, type: res.headers.get("content-type") ?? "", url: u.href };
  }
  throw invalid("リダイレクトが多すぎます");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", middot: "·", times: "×", copy: "©", reg: "®", trade: "™", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", laquo: "«", raquo: "»", yen: "¥" };
export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    });
}

export interface Page {
  /** 照合用に空白を除いた本文。取得できなければ null */
  text: string | null;
  hash: string | null;
  error: string | null;
}
export async function fetchPage(ctx: Ctx, url: string): Promise<Page> {
  assertPublicUrl(url, originsOf(ctx.env)); // 不正なURLは「未照合」にせず、拒否する
  try {
    const r = await safeFetch(ctx, url, { maxBytes: 4_000_000, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" });
    if (!/^(text\/|application\/(xhtml|xml|json))/i.test(r.type || "text/html")) return { text: null, hash: await sha256(r.bytes.buffer), error: `文章として読めない形式です（${r.type}）` };
    const head = new TextDecoder("latin1").decode(r.bytes.slice(0, 2048));
    const charset = /charset=["']?([\w-]+)/i.exec(r.type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
    let raw: string;
    try {
      raw = new TextDecoder(charset).decode(r.bytes);
    } catch {
      return { text: null, hash: await sha256(r.bytes.buffer), error: `文字コード ${charset} を読めません` };
    }
    const text = squash(/^text\/plain|json/i.test(r.type) ? raw : htmlToText(raw));
    return { text, hash: await sha256(r.bytes.buffer), error: null };
  } catch (e) {
    return { text: null, hash: null, error: e instanceof Error ? e.message.slice(0, 200) : "取得できませんでした" };
  }
}

const MAGIC: [RegExp, string][] = [
  [/^\x89PNG\r\n\x1a\n/, "image/png"],
  [/^\xff\xd8\xff/, "image/jpeg"],
  [/^GIF8[79]a/, "image/gif"],
  [/^RIFF[\s\S]{4}WEBP/, "image/webp"],
  [/^[\s\S]{4}ftyp(avif|avis)/, "image/avif"],
];
/** 拡張子や申告された形式は信用せず、中身で判定する */
export function imageType(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.slice(0, 16));
  return MAGIC.find(([re]) => re.test(head))?.[1];
}
