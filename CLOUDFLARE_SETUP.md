# 先生のファッション採点機 — GitHub Pages移行

## 構成
- フロントエンド: GitHub Pages（index.html）
- AI中継: Cloudflare Worker（worker/index.js）
- 履歴・対決・PIN設定: Cloudflare D1
- AI: Claude Messages API

Claude APIキーはブラウザーへ渡さず、WorkerのSecretとして保存します。GitHub Pagesだけではサーバー処理や秘密情報を保護できないため、Workerが必要です。

## 1. D1データベースを作成
Cloudflare Dashboard → Workers & Pages → D1 SQL Database から jyunya-fashion-db を作成します。
D1のSQL Consoleで worker/schema.sql の内容を実行してください。

## 2. Workerを作成
Cloudflare Dashboard → Workers & Pages → Create → Worker から jyunya-fashion-api を作成します。
Workerのコードを worker/index.js の内容に置き換えてDeployします。

## 3. D1をWorkerへ接続
Worker → Settings → Bindings → Add → D1 database:
- Variable name: DB
- D1 database: jyunya-fashion-db

## 4. Secretsと環境変数
Worker → Settings → Variables and Secrets で設定します。

Secrets（暗号化して保存）:
- ANTHROPIC_API_KEY: Claude Consoleで発行したAPIキー
- APP_PASSWORD: アプリ利用者に共有する強力なアクセスパスワード

Variables:
- ALLOWED_ORIGIN: https://udaihuai.github.io
- CLAUDE_MODEL: claude-sonnet-4-5-20250929
- DAILY_AI_LIMIT: 50（1日あたりのAI呼び出し上限）

保存後、Workerを再Deployしてください。Claude APIの利用料金はAnthropic側で発生します。

## 5. Worker URL
Deploy後に表示される https://....workers.dev のURLを控えます。
GitHub Pagesを開いたとき、最初の接続画面へこのURLと APP_PASSWORD を入力します。

## 6. GitHub Pages
GitHubの udaihuAI/Jyunya → Settings → Pages を開きます。
Deploy from a branch を選び、Branchを main、Folderを / (root) にしてSaveします。
公開先は通常 https://udaihuai.github.io/Jyunya/ です。

## セキュリティ・運用
- 写真を撮影・AI分析する前に、必ず写真に写る本人の許可を得てください。
- アプリのアクセスパスワードを公開ページやSNSに書かないでください。パスワードを知る利用者は共有履歴を閲覧・変更できます。
- 採点履歴には名前・評価・縮小サムネイルが保存されます。学校関係者の写真や情報は、保存の許可と保存期間を決めてから扱ってください。
- DAILY_AI_LIMIT は全利用者共通の呼び出し回数制限です。API利用料金・モデルの利用可否はClaude Consoleで確認してください。
- GitHub Pagesは画面の公開のみです。WorkerとD1の設定が終わるまではAI採点・履歴保存は動きません。
