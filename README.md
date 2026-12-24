# database-builder

趣味の題材を、つながりのあるデータベースとWikiとして育てるサービス。人は画面から、AIはMCPから、同じデータを編集する。

- 本番：https://db.wagaya.org （MCPは`/mcp`）。以前の https://database-builder.wagaya.workers.dev も同じデータで使える
- [仕様](SPEC.md) ／ [開発計画](ROADMAP.md) ／ [設計の記録](docs/decisions/)

## 開発

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev      # http://localhost:8787 。開発用ログインで入れる
npm run check    # 型検査とテスト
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
