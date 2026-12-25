import { useState } from "react";

import { mediaOf } from "../shared/media";
import { Ext, type Row } from "./lib";

/** 再生プレイヤー。YouTube の動画は重いので、押すまでは画像だけを出す */
export function Player({ url, title }: { url: string; title?: string }) {
  const [on, start] = useState(false);
  const m = mediaOf(url);
  if (!m) return <p><Ext href={url}>{title || url}</Ext></p>;
  const name = `${title || "動画"}（${m.service}）`;
  const audio = typeof m.shape === "number";
  return (
    <figure className="player">
      {m.poster && !on
        ? <button type="button" className={`screen ${m.shape}`} aria-label={`${name}を再生`} onClick={() => start(true)}><img loading="lazy" decoding="async" referrerPolicy="no-referrer" src={m.poster} alt="" onError={(e) => { e.currentTarget.hidden = true; }} /><span aria-hidden>▶</span></button>
        // YouTube は、どのサイトに置かれたかが分からないと再生を断る。ページ全体の設定より広げ、サイト名だけを伝える
        : <iframe className={audio ? "" : `screen ${m.shape}`} height={audio ? (m.shape as number) : undefined} title={audio ? `${title || "音楽"}（${m.service}）` : name} loading="lazy" referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation allow-storage-access-by-user-activation"
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write" src={on ? `${m.src}&autoplay=1` : m.src} />}
      <figcaption>{title && <span>{title}</span>}<Ext href={m.url}>{m.service}で開く</Ext></figcaption>
    </figure>
  );
}
export const Players = ({ v }: { v: Row[] }) => <div className="players">{v.map((x) => <Player key={x.url} url={x.url} title={x.title} />)}</div>;
