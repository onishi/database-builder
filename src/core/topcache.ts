/**
 * トップの計算結果の控え。順位表や集計は、書き込みがない限り同じ結果になるので、毎回は計算しない。
 * 中身は参加者の誰が見ても同じもの。見てよい人かどうかは、控えの有無によらず、操作の入口（ops.ts）で毎回確かめる。
 */
import { waitUntil } from "cloudflare:workers";
import type { Env, Row } from "./base";
import type { Schema } from "./tx";

/** 日本時間の今日。「新しいもの」や「最近30日」は、書き込みがなくても日付が変われば変わる */
export const today = (): string => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
/** 部品の形が変わったあとに、前の版が作った控えを使わない */
const versionOf = (env: Env): string => env.VERSION?.id ?? "";
/** D1の1行の上限（2MB）に余裕を持たせる */
const MAX = 500_000;

/** 今の revision と日付のもの。なければ undefined */
export async function cachedTop(env: Env, databaseId: string, day: string): Promise<Row | undefined> {
  const r = await env.DB.prepare("SELECT c.page FROM top_cache c JOIN databases d ON d.id = c.database_id AND d.revision = c.revision WHERE c.database_id = ? AND c.day = ? AND c.version = ?")
    .bind(databaseId, day, versionOf(env)).first<{ page: string }>();
  return r ? JSON.parse(r.page) : undefined;
}

/** 応答を待たせずに控える。計算している間に書き込みがあれば、古いものを残さないよう何もしない */
export function keepTop(env: Env, s: Schema, day: string, page: Row): void {
  const text = JSON.stringify(page);
  if (text.length > MAX) return;
  waitUntil(
    env.DB.prepare("INSERT INTO top_cache (database_id, revision, day, version, page) SELECT id, revision, ?, ?, ? FROM databases WHERE id = ? AND revision = ? ON CONFLICT (database_id) DO UPDATE SET revision = excluded.revision, day = excluded.day, version = excluded.version, page = excluded.page")
      .bind(day, versionOf(env), text, s.database.id, s.database.revision).run().catch((e) => console.error("top_cache", e)),
  );
}
