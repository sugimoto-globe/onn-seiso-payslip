# サンシャイン東雲 駐車場 予約サイト

杉本さんと竹内さんの2人で1台の駐車場を使うための、予約カレンダーです。

- 使いたい日をタップして「予約する」を押すだけ。
- 予約・キャンセルのたびに **LINEへ通知**が届きます（通知にサイトのURL付き）。
- URLを開くと、**どの日にどちらが予約しているか**が色つきのカレンダーで一目で分かります（杉本=青、竹内=オレンジ）。

```
スマホ（杉本さん・竹内さん）
   │  カレンダーを開く／予約する
   ▼
Cloudflare Worker ── 予約データ（Durable Object / SQLite）
   │  予約・キャンセルのたび
   ▼
LINE Messaging API ──▶ LINE（グループ または 個人トーク）
```

リポジトリ内の他のプロジェクト（宿泊者名簿フォームなど）とは**完全に独立**しており、互いに影響しません。
予約データの置き場所はこのWorkerの中（Durable Object）なので、スプレッドシートやデータベースを別に用意する必要はありません。

## 使い方

1. LINEに届いたURL（またはブックマーク）を開く。**開くたびに**「あなたはどちらですか？」と聞かれるので、自分の名前を選ぶ（名前は端末に記憶しません。別の人が同じ端末で開いても、前の人の名前のまま予約されません）。開いたあとに右上で切り替えることもできます。
2. 空いている日をタップして選ぶ（複数日OK）。下に出る「○○で予約する」を押す。
3. 予約済みの日（色つき）をタップすると詳細が出ます。**自分の予約だけ**キャンセルできます。連続した予約は「まとめてキャンセル」もできます。
4. 相手の予約は取り消せません。変更したいときは本人にキャンセルをお願いしてください。
5. 他の人が予約すると、開きっぱなしの画面も1分以内に追いつきます。同じ日を同時に押した場合は、先に押した人が取れます。

過ぎた日は変更できません。先の予約は400日先まで。上の「杉本 3日 / 竹内 3日」は、表示中の月の予約日数です（使う量の公平さの目安に）。

## セットアップ

### 1. Cloudflare Workers に公開する

1. Cloudflare → Workers & Pages → Create → Import a repository → このリポジトリ（`sugimoto-globe/onn-seiso-payslip`）を選択。
2. **Root directory を `sunshine-shinonome-parking`**、Project name を `sunshine-shinonome-parking`（`wrangler.jsonc` の `name` と同じ）、Build command は空欄、Deploy command は `npx wrangler deploy`。
3. [Deploy]。予約データの保存先（Durable Object）は、`wrangler.jsonc` の `migrations` によりデプロイ時に**自動で作られます**（手作業は不要・無料プランで動きます）。
4. 発行された `https://sunshine-shinonome-parking.<アカウント>.workers.dev` を開き、カレンダーが出れば完了です。独自ドメインを使うときは Settings → Domains & Routes で追加します。
5. Cloudflare は `main` ブランチを監視するため、このディレクトリが `main` に入るまで公開されません。

この時点で予約機能は使えます（LINE通知は未設定のため、画面下に「LINE通知：未設定です」と出ます）。

### 2. LINE通知を設定する

> LINE Notify は2025年3月に終了したため、**LINE公式アカウント（Messaging API）** を使います。無料で使えます。

**① チャネルを作る**
1. [LINE Developers コンソール](https://developers.line.biz/console/) にログイン → プロバイダーを作成（名前は何でも可。例: `サンシャイン東雲`）。
2. 「Messaging API チャネル」を新規作成（チャネル名の例: `サンシャイン東雲 駐車場`）。LINE公式アカウントが同時に作られます。

**② 2つの値を控える**
- 「チャネル基本設定」タブの **チャネルシークレット**
- 「Messaging API設定」タブ最下部の **チャネルアクセストークン（長期）** → [発行]

**③ Webhook を設定する**（通知先の登録に使います）
1. 「Messaging API設定」タブの Webhook URL に `https://（公開URL）/api/line/webhook` を入力して [更新]。
2. [検証] を押して「成功」と出ることを確認し、「Webhookの利用」をオンにする。

**④ 公式アカウント側の設定**
[LINE Official Account Manager](https://manager.line.biz/) → 対象アカウント → 設定 → 応答設定:
- 「応答メッセージ」を**オフ**（自動返信が混ざらないように）
- 「グループ・複数人トークへの参加を許可する」を**オン**（グループで使う場合。画面の名称は変わることがあります）

**⑤ Cloudflare に Secret を登録する**
Workers & Pages → `sunshine-shinonome-parking` → Settings → Variables and Secrets に、種類「Secret」で追加:

| 名前 | 値 |
|---|---|
| `LINE_CHANNEL_ACCESS_TOKEN` | ②のチャネルアクセストークン |
| `LINE_CHANNEL_SECRET` | ②のチャネルシークレット |

コマンドで入れる場合は、このフォルダで `npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN`（同様に `LINE_CHANNEL_SECRET`）。
**トークンやシークレットをリポジトリにコミットしないでください**（このリポジトリは公開です）。

**⑥ 通知を受け取る相手を登録する**（どちらかの方法。両方でもOK）

- **グループで受け取る（おすすめ）**: 杉本さん・竹内さん・公式アカウントでLINEグループを作る（公式アカウントは QR コードやID検索で友だち追加してから招待）。公式アカウントを招待すると、**自動で通知先に登録**され、「登録しました」と返信が来ます。
- **個人で受け取る**: 公式アカウントを友だち追加し、1対1のトークで **「登録」** と送る。2人とも行えば、2人それぞれに届きます。

LINEで送れる言葉:

| 送る言葉 | 動き |
|---|---|
| `登録` | このトークを通知先に追加 |
| `解除` | このトークへの通知を止める |
| `駐車場` | 予約カレンダーのURLを返信（登録済みのトークのみ） |

それ以外の発言には反応しないので、グループで普通に会話しても大丈夫です。

**⑦ 動作確認**
カレンダーで1日予約して、LINEに次のような通知が届けば完了です。画面下の表示も「LINE通知：オン」に変わります。

```
🅿️ 杉本さんが予約
12/10(木)〜12/11(金)、12/20(日)
https://sunshine-shinonome-parking.….workers.dev/
```

### 3. 任意の設定

| 名前 | 用途 |
|---|---|
| `ACCESS_KEY`（Secret） | **合言葉**。設定すると、知らない人は予約・閲覧できなくなります。初回だけ合言葉の入力画面が出ます（端末に記憶）。LINEの登録も「登録 合言葉」と送る形になり、グループへの招待だけでは自動登録されなくなります。URLが外に漏れるのが心配なときに。 |
| `SITE_URL`（変数） | 通知に載せるURLを固定したいとき（独自ドメインなど）。省略するとアクセスされたURLが使われます。 |
| `LINE_TO`（変数） | 通知先のID（グループID・ユーザーID）を直接指定。カンマ区切りで複数可。通常は不要です。 |

## 運用メモ

- **通知の上限**: LINE公式アカウントの無料プランには月間の配信数に上限があります（目安: 月200通。プッシュ通知は宛先の人数分が数えられます）。2人で使う分には通常足りますが、LINE Official Account Manager の統計で確認できます。返信メッセージ（「登録しました」など）は数えられません。
- **通知に失敗しても予約は成立します**。その場合は画面に「LINE通知に失敗しました。直接伝えてください」と出ます。LINEのトークン期限切れなどが原因なので、Cloudflare のログ（Observability）で `line push failed` を探してください。
- **データの確認**: Cloudflare → Storage & Databases → Durable Objects → `ParkingDO`。
- **2人の名前を変えるとき**: `worker/lib.js` の `MEMBERS` を書き換えます（画面は自動で追従）。色は並び順（1人目=青、2人目=オレンジ）で決まります。3人以上にする場合は `public/style.css` の色の定義も増やしてください。
- **本人確認はしていません**。「どちらとして予約するか」は画面で選んだ名前を信じる作りです（家族・同居人どうしでの利用を想定）。外部の人に使われたくない場合は `ACCESS_KEY` を設定してください。

## 開発

```bash
cd sunshine-shinonome-parking
npx wrangler dev                    # ローカルで起動（http://127.0.0.1:8787）
node --test "test/*.test.mjs"       # テスト（日付・通知文・LINE署名の検証など）
```

ローカルでLINE通知を試すときは、このフォルダに `.dev.vars` を作って `LINE_CHANNEL_ACCESS_TOKEN=…` のように書きます（`.gitignore` 済み）。

## 構成

```
sunshine-shinonome-parking/
├─ wrangler.jsonc
├─ public/               画面（静的配信）
│  ├─ index.html
│  ├─ style.css
│  └─ js/
│     ├─ app.js          カレンダー画面
│     └─ dates.js        日付の処理（画面とWorkerで共用）
├─ worker/
│  ├─ index.js           API（/api/state・reserve・cancel・line/webhook）と予約データ（Durable Object）
│  └─ lib.js             入力の検証・通知文・LINE署名の検証
└─ test/
```
