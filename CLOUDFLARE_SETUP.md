# 先生のファッション採点機 — Cloudflare無料AI版

## 構成
- フロントエンド: GitHub Pages
- API: Cloudflare Worker
- AI: Cloudflare Workers AI（Qwen 3.8 27B、画像入力対応）
- 履歴: Cloudflare D1

Claude APIキー・Anthropicアカウントは不要です。Workers AIにはFreeプランで1日10,000 Neuronsの無料割当があります。無料枠を超えるとFreeプランでは実行が失敗します。Workers Paidへ変更すると超過分が課金されるため、無料運用ならFreeプランのままにしてください。モデルや枠は変更される可能性があります。

## 1. WorkerへWorkers AIを接続
Cloudflare Dashboard → Workers & Pages → jyunya-fashion-api → Settings → Bindings → Add binding → Workers AI:
- Variable name: AI
- Save and Deploy

D1の既存バインディングは残します:
- Variable name: DB
- Database: jyunya-fashion-db

## 2. Secrets
Worker → Settings → Variables and Secrets に次を設定します。

Secrets:
- APP_PASSWORD: 一般利用者用の長いパスワード
- ADMIN_PASSWORD: 管理者専用の別の長いパスワード
- AUTH_SECRET: ランダムな長い秘密文字列（最低32文字を推奨）

以前の ANTHROPIC_API_KEY は不要です。削除して構いません。パスワードや秘密文字列をGitHubやチャットへ貼らないでください。

Variables:
- ALLOWED_ORIGIN = https://udaihuai.github.io
- DAILY_AI_LIMIT = 5

保存後、WorkerをDeployしてください。

## 3. GitHub Pages
GitHub Pagesの公開先は https://udaihuai.github.io/Jyunya/ です。
WorkerのURLとAPP_PASSWORDまたはADMIN_PASSWORDをアプリの接続画面に入力します。管理者機能を使うときだけADMIN_PASSWORDを使用します。

## 4. 動作確認
WorkerのURL末尾に /api/health を付けて開きます。ログイン不要で次のようなJSONが返れば正常です:
{"ok":true,"service":"jyunya-fashion-api","ai":"Cloudflare Workers AI","model":"@cf/qwen/qwen3.8-27b"}

## セキュリティ上の注意
- 12時間で期限切れになる署名付きセッショントークンを使います。
- 管理者パスワードと一般利用者パスワードを分離します。
- 現在のD1データ構造は全ログイン利用者で共有されます。一般公開や複数人利用の前に、ユーザーごとの履歴分離が別途必要です。
- 写真に写る本人の許可を得てください。学校関係者の写真・氏名など、個人を特定できる情報は安易に送信・保存しないでください。
- AIモデル側はZero Data Retention対応と記載されていますが、アプリ側のD1履歴は別です。保存画像・履歴の取り扱いに注意してください。
- 無料枠は無制限ではありません。アプリ側は1日5回に制限していますが、実際のNeurons消費量は画像や返答量で変動します。