<div align="center">

<img src="./src-tauri/icons/128x128.png" alt="Kotatsu Green" width="84"/>

**English** · [Tiếng Việt](./docs/README.vi.md) · [日本語](./docs/README.ja.md) · [한국어](./docs/README.ko.md) · [中文](./docs/README.zh.md)

**[Kotatsu Desktop](https://github.com/maxleverup/kotatsu-desktop) is a free and open-source Windows manga reader from the
Kotatsu Green project, featuring built-in online sources and automatic Wi-Fi sync with the Kotatsu Green Android app.**

![Windows 10/11](https://img.shields.io/badge/windows-10%20%7C%2011%20x64-0078d4) [![Release v0.63.0](https://img.shields.io/badge/release-v0.63.0-brightgreen)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![Kotatsu Green APK](https://img.shields.io/badge/companion-Kotatsu%20Green%20APK-3ddc84)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](http://www.gnu.org/licenses/gpl-3.0.en.html)

### Main Features

<div align="left">

-   **350+ curated online manga sources** across 5 priority UI & catalog languages (English, Vietnamese, Japanese, Korean, Chinese), plus **950+ sources** across 43 languages in Universal Advanced Search — with source pinning, health checks, and automatic mirror switching
-   **Universal Multilingual Advanced Search & Filters:** search across all working sources regardless of language, with include/exclude genre chips, publication status, content rating, manga type, minimum chapter count, author, release year range, and automatic cross-language genre mapping
-   **Cursor-Anchored `Ctrl + Scroll` Zoom & Desktop Reader:** hold `Ctrl` + scroll wheel to zoom smoothly right at your mouse pointer without cursor drift (`Ctrl + 0` or click the `%` pill to reset), drag-to-pan while zoomed, `F11` fullscreen anywhere, **Wipe to Erase** scrub gesture to auto-hide ad banners/panels across future chapters, instant *Continue Reading* pre-warm, and a built-in first-run gesture guide
-   **Automatic Wi-Fi LAN Sync:** automatically discover devices and sync reading history and progress over your local Wi-Fi network between Kotatsu Desktop and the companion [Kotatsu Green Android APK](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) — no account or cloud server needed
-   **In-App GitHub Update Checker & Changelog:** checks GitHub Releases automatically or manually from **Settings → Updates**, previews release notes and asset info in a changelog dialog so you can choose *Update Now*, *Later*, or *Skip Version*, and downloads with live progress & SHA256 verification
-   **Discover & Explore:** *For You* recommendations, *Top Ranked* charts (`Day` / `Week` / `Month`), and full per-source filter browsing
-   **Source Migration (Alternatives):** replace a manga's source while seamlessly transferring reading history, mapped chapter progress, page & scroll offsets, favorites, and bookmarks
-   **Library & Backups:** favorites in custom categories, reading history, bookmarks, incognito mode, and full `.bk.zip` Kotatsu backup import/export compatible with Kotatsu Green on Android
-   **Adaptive Material You UI:** pure-black dark & light themes with accent presets, smoothly gliding between compact portrait mode and widescreen landscape layout
-   **Built-in Networking:** DNS-over-HTTPS, interactive browser verification handoff for protected sources, and automatic domain mirror failover

</div>

### Resource Usage & Performance

<div align="left">

-   **Small Disk Footprint:** ~47 MB Windows installer (~72 MB installed on disk, including the trimmed Java runtime and parser bridge), with an auto-pruned cover disk cache capped at 300 MB / 3,000 files
-   **Lightweight Native Host (Tauri + WebView2):** built with Rust and Windows' system Edge WebView2 instead of bundling Chromium/Electron; the native host process runs at ~30–40 MB RAM
-   **Auto-Shrinking JVM Parser Bridge:** configured with `-Xms32m -Xmx512m` and G1GC periodic concurrent compaction every 30s (`MinHeapFreeRatio=10`, `MaxHeapFreeRatio=25`) so unused heap memory is returned to Windows automatically when idle
-   **Bounded Caches & Low Idle CPU:** strict in-memory LRU caps (80 MB reader page cache, 24 MB cover cache, immediate blob URL cleanup on unmount), CSS `content-visibility` grid virtualization, GPU-composited `Ctrl + Scroll` zoom/resize transitions, and near-0% CPU usage at rest
-   **Fast Startup & Smooth Transitions:** custom `kotatsu-cover` async image pipeline, windowed progressive grid & chapter rendering, synchronous detail cache hydration, and background bridge/page pre-warming deliver 59% faster startup (-90.5% startup longtasks), 45.7% faster tab switching, and 87% faster warm *Continue Reading* opens

</div>

### In-App Screenshots

<div align="center">
    <img src="./docs/screenshots/portrait-history.png" alt="History — Portrait view" width="250"/>
    <img src="./docs/screenshots/portrait-discover.png" alt="Discover — Portrait view" width="250"/>
    <img src="./docs/screenshots/portrait-sources.png" alt="Sources — Portrait view" width="250"/>
    <img src="./docs/screenshots/portrait-detail.png" alt="Manga Detail — Portrait view" width="250"/>
    <img src="./docs/screenshots/portrait-reader.png" alt="Reader — Portrait view" width="250"/>
</div>

<br>

<div align="center">
    <img src="./docs/screenshots/landscape-history.png" alt="History — Landscape view" width="420"/>
    &nbsp;&nbsp;&nbsp;
    <img src="./docs/screenshots/landscape-discover.png" alt="Discover — Landscape view" width="420"/>
</div>

### Downloads

Download the latest Windows installer, portable package, and Kotatsu Green Android APK from **[GitHub Releases](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0)**:

<div align="left">

-   **Windows Installer (`.exe`):** [`KotatsuDesktop-Setup-v63.exe`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe) — standard installer bundling the desktop app, Java runtime, and parser bridge, with Start Menu & Desktop shortcuts, WebView2 check, and clean uninstaller.
-   **Windows Portable (`.zip`):** [`KotatsuDesktop-Portable.zip`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Portable.zip) — extract and run anywhere; stores profile data locally in `data/`.
-   **Kotatsu Green Android (`.apk`):** [`KotatsuGreen-Android-v4.apk`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuGreen-Android-v4.apk) — companion Kotatsu Green mobile build with automatic Wi-Fi LAN sync for seamless desktop/mobile reading progress handoff.

</div>

### Build from Source

<div align="left">

Prerequisites: Node.js 20+, Rust toolchain, JDK 17+, Gradle 8.13+, and Inno Setup 6 (for the Windows installer).

```powershell
# 1. Install frontend dependencies & build dist/
npm install
npm run build

# 2. Build Kotatsu Parser Bridge JAR
cd parser-bridge
.\gradlew.bat test shadowJar
cd ..

# 3. Build Tauri desktop binary
cd src-tauri
cargo build --release
cd ..

# 4. Build Windows Setup .exe installer
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

</div>

### License

[![GNU GPLv3 Image](https://www.gnu.org/graphics/gplv3-127x51.png)](http://www.gnu.org/licenses/gpl-3.0.en.html)

<div align="left">

You may copy, distribute and modify the software as long as you track changes/dates in source files. Any modifications
to or software including (via compiler) GPL-licensed code must also be made available under the GPL along with build &
install instructions.

</div>

### DMCA disclaimer

<div align="left">

The developers of this application do not have any affiliation with the content available in the app and does not store
or distribute any content. This application should be considered a web browser, all content that can be found using this
application is freely available on the Internet. All DMCA takedown requests should be sent to the owners of the website
where the content is hosted.

</div>

### Acknowledgements

<div align="left">

**Kotatsu Desktop (Kotatsu Green)** is an independent Windows desktop port and fork inspired by and referencing the work of the open-source Kotatsu community:

- **[Kotatsu](https://github.com/KotatsuApp/Kotatsu)** — the original Android manga reader that inspired the Material You interface, library architecture, `.bk.zip` backup format, and parser ecosystem.
- **[Kotatsu-Redo](https://github.com/Kotatsu-Redo/Kotatsu-Redo)** — community continuation referenced for updated parser support and modern reader/catalog ideas.

This project is developed independently and is not officially affiliated with or endorsed by the maintainers of Kotatsu or Kotatsu-Redo.

</div>

</div>
