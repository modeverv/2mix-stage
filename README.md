<div align="center">

<img src="static/icon.svg" width="96" alt="2MIX STAGE">

# 2MIX STAGE

**ニコカラとオフボーカルを自動で集める、自宅カラオケボックス。**

ニコニコ動画とピアプロからカラオケ音源を毎日集め、<br>
歌詞を流し、キーを変え、デンモクで予約して歌えます。

![macOS](https://img.shields.io/badge/macOS-arm64%20%7C%20x64-111?logo=apple&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-x64-0078D6?logo=windows&logoColor=white)
![Linux](https://img.shields.io/badge/Linux-x64-FCC624?logo=linux&logoColor=black)
![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.9%2B%20stdlib%20only-3776AB?logo=python&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-library-003B57?logo=sqlite&logoColor=white)
![Signalsmith Stretch](https://img.shields.io/badge/pitch-Signalsmith%20Stretch-ff4fa3)

<br>

<img src="docs/screenshots/hero.jpg" alt="歌う画面とデンモク" width="100%">

<sub>左：歌う画面（動画と歌詞だけ）　右：デンモク（検索・予約・リモコン）</sub>

<br><br>

[![ダウンロード](https://img.shields.io/github/v/release/modeverv/2mix-stage?label=%E3%83%80%E3%82%A6%E3%83%B3%E3%83%AD%E3%83%BC%E3%83%89&style=for-the-badge&color=ff4fa3)](https://github.com/modeverv/2mix-stage/releases/latest)

</div>

<br>

## 🎬 紹介動画

<div align="center">

<a href="https://www.youtube.com/watch?v=iApXl-p5qnU">
  <img src="https://img.youtube.com/vi/iApXl-p5qnU/maxresdefault.jpg" alt="2MIX STAGE 紹介動画（YouTube）" width="85%">
</a>

<sub>▶ クリックすると YouTube で再生します（約 1 分 16 秒）</sub>

</div>

<br>

## ✨ できること

<table>
<tr>
<td width="33%" valign="top">

### 🎶 勝手に集まる
起動するたびに、ニコニコとピアプロの新しいオフボーカル・ニコカラ・2mix を集めます。収集は裏で動くので、歌いながら待てます。

</td>
<td width="33%" valign="top">

### ★ 有名曲がすぐ見つかる
YouTube の再生数・Apple Music のチャート・ボカロの再生数から「有名度」を付けます。有名な曲のオケは自動で探して追加します。

</td>
<td width="33%" valign="top">

### 🎤 歌詞が流れる
時刻つきの歌詞を自動で探して、歌っている行を塗りながら流します。ずれは曲ごとに直せます。

</td>
</tr>
<tr>
<td valign="top">

### ♭♯ キーを変える
テンポはそのまま、音程だけを半音ずつ ±12 まで。高音質の Signalsmith Stretch を使い、曲ごとに覚えます。

</td>
<td valign="top">

### 📱 デンモクで予約
カラオケ店のように、デンモクで曲を探して予約。割り込み・並べ替え・演奏中止もできます。

</td>
<td valign="top">

### 🎙 原曲もすぐ聴ける
「この曲どんなだっけ？」というときは、YouTube とニコニコのボーカル入り原曲へワンクリックで飛べます。

</td>
</tr>
</table>

<br>

## 📚 ライブラリ

<img src="docs/screenshots/library.jpg" alt="ライブラリ画面" width="100%">

- 左：ライブラリ（すべて・新着・有名曲・お気に入り・最近再生・ソース別）と「新着を集める」
- 中：曲の一覧。有名度順・よく歌う順などで並べ替え、検索、各曲の「予約」
- 右：再生中の曲（ピアプロは円形スペクトラム、ニコニコは動画）と、流れる歌詞
- **ペインの境目はドラッグで幅を変えられます**（ダブルクリックで元に戻る）
- 見つからない古い名曲も、検索欄から「ニコニコの全期間から探す」で追加できます

<table>
<tr>
<td width="50%"><img src="docs/screenshots/lyrics-big.jpg" alt="歌詞を大きく表示"></td>
<td width="50%"><img src="docs/screenshots/originals.jpg" alt="原曲を聴く"></td>
</tr>
<tr>
<td align="center"><sub>🎤 歌詞を大きく（<kbd>L</kbd>）</sub></td>
<td align="center"><sub>🎙 原曲を聴く（<kbd>O</kbd>）— YouTube とニコニコの原曲</sub></td>
</tr>
</table>

<br>

## 🎤 歌うモード

動画（またはジャケット）と大きな歌詞だけの、カラオケボックスのような画面です。<kbd>K</kbd> か「🎤 歌うモード」で切り替えます。

<table>
<tr>
<td width="50%"><img src="docs/screenshots/sing-controls.jpg" alt="歌うモード"></td>
<td width="50%"><img src="docs/screenshots/sing-idle.jpg" alt="予約待ちの画面"></td>
</tr>
<tr>
<td align="center"><sub>左に動画、右に歌詞。マウスを動かすと操作ボタン</sub></td>
<td align="center"><sub>曲が終わると予約待ちの画面に</sub></td>
</tr>
</table>

- 歌っている行は、歌った部分から水色に塗られていきます。次の行は白、終わった行は暗く
- 画面の下には「次の予約」が 3 曲まで流れます
- マウスを動かすと「一時停止・演奏中止・キー・デンモク・通常モード」のボタンが出て、3 秒で消えます
- 縦長のウインドウでは、動画の下に歌詞が並びます

<br>

## 📱 デンモク＋歌う画面

<img src="docs/screenshots/denmoku.jpg" alt="デンモク" width="100%">

メニュー「表示 › カラオケモード（デンモク＋歌う画面）」<kbd>⌘K</kbd> で、ウインドウが 2 つになります。
大きいモニターに歌う画面を、手元にデンモクを置いて使えます。

| デンモクでできること | |
|---|---|
| 🔍 **検索** | すべて / 有名曲 / 新着 / お気に入り / 最近再生 と並び順を選んで、曲名・アーティストで検索 |
| ➕ **予約・割込** | 「予約」で最後に、「割込」で先頭に。予約済みの曲には印が付きます |
| ↕ **予約リスト** | ↑ ↓ で入れかえ、✕ で取り消し、「全部消す」。アプリを閉じても消えません |
| ⏯ **リモコン** | 再生 / 一時停止、演奏中止（次の予約へ）、最初から、進行バーで好きな位置へ |
| ♭♯ **キー・音量・歌詞** | キー ±、原キー、音量、歌詞のタイミング（早く / 遅く） |
| 💬 **いまの歌詞** | 上部に演奏中の曲・進み具合・いま歌っている行 |

<kbd>⌘⇧K</kbd> で 1 画面に戻ります。選んだモードとウインドウの位置は次回も同じです。

<br>

## 📲 スマホ・タブレットでデンモク

家の Wi-Fi につながった iPhone・iPad・Android が、そのままデンモクになります（アプリのインストールは不要）。

1. メニュー「表示 › スマホ・タブレットでデンモク…」（または右上の「📲 スマホ・タブレット」）を開く
2. 「LAN 接続を許可」をオンにすると QR コードが出ます
3. スマホ・タブレットのカメラで読み取って、出てきたリンクを開く — それだけです

- スマホでは下にリモコン、タブレットでは「検索｜予約リスト」の 2 列で表示します
- ホーム画面に追加すると、アプリのように開けます（iPhone / iPad: Safari の 共有 › ホーム画面に追加、Android: Chrome の ⋮ › ホーム画面に追加）。アイコンをタップするだけでつながります
- パソコンの IP アドレスが変わったときは、QR コードを読み取り直してください
- `http://<パソコンの IP>:8766/denmoku.html` を開くだけでつながります。カフェやホテルなど共有の Wi-Fi で使うときは、ダイアログの「接続コードを必須にする」をオンにすると、QR コードを読み取った端末だけが操作できます
- 初めてオンにしたとき macOS が受信接続を許可するか聞いてきたら「許可」を選んでください
- ポートは 8766（ダイアログで変更できます）。しくみは [docs/mobile-remote.md](docs/mobile-remote.md)
- `mobile/` に試作のネイティブ版（Capacitor）もありますが、配布はしていません。ふだんはブラウザ版で十分です

<br>

## 🚀 はじめかた

[**Releases**](https://github.com/modeverv/2mix-stage/releases) から、お使いの OS のファイルをダウンロードして開くだけです。Python などのインストールは要りません。

| OS | ファイル |
|---|---|
| 🍎 macOS（Apple シリコン / Intel） | `2MIX-STAGE-*-mac-arm64.dmg` / `*-mac-x64.dmg` |
| 🪟 Windows | `2MIX-STAGE-*-win-x64.exe`（インストーラー）/ `.zip` |
| 🐧 Linux | `2MIX-STAGE-*-linux-x86_64.AppImage` / `.tar.gz` |

アプリを開くと、すぐに新着の収集が始まります。曲を選べばそのまま再生、歌詞も自動で出ます。

> [!NOTE]
> 署名していないビルドなので、はじめて開くときに警告が出ます。
> **macOS**：右クリック ›「開く」。「壊れている」と出たら `xattr -dr com.apple.quarantine "/Applications/2MIX STAGE.app"`
> **Windows**：SmartScreen の「詳細情報」›「実行」　**Linux**：`chmod +x` してから実行

<details>
<summary><b>自分でビルドする</b></summary>

```bash
# 配布用（Python を同梱した単体アプリ）: dist/release/ に .dmg / .exe / .AppImage など
pip install pyinstaller certifi
python packaging/build_server.py               # build/server/ にサーバーを固める
cd macos/electron && npm ci && npx electron-builder --publish never

# 手元用（macOS、python3 を使う手軽な版）
macos/build.sh --install                       # dist/2MIX STAGE.app を作って /Applications に入れる
```

`v*` のタグを push すると、GitHub Actions（`.github/workflows/release.yml`）が macOS（arm64 / x64）・Windows・Linux 版をビルドして、下書きの Release に置きます。

</details>

<details>
<summary><b>ブラウザ版（ソースから動かす）</b></summary>

- ソースから動かすときは python3（3.9 以上）。サーバーは Python 標準ライブラリだけで動きます
- ブラウザで使う場合：

  ```bash
  python3 app.py            # http://localhost:8765/ が開きます
  ```

  Finder で `run.command` をダブルクリックしても起動できます。オプション：`--port 9000`、`--no-open`、`--no-collect`

- ブラウザ版の歌う画面とデンモクは `http://localhost:8765/?mode=sing` と `http://localhost:8765/denmoku.html` を別々に開きます（サーバー経由で連携するので、別のブラウザやスマホからでも操作できます）
- ニコニコの曲のキー変更は、アプリ版だけでできます

</details>

<br>

## ⌨️ キーボード

| キー | 動作 | キー | 動作 |
|---|---|---|---|
| <kbd>Space</kbd> | 再生 / 一時停止 | <kbd>K</kbd> | 歌うモード |
| <kbd>N</kbd> / <kbd>P</kbd> | 次へ / 前へ | <kbd>L</kbd> | 歌詞を大きく |
| <kbd>←</kbd> <kbd>→</kbd> | 5 秒戻る / 進む | <kbd>O</kbd> | 原曲を聴く |
| <kbd>−</kbd> / <kbd>＋</kbd> / <kbd>0</kbd> | キーを下げる / 上げる / 戻す | <kbd>[</kbd> / <kbd>]</kbd> | 歌詞を早く / 遅く |
| <kbd>Q</kbd> / <kbd>Shift</kbd>+<kbd>Q</kbd> | マウスの下の曲を予約 / 割り込み | <kbd>/</kbd> | 検索 |
| <kbd>S</kbd> / <kbd>R</kbd> | シャッフル / リピート | <kbd>F</kbd> | お気に入り |
| <kbd>⌘K</kbd> / <kbd>⌘⇧K</kbd> | カラオケモード / 通常モード | <kbd>⌘⇧D</kbd> | デンモクを開く |

<br>

## 🧩 しくみ

```mermaid
flowchart LR
  subgraph Sources[集める]
    N[ニコニコ<br>スナップショット検索 API]
    P[ピアプロ<br>タグページ]
    F[有名度<br>YouTube / Apple Music / ボカロ]
    L[歌詞<br>LRCLIB]
  end
  subgraph Mac[この Mac の中]
    S[(SQLite<br>~/.karaoke2mix)]
    A[Python サーバー<br>app.py]
    SW[歌う画面<br>動画・歌詞・キー変更]
    D[デンモク<br>検索・予約・リモコン]
  end
  N & P & F & L --> A --> S
  A <-- SSE --> SW
  A <-- SSE --> D
  Phone[スマホ・タブレット<br>デンモク] <-- Wi-Fi / SSE --> A
```

- 音源ファイルは保存しません。ニコニコは公式の埋め込みプレイヤー、ピアプロは試聴用 MP3 をその場でストリーミングします
- 予約リストはサーバー（SQLite）に。リモコン操作と演奏状態はサーバーが中継します（HTTP + Server-Sent Events、[docs/mobile-remote.md](docs/mobile-remote.md)）
- アプリは Electron（Chromium）製です。WebKit ではニコニコの埋め込みが自動再生できないため、Chromium にしています

<br>

## 📖 くわしい説明

<details>
<summary><b>集め方</b></summary>

| ソース | 方法 | 再生 |
|---|---|---|
| ニコニコ | 公式「スナップショット検索 API v2」でタイトル・タグを検索（オフボーカル / offvocal / カラオケ / ニコカラ / 2mix / 音源配布 / karaoke）。ゲーム実況などのノイズと、ただの「歌ってみた」は除外 | 公式の埋め込みプレイヤー（JS API で再生・一時停止・シーク・曲が終わったら次へ） |
| ピアプロ | オンガクのタグページ（#オフボーカル #カラオケ #インスト #オケ）を新しい順に読み、各作品ページから試聴用 MP3 の URL を取得 | ローカルサーバー経由でストリーミング（ビジュアライザーつき） |

- 差分収集：ニコニコは DB 内の最新の公開日時より新しいものだけ、ピアプロは一覧ページを新しい順に見て、ページ全体が既知になったら止めます。初回だけ、ピアプロは各タグ 3 ページ分さかのぼります。
- 相手サイトへの負担を抑えるため、リクエストの間は 1 秒あけます。初回のピアプロ収集は数分かかります。
- 検索欄に曲名を入れると「〇〇のオケをニコニコの全期間から探す」ボタンが出ます。古い有名曲（例：少女A）もここから追加できます。

</details>

<details>
<summary><b>有名度 ★</b></summary>

| 指標 | 取得元 | キー |
|---|---|---|
| 日本で今よく聴かれている曲 | Apple Music RSS（日本のトップ 50） | 不要 |
| ボカロ曲の再生数 | ニコニコ スナップショット API（VOCALOID タグの人気順 300 曲） | 不要 |
| YouTube 再生数 | YouTube Data API v3 | **必要**（⚙ 設定 に入力） |

- YouTube は利用枠を節約するため、1 回 100 ユニットかかる検索をほとんど使いません。急上昇チャート・チャート系プレイリスト・アーティスト公式チャンネルの動画一覧から動画を集め、再生数を 50 本ずつまとめて取ります（1 ユニット / 50 本）。1 日の上限は 8,000 ユニットで、1 回の収集で数千曲分の再生数が取れます。日本語の曲と、すでに知っているアーティストの曲だけを使います。
- YouTube API のポリシーに合わせて、YouTube から取ったデータは 30 日以内に取り直し（通常は毎週）、30 日間更新されなかったものは自動で削除します。
- 有名度は、これらの再生数のうち一番大きい値です（チャート順位は推定の再生数に換算）。収集のたびに、有名な曲から順にニコニコのオケを探して追加します。
- 曲の対応付けは曲名が一致するかだけで判定しているので、同じ名前の別の曲に有名度が付くことがあります。

</details>

<details>
<summary><b>歌詞</b></summary>

- 歌詞は公開歌詞 API **LRCLIB**（lrclib.net）から自動で探して保存します。収集のたびに最大 150 曲ずつ先に取得しておきます。
- 自動で付けるのは、確実に同じ曲と判断できるものだけです（間違った歌詞が出るより、出ないほうがよいため）。
  - 曲名が完全に一致すること（全角・半角や、（feat.／Ver.）などの補足は無視して比べます）
  - 歌手が一致すること。歌手名は、タイトル・ピアプロの作者名・ニコニコのタグから読み取ります
  - タイトルに書かれた歌手と違う名前のときは、日本語表記とローマ字表記の違いで、曲の長さもほぼ同じ（±3 秒）場合だけ採用します
  - 歌手の手がかりがないときは、曲の長さもほぼ同じ（±8 秒）場合だけ採用します
- 自動で付かなかった曲や、合わない歌詞は「選び直す」から手動で選べます。手動で選んだ歌詞は自動の見直しで上書きされません。「貼り付け」で自分の歌詞（LRC 形式なら時刻同期）も入れられます。
- ずれは「◀ 早く / 遅く ▶」（<kbd>[</kbd> / <kbd>]</kbd>）で直せ、曲ごとに保存されます。
- 歌詞はこの Mac の中で表示するだけで、外に配ったりはしません。

</details>

<details>
<summary><b>キー（音程）変更</b></summary>

- 「♭ KEY ±0 ♯」で、テンポを変えずに音程だけを半音単位で変えられます（−12〜+12）。キーは曲ごとに保存され、次にその曲を流すと同じキーで始まります。
- 方式は ⚙ 設定 で選べます。曲を流しながら切り替えて聞き比べられます。
  - **高音質（標準）**：[Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/)（MIT ライセンス、WASM）。和音やドラムがにごりにくく、音量も一定。遅れは約 0.12 秒で、その分は歌詞の表示側で差し引いています。
  - **軽量**：自前の位相ボコーダー（`static/pitch-worklet.js`）。遅れは約 0.03 秒ですが、大きく変えると音がにじみます。
- キー ±0 のときは処理を通さず、原音をそのまま流します。
- ピアプロの曲はどの環境でも、ニコニコの曲はアプリ版だけで変えられます（アプリ本体がニコニコのプレイヤーの中に音程変換を差し込みます）。
- ニコニコでは映像はそのままで音だけが少し遅れるので、高音質モードでは映像の歌詞より音が 0.1 秒ほど遅れて聞こえます。
- 大きく変えるほど音は少し不自然になります。高音質モードなら ±5 くらいまで自然に聞こえます。

</details>

<details>
<summary><b>原曲を聴く</b></summary>

- YouTube：集めた公式動画の中から、同じ曲名で再生数が多いもの（追加の利用枠は使いません）
- ニコニコ：カラオケ・歌ってみた・カバーを除いた、再生数の多い動画
- 見つからないときは、各サイトの検索結果ページを開きます。アプリ版では既定のブラウザで開きます。

</details>

<details>
<summary><b>macOS アプリのメニューとウインドウ</b></summary>

```bash
macos/build.sh            # dist/2MIX STAGE.app を作る（初回は Electron を自動ダウンロード）
macos/build.sh --install  # /Applications にも入れる
```

- 普通のタイトルバーがあるウインドウで、位置と大きさは次回も同じになります。
- ニコニコもピアプロも、クリックなしで自動再生し、自動で次の曲へ進みます。元ページ・原曲のリンクは既定のブラウザで開きます。
- メニュー「コントロール」：再生 <kbd>⌘P</kbd>、次の曲 <kbd>⌘→</kbd>、前の曲 <kbd>⌘←</kbd>、歌詞 <kbd>⌘L</kbd>、原曲 <kbd>⌘O</kbd>、新着を集める <kbd>⌘R</kbd>、検索 <kbd>⌘F</kbd>
- メニュー「表示」：カラオケモード <kbd>⌘K</kbd>、通常モード <kbd>⌘⇧K</kbd>、デンモクを開く <kbd>⌘⇧D</kbd>
- デンモクだけ閉じてもモードはそのまま。歌う画面（メインのウインドウ）を閉じるとアプリは終了します。
- `macos/legacy-webkit/` は最初に作った WebKit 版です。WebKit は他サイトの Cookie と自動再生をブロックするため、Electron 版に置き換えました。
- ニコニコの埋め込みは `127.0.0.1` で開くと再生エラーになるため、`localhost` で開き、`127.0.0.1` へのアクセスは自動で転送します。

</details>

<details>
<summary><b>データ</b></summary>

`~/.karaoke2mix/library.sqlite3`（環境変数 `KARAOKE2MIX_DB` で変更できます）

| テーブル | 中身 |
|---|---|
| `tracks` | 曲（ソース、タイトル、作者、URL、サムネイル、公開日時、お気に入り、再生回数、キー …） |
| `runs` | 収集を実行した履歴 |
| `meta` | ピアプロのさかのぼり済みフラグ、YouTube API キー（ローカルにだけ保存）など |
| `lyrics` | 曲ごとの歌詞（取得元、時刻つきの LRC かテキスト、タイミングのずれ） |
| `songs` | 有名曲（Apple / ニコニコ / YouTube の再生数、有名度） |
| `reservations` | デンモクの予約リスト（順番、状態 queued / playing / done） |
| `yt_videos` / `yt_artists` | 再生数を取得した YouTube 動画と、アーティストのチャンネル |

ウインドウの位置とモードは `~/.karaoke2mix/window.json` に保存されます。

</details>

<br>

## ⚖️ 注意

- 音源ファイルそのものはダウンロード保存しません（メタデータと URL だけを保存）。音源の利用条件は各作品ページの規約に従ってください。
- 個人で楽しむためのアプリです。歌詞や音源を配布・公開する機能はありません。
- README のスクリーンショットの歌詞は、説明用に作ったデモ歌詞です。

<div align="center">
<br>
<sub>🎤 Let's sing! — 2MIX STAGE</sub>
</div>
