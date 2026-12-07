<div align="center">

<img src="../src-tauri/icons/128x128.png" alt="Kotatsu Green" width="84"/>

[English](../README.md) · [Tiếng Việt](./README.vi.md) · [日本語](./README.ja.md) · [한국어](./README.ko.md) · **中文**

**[Kotatsu Desktop](https://github.com/maxleverup/kotatsu-desktop) 是 Kotatsu Green 团队推出的免费开源 Windows 漫画阅读器，内置海量在线图源并支持与 Kotatsu Green Android 应用自动局域网 Wi-Fi 同步。**

![Windows 10/11](https://img.shields.io/badge/windows-10%20%7C%2011%20x64-0078d4) [![Release v0.63.0](https://img.shields.io/badge/release-v0.63.0-brightgreen)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![Kotatsu Green APK](https://img.shields.io/badge/companion-Kotatsu%20Green%20APK-3ddc84)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](http://www.gnu.org/licenses/gpl-3.0.en.html)

### 主要功能

<div align="left">

-   **350+ 精选在线漫画图源**（支持英语、越南语、日语、韩语、中文 5 大优先界面与目录语言），全站高级搜索支持 **43 种语言、950+ 在线图源** — 支持图源置顶、连通性检测与自动域名镜像切换
-   **多语言通用高级搜索与筛选：** 无论图源语言如何均可同时跨源检索，支持题材包含/排除标签、连载状态、内容分级、作品类型、最少章节数、作者、年份区间以及自动跨语言题材映射
-   **指针锚定 `Ctrl + 滚轮` 缩放与桌面阅读器：** 按住 `Ctrl` 滚动滚轮即可围绕鼠标指针平滑缩放且不偏移光标（按 `Ctrl + 0` 或点击 `%` 徽章重置为 100%），放大后拖拽平移，任意界面按 `F11` 全屏，支持 **横向涂抹擦除图片（Wipe to Erase）** 并在后续章节自动隐藏广告横幅，后台预热秒开“继续阅读”，附带首次阅读手势引导
-   **自动 Wi-Fi 局域网同步（LAN Sync）：** 同一局域网下自动发现设备并实时同步 Kotatsu Desktop 与 [Kotatsu Green Android APK](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) 之间的阅读历史和进度 — 无需登录账号或第三方服务器
-   **内置 GitHub 更新检测与更新日志弹窗：** 在 **设置 → 更新** 中自动或手动检查 GitHub Releases，弹窗展示更新日志与安装包信息，可自由选择 *立即更新*、*稍后提醒* 或 *跳过此版本*，并附带实时下载进度条与 SHA256 校验
-   **发现与图源浏览：** 提供 *为你推荐*、分时段 *排行榜*（今日 / 本周 / 本月）与单图源精细筛选浏览
-   **图源迁移（替代来源）：** 更换作品图源时自动迁移完整阅读历史、匹配的章节进度、页码与滚动位置、收藏分类与书签
-   **书架与备份：** 自定义分类收藏、阅读历史、书签、无痕阅读模式，支持与 Android 版 Kotatsu Green 完全互通的 `.bk.zip` 备份导入/导出
-   **自适应 Material You 界面：** 纯黑深色与浅色主题配多套强调色预设，窄屏竖排与宽屏横排之间流畅过渡
-   **内置网络工具：** 支持 DNS over HTTPS、受保护站点的交互式浏览器验证通道与自动镜像故障转移

</div>

### 资源占用与性能表现

<div align="left">

-   **精简磁盘占用：** Windows 安装包约 47 MB（完整安装含精简版 Java 运行时与解析桥接器共约 72 MB），封面磁盘缓存自动清理且上限严格控制在 300 MB / 3,000 个文件
-   **轻量原生宿主（Tauri + WebView2）：** 基于 Rust 与 Windows 系统自带的 Edge WebView2 构建，无需打包庞大的 Chromium/Electron，宿主进程仅占用约 30–40 MB 内存
-   **闲置自动归还内存的 JVM 解析桥：** 配置 `-Xms32m -Xmx512m` 与每 30 秒周期性 G1GC 并发压缩（`MinHeapFreeRatio=10`, `MaxHeapFreeRatio=25`），空闲时自动将多余堆内存归还给 Windows
-   **严格缓存上限与近乎 0% 闲置 CPU：** 严格的纯内存 LRU 上限（阅读页面缓存 80 MB、封面缓存 24 MB，组件卸载立即释放 Blob URL），CSS `content-visibility` 网格虚拟化，GPU 合成的 `Ctrl + Scroll` 缩放动效，静置时 CPU 占用接近 0%
-   **极速启动与流畅切换：** 异步 `kotatsu-cover` 封面管线、渐进式网格与章节列表渲染、详情页同步缓存直出以及后台解析桥/页面预热，使启动速度提升 59%（启动长任务 -90.5%）、标签页切换提速 45.7%、热启动“继续阅读”首图显示提速 87%

</div>

### 应用截图

<div align="center">
    <img src="./screenshots/portrait-history.png" alt="历史记录 — 竖屏视图" width="250"/>
    <img src="./screenshots/portrait-discover.png" alt="发现 — 竖屏视图" width="250"/>
    <img src="./screenshots/portrait-sources.png" alt="图源 — 竖屏视图" width="250"/>
    <img src="./screenshots/portrait-detail.png" alt="漫画详情 — 竖屏视图" width="250"/>
    <img src="./screenshots/portrait-reader.png" alt="阅读器 — 竖屏视图" width="250"/>
</div>

<br>

<div align="center">
    <img src="./screenshots/landscape-history.png" alt="历史记录 — 横屏视图" width="420"/>
    &nbsp;&nbsp;&nbsp;
    <img src="./screenshots/landscape-discover.png" alt="发现 — 横屏视图" width="420"/>
</div>

### 下载安装

前往 **[GitHub Releases](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0)** 下载最新版 Windows 安装程序、便携压缩包及 Kotatsu Green Android APK：

<div align="left">

-   **Windows 安装程序（`.exe`）：** [`KotatsuDesktop-Setup-v63.exe`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe) — 标准安装向导，内置桌面端程序、Java 运行时与解析桥接器，自动创建开始菜单与桌面快捷方式，检测 WebView2 运行时并注册干净的卸载程序。
-   **Windows 便携版（`.zip`）：** [`KotatsuDesktop-Portable.zip`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Portable.zip) — 解压即用，所有配置与书架数据保存在同级 `data/` 目录中。
-   **Kotatsu Green Android（`.apk`）：** [`KotatsuGreen-Android-v4.apk`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuGreen-Android-v4.apk) — 配套移动端应用，支持与桌面版自动局域网 Wi-Fi 同步阅读进度。

</div>

### 从源码构建

<div align="left">

环境要求：Node.js 20+、Rust 工具链、JDK 17+、Gradle 8.13+ 以及 Inno Setup 6（用于打包 Windows 安装程序）。

```powershell
# 1. 安装前端依赖并构建 dist/
npm install
npm run build

# 2. 构建 Kotatsu Parser Bridge JAR
cd parser-bridge
.\gradlew.bat test shadowJar
cd ..

# 3. 构建 Tauri 桌面端二进制文件
cd src-tauri
cargo build --release
cd ..

# 4. 生成 Windows 安装程序 .exe
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

</div>

### 开源许可

[![GNU GPLv3 Image](https://www.gnu.org/graphics/gplv3-127x51.png)](http://www.gnu.org/licenses/gpl-3.0.en.html)

<div align="left">

只要在源文件中保留完整的修改记录和日期，您就可以复制、分发和修改本软件。任何修改版本或包含（经由编译）GPL 授权代码的软件，也必须连同构建与安装说明一并在 GPL 协议下开源提供。

</div>

### DMCA 免责声明

<div align="left">

本应用程序的开发者与应用中可访问的任何内容均无任何关联，也不存储或分发任何内容。本应用仅应被视为网络浏览器，通过本应用查找到的所有内容均来自互联网公开资源。所有 DMCA 下架请求请直接发送至内容托管网站的所有者。

</div>

### 致谢与参考项目

<div align="left">

**Kotatsu Desktop（Kotatsu Green）**是一个受开源 Kotatsu 社区启发并参考其成果而开发的独立 Windows 桌面端移植版与分支项目：

- **[Kotatsu](https://github.com/KotatsuApp/Kotatsu)** — 原版 Android 漫画阅读器，启发了本项目的 Material You 界面、书架架构、`.bk.zip` 备份格式与解析器生态。
- **[Kotatsu-Redo](https://github.com/Kotatsu-Redo/Kotatsu-Redo)** — 社区延续版本，为本项目的最新图源适配与现代阅读器／书库功能思路提供了参考。

本项目为独立开发与维护，与 Kotatsu 或 Kotatsu-Redo 的维护者无官方隶属或背书关系。

</div>

</div>
