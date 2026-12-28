/** 利用者とAIクライアントに見せるサービス名 */
export const SERVICE = "Database Builder";
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `:root{color-scheme:light dark}body{margin:0;font:16px/1.7 system-ui,"Hiragino Sans","Noto Sans JP",sans-serif;background:Canvas;color:CanvasText}
main{max-width:520px;margin:0 auto;padding:12vh 20px}h1{font-size:1.4rem}button,.b{display:inline-block;padding:.6rem 1.2rem;border-radius:8px;border:1px solid #3b5bdb;background:#3b5bdb;color:#fff;font:inherit;cursor:pointer;text-decoration:none}
button:disabled{cursor:wait;opacity:.7}button.sub{background:transparent;color:inherit;border-color:#8888}label{display:block;margin:.6rem 0}small{display:block;opacity:.75;margin-left:1.6rem}form{margin:1rem 0}`;

export function page(title: string, body: string, status = 200, headers = new Headers(), script = ""): Response {
  const nonce = script ? crypto.randomUUID() : "";
  const scriptPolicy = nonce ? `; script-src 'nonce-${nonce}'` : "";
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  // form-action を絞ると、同意後にMCPクライアントへ戻るリダイレクトをブラウザーが止めるため指定しない
  headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" + scriptPolicy);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "same-origin");
  return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - ${SERVICE}</title><style>${STYLE}</style><main><h1>${esc(title)}</h1>${body}</main>${nonce ? `<script nonce="${nonce}">${script}</script>` : ""}</html>`, { status, headers });
}
export const notInvited = (headers?: Headers) => page("招待が必要です", "<p>このサービスは、所有者と招待された人だけが使えます。</p>", 403, headers);
