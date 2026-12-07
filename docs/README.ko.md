<div align="center">

<img src="../src-tauri/icons/128x128.png" alt="Kotatsu Green" width="84"/>

[English](../README.md) · [Tiếng Việt](./README.vi.md) · [日本語](./README.ja.md) · **한국어** · [中文](./README.zh.md)

**[Kotatsu Desktop](https://github.com/maxleverup/kotatsu-desktop)은 Kotatsu Green 프로젝트에서 개발한 무료 오픈소스 Windows 만화 뷰어로, 온라인 소스를 기본 내장하고 있으며 Kotatsu Green Android 앱과의 자동 Wi-Fi 동기화를 지원합니다.**

![Windows 10/11](https://img.shields.io/badge/windows-10%20%7C%2011%20x64-0078d4) [![Release v0.63.0](https://img.shields.io/badge/release-v0.63.0-brightgreen)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![Kotatsu Green APK](https://img.shields.io/badge/companion-Kotatsu%20Green%20APK-3ddc84)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](http://www.gnu.org/licenses/gpl-3.0.en.html)

### 주요 기능

<div align="left">

-   **350개 이상의 엄선된 온라인 만화 소스**（5개 우선 UI·카탈로그 언어: 영어, 베트남어, 일본어, 한국어, 중국어 지원）및 통합 고급 검색의 **43개 언어 950개 이상 소스** 지원 — 소스 고정, 상태 점검, 자동 미러 전환 제공
-   **다국어 통합 고급 검색 및 필터:** 언어에 관계없이 작동 중인 모든 소스를 한 번에 검색하며, 장르 포함/제외 칩, 연재 상태, 콘텐츠 등급, 작품 유형, 최소 회차 수, 작가, 연도 범위 지정 및 다국어 장르 자동 매핑을 지원합니다
-   **커서 고정 `Ctrl + 휠` 확대/축소 & 데스크톱 뷰어:** `Ctrl` 키를 누른 채 마우스 휠을 굴리면 커서 위치가 밀리지 않고 부드럽게 확대/축소되며(`Ctrl + 0` 또는 `%` 배지로 초기화), 확대 상태에서 드래그 이동, 어디서나 `F11` 전체 화면, 광고 배너나 불필요한 컷을 이후 회차에서도 자동으로 가려주는 **가로 문질러 지우기(Wipe to Erase)**, 사전 로딩 기반 즉시 *이어 읽기*, 첫 실행 제스처 가이드를 제공합니다
-   **자동 Wi-Fi LAN 동기화:** 같은 로컬 Wi-Fi 네트워크에서 기기를 자동 탐색해 계정이나 외부 서버 없이 Kotatsu Desktop과 [Kotatsu Green Android APK](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) 간 읽기 기록과 진행도를 실시간으로 동기화
-   **인앱 GitHub 업데이트 확인 & 변경 내역 대화상자:** **설정 → 업데이트**에서 자동 또는 수동으로 GitHub Releases를 확인하고 변경 내역과 패키지 정보를 미리 본 뒤 *지금 업데이트*, *나중에*, *이 버전 건너뛰기*를 선택할 수 있으며 실시간 다운로드 진행률과 SHA256 검증을 지원합니다
-   **탐색 및 카탈로그:** 맞춤형 *추천 작품*, 기간별 *인기 순위* (`오늘` / `이번 주` / `이번 달`), 소스별 상세 필터 브라우징 제공
-   **소스 마이그레이션(대체 소스 교체):** 읽기 기록, 매칭된 회차·페이지·스크롤 위치, 즐겨찾기, 북마크를 유지한 채 다른 소스로 매끄럽게 교체
-   **라이브러리 및 백업:** 사용자 지정 카테고리별 즐겨찾기, 읽기 기록, 북마크, 시크릿 모드, Android용 Kotatsu Green과 완벽 호환되는 `.bk.zip` 백업 가져오기/내보내기 지원
-   **적응형 Material You UI:** 순수 블랙 다크/라이트 테마와 강조 색상을 지원하며, 세로 창과 와이드 가로 데스크톱 레이아웃 간 자연스럽게 전환됩니다
-   **내장 네트워크 도구:** DNS over HTTPS, 보호된 소스를 위한 대화형 브라우저 인증 핸드오프, 자동 도메인 미러 장애 복구 탑재

</div>

### 리소스 사용량 및 성능

<div align="left">

-   **가벼운 디스크 용량:** Windows 설치 파일 약 47 MB(설치 후 경량 Java 런타임 및 파서 브리지 포함 약 72 MB), 표지 디스크 캐시는 300 MB / 3,000개 상한으로 자동 정리
-   **초경량 네이티브 호스트(Tauri + WebView2):** Chromium/Electron 번들 대신 Rust와 Windows 내장 Edge WebView2를 사용해 호스트 프로세스 RAM 사용량이 약 30–40 MB 수준입니다
-   **유휴 메모리 자동 반환 JVM 파서 브리지:** `-Xms32m -Xmx512m` 및 30초 간격 G1GC 동시 압축(`MinHeapFreeRatio=10`, `MaxHeapFreeRatio=25`) 설정으로 유휴 시 남는 힙 메모리를 Windows에 자동 반환합니다
-   **엄격한 캐시 상한 & 유휴 CPU 0% 수준:** 엄격한 메모리 내 LRU 제한(페이지 이미지 80 MB, 표지 24 MB, 언마운트 시 Blob URL 즉시 해제), CSS `content-visibility` 그리드 가상화, GPU 합성 `Ctrl + Scroll` 줌으로 유휴 상태 CPU 점유율을 거의 0%로 유지합니다
-   **빠른 시작 & 매끄러운 화면 전환:** 비동기 `kotatsu-cover` 이미지 파이프라인, 점진적 그리드·회차 렌더링, 동기 상세 캐시 복원, 백그라운드 프리워밍을 통해 시작 속도 59% 단축(시작 롱태스크 -90.5%), 탭 전환 45.7% 단축, 웜 *이어 읽기* 첫 페이지 표시 87% 단축을 달성했습니다

</div>

### 화면 미리보기

<div align="center">
    <img src="./screenshots/portrait-history.png" alt="기록 — 세로 보기" width="250"/>
    <img src="./screenshots/portrait-discover.png" alt="탐색 — 세로 보기" width="250"/>
    <img src="./screenshots/portrait-sources.png" alt="소스 — 세로 보기" width="250"/>
    <img src="./screenshots/portrait-detail.png" alt="작품 상세 — 세로 보기" width="250"/>
    <img src="./screenshots/portrait-reader.png" alt="뷰어 — 세로 보기" width="250"/>
</div>

<br>

<div align="center">
    <img src="./screenshots/landscape-history.png" alt="기록 — 가로 보기" width="420"/>
    &nbsp;&nbsp;&nbsp;
    <img src="./screenshots/landscape-discover.png" alt="탐색 — 가로 보기" width="420"/>
</div>

### 다운로드

최신 Windows 설치 프로그램, 포터블 패키지 및 Kotatsu Green Android APK를 **[GitHub Releases](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0)**에서 내려받으세요:

<div align="left">

-   **Windows 설치 파일 (`.exe`):** [`KotatsuDesktop-Setup-v63.exe`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe) — 데스크톱 앱, Java 런타임, 파서 브리지를 모두 포함한 표준 설치 프로그램으로 시작 메뉴 및 바탕 화면 바로 가기 생성, WebView2 확인, 깔끔한 제거 프로그램을 제공합니다.
-   **Windows 포터블 (`.zip`):** [`KotatsuDesktop-Portable.zip`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Portable.zip) — 압축 해제 후 바로 실행 가능하며 모든 프로필 데이터를 `data/` 폴더에 저장합니다.
-   **Kotatsu Green Android (`.apk`):** [`KotatsuGreen-Android-v4.apk`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuGreen-Android-v4.apk) — Windows 버전과 자동 Wi-Fi LAN 동기화를 지원하는 컴패니언 모바일 빌드입니다.

</div>

### 소스에서 빌드하기

<div align="left">

사전 요구 사항: Node.js 20+, Rust 툴체인, JDK 17+, Gradle 8.13+, Inno Setup 6 (Windows 설치 파일 빌드용).

```powershell
# 1. 프론트엔드 종속성 설치 및 dist/ 빌드
npm install
npm run build

# 2. Kotatsu Parser Bridge JAR 빌드
cd parser-bridge
.\gradlew.bat test shadowJar
cd ..

# 3. Tauri 데스크톱 바이너리 빌드
cd src-tauri
cargo build --release
cd ..

# 4. Windows 설치 .exe 패키지 생성
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

</div>

### 라이선스

[![GNU GPLv3 Image](https://www.gnu.org/graphics/gplv3-127x51.png)](http://www.gnu.org/licenses/gpl-3.0.en.html)

<div align="left">

소스 파일에 변경 사항과 날짜를 기록하는 조건으로 소프트웨어를 복사, 배포 및 수정할 수 있습니다. GPL 라이선스 코드가 포함된 수정본이나 소프트웨어 역시 빌드 및 설치 지침과 함께 GPL에 따라 공개되어야 합니다.

</div>

### DMCA 면책 조항

<div align="left">

이 애플리케이션의 개발자는 앱에서 제공하는 어떠한 콘텐츠와도 관련이 없으며 콘텐츠를 저장하거나 배포하지 않습니다. 본 앱은 웹 브라우저로 간주되며 앱에서 검색되는 모든 콘텐츠는 인터넷에 공개된 자료입니다. 모든 DMCA 삭제 요청은 콘텐츠가 호스팅된 웹사이트 소유자에게 직접 보내주시기 바랍니다.

</div>

### 감사의 글 및 참고 프로젝트

<div align="left">

**Kotatsu Desktop (Kotatsu Green)**은 오픈소스 Kotatsu 커뮤니티의 프로젝트에서 영감을 받고 참고하여 제작된 독립적인 Windows 데스크톱 포팅 버전이자 포크입니다:

- **[Kotatsu](https://github.com/KotatsuApp/Kotatsu)** — Material You 인터페이스, 서재 구조, `.bk.zip` 백업 형식 및 파서 생태계의 영감이 된 원조 Android 만화 리더.
- **[Kotatsu-Redo](https://github.com/Kotatsu-Redo/Kotatsu-Redo)** — 최신 소스 지원과 현대적인 리더/카탈로그 아이디어를 참고한 커뮤니티 후속 프로젝트.

이 프로젝트는 독립적으로 개발되었으며 Kotatsu 또는 Kotatsu-Redo의 메인테이너와 공식적으로 제휴하거나 보증받은 프로젝트가 아닙니다.

</div>

</div>
