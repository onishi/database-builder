# database-builder

趣味の題材を、つながりのあるデータベースとWikiとして育てるサービス。人は画面から、AIはMCPから、同じデータを編集する。

- 本番：https://db.wagaya.org （MCPは`/mcp`）。以前の https://database-builder.wagaya.workers.dev も同じデータで使える

| 文書 | 内容 |
| --- | --- |
| [docs/spec.md](docs/spec.md) | 仕様。何を、どういう決まりで作るか |
| [docs/database.md](docs/database.md) | データベースの設計。テーブル、索引、JSONの形、書き込みと削除の流れ |
| [docs/architecture.md](docs/architecture.md) | 実装の構成。コードの地図、操作とMCPツールの一覧、URL、設定値 |
| [docs/roadmap.md](docs/roadmap.md) | 開発計画と、今の状況 |
| [docs/decisions/](docs/decisions/) | 選んだ理由と、確認の記録 |

## 開発

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev      # http://localhost:8787 。開発用ログインで入れる
npm run check    # 型検査、lint、テスト、ビルド
```

画面を直したら`npm run build`で`dist`を更新する。

## 本番への反映

```sh
npm run db:migrate   # マイグレーションがあるときだけ。先にTime Travelの地点を表示する
npm run deploy
```

シークレットは`OWNER_EMAIL`と`WAGAYA_CLIENT_SECRET`。

## 復元

- 全体を戻す：`npx wrangler d1 time-travel restore database-builder --timestamp=<日時>`
- 1つだけ戻す：毎日R2の`backups/<日付>/<データベースID>.json`に書き出している。取り出して、ホームの「書き出しから作る」で読み込む。別のデータベースとして追加される。画像は含まないため、画像も残すなら設定画面のZIPを使う
