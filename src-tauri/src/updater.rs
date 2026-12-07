// src-tauri/src/updater.rs — Rust / GitHub Release Updater / Windows
use std::{
    io::{BufWriter, Read, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::Command,
    time::{Duration, Instant},
};
use tauri::Emitter;

const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const GITHUB_API_LATEST: &str =
    "https://api.github.com/repos/maxleverup/kotatsu-desktop/releases/latest";
const GITHUB_API_LIST: &str =
    "https://api.github.com/repos/maxleverup/kotatsu-desktop/releases?per_page=5";
const USER_AGENT: &str = concat!("KotatsuDesktop/", env!("CARGO_PKG_VERSION"));
const UPDATE_PROGRESS_EVENT: &str = "app-update-progress";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub tag_name: String,
    pub release_name: String,
    pub changelog: String,
    pub published_at: Option<String>,
    pub release_url: String,
    pub has_update: bool,
    pub is_portable: bool,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub asset_size: Option<u64>,
    pub expected_sha256: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    pub status: &'static str,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub(crate) struct GitHubAsset {
    pub name: String,
    pub browser_download_url: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

fn detect_is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("portable.marker").is_file()))
        .unwrap_or(false)
}

pub(crate) fn normalize_version_tag(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
        .trim()
        .to_owned()
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    core: Vec<u64>,
    pre: Option<String>,
}

fn parse_semver(raw: &str) -> Option<ParsedSemver> {
    let norm = normalize_version_tag(raw);
    if norm.is_empty() {
        return None;
    }
    let without_build = norm.split('+').next().unwrap_or(&norm);
    let (core_str, pre) = match without_build.split_once('-') {
        Some((c, p)) if !p.trim().is_empty() => (c, Some(p.trim().to_owned())),
        Some((c, _)) => (c, None),
        None => (without_build, None),
    };
    let mut core = Vec::new();
    for seg in core_str.split('.') {
        if seg.is_empty() {
            return None;
        }
        let num = seg.parse::<u64>().ok()?;
        core.push(num);
    }
    if core.is_empty() {
        return None;
    }
    Some(ParsedSemver { core, pre })
}

fn compare_prerelease(a: &str, b: &str) -> std::cmp::Ordering {
    let mut a_parts = a.split('.');
    let mut b_parts = b.split('.');
    loop {
        match (a_parts.next(), b_parts.next()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(ap), Some(bp)) => {
                let ord = match (ap.parse::<u64>(), bp.parse::<u64>()) {
                    (Ok(an), Ok(bn)) => an.cmp(&bn),
                    (Ok(_), Err(_)) => std::cmp::Ordering::Less,
                    (Err(_), Ok(_)) => std::cmp::Ordering::Greater,
                    (Err(_), Err(_)) => ap.cmp(bp),
                };
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

/// Returns `true` when `latest` is strictly newer than `current` using SemVer rules.
pub(crate) fn is_newer_version(latest: &str, current: &str) -> bool {
    let Some(l) = parse_semver(latest) else {
        return false;
    };
    let Some(c) = parse_semver(current) else {
        return false;
    };
    let max_len = l.core.len().max(c.core.len());
    for i in 0..max_len {
        let lv = *l.core.get(i).unwrap_or(&0);
        let cv = *c.core.get(i).unwrap_or(&0);
        if lv != cv {
            return lv > cv;
        }
    }
    match (l.pre.as_deref(), c.pre.as_deref()) {
        (None, Some(_)) => true,
        (Some(_), None) => false,
        (None, None) => false,
        (Some(lp), Some(cp)) => compare_prerelease(lp, cp) == std::cmp::Ordering::Greater,
    }
}

/// Selects the best Windows installer or portable archive from a release's assets.
pub(crate) fn select_windows_asset(
    assets: &[GitHubAsset],
    is_portable: bool,
) -> Option<&GitHubAsset> {
    let valid: Vec<&GitHubAsset> = assets
        .iter()
        .filter(|a| !a.name.trim().is_empty() && !a.browser_download_url.trim().is_empty())
        .collect();
    if valid.is_empty() {
        return None;
    }

    let find_matching = |pred: &dyn Fn(&str) -> bool| -> Option<&GitHubAsset> {
        valid
            .iter()
            .copied()
            .find(|a| pred(&a.name.to_ascii_lowercase()))
    };

    if is_portable {
        find_matching(&|n| n.starts_with("kotatsudesktop-portable") && n.ends_with(".zip"))
            .or_else(|| find_matching(&|n| n.ends_with(".zip")))
            .or_else(|| {
                find_matching(&|n| n.starts_with("kotatsudesktop-setup-") && n.ends_with(".exe"))
            })
            .or_else(|| find_matching(&|n| n.contains("setup-") && n.ends_with(".exe")))
            .or_else(|| find_matching(&|n| n.ends_with(".exe")))
    } else {
        find_matching(&|n| n.starts_with("kotatsudesktop-setup-") && n.ends_with(".exe"))
            .or_else(|| find_matching(&|n| n.contains("setup-") && n.ends_with(".exe")))
            .or_else(|| find_matching(&|n| n.ends_with(".exe")))
            .or_else(|| {
                find_matching(&|n| n.starts_with("kotatsudesktop-portable") && n.ends_with(".zip"))
            })
            .or_else(|| find_matching(&|n| n.ends_with(".zip")))
    }
}

/// Extracts a 64-character SHA256 hex digest from the release line mentioning `asset_name`.
pub(crate) fn extract_sha256_for_asset(body: &str, asset_name: &str) -> Option<String> {
    let needle = asset_name.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return None;
    }
    for line in body.lines() {
        if !line.to_ascii_lowercase().contains(&needle) {
            continue;
        }
        for token in line.split(|c: char| !c.is_ascii_hexdigit()) {
            if token.len() == 64 {
                return Some(token.to_ascii_lowercase());
            }
        }
    }
    None
}

/// Validates that a download URL points strictly to an HTTPS GitHub release origin.
pub(crate) fn validate_github_download_url(raw: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '\'' | '"' | '\\'))
    {
        return Err("URL tải cập nhật không hợp lệ".into());
    }
    let url =
        reqwest::Url::parse(trimmed).map_err(|_| "URL tải cập nhật không hợp lệ".to_owned())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err("URL tải cập nhật phải dùng HTTPS chuẩn không kèm thông tin đăng nhập".into());
    }
    let Some(host_raw) = url.host_str() else {
        return Err("URL tải cập nhật thiếu tên miền".into());
    };
    let host = host_raw.trim_end_matches('.').to_ascii_lowercase();
    if url
        .path_segments()
        .is_some_and(|mut segs| segs.any(|s| s == ".."))
    {
        return Err("Đường dẫn tải cập nhật không hợp lệ".into());
    }
    let allowed = if host == "github.com" {
        url.path().starts_with("/maxleverup/kotatsu-desktop/")
    } else {
        matches!(
            host.as_str(),
            "objects.githubusercontent.com"
                | "release-assets.githubusercontent.com"
                | "github-releases.githubusercontent.com"
        )
    };
    if !allowed {
        return Err("URL tải cập nhật không thuộc nguồn GitHub hợp lệ".into());
    }
    Ok(url)
}

/// Sanitizes an update asset filename to a safe basename matching `[A-Za-z0-9._-]`.
pub(crate) fn sanitize_asset_name(raw: &str) -> Result<String, String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if base.is_empty() || base.len() > 128 {
        return Err("Tên tệp cập nhật không hợp lệ".into());
    }
    let clean: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty()
        || clean == "."
        || clean == ".."
        || clean.starts_with('.')
        || clean.contains("..")
    {
        return Err("Tên tệp cập nhật không hợp lệ".into());
    }
    let lower = clean.to_ascii_lowercase();
    if !lower.ends_with(".exe") && !lower.ends_with(".zip") {
        return Err("Chỉ hỗ trợ gói cập nhật .exe hoặc .zip".into());
    }
    Ok(clean)
}

fn normalize_expected_sha256(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() != 64 || !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Mã kiểm tra SHA256 không hợp lệ".into());
    }
    Ok(Some(trimmed.to_ascii_lowercase()))
}

fn fetch_latest_release() -> Result<GitHubRelease, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("Không khởi tạo được kết nối kiểm tra cập nhật: {e}"))?;

    let resp = client
        .get(GITHUB_API_LATEST)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|e| format!("Không thể kết nối GitHub Releases: {e}"))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        let list_resp = client
            .get(GITHUB_API_LIST)
            .header("Accept", "application/vnd.github+json")
            .send()
            .map_err(|e| format!("Không thể truy vấn danh sách phát hành GitHub: {e}"))?;
        if !list_resp.status().is_success() {
            return Err(format!(
                "GitHub API trả về lỗi HTTP {}",
                list_resp.status().as_u16()
            ));
        }
        let releases: Vec<GitHubRelease> = list_resp
            .json()
            .map_err(|e| format!("Không đọc được dữ liệu phát hành từ GitHub: {e}"))?;
        return releases
            .into_iter()
            .find(|r| !r.draft && !r.prerelease)
            .ok_or_else(|| "Không tìm thấy bản phát hành chính thức nào trên GitHub".to_owned());
    }

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API trả về lỗi HTTP {}",
            resp.status().as_u16()
        ));
    }

    let release: GitHubRelease = resp
        .json()
        .map_err(|e| format!("Không đọc được thông tin bản phát hành từ GitHub: {e}"))?;
    Ok(release)
}

#[tauri::command]
pub async fn check_app_update(_app: tauri::AppHandle) -> Result<AppUpdateInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let release = fetch_latest_release()?;
        let is_portable = detect_is_portable();
        let latest_version = normalize_version_tag(&release.tag_name);
        let has_update = is_newer_version(&latest_version, CURRENT_VERSION);
        let changelog = release.body.unwrap_or_default();
        let selected = select_windows_asset(&release.assets, is_portable);
        let (asset_name, download_url, asset_size, expected_sha256) = match selected {
            Some(asset) => (
                Some(asset.name.clone()),
                Some(asset.browser_download_url.clone()),
                Some(asset.size),
                extract_sha256_for_asset(&changelog, &asset.name),
            ),
            None => (None, None, None, None),
        };
        let release_name = release
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| release.tag_name.clone());

        Ok(AppUpdateInfo {
            current_version: CURRENT_VERSION.to_owned(),
            latest_version,
            tag_name: release.tag_name,
            release_name,
            changelog,
            published_at: release.published_at,
            release_url: release.html_url,
            has_update,
            is_portable,
            asset_name,
            download_url,
            asset_size,
            expected_sha256,
        })
    })
    .await
    .map_err(|e| format!("Kiểm tra cập nhật bị gián đoạn: {e}"))?
}

fn emit_progress(app: &tauri::AppHandle, progress: AppUpdateProgress) {
    let _ = app.emit(UPDATE_PROGRESS_EVENT, progress);
}

fn cleanup_partial_file(path: &PathBuf) {
    let _ = std::fs::remove_file(path);
}

#[tauri::command]
pub async fn download_and_install_update(
    app: tauri::AppHandle,
    download_url: String,
    asset_name: String,
    expected_sha256: Option<String>,
) -> Result<String, String> {
    let validated_url = validate_github_download_url(&download_url)?;
    let clean_name = sanitize_asset_name(&asset_name)?;
    let expected_hash = normalize_expected_sha256(expected_sha256)?;

    tauri::async_runtime::spawn_blocking(move || {
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .user_agent(USER_AGENT)
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() > 8 {
                    return attempt.error("Quá nhiều chuyển hướng khi tải cập nhật");
                }
                if validate_github_download_url(attempt.url().as_str()).is_err() {
                    return attempt.error("Chuyển hướng tải cập nhật không thuộc GitHub hợp lệ");
                }
                attempt.follow()
            }))
            .build()
            .map_err(|e| format!("Không khởi tạo được trình tải cập nhật: {e}"))?;

        let update_dir = std::env::temp_dir().join("kotatsu-updates");
        std::fs::create_dir_all(&update_dir)
            .map_err(|e| format!("Không tạo được thư mục tạm tải cập nhật: {e}"))?;
        let part_path = update_dir.join(format!("{clean_name}.part"));
        let final_path = update_dir.join(&clean_name);

        let mut resp = client
            .get(validated_url)
            .send()
            .map_err(|e| format!("Tải gói cập nhật thất bại: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Máy chủ tải về trả về lỗi HTTP {}",
                resp.status().as_u16()
            ));
        }

        let total = resp.content_length().filter(|&n| n > 0);
        emit_progress(
            &app,
            AppUpdateProgress {
                downloaded: 0,
                total,
                percent: total.map(|_| 0),
                status: "downloading",
            },
        );

        let file = std::fs::File::create(&part_path)
            .map_err(|e| format!("Không tạo được tệp tạm cập nhật: {e}"))?;
        let mut writer = BufWriter::new(file);
        let mut hasher = crate::Sha256Hasher::new();
        let mut buf = [0u8; 32 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_percent: Option<u8> = None;
        let mut last_emit = Instant::now();

        loop {
            let n = match resp.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => {
                    drop(writer);
                    cleanup_partial_file(&part_path);
                    return Err(format!("Lỗi đường truyền khi tải cập nhật: {e}"));
                }
            };
            if let Err(e) = writer.write_all(&buf[..n]) {
                drop(writer);
                cleanup_partial_file(&part_path);
                return Err(format!("Không ghi được tệp cập nhật: {e}"));
            }
            hasher.update(&buf[..n]);
            downloaded = downloaded.saturating_add(n as u64);
            let percent = total.map(|t| ((downloaded.saturating_mul(100)) / t).min(100) as u8);
            if percent != last_percent || last_emit.elapsed() >= Duration::from_millis(100) {
                last_percent = percent;
                last_emit = Instant::now();
                emit_progress(
                    &app,
                    AppUpdateProgress {
                        downloaded,
                        total,
                        percent,
                        status: "downloading",
                    },
                );
            }
        }

        if let Err(e) = writer.flush() {
            drop(writer);
            cleanup_partial_file(&part_path);
            return Err(format!("Không hoàn tất ghi tệp cập nhật: {e}"));
        }
        drop(writer);

        let effective_total = total.or(Some(downloaded));
        emit_progress(
            &app,
            AppUpdateProgress {
                downloaded,
                total: effective_total,
                percent: Some(100),
                status: "verifying",
            },
        );

        if let Some(expected) = expected_hash {
            let actual = hasher.finalize_hex();
            if actual != expected {
                cleanup_partial_file(&part_path);
                return Err(format!(
                    "Kiểm tra SHA256 thất bại (kỳ vọng {expected}, thực tế {actual})"
                ));
            }
        }

        if final_path.exists() {
            let _ = std::fs::remove_file(&final_path);
        }
        if let Err(e) = std::fs::rename(&part_path, &final_path) {
            cleanup_partial_file(&part_path);
            return Err(format!("Không lưu được tệp cập nhật hoàn chỉnh: {e}"));
        }

        emit_progress(
            &app,
            AppUpdateProgress {
                downloaded,
                total: effective_total,
                percent: Some(100),
                status: "launching",
            },
        );

        let final_str = final_path.to_string_lossy().into_owned();
        if clean_name.to_ascii_lowercase().ends_with(".exe") {
            Command::new(&final_path)
                .spawn()
                .map_err(|e| format!("Không thể khởi chạy bộ cài đặt: {e}"))?;
            let exit_app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(350));
                exit_app.exit(0);
            });
        } else {
            if final_str.contains('"') || final_str.chars().any(|c| c.is_control()) {
                return Err("Đường dẫn gói cập nhật chứa ký tự không hợp lệ".into());
            }
            Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{}\"", final_str))
                .spawn()
                .map_err(|e| format!("Không thể mở Explorer tới gói cập nhật: {e}"))?;
        }

        Ok(final_str)
    })
    .await
    .map_err(|e| format!("Quá trình tải cập nhật bị gián đoạn: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_with_v_prefix_and_segments() {
        assert!(is_newer_version("v0.63.0", "0.62.0"));
        assert!(is_newer_version("0.63.1", "v0.63.0"));
        assert!(is_newer_version("1.0.0", "0.99.9"));
        assert!(is_newer_version("0.63", "0.62.9"));
        assert!(is_newer_version("0.63.0", "0.63.0-rc.1"));
        assert!(!is_newer_version("v0.63.0", "0.63.0"));
        assert!(!is_newer_version("0.61.0", "0.63.0"));
        assert!(!is_newer_version("0.63.0-beta.1", "0.63.0"));
        assert!(!is_newer_version("invalid", "0.63.0"));
    }

    #[test]
    fn selects_best_windows_asset_for_installed_and_portable() {
        let assets = vec![
            GitHubAsset {
                name: "KotatsuGreen-Android-v4.apk".into(),
                browser_download_url: "https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuGreen-Android-v4.apk".into(),
                size: 12_000_000,
            },
            GitHubAsset {
                name: "KotatsuDesktop-Portable.zip".into(),
                browser_download_url: "https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Portable.zip".into(),
                size: 80_000_000,
            },
            GitHubAsset {
                name: "KotatsuDesktop-Setup-v63.exe".into(),
                browser_download_url: "https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe".into(),
                size: 75_000_000,
            },
        ];
        assert_eq!(
            select_windows_asset(&assets, false).map(|a| a.name.as_str()),
            Some("KotatsuDesktop-Setup-v63.exe")
        );
        assert_eq!(
            select_windows_asset(&assets, true).map(|a| a.name.as_str()),
            Some("KotatsuDesktop-Portable.zip")
        );

        let only_zip = vec![assets[0].clone(), assets[1].clone()];
        assert_eq!(
            select_windows_asset(&only_zip, false).map(|a| a.name.as_str()),
            Some("KotatsuDesktop-Portable.zip")
        );
        let only_exe = vec![assets[0].clone(), assets[2].clone()];
        assert_eq!(
            select_windows_asset(&only_exe, true).map(|a| a.name.as_str()),
            Some("KotatsuDesktop-Setup-v63.exe")
        );
    }

    #[test]
    fn extracts_sha256_from_release_markdown_body() {
        let body = "\
## Downloads & Checksums (SHA256)
- `KotatsuDesktop-Setup-v63.exe` — `0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef`
| `KotatsuDesktop-Portable.zip` | 80 MB | `fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210` |
";
        assert_eq!(
            extract_sha256_for_asset(body, "KotatsuDesktop-Setup-v63.exe").as_deref(),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert_eq!(
            extract_sha256_for_asset(body, "KotatsuDesktop-Portable.zip").as_deref(),
            Some("fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210")
        );
        assert_eq!(extract_sha256_for_asset(body, "Missing.exe"), None);
    }

    #[test]
    fn validates_github_download_urls_and_sanitizes_asset_names() {
        assert!(validate_github_download_url(
            "https://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/KotatsuDesktop-Setup-v63.exe"
        )
        .is_ok());
        assert!(validate_github_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc"
        )
        .is_ok());
        assert!(validate_github_download_url(
            "https://release-assets.githubusercontent.com/some/asset"
        )
        .is_ok());
        assert!(validate_github_download_url(
            "https://github-releases.githubusercontent.com/some/asset"
        )
        .is_ok());

        for bad in [
            "http://github.com/maxleverup/kotatsu-desktop/releases/download/v0.63.0/a.exe",
            "https://github.com/other/repo/releases/download/v1/a.exe",
            "https://evil.github.com/maxleverup/kotatsu-desktop/a.exe",
            "https://objects.githubusercontent.com:8443/a.exe",
            "https://user:pass@objects.githubusercontent.com/a.exe",
            "https://example.com/KotatsuDesktop-Setup-v63.exe",
        ] {
            assert!(validate_github_download_url(bad).is_err(), "{bad}");
        }

        assert_eq!(
            sanitize_asset_name("dir/sub\\KotatsuDesktop-Setup-v63.exe").unwrap(),
            "KotatsuDesktop-Setup-v63.exe"
        );
        assert!(sanitize_asset_name("..").is_err());
        assert!(sanitize_asset_name(".hidden.exe").is_err());
        assert!(sanitize_asset_name("payload.bat").is_err());
    }

    #[test]
    fn streaming_sha256_matches_one_shot_helper() {
        let payload = b"KotatsuDesktop v0.63.0 streaming sha256 verification chunk test across 64-byte boundary!!";
        let mut hasher = crate::Sha256Hasher::new();
        for chunk in payload.chunks(13) {
            hasher.update(chunk);
        }
        assert_eq!(hasher.finalize_hex(), crate::sha256_hex(payload));
    }
}
