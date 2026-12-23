import { applyD1Migrations } from "cloudflare:test";
import { env as rawEnv } from "cloudflare:workers";
import { newId, type Ctx, type Env, type Row } from "../src/core/base";
import { OPS } from "../src/core/ops";

export const env = rawEnv as unknown as Env & { MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
export const setup = () => applyD1Migrations(env.DB, env.MIGRATIONS);

export async function makeCtx(o: Partial<Ctx> = {}): Promise<Ctx> {
  const id = newId("usr");
  await env.DB.prepare("INSERT INTO users (id, iss, sub, name, can_create_database, created_at) VALUES (?,?,?,?,1,'')").bind(id, "t", id, "テスト").run();
  return { env, user: { id, name: "テスト", can_create_database: true }, actor: "human", via: "web", scopes: new Set(["read", "write", "schema", "destructive"]), ...o };
}
export const asAi = (c: Ctx, o: Partial<Ctx> = {}): Ctx => ({ ...c, actor: "ai", via: "mcp", ...o });
export const run = (c: Ctx, name: string, input: Row = {}): Promise<Row> => OPS.get(name)!.run(c, input);
export const pageFetch = (html: string, status = 200) => (async () => new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8" } })) as unknown as typeof fetch;

export async function mcu(c: Ctx): Promise<string> {
  const { database_id } = await run(c, "create_database", { name: "MCU辞典" });
  await run(c, "update_schema", {
    database_id,
    operations: [
      { op: "add_table", key: "works", name: "作品", fields: [
        { key: "released", name: "公開日", type: "date" }, { key: "media", name: "媒体", type: "select", config: { options: ["映画", "ドラマ"] } },
        { key: "phase", name: "フェーズ", type: "number", config: { integer: true } }, { key: "code", name: "型番", type: "text", config: { unique: true } }, { key: "plot", name: "あらすじ", type: "markdown" } ] },
      { op: "add_table", key: "chars", name: "キャラクター" },
      { op: "add_table", key: "people", name: "人物" },
      { op: "add_table", key: "casts", name: "出演", title_template: "{人物} / {キャラクター}（{作品}）" },
      { op: "add_relation", key: "cast_work", name: "作品", inverse_name: "出演者", from: "casts", to: "works", to_single: true },
      { op: "add_relation", key: "cast_char", name: "キャラクター", inverse_name: "演じた人", from: "casts", to: "chars", to_single: true },
      { op: "add_relation", key: "cast_person", name: "人物", inverse_name: "出演作", from: "casts", to: "people", to_single: true },
    ],
  });
  return database_id;
}
export async function music(c: Ctx): Promise<string> {
  const { database_id } = await run(c, "create_database", { name: "音楽事典" });
  await run(c, "update_schema", {
    database_id,
    operations: [
      { op: "add_table", key: "songs", name: "楽曲", fields: [{ key: "bpm", name: "BPM", type: "number" }] },
      { op: "add_table", key: "lives", name: "ライブ", fields: [{ key: "date", name: "開催日", type: "date" }] },
      { op: "add_relation", key: "setlist", name: "演奏曲", inverse_name: "演奏されたライブ", from: "lives", to: "songs", ordered: true, allow_duplicates: true, fields: [{ key: "encore", name: "アンコール", type: "boolean" }] },
    ],
  });
  return database_id;
}
