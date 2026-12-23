import { useState } from "react";
import { mapUrl, op, useDb, type Row } from "./lib";

/** 地理院タイルは日本の外を細かく描かないので、範囲外では地図を出さずリンクだけにする */
const inJapan = (v: Row) => v.lat > 20 && v.lat < 46.5 && v.lng > 122 && v.lng < 154.5;
const W = 256;

/** 1地点の小さな地図。onPick があれば、押した場所にピンを動かせる */
export function MapView({ v, label, onPick }: { v: Row; label?: string; onPick?: (p: { lat: number; lng: number }) => void }) {
  const [z, setZ] = useState(15);
  const n = 2 ** z;
  const x = ((v.lng + 180) / 360) * n;
  const y = ((1 - Math.asinh(Math.tan((v.lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const tiles = [];
  for (let i = -3; i <= 3; i++) for (let j = -1; j <= 1; j++) tiles.push([Math.floor(x) + i, Math.floor(y) + j]);
  return (
    <figure style={{ margin: 0 }}>
      {inJapan(v) && <div className="map" style={onPick && { cursor: "crosshair" }} onClick={onPick && ((e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const [px, py] = [x + (e.clientX - r.left - r.width / 2) / W, y + (e.clientY - r.top - r.height / 2) / W];
        onPick({ lat: Math.round(((Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / n))) * 180) / Math.PI) * 1e6) / 1e6, lng: Math.round(((px / n) * 360 - 180) * 1e6) / 1e6 });
      })}>{tiles.map(([tx, ty]) => <img key={`${z},${tx},${ty}`} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" src={`https://cyberjapandata.gsi.go.jp/xyz/std/${z}/${tx}/${ty}.png`} style={{ left: `calc(50% + ${(tx - x) * W}px)`, top: `calc(50% + ${(ty - y) * W}px)` }} />)}<i role="img" aria-label="この場所" />
        <span className="zoom"><button type="button" aria-label="地図を拡大" disabled={z >= 18} onClick={(e) => (e.stopPropagation(), setZ(z + 1))}>＋</button><button type="button" aria-label="地図を縮小" disabled={z <= 9} onClick={(e) => (e.stopPropagation(), setZ(z - 1))}>−</button></span>
        <small><a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>地理院タイル</a></small></div>}
      <figcaption><small>{label && `${label}：`}<a href={mapUrl(v)} target="_blank" rel="noopener noreferrer">{v.address || `${v.lat}, ${v.lng}`}</a></small></figcaption>
    </figure>
  );
}

/** 住所で探すか、座標を貼るか、地図を押して決める */
export function LocationInput({ id, v, set }: { id: string; v: any; set: (v: any) => void }) {
  const db = useDb();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Row[] | null>(null);
  const [msg, setMsg] = useState("");
  const find = async () => {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,、\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q.normalize("NFKC"));
    setMsg("");
    if (m) { set({ lat: Number(m[1]), lng: Number(m[2]), address: v?.address ?? "" }); setQ(""); return; }
    if (q.trim().length < 2) return;
    try { const r = await op("search_address", { database_id: db.id, query: q }); setHits(r.places); if (!r.places.length) setMsg("見つかりません。住所を短くするか、座標を貼り付けてください。"); } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <div className="loc" id={id}>
      {v && <><MapView v={v} onPick={(p) => set({ ...v, ...p })} /><div className="rowline"><input aria-label="場所の表示名" placeholder="表示名（住所や会場名）" value={v.address ?? ""} onChange={(e) => set({ ...v, address: e.target.value })} /><button type="button" onClick={() => set("")}>消す</button></div></>}
      <div className="rowline"><input aria-label="住所か座標" placeholder="住所、または 34.6893,135.5262" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void find(); } }} /><button type="button" onClick={find}>探す</button></div>
      {msg && <p className="hint err">{msg}</p>}
      {hits && hits.length > 0 && <ul className="picks">{hits.map((h, i) => <li key={i}><button type="button" onClick={() => { set({ lat: h.lat, lng: h.lng, address: h.address }); setHits(null); setQ(""); }}>{h.address}</button></li>)}</ul>}
      <p className="hint">住所は国土地理院の検索に、地図を見ると場所が地図の配信元に送られます。自宅など、知られたくない場所は登録しないでください。{v && "地図を押すと、ピンが動きます。"}</p>
    </div>
  );
}
