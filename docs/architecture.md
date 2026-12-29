# 実装の構成

2026-12-25時点の実装。何を作るかは[spec.md](spec.md)、データの持ち方は[database.md](database.md)、選んだ理由は[decisions/](decisions/)にある。

## コードの地図

```mermaid
flowchart LR
    web["src/web<br>画面（React）"] -->|"/api/op/…"| worker
    ai["AIクライアント"] -->|"/mcp"| worker
    worker["src/worker<br>HTTP、ログイン、MCP"] --> ops["src/core/ops.ts<br>操作の一覧"]
    ops --> core["src/core<br>検証、保存、履歴、ページの組み立て"]
    core --> store[("D1 / R2")]
    shared["src/shared<br>リンク、正規化、貼り付け"] -.-> web
    shared -.-> core
```

| 場所 | 役割 |
| --- | --- |
| `src/core/ops.ts` | すべての操作の定義。入力の形、必要な権限と役割、処理を1か所に書く |
| `src/core/base.ts` | 共通の型、エラー、ID、役割の確認、ホスト名の扱い |
| `src/core/tx.ts` | 定義の読み込み、変更の組み立て、`revision`による競合の検出、履歴の記録 |
| `src/core/schema.ts`、`fieldtypes.ts`、`titles.ts` | 定義の変更、型ごとの検証と変換、タイトルの自動生成 |
| `src/core/records.ts` | レコードとつながりの読み書き、検索、絞り込み、統合、バックリンク |
| `src/core/import.ts`、`fetch.ts` | 出典つきの取り込み、安全なURL取得と引用の照合 |
| `src/core/fill.ts` | URL先の`og:image`から画像の項目を埋める |
| `src/core/guide.ts` | 運用（ルール、ゴール、ルーチン）。ゴールまでのタスクを数える |
| `src/core/history.ts`、`purge.ts`、`portable.ts` | 履歴と取り消し、完全削除、書き出しと読み込み |
| `src/core/design.ts`、`page.ts`、`compare.ts`、`tree.ts` | 見せ方の設定、閲覧ページの組み立て、並びの比較、返信のツリー |
| `src/core/topcache.ts` | トップの計算結果の控え |
| `src/core/members.ts`、`notes.ts`、`table.ts` | 参加者と招待、個人の記録、表としての読み書き |
| `src/worker/index.ts` | HTTPの入口、画面のHTML、画像の配信、夜間の処理 |
| `src/worker/auth.ts`、`users.ts` | wagaya-authでのログイン、OAuthゲートウェイ、使える人の判定 |
| `src/worker/mcp.ts` | 操作の一覧からMCPツールを作る。AIに最初に渡す説明（`instructions`）もここにある |
| `src/worker/pages.ts` | Reactを使わない画面（招待、接続の許可など）のHTML |
| `src/shared` | 画面とサーバーの両方で使う処理。自動リンク、文字の正規化、貼り付けの解析、画面のURLの解釈、再生できるサービスのURLの見分け |
| `src/web` | 画面。`main.tsx`が入口、`view.tsx`と`page.tsx`が閲覧、`editing.tsx`から先が編集（別ファイルに分けて後から読む）。`data.ts`は通信と先読みの控え、`player.tsx`は音楽と動画のプレイヤー、`guide.tsx`は運用の画面。`diagram.ts`は本文のMermaidを図にする（図があるときだけ読み込む） |

閲覧ページの中身は`page.ts`がサーバーで組み立てる。画面はそれを描き、MCPの`preview_page`は同じものを文章にして返す。

## 操作の共通の流れ

`ops.ts`の`op({…})`で定義した操作は、画面からは`POST /api/op/<名前>`、AIからは同じ名前のMCPツールとして呼べる。どちらも次の順に確かめる。

1. `webOnly`の操作なら、画面からの呼び出しか
2. 接続が、必要な範囲（`read` / `write` / `schema` / `destructive`）を持つか。画面は全部を持つ
3. 入力の形が正しいか（zod）
4. データベースでの役割が足りるか。指定がなければ、`read`は閲覧者以上、それ以外は編集者以上

`database_id`には、IDのほかにURLの名前（`lisa`など）も使える。参加していないデータベースは、存在しないときと同じ「見つかりません」を返す。

## 操作の一覧

### 画面とMCPの両方

| 範囲 | 操作 |
| --- | --- |
| `read` | `list_databases`、`get_schema`、`get_todo`、`search_records`、`query_view`、`get_records`、`match_titles`、`list_trash`、`get_my_notes`、`list_sources`、`list_review_items`、`get_design`、`preview_page`、`list_changes`、`export_database`、`search_address`（編集者以上） |
| `write` | `write_records`、`merge_records`、`restore_items`、`import_with_sources`、`adopt_citation`、`add_citation`、`update_source`、`resolve_review_items`、`add_image`、`fill_from_url`、`skip_todo`、`finish_routine`、`update_views`、`update_design`、`revert_changes`、`write_my_note`（閲覧者も可） |
| `schema` | `create_database`と`import_database`（管理者だけ）、`update_database`（URLの名前は所有者だけ）、`update_schema`、`update_guide`と`restore_database`（所有者だけ） |
| `destructive` | `delete_records`、`delete_schema_items`、`delete_database`（所有者だけ） |

`restore_items`と`revert_changes`で定義を戻すときは、`schema`の範囲も要る。

### 画面だけ

| 目的 | 操作 |
| --- | --- |
| 表示 | `load_page`、`render_markdown` |
| 表の一括編集とCSV | `read_table`、`write_table` |
| 参加者と招待 | `list_members`、`create_invite`、`revoke_invite`、`update_member`、`remove_member`、`leave_database` |
| サービス権限（システム管理者だけ） | `list_users`、`set_admin` |
| 項目の完全削除（DB 管理者） | `purge_items` |
| DB の完全削除（システム管理者） | `purge_database` |

### 1回の呼び出しの上限

| 対象 | 上限 |
| --- | --- |
| `write_records`、`delete_records` | 200件 |
| `write_records`の1件あたりのつながり | 300件 |
| `write_table` | 300行 |
| `match_titles` | 300件 |
| `search_records`、`query_view` | 1ページ200件（既定50件） |
| `get_records` | 50件 |
| `get_todo` | 50件（既定20件） |
| `skip_todo` | 200件 |
| ルール、ゴール、ルーチン | 1万文字、20個（進め方は3,000文字）、20個（手順は5,000文字） |
| `media`型の項目 | 1つの項目に30件 |
| 画像 | 10MB。PNG、JPEG、WebP、GIF、AVIF |
| 書き出しのZIP | 画像の合計60MB |
| 読み込むファイル | 70MB |
| MCPの`export_database` | JSONで約80万文字。超えるときは画面から書き出す |
| `fill_from_url` | 15件。20秒を過ぎたら新しいページは開かない |
| 取り込むページの取得 | 4MB、12秒、リダイレクト5回 |

## HTTPの経路

| 経路 | 内容 |
| --- | --- |
| `POST /api/op/<名前>` | 操作の呼び出し |
| `GET /api/me` | 利用者、MCPのURL、受け付けるホスト名、URLの名前の対応 |
| `GET /api/connections`、`PATCH` / `DELETE /api/connections/<ID>` | MCP接続の一覧、範囲を狭める、失効 |
| `POST /api/files/<データベースID>` | 画像の保存（編集者以上） |
| `GET /files/<データベースID>/<画像ID>` | 画像の配信（閲覧者以上） |
| `GET /api/export/<データベースID>`、`POST /api/import` | ZIPの書き出しと読み込み |
| `/auth/login`、`/auth/callback`、`POST /auth/logout` | 画面のログイン |
| `/invite/<トークン>` | 招待の受け取り |
| `/authorize`、`/oauth/callback`、`/token`、`/register`、`/mcp` | MCPのOAuthと接続先。`GET /mcp` をブラウザーで直接開いた場合だけ接続案内を返す |
| それ以外 | 画面のHTML。最初の表示に要るデータを添える |

ログイン前でも、画面の枠だけのHTMLは返る。データはAPIが`401`で断る。`/mcp` の案内は HTML を受け付けるブラウザーの通常の文書遷移に限り、認証・MCPヘッダーのあるリクエストと Streamable HTTP の GET/POST はこれまでどおり OAuth プロバイダーへ渡す。案内には個別データや接続状態を含めず、URL は設定された現在のオリジンから作る。

## 画面のURL

| URL | 画面 |
| --- | --- |
| `/` | データベースの一覧 |
| `/mcp` | ブラウザー向けのMCP接続案内（サーバーURL、接続手順） |
| `/account`、`/admins` | 接続済みAIの管理（権限の縮小・失効）、管理者 |
| `/<名前かID>` | トップ。以前の形の`/d/<名前かID>`も受け、今の形に直す |
| `/…/t/<テーブル>` | 一覧。`v`ビュー、`k`形、`q`検索語、`f`絞り込み、`o`と`s`並び順 |
| `/…/r/<レコードID>` | 詳細。`tab`で選んだタブ |
| `/…/search`、`/notes`、`/members` | 検索、自分の記録、参加者 |
| `/…/edit/…` | 編集。`t/<テーブル>`、`r/<ID>`、`new/<テーブル>`、`schema`、`design`、`views`、`guide`（運用）、`review`、`sources`、`history`、`trash`、`settings` |

## 設定値

| 名前 | 置き場所 | 内容 |
| --- | --- | --- |
| `APP_ORIGIN` | `wrangler.jsonc` | 主なURL |
| `ALT_ORIGINS` | `wrangler.jsonc` | ほかに受け付けるURL。空白区切り |
| `WAGAYA_ISSUER`、`WAGAYA_CLIENT_ID` | `wrangler.jsonc` | ログインの接続先 |
| `VERSION` | `wrangler.jsonc` | 公開した版のID。Cloudflareが入れる |
| `WAGAYA_CLIENT_SECRET`、`OWNER_EMAIL` | Workerのシークレット | gitに入れない |
| `DEV_LOGIN` | 手元の`.dev.vars` | `localhost`でだけ働く開発用ログイン |

## テスト

`npm run check`が、型検査、lint、テスト、ビルドを順に行う。CIも同じものを使う。テストはWorkersの実行環境で、手元のD1、R2、KVを使って動く。

| ファイル | 主な内容 |
| --- | --- |
| `core.test.ts` | 構造、つながり、検索、履歴、取り込み、権限、書き出し |
| `design.test.ts`、`compare.test.ts`、`tree.test.ts` | 見せ方、一覧、トップ、件数、ネタバレ、比較の表、返信のツリー |
| `sharing.test.ts` | 招待、役割、個人の記録、完全削除、表の一括入力 |
| `worker.test.ts` | ログイン、ホスト名、画像、夜間の書き出し、5,000件での速さ |
| `links.test.ts`、`image.test.ts`、`slug.test.ts` | 自動リンク、画像、URLの名前 |
| `linked.test.ts`、`magazine.test.ts` | 一覧の中のつながる相手の並べ替え、記事向きの見せ方 |
| `fill.test.ts`、`media.test.ts` | URL先からの画像の登録、音楽と動画のURLとプレイヤー |
| `guide.test.ts` | ルール、ゴールとタスク、ルーチン |

操作を足すときは、`ops.ts`の定義、画面、テスト、SPECの8.3とこの一覧をそろえる。
