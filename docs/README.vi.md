<div align="center">

<img src="../src-tauri/icons/128x128.png" alt="Kotatsu Green" width="84"/>

[English](../README.md) · **Tiếng Việt** · [日本語](./README.ja.md) · [한국어](./README.ko.md) · [中文](./README.zh.md)

**[Kotatsu Desktop](https://github.com/maxleverup/kotatsu-desktop) là trình đọc truyện tranh mã nguồn mở miễn phí dành cho Windows thuộc dự án Kotatsu Green, tích hợp sẵn kho nguồn trực tuyến và tự động đồng bộ qua Wi-Fi với ứng dụng Kotatsu Green Android.**

![Windows 10/11](https://img.shields.io/badge/windows-10%20%7C%2011%20x64-0078d4) [![Release v0.63.0](https://img.shields.io/badge/release-v0.63.0-brightgreen)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![Kotatsu Green APK](https://img.shields.io/badge/companion-Kotatsu%20Green%20APK-3ddc84)](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) [![License: GPLv3](https://img.shields.io/badge/license-GPLv3-blue)](http://www.gnu.org/licenses/gpl-3.0.en.html)

### Tính năng nổi bật

<div align="left">

-   **350+ nguồn truyện tuyển chọn** thuộc 5 ngôn ngữ giao diện & danh mục ưu tiên (Tiếng Việt, Anh, Nhật, Hàn, Trung), cùng **950+ nguồn** trên 43 ngôn ngữ trong Tìm kiếm nâng cao đa nguồn — hỗ trợ ghim nguồn, kiểm tra hoạt động và tự động chuyển đổi tên miền dự phòng
-   **Tìm kiếm & Bộ lọc nâng cao đa ngôn ngữ:** tìm đồng loạt qua toàn bộ nguồn đang hoạt động bất kể ngôn ngữ, hỗ trợ chọn/loại trừ thể loại, trạng thái phát hành, giới hạn độ tuổi, loại truyện, số chương tối thiểu, tác giả, khoảng năm và tự động ánh xạ thể loại xuyên ngôn ngữ
-   **Zoom `Ctrl + Cuộn chuột` bám con trỏ & Trình đọc Desktop:** giữ `Ctrl` + lăn chuột để phóng to/thu nhỏ mượt mà ngay tại vị trí con trỏ không bị lệch (`Ctrl + 0` hoặc bấm nhãn `%` để đặt lại), kéo chuột để lia ảnh khi đã zoom, `F11` toàn màn hình ở mọi nơi, cử chỉ **Chà ngang để tẩy ảnh (Wipe to Erase)** tự động ẩn banner quảng cáo ở các chương sau, mở nhanh **Đọc tiếp** với cơ chế tải trước ngầm và bảng hướng dẫn thao tác lần đầu
-   **Tự động đồng bộ Wi-Fi nội bộ (LAN Sync):** tự động dò tìm thiết bị và đồng bộ lịch sử, tiến trình đọc theo thời gian thực qua mạng Wi-Fi nội bộ giữa Kotatsu Desktop và [Kotatsu Green Android APK](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0) — không cần tài khoản hay máy chủ trung gian
-   **Kiểm tra cập nhật GitHub & Changelog tích hợp:** tự động hoặc chủ động kiểm tra bản phát hành mới trong **Cài đặt → Cập nhật**, hiển thị ghi chú phát hành và thông tin gói tải để bạn chọn *Cập nhật ngay*, *Để sau* hoặc *Bỏ qua bản này*, kèm tiến trình tải trực tiếp & kiểm tra SHA256
-   **Khám phá & Danh mục:** mục *Dành cho bạn*, bảng xếp hạng *Top* (`Hôm nay` / `Tuần này` / `Tháng này`) và lọc sâu từng nguồn
-   **Thay thế nguồn (Migrate):** chuyển truyện sang nguồn mới mượt mà cùng toàn bộ lịch sử đọc, ánh xạ đúng chương/trang/vị trí cuộn đang đọc dở, yêu thích và dấu trang
-   **Thư viện & Sao lưu:** phân loại truyện yêu thích theo danh mục tùy chỉnh, lịch sử đọc, dấu trang, chế độ ẩn danh và nhập/xuất tệp sao lưu `.bk.zip` tương thích hoàn toàn với Kotatsu Green trên Android
-   **Giao diện Material You thích ứng:** chủ đề tối đen thuần khiết & sáng với nhiều bộ màu nhấn, chuyển cảnh mượt giữa khung dọc gọn gàng và màn hình ngang rộng
-   **Mạng tích hợp sẵn:** DNS-over-HTTPS, cửa sổ xác minh trình duyệt tương tác cho các nguồn có lớp bảo vệ và tự động chuyển mirror

</div>

### Mức tiêu thụ tài nguyên & Hiệu năng

<div align="left">

-   **Dung lượng ổ đĩa gọn nhẹ:** bộ cài Windows ~47 MB (~72 MB sau khi cài trên đĩa, đã bao gồm Java runtime rút gọn và cầu nối parser), kèm bộ nhớ đệm ảnh bìa tự cắt tỉa giới hạn tối đa 300 MB / 3.000 tệp
-   **Nhân gốc siêu nhẹ (Tauri + WebView2):** xây dựng bằng Rust và Microsoft Edge WebView2 có sẵn trên Windows thay vì gói Chromium/Electron; tiến trình ứng dụng chỉ dùng khoảng ~30–40 MB RAM
-   **Cầu nối parser JVM tự thu hồi RAM:** chạy với `-Xms32m -Xmx512m` cùng G1GC dọn vùng nhớ định kỳ mỗi 30 giây (`MinHeapFreeRatio=10`, `MaxHeapFreeRatio=25`), tự trả RAM thừa về Windows khi nghỉ
-   **Giới hạn cache chặt & CPU gần 0% lúc rảnh:** trần LRU trong RAM (80 MB cho ảnh trang truyện, 24 MB cho ảnh bìa, thu hồi blob URL ngay khi đóng), ảo hóa lưới `content-visibility`, và zoom `Ctrl + Scroll`/chuyển kích thước xử lý hoàn toàn trên GPU
-   **Khởi động nhanh & chuyển cảnh mượt mà:** giao thức ảnh bìa bất đồng bộ `kotatsu-cover`, dựng lưới & danh sách chương theo cửa sổ tăng tiến, nạp cache chi tiết đồng bộ và tải trước ngầm giúp khởi động nhanh hơn 59% (-90,5% tác vụ nặng lúc mở app), chuyển tab nhanh hơn 45,7% và mở trang đầu **Đọc tiếp** nhanh hơn 87%

</div>

### Ảnh chụp ứng dụng

<div align="center">
    <img src="./screenshots/portrait-history.png" alt="Lịch sử — Dạng dọc" width="250"/>
    <img src="./screenshots/portrait-discover.png" alt="Khám phá — Dạng dọc" width="250"/>
    <img src="./screenshots/portrait-sources.png" alt="Nguồn truyện — Dạng dọc" width="250"/>
    <img src="./screenshots/portrait-detail.png" alt="Chi tiết truyện — Dạng dọc" width="250"/>
    <img src="./screenshots/portrait-reader.png" alt="Trình đọc — Dạng dọc" width="250"/>
</div>

<br>

<div align="center">
    <img src="./screenshots/landscape-history.png" alt="Lịch sử — Dạng ngang" width="420"/>
    &nbsp;&nbsp;&nbsp;
    <img src="./screenshots/landscape-discover.png" alt="Khám phá — Dạng ngang" width="420"/>
</div>

### Tải xuống

Tải bộ cài đặt Windows mới nhất, bản Portable và Kotatsu Green Android APK tại **[GitHub Releases](https://github.com/maxleverup/kotatsu-desktop/releases/tag/v0.63.0)**:

<div align="left">

-   **Bộ cài Windows (`.exe`):** [`KotatsuDesktop-Setup-v63.exe`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe) — trình cài đặt chuẩn đóng gói sẵn ứng dụng desktop, Java runtime và parser bridge, tự tạo shortcut Start Menu & Desktop, kiểm tra WebView2 và có trình gỡ sạch sẽ.
-   **Bản chạy ngay Windows Portable (`.zip`):** [`KotatsuDesktop-Portable.zip`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Portable.zip) — giải nén là chạy, lưu dữ liệu hồ sơ cục bộ trong thư mục `data/`.
-   **Kotatsu Green Android (`.apk`):** [`KotatsuGreen-Android-v4.apk`](https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuGreen-Android-v4.apk) — bản di động đồng hành tích hợp sẵn tự động đồng bộ Wi-Fi nội bộ với bản Windows.

</div>

### Tự biên dịch từ mã nguồn

<div align="left">

Yêu cầu: Node.js 20+, Rust toolchain, JDK 17+, Gradle 8.13+ và Inno Setup 6 (để đóng gói file cài Windows).

```powershell
# 1. Cài phụ thuộc frontend & build dist/
npm install
npm run build

# 2. Build Kotatsu Parser Bridge JAR
cd parser-bridge
.\gradlew.bat test shadowJar
cd ..

# 3. Build ứng dụng desktop Tauri
cd src-tauri
cargo build --release
cd ..

# 4. Đóng gói trình cài đặt Windows .exe
powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1
```

</div>

### Giấy phép

[![GNU GPLv3 Image](https://www.gnu.org/graphics/gplv3-127x51.png)](http://www.gnu.org/licenses/gpl-3.0.en.html)

<div align="left">

Bạn có quyền sao chép, phân phối và chỉnh sửa phần mềm miễn là ghi nhận đầy đủ thay đổi/ngày sửa trong mã nguồn. Mọi bản chỉnh sửa hoặc phần mềm bao gồm mã nguồn cấp phép GPL đều phải được công khai theo giấy phép GPL kèm hướng dẫn biên dịch và cài đặt.

</div>

### Tuyên bố miễn trừ trách nhiệm DMCA

<div align="left">

Nhóm phát triển ứng dụng này không liên kết với bất kỳ nội dung nào hiển thị trong ứng dụng và cũng không lưu trữ hay phân phối nội dung đó. Ứng dụng hoạt động như một trình duyệt web; toàn bộ nội dung có thể tìm thấy qua ứng dụng đều có sẵn công khai trên Internet. Mọi yêu cầu gỡ bỏ DMCA vui lòng gửi trực tiếp tới chủ sở hữu trang web nơi lưu trữ nội dung.

</div>

### Ghi nhận & Tham khảo

<div align="left">

**Kotatsu Desktop (Kotatsu Green)** là bản port Windows và nhánh phát triển độc lập, được lấy cảm hứng và tham khảo từ cộng đồng mã nguồn mở Kotatsu:

- **[Kotatsu](https://github.com/KotatsuApp/Kotatsu)** — dự án đọc truyện gốc trên Android truyền cảm hứng cho giao diện Material You, cấu trúc thư viện, định dạng sao lưu `.bk.zip` và hệ sinh thái parser.
- **[Kotatsu-Redo](https://github.com/Kotatsu-Redo/Kotatsu-Redo)** — dự án kế thừa từ cộng đồng được tham khảo cho việc cập nhật nguồn truyện và các ý tưởng cải tiến hiện đại.

Dự án này được phát triển độc lập, không liên kết chính thức hay đại diện cho nhóm tác giả của Kotatsu hoặc Kotatsu-Redo.

</div>

</div>
