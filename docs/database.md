# データベースの設計

2026-12-25時点の実装。考え方は[spec.md](spec.md)の4章と5章、列の正本は[migrations/](../migrations/)にある。

## 保存先

| 保存先 | 名前 | 入れるもの |
| --- | --- | --- |
| D1（`DB`） | `database-builder` | 利用者、定義、レコード、出典、履歴のすべて。24テーブル |
| R2（`FILES`） | `database-builder` | 画像 `<データベースID>/<画像ID>`、夜間の控え `backups/<日付>/…` |
| KV（`OAUTH_KV`） | — | MCPのOAuth。中身はWorkers OAuth Providerが管理する |

全データベースを1つのD1に置く。利用者がテーブルやフィールドを足しても、D1の構造は変わらない。定義は`tables`、`fields`、`relation_types`の行に、値は`records.props`と`relations.props`のJSONに入る。

## 全体の関係

外部キー制約は張っていない。参照の正しさは、保存前に共通サービス（`src/core`）が確かめる。

```mermaid
erDiagram
    users ||--o{ members : ""
    databases ||--o{ members : ""
    databases ||--o{ invites : ""
    databases ||--o{ tables : ""
    tables ||--o{ fields : "table_id"
    relation_types ||--o{ fields : "relation_type_id"
    tables ||--o{ relation_types : "from / to"
    tables ||--o{ records : ""
    tables ||--o{ views : ""
    relation_types ||--o{ relations : ""
    records ||--o{ relations : "from / to"
    databases ||--o{ assets : ""
    databases ||--o{ sources : ""
    sources ||--o{ source_snapshots : ""
    source_snapshots ||--o{ citations : ""
    records ||--o{ citations : ""
    relations ||--o{ citations : ""
    records ||--o{ review_items : ""
    databases ||--o{ change_sets : ""
    change_sets ||--o{ changes : ""
    users ||--o{ user_notes : ""
    records ||--o{ user_notes : ""
    records ||--o{ page_fetches : ""
    records ||--o{ todo_skips : ""
    databases ||--o{ routine_runs : ""
```

## 共通の決まり

- **ID**：`接頭辞_`に、英小文字と数字16文字の乱数を付ける。名前を変えても変わらない。

  | 接頭辞 | 対象 | 接頭辞 | 対象 |
  | --- | --- | --- | --- |
  | `usr` | 利用者 | `view` | ビュー |
  | `db` | データベース | `ast` | 画像 |
  | `tbl` | テーブル | `src` / `snp` / `cit` | 出典 / 取得の記録 / 引用 |
  | `fld` | フィールド | `rev` | 要確認 |
  | `opt` | 選択肢（`fields.config`の中） | `cs` | 変更セット |
  | `rlt` | リレーションの定義 | `inv` | 招待 |
  | `rec` / `rel` | レコード / つながり | `mcp` | MCP接続 |
  | `rule` | ゴール（`settings.rules`の中） | `rtn` | ルーチン（`settings.routines`の中） |

- **日時**：`created_at`などはISO 8601のUTC文字列。`sessions`と`login_states`の`expires_at`だけはミリ秒の整数。
- **真偽値**：0か1の整数。
- **論理削除**：`deleted_at`があればごみ箱の中。対象は`databases`、`tables`、`relation_types`、`fields`、`records`、`relations`、`views`。
- **並び順**：`position`は実数。

## テーブル

列名の後の`?`は、NULLになりうることを表す。

### 利用者とログイン

| テーブル | 列 | 決まり |
| --- | --- | --- |
| `users` | `id`, `iss`, `sub`, `name`, `can_create_database`, `is_owner`, `created_at` | `(iss, sub)`で一意。`is_owner`（最初の管理者）は全体で1人だけ。メールアドレスは持たない |
| `sessions` | `id_hash`, `user_id`, `expires_at` | 画面のログイン。Cookieの値のSHA-256を持つ。30日 |
| `login_states` | `id_hash`, `data`, `expires_at` | ログイン途中のstate、nonce、PKCE、戻り先、招待ID。10分、1回限り |
| `mcp_connections` | `id`, `user_id`, `client_name`, `scopes`, `created_at`, `last_used_at?`, `revoked_at?` | `scopes`は空白区切り。呼び出しのたびに失効を確かめる |

### データベースと参加者

| テーブル | 列 | 決まり |
| --- | --- | --- |
| `databases` | `id`, `name`, `description`, `theme`, `settings`, `deleted_at?`, `revision`, `created_at`, `design`, `slug?` | `slug`は全体で一意。`revision`は書き込みごとに1進む。`settings`はルール（`guide`）、ゴール（`rules`）、ルーチン（`routines`）を持つ。ゴールの名前が`rules`なのは、以前の「完成の条件」の履歴と書き出しを読めるようにするため。ゴールの中の項目はIDで持つ |
| `members` | `database_id`, `user_id`, `role` | 主キーは`(database_id, user_id)`。`role`は`owner` / `editor` / `viewer` |
| `invites` | `id`, `database_id`, `role`, `token_hash`, `created_by`, `created_at`, `expires_at`, `used_by?`, `used_at?`, `revoked_at?` | `role`は`editor`か`viewer`だけ。リンクのトークンはハッシュだけを持つ |
| `user_notes` | `user_id`, `record_id`, `database_id`, `rating?`, `dates`, `memo`, `updated_at` | 主キーは`(user_id, record_id)`。`rating`は1〜5。履歴の対象外 |

### 定義

| テーブル | 列 | 決まり |
| --- | --- | --- |
| `tables` | `id`, `database_id`, `key`, `name`, `description`, `title_template?`, `autolink`, `position`, `deleted_at?` | `title_template`があれば、レコードのタイトルを自動で作る |
| `fields` | `id`, `database_id`, `table_id?`, `relation_type_id?`, `key`, `name`, `description`, `type`, `required`, `config`, `position`, `deleted_at?` | `table_id`と`relation_type_id`は、どちらか片方だけを持つ（CHECK制約） |
| `relation_types` | `id`, `database_id`, `key`, `from_table_id`, `to_table_id`, `name`, `inverse_name`, `to_single`, `from_single`, `ordered`, `allow_duplicates`, `required`, `position`, `deleted_at?` | `to_single`は起点の1件がつなげる相手を、`from_single`は相手の1件につながる起点を、1件までにする |
| `views` | `id`, `database_id`, `table_id`, `name`, `kind`, `config`, `position`, `deleted_at?` | `kind`は`table` / `card` / `list` / `shelf` / `rows` / `tiles` / `timeline` |

テーブルは1データベースに100個まで、フィールドは1テーブル（またはリレーション）に100個まで。

### 中身

| テーブル | 列 | 決まり |
| --- | --- | --- |
| `records` | `id`, `database_id`, `table_id`, `title`, `reading`, `aliases`, `summary`, `body`, `props`, `pins`, `origins`, `autolink`, `merged_into?`, `deleted_at?`, `version`, `search_text`, `created_at`, `updated_at` | `search_text`は派生データ。`merged_into`は統合先のID |
| `relations` | `id`, `database_id`, `relation_type_id`, `from_id`, `to_id`, `position`, `props`, `origins`, `deleted_at?`, `version`, `created_at` | `position`は起点から見た並び。曲順など |
| `assets` | `id`, `database_id`, `mime_type`, `size`, `source_url?`, `created_at` | 画像の本体はR2にある。URLのまま持つ画像は入らない |

### 出典と要確認

| テーブル | 列 | 決まり |
| --- | --- | --- |
| `sources` | `id`, `database_id`, `url?`, `title`, `trust`, `created_at` | `trust`は`official` / `general` / `personal`。同じURLは1件にまとめる |
| `source_snapshots` | `id`, `source_id`, `fetched_at`, `content_hash?`, `fetched_by`, `error?` | 取得ごとに1行。ページの本文は持たない。`fetched_by`は経路（`web` / `mcp`） |
| `citations` | `id`, `database_id`, `source_id`, `snapshot_id`, `change_set_id`, `record_id?`, `relation_id?`, `target_key`, `quote`, `value?`, `verification`, `adopted`, `created_at` | `target_key`はフィールドID、`title`などの共通属性、つながり自体なら`_`。`verification`は`verified` / `unverified` / `mismatch` |
| `review_items` | `id`, `database_id`, `record_id?`, `relation_id?`, `target_key?`, `kind`, `detail`, `change_set_id?`, `created_at`, `resolved_at?`, `resolved_by?` | `kind`は`maybe_duplicate` / `name_only` / `unverified` / `value_conflict` / `field_candidate`。未入力の必須項目は保存せず、一覧を開いたときに調べる |
| `page_fetches` | `record_id`, `field_id`, `database_id`, `url`, `status`, `error?`, `fetched_at` | 主キーは`(record_id, field_id)`。`status`は`found` / `blocked` / `none` / `refused` / `failed`。URL先から画像を埋めた最後の結果。履歴と書き出しの対象外 |
| `todo_skips` | `database_id`, `rule_id`, `record_id`, `reason`, `user_id`, `created_at` | 主キーは`(database_id, rule_id, record_id)`。ゴールの対象から外したレコードと理由。`rule_id`はゴールのID。履歴の対象外。書き出しには含める |
| `routine_runs` | `database_id`, `routine_id`, `done_at`, `note`, `user_id` | 主キーは`(database_id, routine_id)`。ルーチンの最後の実行。履歴の対象外。書き出しには含める |
| `top_cache` | `database_id`, `revision`, `day`, `version`, `page` | 主キーは`database_id`。トップの計算結果の控え。消しても作り直される。履歴と書き出しの対象外 |

### 履歴

| テーブル | 列 | 決まり |
| --- | --- | --- |
| `change_sets` | `id`, `database_id`, `user_id`, `mcp_connection_id?`, `actor`, `via`, `summary`, `source_id?`, `idempotency_key?`, `result?`, `reverts?`, `created_at` | `actor`は`human` / `ai` / `import`、`via`は`web` / `mcp`。`(user_id, idempotency_key)`で一意 |
| `changes` | `id`（連番）, `change_set_id`, `database_id`, `target_type`, `target_id`, `before?`, `after` | 変わった項目だけを持つ。`before`がNULLなら新規作成 |

`changes`の`target_type`は`database` / `table` / `field` / `relation_type` / `record` / `relation` / `view`。`props`、`origins`、`design`、`settings`は、`props.fld_…`のように項目ごとに分けて記録する。これにより値1つだけを取り消せる。

## 索引

| テーブル | 索引 |
| --- | --- |
| `users` | 一意 `(iss, sub)`、一意 `(is_owner)`（1の行だけ） |
| `databases` | 一意 `(slug)` |
| `members` | `(user_id)` |
| `invites` | `(database_id)`、一意 `(token_hash)` |
| `tables`、`fields`、`relation_types`、`views`、`assets` | `(database_id)` |
| `records` | `(database_id, table_id, deleted_at, title)`、`(merged_into)`（統合された行だけ） |
| `relations` | `(from_id, relation_type_id)`、`(to_id, relation_type_id)`、`(database_id)` |
| `sources` | `(database_id, url)` |
| `source_snapshots` | `(source_id)` |
| `citations` | `(record_id)`、`(relation_id)`、`(source_id)`、`(change_set_id)` |
| `review_items` | `(database_id, resolved_at)` |
| `change_sets` | `(database_id, created_at)`、一意 `(user_id, idempotency_key)`（キーがある行だけ） |
| `changes` | `(change_set_id)`、`(target_id)` |
| `user_notes` | `(database_id, user_id)`、`(record_id)` |
| `page_fetches` | `(database_id)` |

フィールドごとの索引はない。絞り込みと並べ替えは`json_extract(props, …)`、検索は`instr(search_text, …)`で行う。

## JSONの形

### `props`（`records`、`relations`）

キーはフィールドID。未入力の項目はキーを持たない。

| 型 | 保存する値 | `config`で使う項目 |
| --- | --- | --- |
| `text` | 文字列 | `max_length`（既定500）、`unique` |
| `markdown` | 文字列（20万文字まで） | — |
| `number` | 数値 | `integer`、`unit`、`min`、`max` |
| `duration` | 秒数の整数 | — |
| `date` | `{"value": "2020-04", "precision": "month"}`。`precision`は`year` / `month` / `day` | — |
| `datetime` | `{"value": "2026-12-23T18:00", "tz": "Asia/Tokyo", "utc": "2026-12-23T09:00:00.000Z"}` | `timezone`（既定は`Asia/Tokyo`） |
| `boolean` | `true` / `false` | `true_label`、`false_label` |
| `select` | 選択肢IDの配列。1つだけ選ぶ設定でも配列 | `options`（`[{"id": "opt_…", "name": "…"}]`）、`multiple` |
| `url` | 文字列 | `unique` |
| `image` | `[{"asset": "ast_…", "alt": ""}]`、または`[{"url": "https://…", "alt": ""}]` | `multiple`、`fill_from`（取得元の`url`型のフィールドID） |
| `media` | `[{"url": "https://…", "title": "曲名"}]`。30件まで。`title`は省略できる。URLは決まった形に直して保存する | — |
| `location` | `{"lat": 34.9949, "lng": 135.785, "address": "…"}`。`address`は省略できる | — |

どの型にも`spoiler`（ネタバレ扱い）を付けられる。型ごとの検証と変換は`src/core/fieldtypes.ts`にある。

### `origins`（`records`、`relations`）

今の値を誰が入れたか。キーは`title`などの共通属性かフィールドID。つながり自体は`_`。

```json
{"title": {"by": "human", "cs": "cs_…"}, "fld_…": {"by": "import", "cs": "cs_…", "s": "src_…"}}
```

`by`は`human` / `ai` / `import`、`cs`は変更セット、`s`は出典。`by`が`human`の値は、AIと取り込みでは変えられない。

### `aliases`と`pins`（`records`）

```json
[{"name": "別名", "autolink": true}]
[{"field": "body", "surface": "アイアンマン", "manual": true, "to": "rec_…", "by": "save"}]
```

`pins`は、文章の中の表記からリンク先への対応。`field`は`body`、`summary`、フィールドIDのどれか、`surface`は正規化した表記、`manual`は`[[ ]]`のリンクかどうか。`by`は`human` / `ai` / `save`（保存時に自動で固定）。

### `settings`（`databases`）

運用の設定。キー単位で履歴に残り、所有者だけが変えられる。検証は`src/core/guide.ts`にある。

| キー | 中身 |
| --- | --- |
| `guide` | ルールの文章 |
| `rules` | ゴールの配列。`id`、`name`、`table_id`、`filters?`、`require`（`summary`などの共通属性、フィールドID、`<リレーションID>:out`か`:in`）、`how?`（進め方） |
| `routines` | ルーチンの配列。`id`、`name`、`steps`（手順） |

ルーチンの最後の実行は`routine_runs`、ゴールの対象から外したレコードは`todo_skips`に持つ。

### `theme`と`design`（`databases`）

`theme`は`accent`、`icon`、`font`、`paper`、`heading`、`heading_font`、`radius`、`density`を持つ。`design`は次のキーごとに値を持ち、キー単位で履歴に残る。

| キー | 中身 |
| --- | --- |
| `menu` | 上部のメニュー（テーブル、ビュー、レコードのどれかと呼び名） |
| `top` | トップの部品の並び |
| `page.<テーブルID>` | 詳細ページの構成。色分けの項目、見出し、本文・脇・下の段、タブ、隠す項目 |
| `colors.<フィールドID>` | 選択肢IDごとの色 |

`design`と`views.config`の中でも、テーブル、フィールド、リレーション、選択肢、レコードはIDで指す。画面とMCPには名前へ変換して見せる（`src/core/design.ts`）。

## 書き込みの流れ

レコード、定義、見せ方の変更は`runTx`（`src/core/tx.ts`）を通る。

1. 定義と`databases.revision`を同じ時点で読む。
2. 変更をメモリー上で組み立て、制約（両端のテーブル、単一、重複）を確かめる。
3. 差分から、本体の更新、`change_sets`、`changes`、出典などの書き込みを作る。
4. 1回の`batch()`で確定する。先頭の文は、`revision`が読んだ時と同じなら1進め、違えばNULLを入れて制約違反を起こし、全体を取り消す。
5. `revision`が食い違ったら、読み直して6回まで試す。それでも通らなければ`busy`を返す。

- `records`と`relations`の`version`は更新のたびに1進む。つながりだけを変えたときも、起点側のレコードの`version`を進める。
- `search_text`はレコードの保存時に作る。タイトル、ふりがな、別名、短い説明、本文、フィールドの値を、正規化してつなげたもの。
- 1レコードの大きさは、およそ1.9MB以内に制限する。

`runTx`を通らず、履歴に残らない書き込みは次のとおり：ログイン、MCP接続、参加者と招待、個人の記録、データベースの新規作成と読み込み（作成後の変更は残る）、画像の保存、出典の題名と信頼度の修正、要確認を済みにする操作、URL先を見に行った結果、ゴールの対象からの除外、ルーチンの実行の記録、完全削除（件数の記録だけを残す）。

## 読むときに計算するもの

保存せず、開くたびに計算する：本文のリンク、バックリンク、つながりの件数、「6/8公演」のような回数、絞り込みの件数、比較の表、未入力の必須項目、ゴールまでのタスク。

自動リンクの用語辞書は、`revision`ごとにWorkerのメモリーに置く。

トップの計算結果だけは`top_cache`に控える。`revision`、日付（日本時間）、公開した版がすべて今と同じときだけ使うので、書き込みの直後に古い内容は出ない。役割の確認は、控えを使うときも毎回行う。

## 削除

| 操作 | D1 | R2 |
| --- | --- | --- |
| 削除 | `deleted_at`を入れる。つながりの行は残り、画面から隠れる | 変えない |
| 統合 | 消える側に`deleted_at`と`merged_into`を入れる。つながりは残す側へ付け替え、IDで開くと残した側へ移る | 変えない |
| 完全削除（ごみ箱から） | 本体、つながり、履歴、引用、要確認、個人の記録、URL先を見に行った結果、ゴールの対象外の記録を消す。フィールドなら、残るレコードと履歴からもその値を取り除く | どこからも参照されない画像を消す |
| データベースの完全削除 | そのデータベースの行をすべて消す | 画像をすべて消す |

完全削除をしても、夜間の控えとTime Travelには、保存期間が過ぎるまで残る。

## 控えと書き出し

- **夜間**：毎日18:17（UTC。日本時間の3:17）に、ごみ箱にないデータベースをそれぞれ`backups/<日付>/<データベースID>.json`へ書き出し、60日を過ぎたものを消す。個人の記録は`user_notes.json`に分ける。同じ処理で、期限切れの`sessions`と`login_states`も消す。
- **書き出しの形式**：`{"format": "database-builder", "version": 1, …}`。定義、レコード、つながり、ビュー、見せ方、運用（対象外の理由と、ルーチンの最後の実行も）、画像の情報、出典、引用を含む。含まないのは、履歴、要確認、URL先を見に行った結果、参加者、招待、ごみ箱の中身、URLの名前（`slug`）。画面と MCP からの書き出しには、本人の個人の記録だけを添える。
- **読み込み**：IDを振り直し（ゴールとルーチンのIDは、データベースの中だけで使うのでそのまま）、新しいデータベースとして作る。ZIPには画像の本体が入り、JSONには入らない。

復元の手順は[README](../README.md#復元)にある。

## マイグレーション

| ファイル | 内容 |
| --- | --- |
| `0001_init.sql` | 基本の19テーブル |
| `0002_design.sql` | `databases.design` |
| `0003_sharing.sql` | `invites`、`user_notes` |
| `0004_slug.sql` | `databases.slug` |
| `0005_page_fetches.sql` | `page_fetches` |
| `0006_todo_skips.sql` | `todo_skips` |
| `0007_merged_index.sql` | `records.merged_into`の部分索引。詳細を開くたびの全件の読み通しをなくす |
| `0008_routine_runs.sql` | `routine_runs` |
| `0009_top_cache.sql` | `top_cache` |

列を足すときは、マイグレーションのほかに次も直す：`src/core/tx.ts`の`ENTITIES`（履歴と取り消し）、`src/core/portable.ts`の`TABLES`（書き出し）、`src/core/purge.ts`（完全削除）、この文書。
