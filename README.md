# Kotatsu Desktop

Desktop manga reader for Windows built with **Tauri**, **React + TypeScript**, **Rust**, and an embedded **Kotatsu Parser Bridge (JVM)** supporting hundreds of multilingual sources.

## Features

- **5 Priority Languages UI & Source Filtering:** Vietnamese (`vi`), English (`en`), Japanese (`ja`), Korean (`ko`), and Chinese (`zh`), with a first-run onboarding wizard and live language switching.
- **Universal Multilingual Advanced Search:** Search across active sources regardless of language, with synonym-mapped genres (include/exclude), status, content rating, type, minimum chapters, and year filters.
- **Discover & Explore:** Personalized *For You* and *Top Ranked* shelves alongside Android-parity source catalog & filters.
- **Fast Reader & Gesture Tools:**
  - Instant resume & background pre-warming (`Đọc tiếp`)
  - **Wipe to Erase** (scrub back-and-forth or draw box to hide ad banners/panels across future chapters)
  - Smooth cursor-anchored **`Ctrl + Wheel`** zoom (`Ctrl + 0` to reset) & **`F11`** fullscreen
- **Source Migration (`MigrateUseCase`):** Replace a manga's source while transferring reading progress (mapped chapter, page, scroll, percent, read checkmarks), favorites, and bookmarks.
- **LAN Wi-Fi Sync & Backup:** Sync history across Kotatsu Mobile/Desktop on LAN and import/export `.bk.zip` backups.

## Download & Install

Grab the latest Windows x64 binaries from **[GitHub Releases](../../releases)**:

- **`KotatsuDesktop-Setup-v61.exe`** — Standard Windows installer (bundles app binary, Java runtime, and `kotatsu-parser-bridge`, creates Start Menu & Desktop shortcuts, checks WebView2 Runtime, and registers Add/Remove Programs uninstaller).
- **`KotatsuDesktop-Portable.zip`** — Standalone portable build storing profile data in its local `data/` directory.

## Build from Source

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

# 4. Package Windows setup installer (requires KotatsuDesktop-Portable runtime layout)
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```
