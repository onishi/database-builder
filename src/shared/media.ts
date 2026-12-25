/** 再生できるサービスのURLを見分けて、共有用の短いURLと、埋め込む先に直す。知らないURLなら undefined */
export interface Media {
  service: string;
  /** 余計な印を落とした、人に渡せるURL */
  url: string;
  /** 埋め込む先 */
  src: string;
  /** video 横長の動画、short 縦長の動画、数値は音楽プレイヤーの高さ */
  shape: "video" | "short" | number;
  /** 押すまで読み込まないときに見せる画像 */
  poster?: string;
}

/** 埋め込みを許す先。画面の Content-Security-Policy にもこの一覧を使う */
export const MEDIA_ORIGINS = ["https://www.youtube-nocookie.com", "https://embed.music.apple.com", "https://open.spotify.com", "https://embed.nicovideo.jp"];
export const MEDIA_SERVICES = "YouTube、Apple Music、Spotify、ニコニコ動画";

const seconds = (t: string | null): number => {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t ?? "");
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
};

function youtube(u: URL): Media | undefined {
  const path = u.pathname.split("/").filter(Boolean);
  const short = path[0] === "shorts";
  const id = u.hostname === "youtu.be" ? path[0] : path[0] === "watch" ? u.searchParams.get("v") : short || ["embed", "live", "v"].includes(path[0]) ? path[1] : null;
  if (id && id !== "videoseries" && /^[\w-]{11}$/.test(id)) {
    const at = seconds(u.searchParams.get("t") ?? u.searchParams.get("start"));
    return {
      service: "YouTube", url: short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}${at ? `&t=${at}s` : ""}`,
      src: `${MEDIA_ORIGINS[0]}/embed/${id}?playsinline=1${at ? `&start=${at}` : ""}`, shape: short ? "short" : "video", poster: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    };
  }
  const list = u.searchParams.get("list");
  if (!list || !/^(PL|OLAK5uy_|UU|FL)[\w-]{8,}$/.test(list)) return;
  return { service: "YouTube", url: `https://www.youtube.com/playlist?list=${list}`, src: `${MEDIA_ORIGINS[0]}/embed/videoseries?list=${list}`, shape: "video" };
}

function apple(u: URL): Media | undefined {
  const m = /^\/([a-z]{2})\/(album|playlist|song|music-video)\/(?:[^/]+\/)?((?:pl\.)?[\w.-]+)\/?$/.exec(u.pathname);
  if (!m) return;
  const track = m[2] === "album" && /^\d+$/.test(u.searchParams.get("i") ?? "") ? `?i=${u.searchParams.get("i")}` : "";
  const path = `${u.pathname.replace(/\/$/, "")}${track}`;
  return { service: "Apple Music", url: `https://music.apple.com${path}`, src: `${MEDIA_ORIGINS[1]}${path}`, shape: m[2] === "music-video" ? "video" : track || m[2] === "song" ? 175 : 450 };
}

function spotify(u: URL): Media | undefined {
  const m = /^\/(?:intl-[\w-]+\/)?(?:embed\/)?(track|album|playlist|artist|episode|show)\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname);
  return m ? { service: "Spotify", url: `https://open.spotify.com/${m[1]}/${m[2]}`, src: `${MEDIA_ORIGINS[2]}/embed/${m[1]}/${m[2]}`, shape: ["track", "episode"].includes(m[1]) ? 152 : 352 } : undefined;
}

function niconico(u: URL): Media | undefined {
  const id = /^\/(?:watch\/)?((?:sm|nm|so)?\d+)\/?$/.exec(u.pathname)?.[1];
  return id ? { service: "ニコニコ動画", url: `https://www.nicovideo.jp/watch/${id}`, src: `${MEDIA_ORIGINS[3]}/watch/${id}`, shape: "video" } : undefined;
}

const HOSTS: Record<string, (u: URL) => Media | undefined> = {
  "youtube.com": youtube, "m.youtube.com": youtube, "music.youtube.com": youtube, "youtube-nocookie.com": youtube, "youtu.be": youtube,
  "music.apple.com": apple, "embed.music.apple.com": apple, "open.spotify.com": spotify,
  "nicovideo.jp": niconico, "sp.nicovideo.jp": niconico, "embed.nicovideo.jp": niconico, "nico.ms": niconico,
};

export function mediaOf(raw: string): Media | undefined {
  const u = URL.parse(raw.trim());
  return u && /^https?:$/.test(u.protocol) && !u.port && !u.username ? HOSTS[u.hostname.replace(/^www\./, "")]?.(u) : undefined;
}
