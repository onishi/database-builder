/** 本文の ```mermaid を図にする。重いので、図のあるページだけで読み込む */
const dark = matchMedia("(prefers-color-scheme: dark)");
let count = 0;

/** 図から、外部の読み込みやスクリプトになり得るものを落とす。本文の画像と同じく、外部の画像は表示しない */
function clean(svg: string): SVGElement | null {
  const el = new DOMParser().parseFromString(svg, "text/html").querySelector("svg");
  if (!el) return null;
  for (const x of el.querySelectorAll("script, foreignObject, image, img, iframe, object, embed, link, animate, set")) x.remove();
  for (const x of el.querySelectorAll("style")) if (/@import|url\(\s*(?!["']?#)|\\/i.test(x.textContent ?? "")) x.remove();
  for (const x of [el, ...el.querySelectorAll("*")]) for (const { name, value } of Array.from(x.attributes)) {
    const link = name === "href" || name === "xlink:href";
    if (/^on/i.test(name) || (link && !(x.localName === "a" ? /^https?:/i : /^#/).test(value)) || (!link && /url\(\s*(?!["']?#)/i.test(value))) x.removeAttribute(name);
  }
  for (const a of el.querySelectorAll("a")) (a.setAttribute("target", "_blank"), a.setAttribute("rel", "noopener noreferrer nofollow"));
  return document.importNode(el, true);
}

/** root の中の図を描く。戻り値で、画面の明暗に合わせた描き直しをやめる */
export function drawDiagrams(root: HTMLElement): (() => void) | undefined {
  const codes = [...root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];
  if (!codes.length) return;
  let live = true;
  const draw = async () => {
    const mermaid = await import("mermaid").then((m) => m.default, () => null);
    if (!live || !mermaid) return;
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark.matches ? "dark" : "default" });
    for (const code of codes) {
      const pre = code.parentElement!;
      const box = document.createElement("div");
      try {
        const svg = clean((await mermaid.render(`mmd${++count}`, code.textContent ?? "")).svg);
        if (!svg) continue;
        box.className = "diagram";
        box.appendChild(svg);
      } catch (e) {
        box.className = "diagram err";
        box.textContent = `図にできません：${e instanceof Error ? e.message.split("\n")[0] : "書き方を確かめてください"}`;
      }
      if (!live) return;
      if (pre.previousElementSibling?.classList.contains("diagram")) pre.previousElementSibling.remove();
      pre.parentNode?.insertBefore(box, pre);
      pre.hidden = !box.classList.contains("err");
    }
  };
  void draw();
  dark.addEventListener("change", draw);
  return () => { live = false; dark.removeEventListener("change", draw); };
}
