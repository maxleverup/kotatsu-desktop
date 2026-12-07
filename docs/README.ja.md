<div align="center">

<img src="../src-tauri/icons/128x128.png" alt="Kotatsu Green" width="84"/>

[English](../README.md) · [Tiếng Việt](./README.vi.md) · **日本語** · [한국어](./README.ko.md) · [中文](./README.zh.md)

**[Kotatsu Desktop](https://github.com/maxleverup/kotatsu-desktop) は Kotatsu Green プロジェクト発の無料・オープンソースな Windows 向けマンガリーダーです。オンラインソース内蔵に加え、Kotatsu Green Android アプリとの自動 Wi-Fi 同期に対応しています。**

![Windows 10/11](https://img.shields.io/badge/windows-10%20%7C%2011%20x64-0078d4) [![Release v0.63.0](https://img.shields.io/badge/release-v0.63.0-brightgreen)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![Kotatsu Green APK](https://img.shields.io/badge/companion-Kotatsu%20Green%20APK-3ddc84)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](http://www.gnu.org/licenses/gpl-3.0.en.html)

### 主な機能

<div align="left">

-   **350 以上の厳選オンラインソース**（5 つの優先言語：英語・ベトナム語・日本語・韓国語・中国語）に加え、詳細横断検索では **43 言語・950 以上のソース**に対応 — ピン留め、死活チェック、自動ミラー切替を備えています
-   **多言語対応・高度な横断検索＆フィルター：** 言語を問わず稼働中の全ソースを一括検索。ジャンルの選択/除外チップ、連載状態、年齢制限、作品タイプ、最小話数、作者、公開年範囲を指定でき、ジャンル名の言語間マッピングも自動処理します
-   **カーソル基準 `Ctrl + ホイール` ズーム＆快適リーダー：** `Ctrl` を押しながらホイールを回すとポインタ位置をずらさず滑らかに拡大・縮小（`Ctrl + 0` または `%` バッジでリセット）、拡大中のドラッグ移動、どこでも `F11` フルスクリーン、広告バナーなどを自動非表示にする **Wipe to Erase（横なぞり消去）**、先読み付き「続きを読む」、初回操作ガイドを搭載
-   **自動 Wi-Fi LAN 同期：** 同じローカル Wi-Fi 内の端末を自動検出し、アカウントや外部サーバー不要で Kotatsu Desktop と [Kotatsu Green Android APK](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) 間の閲覧履歴・進捗をリアルタイム同期
-   **アプリ内 GitHub 更新チェック＆変更履歴：** **設定 → アップデート** から自動または手動で GitHub Releases を確認し、変更履歴とパッケージ情報を確認したうえで *今すぐ更新* / *あとで* / *このバージョンをスキップ* を選択可能（進捗表示と SHA256 検証付き）
-   **探索＆カタログ：** 「おすすめ（For You）」、期間別「ランキング（今日 / 今週 / 今月）」、各ソースの詳細フィルター閲覧に対応
-   **ソース移行（代替ソース）：** 閲覧履歴、対応話数・ページ・スクロール位置の進捗、お気に入り、しおりを保ったまま別ソースへシームレスに移行可能
-   **ライブラリ＆バックアップ：** カスタムカテゴリ別お気に入り、履歴、しおり、シークレットモード、Android 版 Kotatsu Green と互換性のある `.bk.zip` バックアップのエクスポート/インポートに対応
-   **適応型 Material You UI：** ピュアブラックのダーク／ライトテーマとアクセントカラーを切り替えられ、コンパクトな縦画面表示とワイドな横画面表示を滑らかに切り替えます
-   **内蔵ネットワーク機能：** DNS over HTTPS、保護されたソース向けの対話型ブラウザ認証ハンドオフ、自動ドメインミラーフェイルオーバーを搭載

</div>

### リソース使用量とパフォーマンス

<div align="left">

-   **省ディスク設計：** Windows インストーラー約 47 MB（展開後約 72 MB、軽量 Java ランタイムとパーサーブリッジ含む）。表紙キャッシュは上限 300 MB / 3,000 ファイルで自動整理
-   **軽量ネイティブホスト（Tauri + WebView2）：** Chromium/Electron を同梱せず Rust と Windows 標準の Edge WebView2 を利用するため、ホストプロセスのメモリ消費は約 30–40 MB に抑制
-   **自動縮小する JVM パーサーブリッジ：** `-Xms32m -Xmx512m` と 30 秒ごとの G1GC 並行コンパクション（`MinHeapFreeRatio=10`, `MaxHeapFreeRatio=25`）により、待機時の不要ヒープを自動で Windows に返却
-   **厳格なキャッシュ上限＆待機時ほぼ 0% CPU：** 厳密なインメモリ LRU 上限（ページ画像 80 MB、表紙 24 MB、アンマウント時に Blob URL を即時解放）、CSS `content-visibility` によるグリッド仮想化、GPU コンポジットによる `Ctrl + Scroll` ズームで待機時 CPU 使用率をほぼゼロに維持
-   **高速起動＆滑らかな画面遷移：** 非同期 `kotatsu-cover` 画像パイプライン、段階的ウィンドウ描画、同期詳細キャッシュ復元、バックグラウンド事前読み込みにより、起動速度 59% 短縮（起動時ロングタスク -90.5%）、タブ切替 45.7% 高速化、ウォーム「続きを読む」初回表示 87% 短縮を実現

</div>

### スクリーンショット

<div align="center">
    <img src="./screenshots/portrait-history.png" alt="履歴 — 縦表示" width="250"/>
    <img src="./screenshots/portrait-discover.png" alt="探索 — 縦表示" width="250"/>
    <img src="./screenshots/portrait-sources.png" alt="ソース — 縦表示" width="250"/>
    <img src="./screenshots/portrait-detail.png" alt="作品詳細 — 縦表示" width="250"/>
    <img src="./screenshots/portrait-reader.png" alt="リーダー — 縦表示" width="250"/>
</div>

<br>

<div align="center">
    <img src="./screenshots/landscape-history.png" alt="履歴 — 横表示" width="420"/>
    &nbsp;&nbsp;&nbsp;
    <img src="./screenshots/landscape-discover.png" alt="探索 — 横表示" width="420"/>
</div>

### ダウンロード

最新の Windows インストーラー、ポータブル版、Kotatsu Green Android APK は **[GitHub Releases](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0)** から取得できます：

<div align="left">

-   **Windows インストーラー（`.exe`）：** [`KotatsuDesktop-Setup-v63.exe`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe) — アプリ本体・Java ランタイム・パーサーブリッジを同梱し、スタートメニュー＆デスクトップショートカット作成、WebView2 チェック、アンインストーラー登録に対応した標準インストーラー。
-   **Windows ポータブル版（`.zip`）：** [`KotatsuDesktop-Portable.zip`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Portable.zip) — 解凍してすぐ起動でき、設定・ライブラリデータは同フォルダ内の `data/` に保存されます。
-   **Kotatsu Green Android（`.apk`）：** [`KotatsuGreen-Android-v4.apk`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuGreen-Android-v4.apk) — Windows 版とシームレスに自動 Wi-Fi LAN 同期を行えるコンパニオン Android ビルド。

</div>

### ソースからのビルド

<div align="left">

必要環境：Node.js 20+、Rust ツールチェーン、JDK 17+、Gradle 8.13+、Inno Setup 6（Windows インストーラー作成時）。

```powershell
# 1. フロントエンド依存関係のインストールと dist/ ビルド
npm install
npm run build

# 2. Kotatsu Parser Bridge JAR のビルド
cd parser-bridge
.\gradlew.bat test shadowJar
cd ..

# 3. Tauri デスクトップバイナリのビルド
cd src-tauri
cargo build --release
cd ..

# 4. Windows セットアップ .exe の生成
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

</div>

### ライセンス

[![GNU GPLv3 Image](https://www.gnu.org/graphics/gplv3-127x51.png)](http://www.gnu.org/licenses/gpl-3.0.en.html)

<div align="left">

ソースファイルに変更内容と日付を記録する限り、本ソフトウェアを複製・再配布・改変することができます。GPL ライセンスコードを含む、または改変したソフトウェアは、ビルド手順およびインストール手順とともに GPL のもとで公開する必要があります。

</div>

### DMCA 免責事項

<div align="left">

本アプリケーションの開発者は、アプリ内で利用可能なコンテンツといかなる提携関係もなく、それらのコンテンツを保存・配信していません。本アプリは Web ブラウザとして動作し、検索・閲覧できるコンテンツはすべてインターネット上に公開されているものです。DMCA 削除要請は、該当コンテンツをホストしている Web サイトの所有者へ直接お送りください。

</div>

### 謝辞・参考プロジェクト

<div align="left">

**Kotatsu Desktop（Kotatsu Green）**は、オープンソースの Kotatsu コミュニティの成果に着想を得て参考にして開発された独立した Windows デスクトップ移植版およびフォークです：

- **[Kotatsu](https://github.com/KotatsuApp/Kotatsu)** — Material You インターフェース、ライブラリ構成、`.bk.zip` バックアップ形式、およびパーサー基盤の着想元となったオリジナル Android 漫画リーダー。
- **[Kotatsu-Redo](https://github.com/Kotatsu-Redo/Kotatsu-Redo)** — 更新されたソース対応や最新のリーダー／カタログ機能の発想元として参考にしたコミュニティ継続プロジェクト。

本プロジェクトは独立して開発されており、Kotatsu または Kotatsu-Redo のメンテナーと公式に提携・推奨されたものではありません。

</div>

</div>
