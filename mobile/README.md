# 2MIX STAGE デンモク（iPhone / iPad / Android アプリ）

デスクトップの 2MIX STAGE を、同じ Wi-Fi のスマホ・タブレットから操作する「デンモク」アプリです。
[Capacitor](https://capacitorjs.com/) 製のネイティブの殻で、アプリに入っているのは **接続画面だけ**。
接続するとデスクトップが配信する `http://<IP>:<ポート>/denmoku.html` をそのまま表示するので、
デンモクの画面・機能はいつもデスクトップ版と同じになります（プロトコルは [`docs/mobile-remote.md`](../docs/mobile-remote.md) §5）。

> アプリを入れなくても、スマホのブラウザで QR コードを開けば同じデンモクが使えます（iPhone は「共有 › ホーム画面に追加」も可）。
> アプリ版の利点は QR 読み取り・前回の接続先の記憶・自動接続です。

## 使い方（つなぎ方）

1. デスクトップの 2MIX STAGE で「**スマホ・タブレットで操作**」を **ON** にする → QR コードと接続コードが表示されます。
2. スマホ・タブレットを **パソコンと同じ Wi-Fi** につなぐ（ゲスト Wi-Fi・モバイル通信は不可）。
3. アプリを開いて「**QR コードを読み取る**」。または「アドレス」（例 `192.168.1.23`、ポートを省略すると `8766`）と「接続コード」を入れて「**接続**」。
4. 次回からは「**前回の 2MIX STAGE に接続**」。起動時は 3 秒のカウントダウンのあと自動で接続します（「キャンセル」で止める／スイッチでオフ）。

**接続画面に戻るには**（接続先を変える）

| | 操作 |
|---|---|
| iPhone / iPad | デンモク画面で **画面の左端から右へスワイプ**（WebView の「戻る」ジェスチャー） |
| Android | **戻るボタン／戻るジェスチャー** |
| どちらも | アプリを終了して開き直す → 自動接続のカウントダウン中に「キャンセル」 |

戻ってきたときは自動接続しません。デンモク側には何も埋め込んでいません（リモートのページはデスクトップのまま）。

**つながらないとき** — 接続前に `GET /api/remote/ping` を 4 秒タイムアウトで確かめ、失敗すると理由とヒントを出します
（「もう一度」「接続先を変える」）。

- 同じ Wi-Fi か／デスクトップで「スマホ・タブレットで操作」が ON か／IP アドレスとポート（8766）
- iPhone / iPad: 初回に出る「ローカルネットワーク上のデバイスの検索…」を **許可**。拒否した場合は 設定 › プライバシーとセキュリティ › ローカルネットワーク
- パソコンのファイアウォールが 2MIX STAGE（ポート 8766）を許可しているか
- 「接続コードが違います」→ デスクトップの QR を読み直す（コードを再発行すると古いコードは無効）

## Android: APK をインストール（サイドロード）

1. GitHub の **Releases** から `2MIX-STAGE-denmoku-<version>-android.apk` をスマホでダウンロード。
2. 開くと「提供元不明のアプリ」の確認が出るので、ブラウザ（またはファイルアプリ）に **このソースからのインストールを許可** → インストール。
3. Play プロテクトの警告が出たら「詳細 › インストールする」。

APK はデバッグ署名です（Play ストア配布用ではありません）。バージョンを上げるときは同じ手順で上書きインストールできます
（デバッグ鍵は CI のランナーごとに変わるため、「署名が一致しない」と出たら一度アンインストールしてから入れてください）。

## iPhone / iPad: Xcode からビルドして入れる

App Store / TestFlight での配布はしていません。自分の端末へは Mac の Xcode から入れます。

必要なもの: macOS + 最新の Xcode、Node.js 22 以降、USB ケーブル（初回）。

```bash
cd mobile
npm ci              # node_modules と www/vendor/capacitor.js を用意（Xcode の Swift パッケージも node_modules を参照）
npx cap sync ios
npx cap open ios    # Xcode で ios/App/App.xcodeproj が開く
```

Xcode で:

1. 左のナビゲータで **App** プロジェクト › TARGETS **App** › **Signing & Capabilities** を開く。
   プロジェクトは **Automatically manage signing** + 開発チーム `85LT3DSJ3L`（有料の Apple Developer Program のチーム）に設定済みです。
   Xcode › Settings › Accounts でそのチームの Apple ID にサインインしていれば、そのまま使えます。
2. iPhone / iPad をケーブルでつなぎ（初回は端末で「このコンピュータを信頼」）、上部の実行先でその端末を選んで ▶︎（Run）。
   初回は Xcode が **端末の登録と App ID（Bundle ID）の作成、開発用プロビジョニングプロファイルの発行をチームに自動で行います**
   （有料チームなのでプロファイルは約 1 年有効。7 日で切れる無料の Personal Team とは違います）。
3. 端末側: iOS 16 以降は 設定 › プライバシーとセキュリティ › **デベロッパモード** を ON（再起動あり）。
   「信頼されていないデベロッパ」と出たら 設定 › 一般 › VPN とデバイス管理 で開発者証明書を信頼。

注意:

- チームを持っていない人がビルドする場合は、Team を自分の Apple ID の **Personal Team**（無料）に変え、
  Bundle Identifier の末尾を自分用に変えてください。無料の Personal Team で入れたアプリは **7 日で期限切れ**（もう一度 Run で更新）。
- TestFlight での配布や App Store 公開には有料の Apple Developer Program と App Store Connect での登録・審査が必要です（このリポジトリでは行っていません）。
- シミュレータでも動きます（実行先に iPhone / iPad シミュレータを選ぶ。署名は不要）。カメラは使えないので手入力で試してください。
  シミュレータは Mac と同じネットワークなので、Mac で動いている 2MIX STAGE には `127.0.0.1:8766` でもつながります。

コマンドラインでシミュレータ向けにビルドする場合:

```bash
cd mobile/ios/App
xcodebuild -project App.xcodeproj -scheme App -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build/dd build
xcrun simctl boot 'iPhone 17 Pro'; open -a Simulator
xcrun simctl install booted build/dd/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch booted io.github.modeverv.twomixstage.denmoku
```

## 開発メモ

| | |
|---|---|
| 構成 | `www/`（接続画面。素の HTML/CSS/JS、バンドラーなし）、`ios/`、`android/`、`assets/`（アイコン・スプラッシュの元画像）、`capacitor.config.json` |
| Capacitor | 8.6.2（core / cli / ios / android）、プラグイン `@capacitor/app` 8.1.2・`@capacitor/preferences` 8.0.1・`@capacitor/splash-screen` 8.0.2・`@capacitor/barcode-scanner` 3.1.3、`@capacitor/assets` 4.0.0（dev）— すべて固定バージョン |
| JS からのプラグイン | `www/vendor/capacitor.js`（`npm install` 時に `@capacitor/core` からコピー）の `capacitorExports.registerPlugin()` |
| 疎通確認 | `CapacitorHttp`（ネイティブ HTTP。CORS の影響を受けない）で `GET /api/remote/ping`、ヘッダー `X-K2-Token` |
| 記憶 | `@capacitor/preferences`（キー `k2.lastServer` / `k2.autoConnect`） |
| 任意の LAN ホストへの遷移 | `server.allowNavigation: ["*"]`、`server.cleartext: true` |
| iOS | `Info.plist`: `NSLocalNetworkUsageDescription`、`NSCameraUsageDescription`、ATS `NSAllowsLocalNetworking` + `NSAllowsArbitraryLoadsInWebContent`。iPhone / iPad 両対応・全向き。`SceneDelegate.swift` の `DenmokuBridgeViewController` で戻るスワイプを有効化 |
| Android | `usesCleartextTraffic` + `res/xml/network_security_config.xml`（LAN の http を許可）、`CAMERA` 権限、minSdk 26（バーコードプラグインの要件） |
| アイコン | `packaging/icon.png` から `assets/*.png` を作り `npm run assets`（`@capacitor/assets`）で iOS / Android 用に生成済み |

接続画面だけをブラウザで確認するなら `npx http-server www` などで開けます（QR 読み取りはアプリ版のみ。疎通確認は CORS のためブラウザでは失敗することがあります）。

Android の APK は GitHub Actions の `release` ワークフロー（ジョブ `android`）がビルドし、タグ `v*` のときは Release に添付します。
ローカルでは Android Studio（または JDK 21 + Android SDK）を入れて:

```bash
cd mobile && npm ci && npx cap sync android
cd android && ./gradlew assembleDebug   # → app/build/outputs/apk/debug/app-debug.apk
```
