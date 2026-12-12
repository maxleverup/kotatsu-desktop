// src-tauri/src/main.rs — Rust / Tauri v2 / Windows
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::{io::{BufRead,BufReader}, process::{Command,Child,Stdio}, os::windows::process::CommandExt, time::Duration};
mod backup;
mod db;
mod lan_sync;
mod updater;
mod window_bounds;
use tauri::{Emitter, Manager};
use serde_json::{Value,json};
struct VerifyCoordinator {
    app_handle: std::sync::OnceLock<tauri::AppHandle>,
    shutting_down: std::sync::atomic::AtomicBool,
    stage2_active: std::sync::atomic::AtomicBool,
    op_lock: std::sync::Mutex<()>,
    allowed_origin: std::sync::Mutex<Option<reqwest::Url>>,
    last_loaded_url: std::sync::Mutex<Option<reqwest::Url>>,
    target_url: std::sync::Mutex<Option<reqwest::Url>>,
    target_source: std::sync::Mutex<Option<String>>,
    real_user_agent: std::sync::Mutex<Option<String>>,
    last_cookie_sync: std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    load_cv: (std::sync::Mutex<u64>, std::sync::Condvar),
    fetch_state: (std::sync::Mutex<(Option<String>, usize)>, std::sync::Condvar),
}

struct FetchSlotGuard<'a> {
    coord: &'a VerifyCoordinator,
}

impl Drop for FetchSlotGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.coord.fetch_state.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.1 = guard.1.saturating_sub(1);
        if guard.1 == 0 {
            self.coord.fetch_state.1.notify_all();
        }
    }
}

impl VerifyCoordinator {
    fn new() -> Self {
        Self {
            app_handle: std::sync::OnceLock::new(),
            shutting_down: std::sync::atomic::AtomicBool::new(false),
            stage2_active: std::sync::atomic::AtomicBool::new(false),
            op_lock: std::sync::Mutex::new(()),
            allowed_origin: std::sync::Mutex::new(None),
            last_loaded_url: std::sync::Mutex::new(None),
            target_url: std::sync::Mutex::new(None),
            target_source: std::sync::Mutex::new(None),
            real_user_agent: std::sync::Mutex::new(None),
            last_cookie_sync: std::sync::Mutex::new(std::collections::HashMap::new()),
            load_cv: (std::sync::Mutex::new(0), std::sync::Condvar::new()),
            fetch_state: (std::sync::Mutex::new((None, 0)), std::sync::Condvar::new()),
        }
    }

    fn acquire_fetch_slot(&self, origin: &str) -> FetchSlotGuard<'_> {
        let deadline = std::time::Instant::now() + Duration::from_secs(12);
        let mut guard = self.fetch_state.0.lock().unwrap_or_else(|e| e.into_inner());
        while guard.1 > 0 && guard.0.as_deref() != Some(origin) {
            let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                break;
            };
            let (g, res) = self.fetch_state.1.wait_timeout(guard, rem).unwrap_or_else(|e| e.into_inner());
            guard = g;
            if res.timed_out() {
                break;
            }
        }
        guard.0 = Some(origin.to_owned());
        guard.1 += 1;
        FetchSlotGuard { coord: self }
    }

    fn wait_idle_fetches(&self, timeout: Duration) {
        let deadline = std::time::Instant::now() + timeout;
        let mut guard = self.fetch_state.0.lock().unwrap_or_else(|e| e.into_inner());
        while guard.1 > 0 {
            let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                break;
            };
            let (g, res) = self.fetch_state.1.wait_timeout(guard, rem).unwrap_or_else(|e| e.into_inner());
            guard = g;
            if res.timed_out() {
                break;
            }
        }
    }

    fn load_seq(&self) -> u64 {
        *self.load_cv.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn mark_loaded(&self) {
        let mut seq = self.load_cv.0.lock().unwrap_or_else(|e| e.into_inner());
        *seq = seq.wrapping_add(1);
        self.load_cv.1.notify_all();
    }

    fn should_sync_cookies_now(&self, reg_domain: &str) -> bool {
        let now = std::time::Instant::now();
        let mut map = self.last_cookie_sync.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = map.get(reg_domain) {
            if now.duration_since(*prev) < Duration::from_secs(5) {
                return false;
            }
        }
        map.insert(reg_domain.to_owned(), now);
        true
    }

    fn wait_loaded_after(&self, prev_seq: u64, timeout: Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        let mut seq = self.load_cv.0.lock().unwrap_or_else(|e| e.into_inner());
        while *seq == prev_seq {
            let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                return false;
            };
            let (guard, res) = self.load_cv.1.wait_timeout(seq, rem).unwrap_or_else(|e| e.into_inner());
            seq = guard;
            if res.timed_out() && *seq == prev_seq {
                return false;
            }
        }
        true
    }
}

struct Bridge {
    domains_synced_fast: std::sync::atomic::AtomicBool,
    domains_synced: std::sync::Mutex<bool>,
    warmed: std::sync::atomic::AtomicBool,
    sync_lock: std::sync::Mutex<()>,
    verify_urls: std::sync::Mutex<std::collections::HashMap<String, String>>,
    verified_sources: std::sync::Mutex<Vec<String>>,
    verify_coord: std::sync::Arc<VerifyCoordinator>,
    stdin: std::sync::Mutex<Option<std::process::ChildStdin>>,
    child: std::sync::Mutex<Option<Child>>,
    port: u16,
    token: String,
    client: reqwest::blocking::Client,
}
impl Drop for Bridge { fn drop(&mut self) { self.shutdown(); } }
fn resolve_bridge_paths(exe: &std::path::Path) -> Option<(std::path::PathBuf, std::path::PathBuf, std::path::PathBuf)> {
  for p in exe.ancestors().skip(1) {
   let portable_jre = p.join("runtime/jre/bin/java.exe");
   let portable_jdk = p.join("runtime/jdk/bin/java.exe");
   let portable_jar = p.join("runtime/kotatsu-parser-bridge.jar");
   if portable_jar.is_file() {
    if portable_jre.is_file() {
     return Some((p.to_path_buf(), portable_jre, portable_jar));
    }
    if portable_jdk.is_file() {
     return Some((p.to_path_buf(), portable_jdk, portable_jar));
    }
   }
   let dev_jar_v35 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v35.jar");
   if portable_jdk.is_file() && dev_jar_v35.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v35));
   }
   let dev_jar_v34 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v34.jar");
   if portable_jdk.is_file() && dev_jar_v34.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v34));
   }
   let dev_jar_v33 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v33.jar");
   if portable_jdk.is_file() && dev_jar_v33.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v33));
   }
   let dev_jar_v32 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v32.jar");
   if portable_jdk.is_file() && dev_jar_v32.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v32));
   }
   let dev_jar_v31 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v31.jar");
   if portable_jdk.is_file() && dev_jar_v31.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v31));
   }
   let dev_jar_v30 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v30.jar");
   if portable_jdk.is_file() && dev_jar_v30.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v30));
   }
   let dev_jar_v29 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v29.jar");
   if portable_jdk.is_file() && dev_jar_v29.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v29));
   }
   let dev_jar_v28 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v28.jar");
   if portable_jdk.is_file() && dev_jar_v28.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v28));
   }
   let dev_jar_v27 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v27.jar");
   if portable_jdk.is_file() && dev_jar_v27.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v27));
   }
   let dev_jar_v26 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v26.jar");
   if portable_jdk.is_file() && dev_jar_v26.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v26));
   }
   let dev_jar_v25 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v25.jar");
   if portable_jdk.is_file() && dev_jar_v25.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v25));
   }
   let dev_jar_v24 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v24.jar");
   if portable_jdk.is_file() && dev_jar_v24.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v24));
   }
   let dev_jar_v23 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v23.jar");
   if portable_jdk.is_file() && dev_jar_v23.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v23));
   }
   let dev_jar_v22 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v22.jar");
   if portable_jdk.is_file() && dev_jar_v22.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v22));
   }
   let dev_jar_v21 = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v21.jar");
   if portable_jdk.is_file() && dev_jar_v21.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar_v21));
   }
   let dev_jar = p.join("parser-bridge/build/libs/kotatsu-parser-bridge-v20.jar");
   if portable_jdk.is_file() && dev_jar.is_file() {
    return Some((p.to_path_buf(), portable_jdk, dev_jar));
   }
  }
  None
}

fn bridge_log_path() -> std::path::PathBuf {
    std::env::var_os("KOTATSU_PROFILE_DIR")
        .filter(|d| !d.is_empty())
        .map(|d| std::path::PathBuf::from(d).join("kotatsu-desktop-bridge.log"))
        .unwrap_or_else(|| std::env::temp_dir().join("kotatsu-desktop-bridge.log"))
}

fn open_bridge_log_for_append(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::io::Write;
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > 2 * 1024 * 1024 {
            let prev = path.with_extension("prev.log");
            let _ = std::fs::remove_file(&prev);
            let _ = std::fs::rename(path, &prev);
        }
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = writeln!(file, "\n[kotatsu-bridge] start ts={now}");
    Ok(file)
}

fn log_bridge_event(msg: &str) {
    use std::io::Write;
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(bridge_log_path()) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(file, "[kotatsu-bridge] ts={now} {msg}");
    }
}

impl Bridge {
 fn is_alive(&self) -> bool {
  let Ok(mut guard) = self.child.lock() else { return false; };
  let Some(ref mut child) = *guard else { return false; };
  matches!(child.try_wait(), Ok(None))
 }
 fn shutdown(&self){
  drop(self.stdin.lock().unwrap_or_else(|e|e.into_inner()).take());
  if let Some(mut child)=self.child.lock().unwrap_or_else(|e|e.into_inner()).take(){let _=child.kill();let _=child.wait();}
 }
 fn start(verify_coord: std::sync::Arc<VerifyCoordinator>) -> Result<Self,String>{
  let exe=std::env::current_exe().map_err(|e|e.to_string())?;
  let (_root, java_exe, jar_path)=resolve_bridge_paths(&exe).ok_or("Không tìm thấy Java hoặc cầu nối")?;
  let token=(0..32).map(|_|format!("{:02x}",rand::random::<u8>())).collect::<String>();
  let (wv_port,wv_token)=start_webview_fetch_server(verify_coord.clone())?;
  let client=reqwest::blocking::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).pool_idle_timeout(Some(Duration::from_secs(15))).pool_max_idle_per_host(32).tcp_nodelay(true).timeout(Duration::from_secs(45)).build().map_err(|e|e.to_string())?;
  let log_path = bridge_log_path();
  let stderr_stdio = open_bridge_log_for_append(&log_path).map(Stdio::from).unwrap_or_else(|_| Stdio::null());
  let mut child=Command::new(&java_exe)
   .args(["-Djava.awt.headless=true","-Xms32m","-Xmx512m","-XX:+UseG1GC","-XX:MaxGCPauseMillis=30","-XX:G1PeriodicGCInterval=30000","-XX:+G1PeriodicGCInvokesConcurrent","-XX:MinHeapFreeRatio=10","-XX:MaxHeapFreeRatio=25","-jar"])
   .arg(&jar_path)
   .args(["--port","0"])
   .env("KOTATSU_BRIDGE_TOKEN",&token)
   .env("KOTATSU_WEBVIEW_FETCH_PORT",wv_port.to_string())
   .env("KOTATSU_WEBVIEW_FETCH_TOKEN",&wv_token)
   .creation_flags(0x08000000)
   .env("KOTATSU_WATCH_STDIN","1")
   .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(stderr_stdio)
   .spawn().map_err(|e|e.to_string())?;
  let stdin=child.stdin.take();
  let stdout=child.stdout.take().expect("piped stdout"); let (tx,rx)=std::sync::mpsc::channel();
  std::thread::spawn(move || {
   let mut lines=BufReader::new(stdout).lines();
   let first=lines.next().and_then(Result::ok);
   let _=tx.send(first);
   for _ in lines {}
  });
  let port=rx.recv_timeout(Duration::from_secs(15)).ok().flatten().and_then(|s|s.strip_prefix("KOTATSU_BRIDGE_PORT=")?.parse::<u16>().ok());
  match port.filter(|p|*p!=0){Some(port)=>Ok(Self{domains_synced_fast:std::sync::atomic::AtomicBool::new(false),domains_synced:std::sync::Mutex::new(false),warmed:std::sync::atomic::AtomicBool::new(false),sync_lock:std::sync::Mutex::new(()),verify_urls:std::sync::Mutex::new(std::collections::HashMap::new()),verified_sources:std::sync::Mutex::new(Vec::new()),verify_coord,stdin:std::sync::Mutex::new(stdin),child:std::sync::Mutex::new(Some(child)),port,token,client}),None=>{let _=child.kill();let _=child.wait();Err("Cầu nối không khởi động".into())}}
 }
}
enum BridgeSlot {
    Empty,
    Starting,
    Ready(std::sync::Arc<Bridge>),
    Failed,
}

struct LazyBridge {
    verify_coord: std::sync::Arc<VerifyCoordinator>,
    slot: std::sync::Mutex<BridgeSlot>,
    cv: std::sync::Condvar,
}

impl LazyBridge {
    fn spawn() -> std::sync::Arc<Self> {
        let this = std::sync::Arc::new(Self {
            verify_coord: std::sync::Arc::new(VerifyCoordinator::new()),
            slot: std::sync::Mutex::new(BridgeSlot::Starting),
            cv: std::sync::Condvar::new(),
        });
        let bg = this.clone();
        let _ = std::thread::Builder::new().name("kotatsu-bridge-boot".into()).spawn(move || {
            let started = Bridge::start(bg.verify_coord.clone());
            if bg.verify_coord.shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
                if let Ok(b) = started {
                    b.shutdown();
                }
                let mut guard = bg.slot.lock().unwrap_or_else(|e| e.into_inner());
                *guard = BridgeSlot::Failed;
                bg.cv.notify_all();
                return;
            }
            let ready_arc = match started {
                Ok(b) => {
                    let arc = std::sync::Arc::new(b);
                    let mut guard = bg.slot.lock().unwrap_or_else(|e| e.into_inner());
                    *guard = BridgeSlot::Ready(arc.clone());
                    bg.cv.notify_all();
                    Some(arc)
                }
                Err(_) => {
                    let mut guard = bg.slot.lock().unwrap_or_else(|e| e.into_inner());
                    *guard = BridgeSlot::Failed;
                    bg.cv.notify_all();
                    None
                }
            };
            if let (Some(app), Some(bridge)) = (bg.verify_coord.app_handle.get(), ready_arc) {
                warm_bridge_once(app, &bridge);
            }
        });
        this
    }

    #[cfg_attr(not(test), allow(dead_code))]
    fn peek_ready(&self) -> Option<std::sync::Arc<Bridge>> {
        let guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        match &*guard {
            BridgeSlot::Ready(b) if b.is_alive() => Some(b.clone()),
            _ => None,
        }
    }

    fn wait_ready(&self) -> Result<std::sync::Arc<Bridge>, String> {
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let dead_bridge: Option<std::sync::Arc<Bridge>> = loop {
            if self.verify_coord.shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("Ứng dụng đang đóng".into());
            }
            match &*guard {
                BridgeSlot::Ready(b) if b.is_alive() => return Ok(b.clone()),
                BridgeSlot::Ready(b) => {
                    let old = b.clone();
                    *guard = BridgeSlot::Starting;
                    break Some(old);
                }
                BridgeSlot::Empty | BridgeSlot::Failed => {
                    *guard = BridgeSlot::Starting;
                    break None;
                }
                BridgeSlot::Starting => {
                    let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                        return Err("Cầu nối khởi động quá chậm".into());
                    };
                    let (next_g, timeout_res) = self.cv.wait_timeout(guard, rem).unwrap_or_else(|e| e.into_inner());
                    guard = next_g;
                    if timeout_res.timed_out() && matches!(&*guard, BridgeSlot::Starting) {
                        return Err("Cầu nối khởi động quá chậm".into());
                    }
                }
            }
        };
        drop(guard);
        let had_dead = dead_bridge.is_some();
        if let Some(old) = dead_bridge {
            let status_desc = old
                .child
                .lock()
                .ok()
                .and_then(|mut g| g.as_mut().and_then(|c| c.try_wait().ok().flatten()).map(|s| format!("{s}")))
                .unwrap_or_else(|| "unknown".into());
            log_bridge_event(&format!("wait_ready evicted port={} exit={status_desc}", old.port));
            drop(old.stdin.lock().unwrap_or_else(|e| e.into_inner()).take());
            if let Some(mut child) = old.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let started = Bridge::start(self.verify_coord.clone());
        if self.verify_coord.shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
            if let Ok(b) = started {
                b.shutdown();
            }
            let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            *guard = BridgeSlot::Failed;
            self.cv.notify_all();
            return Err("Ứng dụng đang đóng".into());
        }
        match started {
            Ok(b) => {
                let new_port = b.port;
                let arc = std::sync::Arc::new(b);
                {
                    let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
                    *guard = BridgeSlot::Ready(arc.clone());
                    self.cv.notify_all();
                }
                if had_dead {
                    if let Some(app) = self.verify_coord.app_handle.get() {
                        let _ = app.emit("bridge-restarted", json!({ "port": new_port }));
                    }
                }
                Ok(arc)
            }
            Err(e) => {
                let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
                *guard = BridgeSlot::Failed;
                self.cv.notify_all();
                Err(e)
            }
        }
    }

    fn get(&self, app: &tauri::AppHandle) -> Result<std::sync::Arc<Bridge>, String> {
        let bridge = self.wait_ready()?;
        ensure_domains_synced(app, &bridge)?;
        Ok(bridge)
    }

    fn restart_and_get(&self, app: &tauri::AppHandle, failed_port: u16) -> Result<std::sync::Arc<Bridge>, String> {
        let evicted = {
            let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(&*guard, BridgeSlot::Ready(b) if b.port == failed_port) {
                match std::mem::replace(&mut *guard, BridgeSlot::Empty) {
                    BridgeSlot::Ready(b) => Some(b),
                    _ => None,
                }
            } else {
                None
            }
        };
        if let Some(old) = evicted {
            log_bridge_event(&format!("restart_and_get evicted port={} alive={}", old.port, old.is_alive()));
            drop(old.stdin.lock().unwrap_or_else(|e| e.into_inner()).take());
            if let Some(mut child) = old.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        let bridge = self.get(app)?;
        let _ = sync_rules(app, &bridge);
        let _ = app.emit("bridge-restarted", json!({ "port": bridge.port }));
        Ok(bridge)
    }

    fn shutdown(&self) {
        self.verify_coord.shutting_down.store(true, std::sync::atomic::Ordering::SeqCst);
        let current = {
            let mut guard = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            let prev = std::mem::replace(&mut *guard, BridgeSlot::Failed);
            self.cv.notify_all();
            match prev {
                BridgeSlot::Ready(b) => Some(b),
                _ => None,
            }
        };
        if let Some(b) = current {
            b.shutdown();
        }
    }
}

struct State(std::sync::Arc<LazyBridge>);

const COVER_MAX_BYTES: usize = 20 * 1024 * 1024;
const COVER_MEM_MAX_ENTRIES: usize = 512;
const COVER_MEM_MAX_BYTES: usize = 64 * 1024 * 1024;
const COVER_BRIDGE_CONCURRENCY: usize = 16;

struct CoverMemoryCache {
    entries: std::collections::HashMap<String, (u64, std::sync::Arc<Vec<u8>>)>,
    seq: u64,
    total_bytes: usize,
    max_entries: usize,
    max_bytes: usize,
}

impl CoverMemoryCache {
    fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            entries: std::collections::HashMap::with_capacity(max_entries.min(512)),
            seq: 0,
            total_bytes: 0,
            max_entries: max_entries.max(1),
            max_bytes: max_bytes.max(1024),
        }
    }

    fn get(&mut self, key: &str) -> Option<std::sync::Arc<Vec<u8>>> {
        let entry = self.entries.get_mut(key)?;
        self.seq = self.seq.wrapping_add(1);
        entry.0 = self.seq;
        Some(entry.1.clone())
    }

    fn insert(&mut self, key: String, frame: std::sync::Arc<Vec<u8>>) {
        let cost = frame.len();
        if cost > self.max_bytes {
            return;
        }
        if let Some((_, old)) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        self.seq = self.seq.wrapping_add(1);
        self.total_bytes = self.total_bytes.saturating_add(cost);
        self.entries.insert(key, (self.seq, frame));
        while self.entries.len() > self.max_entries || self.total_bytes > self.max_bytes {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, (s, _))| *s)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some((_, removed)) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
    }
}

struct CoverInflightSlot {
    result: std::sync::Mutex<Option<Result<std::sync::Arc<Vec<u8>>, String>>>,
    cv: std::sync::Condvar,
}

struct InflightLeaderGuard<'a> {
    map: &'a std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<CoverInflightSlot>>>,
    key: String,
    slot: std::sync::Arc<CoverInflightSlot>,
    settled: bool,
}

impl InflightLeaderGuard<'_> {
    fn settle(&mut self, res: Result<std::sync::Arc<Vec<u8>>, String>) {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
        let mut guard = self.slot.result.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(res);
        self.slot.cv.notify_all();
        self.settled = true;
    }
}

impl Drop for InflightLeaderGuard<'_> {
    fn drop(&mut self) {
        if !self.settled {
            self.map.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
            let mut guard = self.slot.result.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_none() {
                *guard = Some(Err("Hủy tải ảnh bìa".into()));
            }
            self.slot.cv.notify_all();
        }
    }
}

struct BridgePermit<'a> {
    sem: &'a (std::sync::Mutex<usize>, std::sync::Condvar),
}

impl Drop for BridgePermit<'_> {
    fn drop(&mut self) {
        let mut active = self.sem.0.lock().unwrap_or_else(|e| e.into_inner());
        *active = active.saturating_sub(1);
        self.sem.1.notify_one();
    }
}

struct CoverPipeline {
    memory: std::sync::Mutex<CoverMemoryCache>,
    inflight: std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<CoverInflightSlot>>>,
    bridge_sem: (std::sync::Mutex<usize>, std::sync::Condvar),
}

impl CoverPipeline {
    fn new() -> Self {
        Self {
            memory: std::sync::Mutex::new(CoverMemoryCache::new(COVER_MEM_MAX_ENTRIES, COVER_MEM_MAX_BYTES)),
            inflight: std::sync::Mutex::new(std::collections::HashMap::new()),
            bridge_sem: (std::sync::Mutex::new(0), std::sync::Condvar::new()),
        }
    }

    fn memory_get(&self, key: &str) -> Option<std::sync::Arc<Vec<u8>>> {
        self.memory.lock().unwrap_or_else(|e| e.into_inner()).get(key)
    }

    fn memory_insert(&self, key: String, frame: std::sync::Arc<Vec<u8>>) {
        self.memory.lock().unwrap_or_else(|e| e.into_inner()).insert(key, frame);
    }

    fn acquire_bridge_permit(&self) -> BridgePermit<'_> {
        let mut active = self.bridge_sem.0.lock().unwrap_or_else(|e| e.into_inner());
        while *active >= COVER_BRIDGE_CONCURRENCY {
            active = self.bridge_sem.1.wait(active).unwrap_or_else(|e| e.into_inner());
        }
        *active += 1;
        BridgePermit { sem: &self.bridge_sem }
    }
}

#[derive(Clone)]
enum CoverTarget {
    Handle {
        handle: String,
        mem_key: String,
    },
    Remote {
        source: String,
        url: String,
        key: String,
    },
}

impl CoverTarget {
    fn mem_key(&self) -> &str {
        match self {
            Self::Handle { mem_key, .. } => mem_key,
            Self::Remote { key, .. } => key,
        }
    }

    fn disk_key(&self) -> Option<&str> {
        match self {
            Self::Handle { .. } => None,
            Self::Remote { key, .. } => Some(key.as_str()),
        }
    }

    fn bridge_payload(&self) -> Value {
        match self {
            Self::Handle { handle, .. } => json!({"imageHandle": handle}),
            Self::Remote { source, url, .. } => json!({"source": source, "url": url}),
        }
    }
}

fn is_valid_cover_http_url(raw: &str) -> bool {
    !raw.is_empty() && raw.len() <= 4096 && (raw.starts_with("http://") || raw.starts_with("https://"))
}

fn parse_cover_target(
    image_handle: Option<String>,
    source: Option<String>,
    url: Option<String>,
) -> Result<CoverTarget, String> {
    if let Some(handle) = image_handle.filter(|h| !h.is_empty()) {
        if handle.len() != 36 || !handle.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
            return Err("Ảnh bìa không hợp lệ".into());
        }
        let mem_key = format!("handle_{handle}");
        return Ok(CoverTarget::Handle { handle, mem_key });
    }
    if let (Some(src), Some(raw_url)) = (source.filter(|s| db::is_source_id(s)), url.filter(|u| !u.is_empty())) {
        if !is_valid_cover_http_url(&raw_url) {
            return Err("Ảnh bìa không hợp lệ".into());
        }
        let key = format!("cover_{src}_{}", sha256_hex(format!("cover:v1:{src}:{raw_url}").as_bytes()));
        return Ok(CoverTarget::Remote { source: src, url: raw_url, key });
    }
    Err("Ảnh bìa không hợp lệ".into())
}

fn cover_mime_from_tag(tag: u8) -> Option<&'static str> {
    match tag {
        1 => Some("image/jpeg"),
        2 => Some("image/png"),
        3 => Some("image/webp"),
        4 => Some("image/gif"),
        5 => Some("image/avif"),
        _ => None,
    }
}

fn warm_bridge_once(app: &tauri::AppHandle, bridge: &Bridge) {
    if bridge.warmed.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return;
    }
    let _ = ensure_domains_synced(app, bridge);
    let _ = sync_rules(app, bridge);
    let _ = bridge
        .client
        .get(format!("http://127.0.0.1:{}/sources", bridge.port))
        .header("X-Bridge-Token", &bridge.token)
        .send();
}

pub(crate) struct Sha256Hasher {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bytes: u64,
}

impl Sha256Hasher {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    pub(crate) fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_bytes: 0,
        }
    }

    fn compress(state: &mut [u32; 8], chunk: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(Self::K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(temp1);
            d = c; c = b; b = a; a = temp1.wrapping_add(temp2);
        }
        for (slot, delta) in state.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(delta);
        }
    }

    pub(crate) fn update(&mut self, mut data: &[u8]) {
        self.total_bytes = self.total_bytes.saturating_add(data.len() as u64);
        if self.buf_len > 0 {
            let need = 64 - self.buf_len;
            let take = need.min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                Self::compress(&mut self.state, &block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let block: &[u8; 64] = data[..64].try_into().expect("64-byte slice");
            Self::compress(&mut self.state, block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub(crate) fn finalize_hex(mut self) -> String {
        let bit_len = self.total_bytes.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            Self::compress(&mut self.state, &block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        Self::compress(&mut self.state, &block);
        self.state.iter().map(|v| format!("{v:08x}")).collect()
    }
}

pub(crate) fn sha256_hex(input: &[u8]) -> String {
    let mut hasher = Sha256Hasher::new();
    hasher.update(input);
    hasher.finalize_hex()
}

fn cover_cache_dir(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    if let Some(raw) = std::env::var_os("KOTATSU_PROFILE_DIR") {
        let p = std::path::PathBuf::from(raw);
        if !p.as_os_str().is_empty() {
            return Some(p.join("cover-cache"));
        }
    }
    app.path().app_local_data_dir().ok().map(|d| d.join("cover-cache"))
}

fn read_disk_cache_frame(
    dir: &std::path::Path,
    filename: &str,
    max_bytes: usize,
    max_tag: u8,
    max_age_secs: Option<u64>,
) -> Option<Vec<u8>> {
    let path = dir.join(filename);
    let meta = std::fs::metadata(&path).ok()?;
    let len = meta.len();
    if len < 2 || len > (1 + max_bytes) as u64 {
        return None;
    }
    if let Some(ttl) = max_age_secs {
        let age = meta.modified().ok().and_then(|m| m.elapsed().ok()).map(|d| d.as_secs()).unwrap_or(ttl + 1);
        if age > ttl {
            return None;
        }
    }
    let bytes = std::fs::read(&path).ok()?;
    if bytes.len() >= 2 && bytes.len() <= 1 + max_bytes && bytes[0] >= 1 && bytes[0] <= max_tag {
        Some(bytes)
    } else {
        None
    }
}

fn write_disk_cache_frame(dir: &std::path::Path, filename: &str, frame: &[u8]) {
    static WRITE_COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    if frame.len() < 2 || std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let dest = dir.join(filename);
    let tmp = dir.join(format!("{filename}.{}.{}.tmp", std::process::id(), rand::random::<u32>()));
    if std::fs::write(&tmp, frame).is_ok() {
        if std::fs::rename(&tmp, &dest).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
    let count = WRITE_COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if count % 64 == 0 {
        let dir_owned = dir.to_path_buf();
        std::thread::spawn(move || prune_cover_cache(&dir_owned, 3000, 300 * 1024 * 1024));
    }
}

fn prune_cover_cache(dir: &std::path::Path, max_files: usize, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return; };
    let mut items: Vec<(std::path::PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("tmp") {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                let sz = meta.len();
                total = total.saturating_add(sz);
                items.push((path, sz, meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH)));
            }
        }
    }
    if items.len() <= max_files && total <= max_bytes {
        return;
    }
    items.sort_by_key(|item| item.2);
    let mut remaining_files = items.len();
    for (path, sz, _) in items {
        if remaining_files <= max_files && total <= max_bytes {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            remaining_files = remaining_files.saturating_sub(1);
            total = total.saturating_sub(sz);
        }
    }
}
struct LaunchTarget(std::sync::Mutex<Option<(String, String)>>);

fn parse_launch_target_from(args: impl IntoIterator<Item = String>) -> Option<(String, String)> {
    let mut iter = args.into_iter().skip(1);
    while let Some(arg) = iter.next() {
        if arg == "--open-manga" {
            let source = iter.next()?;
            let manga_id = iter.next()?;
            if db::is_source_id(&source) && manga_id.parse::<i64>().is_ok() {
                return Some((source, manga_id));
            }
            return None;
        }
    }
    None
}

#[tauri::command]
fn take_launch_target(state: tauri::State<LaunchTarget>) -> Option<(String, String)> {
    state.0.lock().ok()?.take()
}
fn classify_bridge_send_error(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() {
        "Nguồn phản hồi quá chậm, quá thời gian chờ. Vui lòng thử lại."
    } else {
        "Không kết nối được cầu nối"
    }
}

fn is_idempotent_bridge_action(action: &str) -> bool {
    matches!(
        action,
        "sources"
            | "sources_all"
            | "source_domain"
            | "filter_options"
            | "list"
            | "resolve_saved"
            | "related"
            | "alternatives"
            | "global_search"
            | "search_suggest"
            | "probe_sources"
            | "cover_handles"
            | "discover_for_you"
            | "discover_top"
    )
}

fn is_safe_live_retry_action(action: &str) -> bool {
    is_idempotent_bridge_action(action)
        || matches!(
            action,
            "details" | "pages" | "page" | "page_image" | "image" | "chapter_counts" | "prefetch"
        )
}

fn send_on_bridge_with_retry<F>(
    bridge: &Bridge,
    allow_live_retry: bool,
    mut build_and_send: F,
) -> Result<reqwest::blocking::Response, (reqwest::Error, bool)>
where
    F: FnMut(&Bridge, bool) -> Result<reqwest::blocking::Response, reqwest::Error>,
{
    match build_and_send(bridge, false) {
        Ok(r) => Ok(r),
        Err(err) if !err.is_timeout() => {
            if allow_live_retry && bridge.is_alive() {
                match build_and_send(bridge, true) {
                    Ok(r) => return Ok(r),
                    Err(err2) if err2.is_connect() && bridge.is_alive() => {
                        std::thread::sleep(Duration::from_millis(150));
                        match build_and_send(bridge, true) {
                            Ok(r) => return Ok(r),
                            Err(err3) => {
                                let should_restart = !err3.is_timeout() && (err3.is_connect() || !bridge.is_alive());
                                return Err((err3, should_restart));
                            }
                        }
                    }
                    Err(err2) => {
                        let should_restart = !err2.is_timeout() && (err2.is_connect() || !bridge.is_alive());
                        return Err((err2, should_restart));
                    }
                }
            }
            let should_restart = err.is_connect() || !bridge.is_alive();
            Err((err, should_restart))
        }
        Err(err) => Err((err, false)),
    }
}

fn send_bridge_with_recovery<F>(
    app: &tauri::AppHandle,
    allow_live_retry: bool,
    allow_restart_retry: bool,
    mut build_and_send: F,
) -> Result<(std::sync::Arc<Bridge>, reqwest::blocking::Response), String>
where
    F: FnMut(&Bridge, bool) -> Result<reqwest::blocking::Response, reqwest::Error>,
{
    let state = app.state::<State>();
    let mut b = state.0.get(app)?;
    match send_on_bridge_with_retry(&b, allow_live_retry, &mut build_and_send) {
        Ok(r) => Ok((b, r)),
        Err((err, should_restart)) => {
            if should_restart && allow_restart_retry {
                b = state.0.restart_and_get(app, b.port)?;
                let r = build_and_send(&b, false).map_err(|e2| classify_bridge_send_error(&e2).to_string())?;
                Ok((b, r))
            } else {
                if !b.is_alive() {
                    let _ = state.0.restart_and_get(app, b.port);
                }
                Err(classify_bridge_send_error(&err).to_string())
            }
        }
    }
}

#[tauri::command]
async fn bridge(app:tauri::AppHandle, action:String, arg:Option<String>, payload:Option<Value>)->Result<Value,String>{
 let input=arg.unwrap_or_default();
 let (path,body)=match action.as_str(){
 "cover_handles"=>("/cover-handles".into(),Some(payload.ok_or("Thiếu dữ liệu bìa")?)),
 "page_image"=>("/page-image".into(),Some(payload.ok_or("Thiếu dữ liệu trang")?)),
 "global_search"=>("/global-search".into(),Some(payload.ok_or("Thiếu dữ liệu tìm kiếm")?)),
 "search_suggest"=>("/search-suggest".into(),Some(payload.ok_or("Thiếu từ khóa tìm kiếm")?)),
 "discover_for_you"=>("/discover/for-you".into(),Some(payload.ok_or("Thiếu dữ liệu khám phá")?)),
 "discover_top"=>("/discover/top".into(),Some(payload.ok_or("Thiếu dữ liệu bảng xếp hạng")?)),
 "probe_sources"=>("/sources/probe".into(),Some(payload.ok_or("Thiếu danh sách nguồn")?)),
 "prefetch"=>("/prefetch".into(),Some(payload.ok_or("Thiếu danh sách trang")?)),
 "erase_propose"=>("/erase/propose".into(),Some(payload.ok_or("Thiếu vùng tẩy")?)),
 "erase_remember"=>("/erase/remember".into(),Some(payload.ok_or("Thiếu vùng tẩy")?)),
 "filter_options" if !input.is_empty() && input.len()<=80 && input.bytes().all(|c|c.is_ascii_uppercase()||c.is_ascii_digit()||c==b'_')=>(format!("/sources/{input}/filter-options"),None),
 "source_domain" if db::is_source_id(&input)=>(format!("/sources/{input}/domain"),None),
 "sources"=>("/sources".into(),None),
 "sources_all"=>("/sources?all=1".into(),None),
 "list" if !input.is_empty() && input.len()<=80 && input.bytes().all(|c|c.is_ascii_uppercase()||c.is_ascii_digit()||c==b'_')=>(format!("/sources/{input}/list"),Some(payload.unwrap_or_else(||json!({"offset":0})))),
 "resolve_saved" if !input.is_empty() && input.len()<=80 && input.bytes().all(|c|c.is_ascii_uppercase()||c.is_ascii_digit()||c==b'_')=>(format!("/sources/{input}/resolve-saved"),Some(payload.ok_or("Thiếu dữ liệu truyện")?)), 
 "chapter_counts"=>("/chapter-counts".into(),Some(payload.ok_or("Thiếu danh sách truyện cần đếm chương")?)),
 "related"=>("/related".into(),Some(payload.unwrap_or_else(||json!({"mangaHandle":input})))),
 "alternatives"=>("/alternatives".into(),Some(payload.ok_or("Thiếu tên truyện")?)),
 "details"=>{let mut obj=match payload{Some(Value::Object(map))=>map,_=>serde_json::Map::new()};obj.insert("mangaHandle".into(),Value::String(input.clone()));("/details".into(),Some(Value::Object(obj)))},"pages"=>("/pages".into(),Some(json!({"chapterHandle":input}))),"page"=>("/page-url".into(),Some(json!({"pageHandle":input}))),"image"=>("/image".into(),Some(json!({"imageHandle":input}))),_=>return Err("Yêu cầu không hợp lệ".into())};
 tauri::async_runtime::spawn_blocking(move || {
  let (b, res) = send_bridge_with_recovery(
   &app,
   is_safe_live_retry_action(&action),
   is_idempotent_bridge_action(&action),
   |bridge_ref, close| {
    let url = format!("http://127.0.0.1:{}{path}", bridge_ref.port);
    let mut req = match body.as_ref() {
     Some(body) => bridge_ref.client.post(url).json(body),
     None => bridge_ref.client.get(url),
    }
    .header("X-Bridge-Token", &bridge_ref.token);
    if close {
     req = req.header("Connection", "close");
    }
    req.send()
   },
  )?;
  if !res.status().is_success(){return Err(record_and_read_bridge_error(&b, &input, res));}
  if action=="image" {use base64::Engine; let mime=res.headers().get("content-type").and_then(|v|v.to_str().ok()).unwrap_or("").to_owned(); if !matches!(mime.as_str(),"image/png"|"image/jpeg"|"image/webp"|"image/gif"|"image/avif"){return Err("Định dạng ảnh không hỗ trợ".into());} let bytes=res.bytes().map_err(|e|e.to_string())?; Ok(json!(format!("data:{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(bytes))))}else{let mut value:Value=res.json().map_err(|e|e.to_string())?; if action=="erase_remember" {for field in ["hash_horizontal","hash_vertical","page_id"] {if let Some(item)=value["rule"].get_mut(field){if let Some(n)=item.as_i64(){*item=Value::String(n.to_string());}}}} Ok(value)}
 }).await.map_err(|e|e.to_string())?
}
fn resolve_cover_frame(
    app: &tauri::AppHandle,
    pipeline: &CoverPipeline,
    target: &CoverTarget,
) -> Result<std::sync::Arc<Vec<u8>>, String> {
    use std::io::Read;
    if let Some(hit) = pipeline.memory_get(target.mem_key()) {
        return Ok(hit);
    }

    let (slot, is_leader) = {
        let mut map = pipeline.inflight.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(target.mem_key()) {
            (existing.clone(), false)
        } else {
            let fresh = std::sync::Arc::new(CoverInflightSlot {
                result: std::sync::Mutex::new(None),
                cv: std::sync::Condvar::new(),
            });
            map.insert(target.mem_key().to_owned(), fresh.clone());
            (fresh, true)
        }
    };

    if !is_leader {
        let deadline = std::time::Instant::now() + Duration::from_secs(50);
        let mut guard = slot.result.lock().unwrap_or_else(|e| e.into_inner());
        while guard.is_none() {
            let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else {
                return Err("Nguồn phản hồi quá chậm, quá thời gian chờ. Vui lòng thử lại.".into());
            };
            let (next_g, timeout_res) = slot.cv.wait_timeout(guard, rem).unwrap_or_else(|e| e.into_inner());
            guard = next_g;
            if timeout_res.timed_out() && guard.is_none() {
                return Err("Nguồn phản hồi quá chậm, quá thời gian chờ. Vui lòng thử lại.".into());
            }
        }
        return guard.as_ref().expect("settled result").clone();
    }

    let mut leader = InflightLeaderGuard {
        map: &pipeline.inflight,
        key: target.mem_key().to_owned(),
        slot,
        settled: false,
    };

    let outcome = (|| -> Result<std::sync::Arc<Vec<u8>>, String> {
        if let Some(hit) = pipeline.memory_get(target.mem_key()) {
            return Ok(hit);
        }
        let cache_dir = cover_cache_dir(app);
        if let (Some(ref dir), Some(key)) = (&cache_dir, target.disk_key()) {
            if let Some(cached) = read_disk_cache_frame(dir, key, COVER_MAX_BYTES, 5, None) {
                let arc = std::sync::Arc::new(cached);
                pipeline.memory_insert(target.mem_key().to_owned(), arc.clone());
                return Ok(arc);
            }
        }

        let _permit = pipeline.acquire_bridge_permit();
        let payload = target.bridge_payload();
        let (bridge, response) = send_bridge_with_recovery(app, true, true, |b, close| {
            let mut req = b.client
                .post(format!("http://127.0.0.1:{}/cover", b.port))
                .header("X-Bridge-Token", &b.token)
                .json(&payload);
            if close {
                req = req.header("Connection", "close");
            }
            req.send()
        })?;
        if !response.status().is_success() {
            return Err(record_and_read_bridge_error(&bridge, "", response));
        }
        let mime_tag: u8 = match response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("") {
            "image/jpeg" => 1,
            "image/png" => 2,
            "image/webp" => 3,
            "image/gif" => 4,
            "image/avif" => 5,
            _ => return Err("Định dạng ảnh không hỗ trợ".into()),
        };
        if response.content_length().is_some_and(|n| n == 0 || n > COVER_MAX_BYTES as u64) {
            return Err("Phản hồi ảnh bìa không hợp lệ".into());
        }
        let cap = 1 + response.content_length().unwrap_or(32 * 1024).min(COVER_MAX_BYTES as u64) as usize;
        let mut frame = Vec::with_capacity(cap);
        frame.push(mime_tag);
        response.take((COVER_MAX_BYTES + 1) as u64).read_to_end(&mut frame).map_err(|_| "Phản hồi ảnh bìa không hợp lệ".to_string())?;
        if frame.len() <= 1 || frame.len() > 1 + COVER_MAX_BYTES {
            return Err("Phản hồi ảnh bìa không hợp lệ".into());
        }
        if let (Some(ref dir), Some(key)) = (&cache_dir, target.disk_key()) {
            write_disk_cache_frame(dir, key, &frame);
        }
        let arc = std::sync::Arc::new(frame);
        pipeline.memory_insert(target.mem_key().to_owned(), arc.clone());
        Ok(arc)
    })();

    leader.settle(outcome.clone());
    outcome
}

fn build_cover_http_response(status: u16, content_type: &str, cache_control: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Cache-Control", cache_control)
        .header("Access-Control-Allow-Origin", "*")
        .body(body)
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

fn handle_kotatsu_cover_protocol(
    app: &tauri::AppHandle,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let method = request.method().as_str();
    let is_head = method == "HEAD";
    if method != "GET" && !is_head {
        responder.respond(build_cover_http_response(405, "text/plain; charset=utf-8", "no-store", b"Method Not Allowed".to_vec()));
        return;
    }
    let Ok(parsed_uri) = reqwest::Url::parse(&request.uri().to_string()) else {
        responder.respond(build_cover_http_response(400, "text/plain; charset=utf-8", "no-store", b"Invalid cover URI".to_vec()));
        return;
    };
    if !matches!(parsed_uri.path(), "/cover" | "cover") {
        responder.respond(build_cover_http_response(404, "text/plain; charset=utf-8", "no-store", b"Not Found".to_vec()));
        return;
    }

    let mut handle: Option<String> = None;
    let mut source: Option<String> = None;
    let mut url: Option<String> = None;
    let mut fallback_url: Option<String> = None;
    for (k, v) in parsed_uri.query_pairs() {
        match k.as_ref() {
            "handle" if !v.is_empty() => handle = Some(v.into_owned()),
            "source" if !v.is_empty() => source = Some(v.into_owned()),
            "url" if !v.is_empty() => url = Some(v.into_owned()),
            "fallback" if !v.is_empty() => fallback_url = Some(v.into_owned()),
            _ => {}
        }
    }

    let primary = match parse_cover_target(handle, source.clone(), url) {
        Ok(t) => t,
        Err(msg) => {
            responder.respond(build_cover_http_response(400, "text/plain; charset=utf-8", "no-store", msg.into_bytes()));
            return;
        }
    };
    let fallback = match (source, fallback_url) {
        (Some(src), Some(fb)) if matches!(primary, CoverTarget::Remote { .. }) => {
            match parse_cover_target(None, Some(src), Some(fb)) {
                Ok(t) => Some(t),
                Err(msg) => {
                    responder.respond(build_cover_http_response(400, "text/plain; charset=utf-8", "no-store", msg.into_bytes()));
                    return;
                }
            }
        }
        _ => None,
    };

    let pipeline = app.state::<CoverPipeline>();
    if let Some(frame) = pipeline.memory_get(primary.mem_key()) {
        if let Some(mime) = frame.first().copied().and_then(cover_mime_from_tag) {
            let body = if is_head { Vec::new() } else { frame[1..].to_vec() };
            responder.respond(build_cover_http_response(200, mime, "public, max-age=31536000, immutable", body));
            return;
        }
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pipeline = app_handle.state::<CoverPipeline>();
        let result = match resolve_cover_frame(&app_handle, &pipeline, &primary) {
            Ok(frame) => Ok(frame),
            Err(err) if matches!(err.as_str(), "cover_missing" | "cover_unsupported") => {
                if let Some(ref fb) = fallback {
                    resolve_cover_frame(&app_handle, &pipeline, fb)
                } else {
                    Err(err)
                }
            }
            Err(err) => Err(err),
        };
        match result {
            Ok(frame) => {
                if let Some(mime) = frame.first().copied().and_then(cover_mime_from_tag) {
                    let body = if is_head { Vec::new() } else { frame[1..].to_vec() };
                    responder.respond(build_cover_http_response(200, mime, "public, max-age=31536000, immutable", body));
                } else {
                    responder.respond(build_cover_http_response(502, "text/plain; charset=utf-8", "no-store", b"Unsupported cover format".to_vec()));
                }
            }
            Err(err) => {
                let status = if matches!(err.as_str(), "cover_missing" | "cover_unsupported") { 404 } else { 502 };
                responder.respond(build_cover_http_response(status, "text/plain; charset=utf-8", "no-store", err.into_bytes()));
            }
        }
    });
}

#[tauri::command]
async fn cover_binary(app: tauri::AppHandle, image_handle: Option<String>, source: Option<String>, url: Option<String>) -> Result<tauri::ipc::Response, String> {
    let target = parse_cover_target(image_handle, source, url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let pipeline = app.state::<CoverPipeline>();
        let frame = resolve_cover_frame(&app, &pipeline, &target)?;
        Ok(tauri::ipc::Response::new(frame.as_ref().clone()))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn page_binary(app: tauri::AppHandle, page_handle: String, apply_erase: bool) -> Result<tauri::ipc::Response, String> {
    use std::io::Read;
    if page_handle.len() != 36 || !page_handle.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("Trang không hợp lệ".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        const META_MAX: usize = 512 * 1024;
        const IMAGE_MAX: usize = 32 * 1024 * 1024;
        const FRAME_MAX: usize = 4 + META_MAX + IMAGE_MAX;
        let (bridge, response) = send_bridge_with_recovery(&app, true, false, |b, close| {
            let mut req = b.client
                .post(format!("http://127.0.0.1:{}/page-binary", b.port))
                .header("X-Bridge-Token", &b.token)
                .json(&json!({"pageHandle":page_handle,"applyErase":apply_erase}));
            if close {
                req = req.header("Connection", "close");
            }
            req.send()
        })?;
        if !response.status().is_success() {
            return Err(record_and_read_bridge_error(&bridge, "", response));
        }
        let invalid = "Phản hồi ảnh không hợp lệ";
        if response.headers().get("content-type").and_then(|h| h.to_str().ok()) != Some("application/octet-stream")
            || response.content_length().is_some_and(|n| n > FRAME_MAX as u64) {
            return Err(invalid.into());
        }
        let mut bytes = Vec::with_capacity(response.content_length().unwrap_or(0) as usize);
        response.take((FRAME_MAX + 1) as u64).read_to_end(&mut bytes).map_err(|_| invalid.to_string())?;
        let header: [u8; 4] = bytes.get(..4).and_then(|v| v.try_into().ok()).ok_or(invalid)?;
        let len = u32::from_be_bytes(header) as usize;
        if len == 0 || len > META_MAX || bytes.len() > FRAME_MAX { return Err(invalid.into()); }
        let metadata: Value = serde_json::from_slice(bytes.get(4..4 + len).ok_or(invalid)?).map_err(|_| invalid.to_string())?;
        let payload_len = bytes.len() - 4 - len;
        let status = metadata["status"].as_str().ok_or(invalid)?;
        let mime = metadata["mime"].as_str().ok_or(invalid)?;
        if !matches!(mime, "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/avif")
            || !matches!((status, payload_len), ("hidden", 0) | ("visible" | "masked", 1..=IMAGE_MAX)) {
            return Err(invalid.into());
        }
        Ok(tauri::ipc::Response::new(bytes))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn favicon_binary(app: tauri::AppHandle, source: String) -> Result<tauri::ipc::Response, String> {
    use std::io::Read;
    if !db::is_source_id(&source) {
        return Err("Nguồn không hợp lệ".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        const FAVICON_MAX: usize = 2 * 1024 * 1024;
        let cache_dir = cover_cache_dir(&app);
        let cache_key = format!("fav_{source}_{}", sha256_hex(format!("favicon:v1:{source}").as_bytes()));
        if let Some(ref dir) = cache_dir {
            if let Some(cached) = read_disk_cache_frame(dir, &cache_key, FAVICON_MAX, 6, Some(7 * 86400)) {
                return Ok(tauri::ipc::Response::new(cached));
            }
        }
        let (_bridge, response) = send_bridge_with_recovery(&app, true, true, |b, close| {
            let mut req = b.client
                .get(format!("http://127.0.0.1:{}/sources/{source}/favicon", b.port))
                .header("X-Bridge-Token", &b.token);
            if close {
                req = req.header("Connection", "close");
            }
            req.send()
        })?;
        if !response.status().is_success() {
            return Err(format!("favicon_missing ({})", response.status().as_u16()));
        }
        let mime_tag: u8 = match response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("") {
            "image/jpeg" => 1,
            "image/png" => 2,
            "image/webp" => 3,
            "image/gif" => 4,
            "image/avif" => 5,
            "image/x-icon" | "image/vnd.microsoft.icon" => 6,
            _ => return Err("Định dạng biểu tượng không hỗ trợ".into()),
        };
        if response.content_length().is_some_and(|n| n == 0 || n > FAVICON_MAX as u64) {
            return Err("Biểu tượng nguồn không hợp lệ".into());
        }
        let mut frame = Vec::with_capacity(1 + response.content_length().unwrap_or(8 * 1024).min(FAVICON_MAX as u64) as usize);
        frame.push(mime_tag);
        response.take((FAVICON_MAX + 1) as u64).read_to_end(&mut frame).map_err(|_| "Biểu tượng nguồn không hợp lệ".to_string())?;
        if frame.len() <= 1 || frame.len() > 1 + FAVICON_MAX {
            return Err("Biểu tượng nguồn không hợp lệ".into());
        }
        if let Some(ref dir) = cache_dir {
            write_disk_cache_frame(dir, &cache_key, &frame);
        }
        Ok(tauri::ipc::Response::new(frame))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_verified_sources(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let bridge = state.0.get(&app)?;
        Ok(bridge.verified_sources.lock().map(|g| g.clone()).unwrap_or_default())
    }).await.map_err(|e| e.to_string())?
}

fn push_source_domains(bridge: &Bridge, domains: &db::SourceDomains) -> Result<(), String> {
    let url = format!("http://127.0.0.1:{}/source-domains", bridge.port);
    let response = send_on_bridge_with_retry(bridge, true, |b, close| {
        let mut req = b.client.post(&url).header("X-Bridge-Token", &b.token).json(domains);
        if close {
            req = req.header("Connection", "close");
        }
        req.send()
    })
    .map_err(|_| "Không đồng bộ được tên miền với cầu nối".to_string())?;
    response
        .error_for_status()
        .map_err(|_| "Không đồng bộ được tên miền với cầu nối".to_string())?;
    Ok(())
}

fn ensure_domains_synced(app: &tauri::AppHandle, bridge: &Bridge) -> Result<(), String> {
    if bridge.domains_synced_fast.load(std::sync::atomic::Ordering::Acquire) {
        return Ok(());
    }
    let mut synced = bridge.domains_synced.lock().map_err(|_| "Không khóa được cấu hình tên miền")?;
    if !*synced {
        push_source_domains(bridge, &db::load_source_domains(app)?)?;
        hydrate_persisted_verify_cookies(app, bridge);
        *synced = true;
        bridge.domains_synced_fast.store(true, std::sync::atomic::Ordering::Release);
    }
    Ok(())
}

#[tauri::command]
async fn get_source_domains(app: tauri::AppHandle) -> Result<db::SourceDomains, String> {
    tauri::async_runtime::spawn_blocking(move || db::load_source_domains(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_source_domain(app: tauri::AppHandle, source: String, domain: Option<String>, suffix: Option<String>) -> Result<db::SourceDomains, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let bridge = state.0.wait_ready()?;
        let mut synced = bridge.domains_synced.lock().map_err(|_| "Không khóa được cấu hình tên miền")?;
        let domains = db::save_source_domain(&app, &source, domain.as_deref(), suffix.as_deref())?;
        *synced = false;
        bridge.domains_synced_fast.store(false, std::sync::atomic::Ordering::Release);
        push_source_domains(&bridge, &domains).map_err(|_| "Đã lưu cục bộ, chưa áp dụng được tên miền. Hãy thử lại.")?;
        *synced = true;
        bridge.domains_synced_fast.store(true, std::sync::atomic::Ordering::Release);
        Ok(domains)
    }).await.map_err(|e| e.to_string())?
}

fn sync_rules(app: &tauri::AppHandle, bridge: &Bridge) -> Result<Value, String> {
    let _guard = bridge.sync_lock.lock().map_err(|_| "Không khóa được bộ tẩy ảnh")?;
    let rules = db::load_raw_hidden_images(app)?;
    let response = bridge.client.post(format!("http://127.0.0.1:{}/erase/rules", bridge.port))
        .header("X-Bridge-Token", &bridge.token).json(&json!({"rules": rules})).send()
        .map_err(|_| "Không kết nối được bộ tẩy ảnh")?;
    response.error_for_status().map_err(|_| "Không đồng bộ được ảnh ẩn")?
        .json().map_err(|_| "Phản hồi ảnh ẩn không hợp lệ".into())
}
#[tauri::command]
async fn sync_erase_rules(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let bridge = state.0.wait_ready()?;
        sync_rules(&app, &bridge)
    }).await.map_err(|e| e.to_string())?
}
fn normalize_verify_host(raw: &str) -> String {
    raw.trim().trim_end_matches('.').to_ascii_lowercase()
}

pub(crate) fn registrable_domain(host: &str) -> String {
    let clean = normalize_verify_host(host);
    let labels: Vec<&str> = clean.split('.').filter(|s| !s.is_empty()).collect();
    if labels.len() <= 2 {
        return clean;
    }
    let sld = labels[labels.len() - 2];
    let second_level_cc = matches!(sld, "co" | "com" | "net" | "org" | "edu" | "gov" | "ac");
    if second_level_cc && labels[labels.len() - 1].len() == 2 && labels.len() >= 3 {
        labels[labels.len() - 3..].join(".")
    } else {
        labels[labels.len() - 2..].join(".")
    }
}

fn is_google_oauth_host(host: &str) -> bool {
    let h = normalize_verify_host(host);
    h == "accounts.google.com"
        || h.ends_with(".accounts.google.com")
        || h == "accounts.youtube.com"
        || h == "oauth2.googleapis.com"
        || h == "myaccount.google.com"
        || h == "gds.google.com"
}

pub(crate) fn is_same_verify_origin(target: &reqwest::Url, candidate: &reqwest::Url) -> bool {
    if !is_verify_navigation(candidate) {
        return false;
    }
    let Some(target_host) = target.host_str().map(normalize_verify_host) else {
        return false;
    };
    let Some(cand_host) = candidate.host_str().map(normalize_verify_host) else {
        return false;
    };
    if cand_host == target_host || registrable_domain(&cand_host) == registrable_domain(&target_host) {
        return true;
    }
    cand_host == "challenges.cloudflare.com"
        || cand_host.ends_with(".challenges.cloudflare.com")
        || cand_host == "ddos-guard.net"
        || cand_host.ends_with(".ddos-guard.net")
        || is_google_oauth_host(&cand_host)
}

fn format_bridge_error(status: u16, body: &[u8]) -> String {
    if let Ok(value) = serde_json::from_slice::<Value>(body) {
        if let Some(code) = value["error"].as_str() {
            if matches!(code, "cover_missing" | "cover_unsupported") {
                return code.to_string();
            }
            if matches!(code, "unknown_handle" | "unknown_page_or_field") {
                return "stale_bridge_handle".to_string();
            }
        }
        if let Some(message) = value["message"].as_str().filter(|s| !s.trim().is_empty()) {
            return if message.contains("HTTP ") { message.into() } else { format!("{message} (HTTP {status})") };
        }
    }
    match status {
        401 => "Nguồn yêu cầu đăng nhập (HTTP 401).".into(),
        403 => "Nguồn chặn hoặc yêu cầu xác minh truy cập (HTTP 403).".into(),
        404 => "Không tìm thấy nội dung trên nguồn (HTTP 404).".into(),
        429 => "Nguồn giới hạn tần suất truy cập (HTTP 429). Thử lại sau.".into(),
        504 => "Nguồn phản hồi quá chậm (HTTP 504).".into(),
        _ => format!("Nguồn không phản hồi như yêu cầu (HTTP {status})."),
    }
}
fn record_and_read_bridge_error(bridge: &Bridge, source_hint: &str, response: reqwest::blocking::Response) -> String {
    use std::io::Read;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    if response.take(4096).read_to_end(&mut bytes).is_err() { bytes.clear(); }
    if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
        if let Some(verify_url) = value["verifyUrl"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(parsed) = reqwest::Url::parse(verify_url) {
                if let Ok(mut map) = bridge.verify_urls.lock() {
                    if let Some(host) = parsed.host_str() {
                        map.insert(registrable_domain(host), verify_url.to_string());
                    }
                    if !source_hint.is_empty() && db::is_source_id(source_hint) {
                        map.insert(source_hint.to_string(), verify_url.to_string());
                    } else if let Some(body_src) = value["source"].as_str().map(str::trim).filter(|s| db::is_source_id(s)) {
                        map.insert(body_src.to_string(), verify_url.to_string());
                    }
                }
            }
        }
    }
    format_bridge_error(status, &bytes)
}

#[cfg(test)]
#[test]
fn upstream_error_messages_and_verify_origin() {
    assert!(format_bridge_error(403,b"{}").contains("HTTP 403"));
    assert!(format_bridge_error(502,br#"{"message":"Upstream (HTTP 503)."}"#).contains("HTTP 503"));
    assert_eq!(format_bridge_error(404, br#"{"error":"unknown_page_or_field"}"#), "stale_bridge_handle");
    assert_eq!(format_bridge_error(404, br#"{"error":"unknown_handle"}"#), "stale_bridge_handle");
    assert!(format_bridge_error(404, br#"{"error":"not_found"}"#).contains("HTTP 404"));
    let target = reqwest::Url::parse("https://www.hentaivnx.autos/tim-truyen?page=2").unwrap();
    let same = reqwest::Url::parse("https://hentaivnx.autos/login").unwrap();
    let cf = reqwest::Url::parse("https://challenges.cloudflare.com/cdn-cgi/challenge").unwrap();
    let ad = reqwest::Url::parse("https://betvip99.club/promo").unwrap();
    assert!(is_same_verify_origin(&target, &same));
    assert!(is_same_verify_origin(&target, &cf));
    assert!(!is_same_verify_origin(&target, &ad));
}

fn is_lockfile_busy(dir: &std::path::Path) -> bool {
    let lock = dir.join("EBWebView").join("lockfile");
    if !lock.is_file() {
        return false;
    }
    matches!(
        std::fs::OpenOptions::new().write(true).open(&lock),
        Err(ref e) if e.raw_os_error() == Some(32)
    )
}

fn configure_portable_env() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(exe_dir) = exe.parent() else {
        return;
    };
    if !exe_dir.join("portable.marker").is_file() {
        return;
    }
    let data_root = exe_dir.join("data");
    let profile_dir = data_root.join("profile");
    let verify_dir = data_root.join("verify-webview");
    let webview_dir = data_root.join("webview");
    let _ = std::fs::create_dir_all(&profile_dir);
    let _ = std::fs::create_dir_all(&verify_dir);
    if std::env::var_os("KOTATSU_PROFILE_DIR").is_none() {
        std::env::set_var("KOTATSU_PROFILE_DIR", &profile_dir);
    }
    if std::env::var_os("KOTATSU_VERIFY_WEBVIEW_DIR").is_none() {
        std::env::set_var("KOTATSU_VERIFY_WEBVIEW_DIR", &verify_dir);
    }
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        let chosen = if !is_lockfile_busy(&webview_dir) {
            webview_dir
        } else {
            let alt = data_root.join("webview-side-by-side");
            if !is_lockfile_busy(&alt) {
                alt
            } else {
                data_root.join(format!("webview-{}", std::process::id()))
            }
        };
        let _ = std::fs::create_dir_all(&chosen);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", chosen);
    }
}

fn ensure_webview2_data_dir() {
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--dns-over-https-mode=automatic --dns-over-https-templates=https://dns.google/dns-query",
        );
    }
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_some() {
        return;
    }
    let Some(local) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let default_root = std::path::PathBuf::from(local).join("app.kotatsu.desktop");
    if !is_lockfile_busy(&default_root) {
        return;
    }
    let candidate = default_root.join("side-by-side-v25");
    let chosen = if is_lockfile_busy(&candidate) {
        default_root.join(format!("side-by-side-{}", std::process::id()))
    } else {
        candidate
    };
    if std::fs::create_dir_all(&chosen).is_ok() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", chosen);
    }
}

fn main(){configure_portable_env(); ensure_webview2_data_dir(); let launch=parse_launch_target_from(std::env::args()); let app=tauri::Builder::default().plugin(tauri_plugin_dialog::init()).manage(State(LazyBridge::spawn())).manage(CoverPipeline::new()).manage(LaunchTarget(std::sync::Mutex::new(launch))).register_asynchronous_uri_scheme_protocol("kotatsu-cover", |ctx, request, responder| { handle_kotatsu_cover_protocol(ctx.app_handle(), request, responder); }).setup(|app| { let handle = app.handle().clone(); { let state = handle.state::<State>(); let _ = state.0.verify_coord.app_handle.set(handle.clone()); } let bg_handle = handle.clone(); tauri::async_runtime::spawn_blocking(move || { let state = bg_handle.state::<State>(); if let Ok(bridge) = state.0.wait_ready() { warm_bridge_once(&bg_handle, &bridge); } }); let db_path = db::app_database_path(&handle)?; let sync_enabled = db::is_lan_sync_enabled_in_db(&db_path); let sync_svc = lan_sync::LanSyncService::start(db_path, Some(handle.clone()), sync_enabled); handle.manage(sync_svc); if let Some(window) = app.get_webview_window("main") { if let Some(icon) = handle.default_window_icon() { let _ = window.set_icon(icon.clone()); } window_bounds::install(window.clone()); let main_close_app = handle.clone(); window.on_window_event(move |event| { if matches!(event, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed) { main_close_app.state::<State>().0.verify_coord.shutting_down.store(true, std::sync::atomic::Ordering::SeqCst); if let Some(v) = main_close_app.get_webview_window("verify") { let _ = v.destroy(); } } }); } Ok(()) }).invoke_handler(tauri::generate_handler![bridge,cover_binary,favicon_binary,get_verified_sources,page_binary,open_external_url,open_verify_window,toggle_window_fullscreen,set_window_cursor_position,create_manga_shortcut,take_launch_target,get_source_domains,set_source_domain,db::get_library_snapshot,db::get_manga_overrides,db::set_manga_override,db::list_dismissed_manga,db::set_dismissed_manga,db::replace_manga_source,db::create_category,db::rename_category,db::delete_category,db::set_manga_categories,db::update_saved_manga_cover,db::remove_history_item,db::toggle_bookmark,db::remove_bookmark,db::update_source_state,db::set_sources_enabled,sync_erase_rules,db::get_settings,db::update_settings,db::list_hidden_images,db::add_hidden_image,db::delete_hidden_image,db::inspect_backup,db::import_backup,db::backup_view,db::export_backup,db::save_history_progress,db::toggle_favourite,lan_sync::lan_sync_status,lan_sync::lan_sync_set_enabled,lan_sync::lan_sync_discover,lan_sync::lan_sync_sync_now,lan_sync::lan_sync_add_peer,lan_sync::lan_sync_remove_peer,lan_sync::lan_sync_poke,updater::check_app_update,updater::download_and_install_update]).build(tauri::generate_context!()).expect("Windows application startup failed"); app.run(|handle,event|{if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }){if let Some(svc) = handle.try_state::<std::sync::Arc<lan_sync::LanSyncService>>() { svc.shutdown(); } handle.state::<State>().0.shutdown();}});}

fn validate_external_url(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len()>2048 || raw.chars().any(|c|c.is_whitespace()||c.is_control()||matches!(c,'\''|'"'|'\\')) { return Err("Đường dẫn không hợp lệ".into()); }
    let url=reqwest::Url::parse(raw).map_err(|_|"Đường dẫn không hợp lệ")?;
    if !matches!(url.scheme(),"http"|"https") || !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() { return Err("Chỉ hỗ trợ đường dẫn web không kèm thông tin đăng nhập".into()); }
    Ok(url.to_string())
}
fn is_verify_navigation(url: &reqwest::Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty() && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            let host = host.trim_end_matches('.');
            host != "localhost" && !host.ends_with(".localhost")
        })
}

const VERIFY_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0";

fn remember_webview_user_agent(app: &tauri::AppHandle, coord: &VerifyCoordinator, ua: &str) {
    let clean = ua.trim();
    if clean.is_empty() || clean.len() > 512 {
        return;
    }
    if let Ok(mut guard) = coord.real_user_agent.lock() {
        *guard = Some(clean.to_owned());
    }
    if let Some(root) = verify_webview_root(app) {
        if std::fs::create_dir_all(&root).is_ok() {
            let _ = std::fs::write(root.join("user_agent.txt"), clean);
        }
    }
}

fn resolve_webview_user_agent(app: &tauri::AppHandle, coord: &VerifyCoordinator) -> String {
    if let Ok(guard) = coord.real_user_agent.lock() {
        if let Some(ref ua) = *guard {
            return ua.clone();
        }
    }
    if let Some(root) = verify_webview_root(app) {
        if let Ok(saved) = std::fs::read_to_string(root.join("user_agent.txt")) {
            let clean = saved.trim().to_owned();
            if !clean.is_empty() && clean.len() <= 512 {
                if let Ok(mut guard) = coord.real_user_agent.lock() {
                    *guard = Some(clean.clone());
                }
                return clean;
            }
        }
    }
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(val) = cdp_eval(&main_win, "navigator.userAgent", Duration::from_secs(2)) {
            if let Some(ua) = val.as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 512) {
                remember_webview_user_agent(app, coord, ua);
                return ua.to_owned();
            }
        }
    }
    VERIFY_USER_AGENT.to_owned()
}

#[tauri::command]
fn toggle_window_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    let next = !window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn set_window_cursor_position(window: tauri::WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    if !x.is_finite() || !y.is_finite() {
        return Ok(());
    }
    window
        .set_cursor_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

fn chromium_utc_to_unix_ms(expires_utc: i64) -> Option<i64> {
    if expires_utc <= 0 {
        return None;
    }
    let unix_ms = (expires_utc / 1000).checked_sub(11_644_473_600_000)?;
    (unix_ms > 0).then_some(unix_ms)
}

fn dpapi_unprotect(encrypted: &[u8]) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptUnprotectData(
            p_data_in: *mut DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *mut c_void,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(hmem: *mut c_void) -> *mut c_void;
    }
    if encrypted.is_empty() || encrypted.len() > 4096 {
        return None;
    }
    let mut input_buf = encrypted.to_vec();
    let mut blob_in = DataBlob {
        cb_data: u32::try_from(input_buf.len()).ok()?,
        pb_data: input_buf.as_mut_ptr(),
    };
    let mut blob_out = DataBlob {
        cb_data: 0,
        pb_data: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &mut blob_in,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1, // CRYPTPROTECT_UI_FORBIDDEN
            &mut blob_out,
        )
    };
    if ok == 0 || blob_out.pb_data.is_null() || blob_out.cb_data == 0 {
        if !blob_out.pb_data.is_null() {
            unsafe { LocalFree(blob_out.pb_data.cast()); }
        }
        return None;
    }
    let out = unsafe { std::slice::from_raw_parts(blob_out.pb_data, blob_out.cb_data as usize).to_vec() };
    unsafe { LocalFree(blob_out.pb_data.cast()); }
    Some(out)
}

fn read_shared_file_bytes(path: &std::path::Path, max_bytes: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(7) // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
        .open(path)
        .ok()?;
    let mut out = Vec::new();
    file.take((max_bytes + 1) as u64).read_to_end(&mut out).ok()?;
    (out.len() <= max_bytes).then_some(out)
}

fn is_clearance_cookie_name(name: &str) -> bool {
    matches!(
        name,
        "cf_clearance"
            | "__cf_bm"
            | "UGVyc2lzdFN0b3JhZ2U"
            | ".ASPXAUTH"
            | ".AspNet.ApplicationCookie"
            | ".AspNetCore.Cookies"
    )
        || name.starts_with("cf_chl")
        || name.starts_with("__ddg")
}

fn verify_webview_root(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    if let Some(raw) = std::env::var_os("KOTATSU_VERIFY_WEBVIEW_DIR") {
        let p = std::path::PathBuf::from(raw);
        if !p.as_os_str().is_empty() {
            return Some(p);
        }
    }
    app.path().app_local_data_dir().ok().map(|d| d.join("verify-webview"))
}

fn hydrate_persisted_verify_cookies(app: &tauri::AppHandle, bridge: &Bridge) {
    use base64::Engine;
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Some(p) = verify_webview_root(app) {
        roots.push(p);
    }
    if let Some(raw) = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER") {
        let p = std::path::PathBuf::from(raw);
        if !p.as_os_str().is_empty() && !roots.contains(&p) {
            roots.push(p);
        }
    }
    if let Ok(local_dir) = app.path().app_local_data_dir() {
        if !roots.contains(&local_dir) {
            roots.push(local_dir);
        }
    }
    let Some(eb_root) = roots
        .into_iter()
        .map(|r| r.join("EBWebView"))
        .find(|eb| eb.join("Default").join("Network").join("Cookies").is_file())
    else {
        return;
    };
    let local_state_path = eb_root.join("Local State");
    let cookies_path = eb_root.join("Default").join("Network").join("Cookies");
    let mut master_key = read_shared_file_bytes(&local_state_path, 4 * 1024 * 1024)
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|json| json["os_crypt"]["encrypted_key"].as_str().map(str::to_owned))
        .and_then(|b64| base64::engine::general_purpose::STANDARD.decode(b64).ok())
        .and_then(|raw| raw.strip_prefix(b"DPAPI").and_then(dpapi_unprotect));
    let Some(db_bytes) = read_shared_file_bytes(&cookies_path, 16 * 1024 * 1024) else {
        if let Some(ref mut k) = master_key { k.fill(0); }
        return;
    };
    let tmp_db = std::env::temp_dir().join(format!("kotatsu-verify-cookies-{}-{:08x}.db", std::process::id(), rand::random::<u32>()));
    let tmp_wal = std::path::PathBuf::from(format!("{}-wal", tmp_db.display()));
    let tmp_shm = std::path::PathBuf::from(format!("{}-shm", tmp_db.display()));
    if std::fs::write(&tmp_db, &db_bytes).is_err() {
        if let Some(ref mut k) = master_key { k.fill(0); }
        return;
    }
    if let Some(wal_bytes) = read_shared_file_bytes(&eb_root.join("Default").join("Network").join("Cookies-wal"), 16 * 1024 * 1024) {
        let _ = std::fs::write(&tmp_wal, &wal_bytes);
    }
    if let Some(shm_bytes) = read_shared_file_bytes(&eb_root.join("Default").join("Network").join("Cookies-shm"), 4 * 1024 * 1024) {
        let _ = std::fs::write(&tmp_shm, &shm_bytes);
    }
    let now_unix_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let extracted = (|| -> Option<(i64, Vec<Value>)> {
        let conn = rusqlite::Connection::open_with_flags(
            &tmp_db,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ).ok()?;
        let db_version: i64 = conn.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key='version'", [], |r| r.get(0)).unwrap_or(24);
        let mut stmt = conn.prepare("SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly FROM cookies").ok()?;
        struct RawRow { host_key: String, reg: String, name: String, value: String, enc: Vec<u8>, path: String, exp: i64, sec: bool, http_only: bool }
        let rows = stmt.query_map([], |r| {
            let host_key: String = r.get(0)?;
            Ok(RawRow {
                reg: registrable_domain(host_key.trim_start_matches('.')),
                host_key,
                name: r.get(1)?,
                value: r.get(2)?,
                enc: r.get(3)?,
                path: r.get(4)?,
                exp: r.get(5)?,
                sec: r.get::<_, i64>(6)? != 0,
                http_only: r.get::<_, i64>(7)? != 0,
            })
        }).ok()?.filter_map(Result::ok).collect::<Vec<_>>();
        let clearance_regs: std::collections::HashSet<String> = rows.iter()
            .filter(|r| is_clearance_cookie_name(&r.name) && chromium_utc_to_unix_ms(r.exp).is_none_or(|exp| exp > now_unix_ms))
            .map(|r| r.reg.clone())
            .collect();
        if clearance_regs.is_empty() {
            return None;
        }
        let payload: Vec<Value> = rows.into_iter()
            .filter(|r| clearance_regs.contains(&r.reg) && chromium_utc_to_unix_ms(r.exp).is_none_or(|exp| exp > now_unix_ms))
            .take(250)
            .map(|r| {
                let enc_b64 = if r.value.is_empty() && !r.enc.is_empty() {
                    base64::engine::general_purpose::STANDARD.encode(&r.enc)
                } else {
                    String::new()
                };
                json!({
                    "hostKey": r.host_key,
                    "name": r.name,
                    "value": r.value,
                    "encryptedBase64": enc_b64,
                    "path": r.path,
                    "expiresAtMillis": chromium_utc_to_unix_ms(r.exp),
                    "secure": r.sec,
                    "httpOnly": r.http_only,
                })
            })
            .collect();
        Some((db_version, payload))
    })();
    let _ = std::fs::remove_file(&tmp_db);
    let _ = std::fs::remove_file(&tmp_wal);
    let _ = std::fs::remove_file(&tmp_shm);
    let Some((db_version, payload)) = extracted else {
        if let Some(ref mut k) = master_key { k.fill(0); }
        return;
    };
    if payload.is_empty() {
        if let Some(ref mut k) = master_key { k.fill(0); }
        return;
    }
    let key_b64 = master_key.as_deref()
        .map(|k| base64::engine::general_purpose::STANDARD.encode(k))
        .unwrap_or_default();
    if let Some(ref mut k) = master_key { k.fill(0); }
    let ua = resolve_webview_user_agent(app, &bridge.verify_coord);
    let body = json!({
        "masterKeyBase64": key_b64,
        "dbVersion": db_version,
        "userAgent": ua,
        "cookies": payload,
    });
    if let Ok(res) = bridge.client
        .post(format!("http://127.0.0.1:{}/hydrate-verify-cookies", bridge.port))
        .header("X-Bridge-Token", &bridge.token)
        .json(&body)
        .send()
    {
        if res.status().is_success() {
            if let Ok(val) = res.json::<Value>() {
                if let Some(arr) = val["verifiedSources"].as_array() {
                    let verified: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
                    if !verified.is_empty() {
                        if let Ok(mut guard) = bridge.verified_sources.lock() {
                            for src in &verified {
                                if !guard.contains(src) { guard.push(src.clone()); }
                            }
                        }
                        let _ = app.emit("verify-completed", json!({"hydrated": true, "clearedSources": verified}));
                    }
                }
            }
        }
    }
}

/// MUST execute off the main UI thread (e.g. inside spawn_blocking) because tauri-runtime-wry
/// posts WebviewMessage::CookiesForUrl / Cookies to tao's event loop and blocks on rx.recv().
fn collect_verify_cookies(
    win: &tauri::WebviewWindow,
    target_url: &reqwest::Url,
) -> Vec<Value> {
    let mut cookies = win.cookies_for_url(target_url.clone()).unwrap_or_default();
    let target_reg = target_url.host_str().map(registrable_domain).unwrap_or_default();
    if let Ok(all) = win.cookies() {
        let mut seen: std::collections::HashSet<(String, String, String)> = cookies
            .iter()
            .map(|c| (
                c.name().to_owned(),
                c.domain().unwrap_or_default().to_owned(),
                c.path().unwrap_or("/").to_owned(),
            ))
            .collect();
        for c in all {
            let matches_host = c.domain()
                .map(|d| registrable_domain(d.trim_start_matches('.')) == target_reg)
                .unwrap_or(false);
            if matches_host {
                let key = (
                    c.name().to_owned(),
                    c.domain().unwrap_or_default().to_owned(),
                    c.path().unwrap_or("/").to_owned(),
                );
                if seen.insert(key) {
                    cookies.push(c);
                }
            }
        }
    }
    cookies
        .into_iter()
        .map(|c| {
            json!({
                "name": c.name(),
                "value": c.value(),
                "domain": c.domain(),
                "path": c.path().unwrap_or("/"),
                "expiresAtMillis": c.expires_datetime().map(|dt| dt.unix_timestamp() * 1000),
                "secure": c.secure().unwrap_or(false),
                "httpOnly": c.http_only().unwrap_or(false),
            })
        })
        .collect()
}

fn query_webview_user_agent(win: &tauri::WebviewWindow) -> String {
    cdp_eval(win, "navigator.userAgent", Duration::from_secs(3))
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && s.len() <= 512)
        .unwrap_or_else(|| VERIFY_USER_AGENT.to_string())
}

fn post_verify_cookies_to_bridge(
    app: &tauri::AppHandle,
    target_url: &reqwest::Url,
    source: Option<&str>,
    user_agent: &str,
    payload_cookies: Vec<Value>,
) -> (usize, Vec<String>) {
    let state = app.state::<State>();
    let Ok(bridge) = state.0.wait_ready() else {
        return (0, Vec::new());
    };
    let trimmed_ua = user_agent.trim();
    if !trimmed_ua.is_empty() && trimmed_ua.len() <= 512 {
        remember_webview_user_agent(app, &bridge.verify_coord, trimmed_ua);
    }
    let eff_ua = if trimmed_ua.is_empty() {
        VERIFY_USER_AGENT
    } else {
        trimmed_ua
    };
    let endpoint = format!("http://127.0.0.1:{}/session-cookies", bridge.port);
    let body = json!({
        "url": target_url.as_str(),
        "source": source,
        "userAgent": eff_ua,
        "cookies": payload_cookies,
    });
    let Ok(res) = bridge
        .client
        .post(endpoint)
        .header("X-Bridge-Token", &bridge.token)
        .json(&body)
        .send()
    else {
        return (0, Vec::new());
    };
    if !res.status().is_success() {
        return (0, Vec::new());
    }
    let Ok(val) = res.json::<Value>() else {
        return (0, Vec::new());
    };
    let imported = val["imported"].as_u64().unwrap_or(0) as usize;
    let cleared: Vec<String> = val["clearedSources"]
        .as_array()
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    if !cleared.is_empty() {
        if let Ok(mut guard) = bridge.verified_sources.lock() {
            for s in &cleared {
                if !guard.contains(s) { guard.push(s.clone()); }
            }
        }
    }
    (imported, cleared)
}

/// Evaluates JS in WebView2 DevTools Runtime off the main UI thread.
fn cdp_eval(win: &tauri::WebviewWindow, expression: &str, timeout: Duration) -> Result<Value, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
    let params_str = json!({
        "expression": expression,
        "awaitPromise": true,
        "returnByValue": true,
    })
    .to_string();
    win.with_webview(move |webview| {
        #[cfg(windows)]
        unsafe {
            let tx_err = tx.clone();
            let res: windows::core::Result<()> = (|| {
                let core = webview.controller().CoreWebView2()?;
                let method = windows::core::HSTRING::from("Runtime.evaluate");
                let params = windows::core::HSTRING::from(params_str);
                let handler = webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |hr: windows::core::Result<()>, json_out: String| {
                        match hr {
                            Ok(()) => {
                                let _ = tx.send(Ok(json_out));
                            }
                            Err(e) => {
                                let _ = tx.send(Err(e.to_string()));
                            }
                        }
                        Ok(())
                    },
                ));
                core.CallDevToolsProtocolMethod(&method, &params, &handler)
            })();
            if let Err(e) = res {
                let _ = tx_err.send(Err(e.to_string()));
            }
        }
        #[cfg(not(windows))]
        {
            let _ = tx.send(Err("unsupported".into()));
        }
    })
    .map_err(|e| e.to_string())?;
    let raw = rx.recv_timeout(timeout).map_err(|_| "webview_eval_timeout".to_string())??;
    let parsed: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if !parsed["exceptionDetails"].is_null() {
        return Err(format!("webview_eval_exception: {}", parsed["exceptionDetails"]));
    }
    Ok(parsed["result"]["value"].clone())
}

fn same_origin_parts(a: &reqwest::Url, b: &reqwest::Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str().map(normalize_verify_host) == b.host_str().map(normalize_verify_host)
        && a.port_or_known_default() == b.port_or_known_default()
}

fn is_public_webview_fetch_url(url: &reqwest::Url) -> bool {
    if !is_verify_navigation(url) {
        return false;
    }
    if std::env::var("KOTATSU_QA_ALLOW_LOOPBACK_SOURCE").as_deref() == Ok("1") {
        return true;
    }
    if let Some(host) = url.host_str() {
        let trimmed = host.trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = trimmed.parse::<std::net::IpAddr>() {
            return match ip {
                std::net::IpAddr::V4(v4) => {
                    !(v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified())
                }
                std::net::IpAddr::V6(v6) => !(v6.is_loopback() || v6.is_unspecified()),
            };
        }
    }
    true
}

fn ensure_verify_window(
    app: &tauri::AppHandle,
    coord: &std::sync::Arc<VerifyCoordinator>,
    url: &reqwest::Url,
    source: Option<String>,
    make_visible: bool,
) -> Result<tauri::WebviewWindow, String> {
    if coord.shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Đang đóng ứng dụng".into());
    }
    if let Ok(mut guard) = coord.allowed_origin.lock() {
        *guard = Some(url.clone());
    }
    if make_visible {
        if let Ok(mut guard) = coord.target_url.lock() {
            *guard = Some(url.clone());
        }
        if let Ok(mut guard) = coord.target_source.lock() {
            *guard = source;
        }
    }

    let origin_root = {
        let mut r = url.clone();
        r.set_path("/");
        r.set_query(None);
        r.set_fragment(None);
        r
    };

    if let Some(win) = app.get_webview_window("verify") {
        let cur_url = win
            .url()
            .ok()
            .or_else(|| coord.last_loaded_url.lock().ok().and_then(|g| g.clone()));
        if !make_visible {
            if cur_url.as_ref().is_some_and(|c| same_origin_parts(c, url)) {
                return Ok(win);
            }
            if win.is_visible().unwrap_or(false) {
                return Err("verify_window_busy".into());
            }
            let seq = coord.load_seq();
            win.navigate(origin_root.clone()).map_err(|e| e.to_string())?;
            coord.wait_loaded_after(seq, Duration::from_secs(12));
            if let Ok(mut guard) = coord.last_loaded_url.lock() {
                *guard = Some(origin_root);
            }
            return Ok(win);
        }
        if cur_url.as_ref() != Some(url) {
            win.navigate(url.clone()).map_err(|e| e.to_string())?;
        }
        if !win.is_visible().unwrap_or(false) {
            let _ = win.center();
        }
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let app_c = app.clone();
        let win_c = win.clone();
        let url_c = url.clone();
        let coord_vis = coord.clone();
        let src_c = coord.target_source.lock().ok().and_then(|g| g.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let ua = query_webview_user_agent(&win_c);
            remember_webview_user_agent(&app_c, &coord_vis, &ua);
            let cookies = collect_verify_cookies(&win_c, &url_c);
            if !cookies.is_empty() || src_c.is_some() {
                let (imported, cleared) = post_verify_cookies_to_bridge(&app_c, &url_c, src_c.as_deref(), &ua, cookies);
                if imported > 0 || !cleared.is_empty() {
                    let _ = app_c.emit(
                        "verify-completed",
                        json!({"url": url_c.as_str(), "source": src_c, "imported": imported, "clearedSources": cleared}),
                    );
                }
            }
        });
        return Ok(win);
    }

    let main = app.get_webview_window("main").ok_or("Cửa sổ chính đã đóng")?;
    let boot_url = if make_visible { url.clone() } else { origin_root };
    let seq_before = coord.load_seq();
    let coord_nav = coord.clone();
    let coord_load = coord.clone();
    let app_for_load = app.clone();
    let fallback_url = url.clone();
    let open_error = |_| "Không mở được cửa sổ xác minh".to_string();
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "verify",
        tauri::WebviewUrl::External(boot_url),
    )
    .title("Xác minh nguồn — Kotatsu Desktop")
    .inner_size(960.0, 760.0)
    .min_inner_size(420.0, 520.0)
    .center()
    .visible(make_visible)
    .focused(make_visible)
    .owner(&main)
    .map_err(open_error)?
    .devtools(false)
    .on_navigation(move |cand| {
        coord_nav
            .allowed_origin
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .is_some_and(|allowed| is_same_verify_origin(&allowed, cand))
    })
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_page_load(move |win, payload| {
        if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
            if let Ok(mut u) = coord_load.last_loaded_url.lock() {
                *u = Some(payload.url().clone());
            }
            coord_load.mark_loaded();
            if coord_load.stage2_active.load(std::sync::atomic::Ordering::SeqCst)
                || !win.is_visible().unwrap_or(false)
            {
                return;
            }
            let page_url = payload.url().clone();
            if page_url.host_str().is_some_and(is_google_oauth_host) {
                return;
            }
            if is_verify_navigation(&page_url) {
                if let Ok(mut guard) = coord_load.target_url.lock() {
                    if let Some(prev) = guard.as_ref() {
                        if is_same_verify_origin(prev, &page_url) && page_url.host_str() == prev.host_str() {
                            *guard = Some(page_url.clone());
                        }
                    } else {
                        *guard = Some(page_url.clone());
                    }
                }
            }
            let target_snapshot = coord_load
                .target_url
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .unwrap_or_else(|| fallback_url.clone());
            let source_snapshot = coord_load.target_source.lock().ok().and_then(|g| g.clone());
            let app_clone = app_for_load.clone();
            let win_clone = win.clone();
            let coord_ua = coord_load.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let interstitial = cdp_eval(
                    &win_clone,
                    "Boolean(document.querySelector('#challenge-running, #cf-challenge-running, input[name=\"cf-turnstile-response\"]')) || /^(Just a moment|Attention Required|Vui lòng đợi)/i.test(document.title || '')",
                    Duration::from_secs(4),
                )
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
                if interstitial {
                    return;
                }
                let ua = query_webview_user_agent(&win_clone);
                remember_webview_user_agent(&app_clone, &coord_ua, &ua);
                let cookies = collect_verify_cookies(&win_clone, &target_snapshot);
                if !cookies.is_empty() || source_snapshot.is_some() {
                    let (imported, cleared) = post_verify_cookies_to_bridge(
                        &app_clone,
                        &target_snapshot,
                        source_snapshot.as_deref(),
                        &ua,
                        cookies,
                    );
                    if imported > 0 || (!cleared.is_empty() && source_snapshot.is_some()) {
                        let _ = app_clone.emit(
                            "verify-completed",
                            json!({"url": target_snapshot.as_str(), "source": source_snapshot, "imported": imported, "clearedSources": cleared}),
                        );
                    }
                }
            });
        }
    });
    if let Some(profile_dir) = verify_webview_root(app) {
        if std::fs::create_dir_all(&profile_dir).is_ok() {
            builder = builder.data_directory(profile_dir);
        }
    }
    let verify_win = builder.build().map_err(open_error)?;
    if let Some(icon) = app.default_window_icon() {
        let _ = verify_win.set_icon(icon.clone());
    }
    let app_for_close = app.clone();
    let win_for_close = verify_win.clone();
    let coord_close = coord.clone();
    verify_win.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if coord_close.shutting_down.load(std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            // Keep the verify WebView alive hidden so subsequent pages can reuse its TLS + cookie session.
            api.prevent_close();
            let _ = win_for_close.hide();
            let target_snapshot = coord_close
                .target_url
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .unwrap_or_else(|| reqwest::Url::parse("https://localhost").unwrap());
            let source_snapshot = coord_close.target_source.lock().ok().and_then(|g| g.clone());
            let app_clone = app_for_close.clone();
            let win_clone = win_for_close.clone();
            let coord_bg = coord_close.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _ = cdp_eval(
                    &win_clone,
                    "try{window.stop();document.querySelectorAll('iframe,video,audio').forEach(el=>el.remove())}catch{}",
                    Duration::from_millis(800),
                );
                let ua = query_webview_user_agent(&win_clone);
                remember_webview_user_agent(&app_clone, &coord_bg, &ua);
                let cookies = collect_verify_cookies(&win_clone, &target_snapshot);
                let (imported, cleared) = post_verify_cookies_to_bridge(
                    &app_clone,
                    &target_snapshot,
                    source_snapshot.as_deref(),
                    &ua,
                    cookies,
                );
                let _ = app_clone.emit(
                    "verify-completed",
                    json!({"url": target_snapshot.as_str(), "source": source_snapshot, "imported": imported, "clearedSources": cleared}),
                );
            });
        }
    });
    if !make_visible {
        coord.wait_loaded_after(seq_before, Duration::from_secs(12));
    }
    Ok(verify_win)
}

pub(crate) fn looks_like_challenge_html(bytes: &[u8]) -> bool {
    let sample_len = bytes.len().min(16384);
    let text = String::from_utf8_lossy(&bytes[..sample_len]).to_ascii_lowercase();
    text.contains("id=\"challenge-running\"")
        || text.contains("id='challenge-running'")
        || text.contains("id=\"cf-challenge-running\"")
        || text.contains("id='cf-challenge-running'")
        || text.contains("name=\"cf-turnstile-response\"")
        || text.contains("name='cf-turnstile-response'")
        || text.contains("window._cf_chl_opt")
        || text.contains("<title>just a moment")
        || text.contains("<title>attention required")
        || text.contains("<title>vui lòng đợi")
}

fn start_webview_fetch_server(coord: std::sync::Arc<VerifyCoordinator>) -> Result<(u16, String), String> {
    use base64::Engine;
    use std::io::{BufRead, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token: String = (0..32).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
    let token_srv = token.clone();
    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            let Ok(mut stream) = incoming else { break };
            let coord_c = coord.clone();
            let tok_c = token_srv.clone();
            std::thread::spawn(move || {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
                let write_resp = |s: &mut std::net::TcpStream, status_line: &str, headers: &[(&str, &str)], body: &[u8]| {
                    let mut head = format!("HTTP/1.1 {status_line}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
                    for (k, v) in headers {
                        head.push_str(&format!("{k}: {v}\r\n"));
                    }
                    head.push_str("\r\n");
                    let _ = s.write_all(head.as_bytes());
                    let _ = s.write_all(body);
                };

                let mut reader = std::io::BufReader::new(stream.try_clone().unwrap_or_else(|_| panic!()));
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                    return;
                }
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("");
                let mut content_len: usize = 0;
                let mut got_token = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        break;
                    }
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = trimmed.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse::<usize>().unwrap_or(usize::MAX);
                        } else if k.eq_ignore_ascii_case("x-webview-token") {
                            got_token = v.trim().to_owned();
                        }
                    }
                }
                if method != "POST" || path != "/webview-fetch" {
                    write_resp(&mut stream, "404 Not Found", &[], b"not_found");
                    return;
                }
                if got_token != tok_c {
                    write_resp(&mut stream, "401 Unauthorized", &[], b"unauthorized");
                    return;
                }
                if content_len == 0 || content_len > 16384 {
                    write_resp(&mut stream, "400 Bad Request", &[], b"invalid_length");
                    return;
                }
                let mut body = vec![0u8; content_len];
                if reader.read_exact(&mut body).is_err() {
                    return;
                }
                let Ok(val) = serde_json::from_slice::<Value>(&body) else {
                    write_resp(&mut stream, "400 Bad Request", &[], b"invalid_json");
                    return;
                };
                let raw_url = val["url"].as_str().unwrap_or("");
                let Ok(url) = reqwest::Url::parse(raw_url) else {
                    write_resp(&mut stream, "400 Bad Request", &[], b"invalid_url");
                    return;
                };
                if !is_public_webview_fetch_url(&url) {
                    write_resp(&mut stream, "400 Bad Request", &[], b"disallowed_url");
                    return;
                }
                let Some(app) = coord_c.app_handle.get() else {
                    write_resp(&mut stream, "503 Service Unavailable", &[], b"app_not_ready");
                    return;
                };
                let referer = val["referer"].as_str().unwrap_or("");
                let accept = val["accept"].as_str().unwrap_or("");
                let resource_kind = val["resourceKind"].as_str().unwrap_or("document");
                let target_reg = url.host_str().map(registrable_domain).unwrap_or_default();

                let origin_key = format!(
                    "{}://{}:{}",
                    url.scheme(),
                    url.host_str().unwrap_or(""),
                    url.port_or_known_default().unwrap_or(443)
                );
                let (fetch_slot, win) = {
                    let _guard = match coord_c.op_lock.lock() {
                        Ok(g) => g,
                        Err(e) => e.into_inner(),
                    };
                    let slot = coord_c.acquire_fetch_slot(&origin_key);
                    let w = match ensure_verify_window(app, &coord_c, &url, None, false) {
                        Ok(w) => w,
                        Err(e) => {
                            write_resp(&mut stream, "502 Bad Gateway", &[], e.as_bytes());
                            return;
                        }
                    };
                    (slot, w)
                };
                let url_js = serde_json::to_string(url.as_str()).unwrap_or_else(|_| "\"\"".into());
                let ref_js = serde_json::to_string(referer).unwrap_or_else(|_| "\"\"".into());
                let acc_js = serde_json::to_string(accept).unwrap_or_else(|_| "\"\"".into());
                let expr = format!(
                    r#"(async () => {{
  const target = {url_js};
  const refRaw = {ref_js};
  const accRaw = {acc_js};
  let targetUrl;
  try {{ targetUrl = new URL(target); }} catch {{ return {{ error: 'invalid_url' }}; }}
  if (targetUrl.origin !== location.origin) return {{ needNavigate: true }};
  let refOpt;
  try {{ if (refRaw && new URL(refRaw, location.href).origin === location.origin) refOpt = refRaw; }} catch {{}}
  const headers = {{}};
  if (accRaw) headers['Accept'] = accRaw;
  let res;
  try {{
    res = await fetch(target, {{
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
      ...(refOpt ? {{ referrer: refOpt }} : {{}}),
      ...(Object.keys(headers).length ? {{ headers }} : {{}}),
    }});
  }} catch (err) {{
    return {{ needNavigate: true, reason: String(err || 'fetch_error') }};
  }}
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > 20 * 1024 * 1024) return {{ error: 'too_large' }};
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) {{
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  }}
  return {{
    status: res.status,
    url: res.url || target,
    contentType: res.headers.get('content-type') || 'application/octet-stream',
    cfMitigated: res.headers.get('cf-mitigated') || '',
    bodyBase64: btoa(bin),
  }};
}})()"#
                );
                let stage1 = cdp_eval(&win, &expr, Duration::from_secs(20));
                // Drop the concurrent fetch slot before Stage 2 calls wait_idle_fetches to avoid self-deadlock.
                drop(fetch_slot);

                let mut stage1_status: u64 = 0;
                let mut stage1_url = url.as_str().to_owned();
                let mut stage1_ct = "application/octet-stream".to_owned();
                let mut stage1_cf = String::new();
                let mut stage1_bytes: Option<Vec<u8>> = None;
                let mut stage1_needs_nav = false;

                match stage1 {
                    Ok(out) => {
                        if let Some(err) = out["error"].as_str() {
                            write_resp(&mut stream, "502 Bad Gateway", &[], err.as_bytes());
                            return;
                        }
                        if out["needNavigate"].as_bool().unwrap_or(false) {
                            stage1_needs_nav = true;
                        } else {
                            stage1_status = out["status"].as_u64().unwrap_or(0);
                            stage1_url = out["url"].as_str().unwrap_or(url.as_str()).replace(['\r', '\n'], "");
                            stage1_ct = out["contentType"].as_str().unwrap_or("application/octet-stream").replace(['\r', '\n'], "");
                            stage1_cf = out["cfMitigated"].as_str().unwrap_or("").replace(['\r', '\n'], "");
                            let b64 = out["bodyBase64"].as_str().unwrap_or("");
                            if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64) {
                                stage1_bytes = Some(raw);
                            } else {
                                write_resp(&mut stream, "502 Bad Gateway", &[], b"invalid_base64");
                                return;
                            }
                        }
                    }
                    Err(e) => {
                        if resource_kind != "document" {
                            write_resp(&mut stream, "502 Bad Gateway", &[], e.as_bytes());
                            return;
                        }
                        stage1_needs_nav = true;
                    }
                }

                let stage1_blocked = stage1_needs_nav
                    || stage1_status == 0
                    || stage1_status == 403
                    || stage1_status == 503
                    || !stage1_cf.is_empty()
                    || stage1_bytes.as_deref().is_some_and(looks_like_challenge_html);

                if !stage1_blocked {
                    if let Some(raw_bytes) = stage1_bytes {
                        if coord_c.should_sync_cookies_now(&target_reg) {
                            let ua = query_webview_user_agent(&win);
                            remember_webview_user_agent(app, &coord_c, &ua);
                            let cookies = collect_verify_cookies(&win, &url);
                            if !cookies.is_empty() {
                                let _ = post_verify_cookies_to_bridge(app, &url, None, &ua, cookies);
                            }
                        }
                        let st_str = stage1_status.to_string();
                        let mut hdrs = vec![
                            ("Content-Type", stage1_ct.as_str()),
                            ("X-Upstream-Status", st_str.as_str()),
                            ("X-Upstream-Url", stage1_url.as_str()),
                        ];
                        if !stage1_cf.is_empty() {
                            hdrs.push(("X-Upstream-Cf-Mitigated", stage1_cf.as_str()));
                        }
                        write_resp(&mut stream, "200 OK", &hdrs, &raw_bytes);
                        return;
                    }
                }

                // Stage 2: for document navigations blocked under Sec-Fetch-Mode: cors or cross-host redirect,
                // issue one real top-level hidden navigation and return 403+challenge immediately if interactive.
                if resource_kind == "document" && !win.is_visible().unwrap_or(false) {
                    struct Stage2Guard<'a>(&'a std::sync::atomic::AtomicBool);
                    impl Drop for Stage2Guard<'_> {
                        fn drop(&mut self) {
                            self.0.store(false, std::sync::atomic::Ordering::SeqCst);
                        }
                    }
                    let nav_out = {
                        let _guard = match coord_c.op_lock.lock() {
                            Ok(g) => g,
                            Err(e) => e.into_inner(),
                        };
                        coord_c.wait_idle_fetches(Duration::from_secs(4));
                        if win.is_visible().unwrap_or(false) {
                            Err("verify_window_busy".to_string())
                        } else {
                            if let Ok(mut guard) = coord_c.allowed_origin.lock() {
                                *guard = Some(url.clone());
                            }
                            coord_c.stage2_active.store(true, std::sync::atomic::Ordering::SeqCst);
                            let _stage2 = Stage2Guard(&coord_c.stage2_active);
                            let nonce = format!("nv_{}", rand::random::<u64>());
                            let nonce_js = serde_json::to_string(&nonce).unwrap_or_else(|_| "\"nv\"".into());
                            let cur_same_origin = win.url().ok().is_some_and(|c| same_origin_parts(&c, &url));
                            let nav_started = if cur_same_origin {
                                match cdp_eval(
                                    &win,
                                    &format!("(() => {{ window.__kotatsuNavNonce = {nonce_js}; window.location.assign({url_js}); return true; }})()"),
                                    Duration::from_millis(1200),
                                ) {
                                    Ok(_) => Ok(()),
                                    Err(_) => win.navigate(url.clone()).map_err(|e| e.to_string()),
                                }
                            } else {
                                let _ = cdp_eval(
                                    &win,
                                    &format!("try{{window.__kotatsuNavNonce={nonce_js};}}catch{{}}"),
                                    Duration::from_millis(800),
                                );
                                win.navigate(url.clone()).map_err(|e| e.to_string())
                            };
                            if let Err(e) = nav_started {
                                Err(e)
                            } else {
                                std::thread::sleep(Duration::from_millis(80));
                                let poll_expr = format!(
                                    r#"(() => {{
  if (window.__kotatsuNavNonce === {nonce_js}) return {{ pending: true }};
  if (!location.href || location.href === 'about:blank') return {{ pending: true }};
  if (document.readyState === 'loading' || !document.body) return {{ pending: true }};
  const nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
  const status = (nav && typeof nav.responseStatus === 'number' && nav.responseStatus > 0) ? nav.responseStatus : 200;
  const interstitial = Boolean(document.querySelector('#challenge-running, #cf-challenge-running, input[name="cf-turnstile-response"]')) || /^(Just a moment|Attention Required|Vui lòng đợi)/i.test(document.title || '');
  const html = document.documentElement ? ('<!DOCTYPE html>\n' + document.documentElement.outerHTML) : '';
  return {{ pending: false, status, interstitial, url: location.href, contentType: document.contentType || 'text/html; charset=utf-8', html }};
}})()"#
                                );
                                let deadline = std::time::Instant::now() + Duration::from_secs(8);
                                let mut result: Result<Value, String> = Err("stage2_nav_timeout".to_string());
                                while std::time::Instant::now() < deadline {
                                    if let Ok(val) = cdp_eval(&win, &poll_expr, Duration::from_millis(1000)) {
                                        if val["pending"].as_bool() == Some(false) {
                                            let nav_url_str = val["url"].as_str().unwrap_or(url.as_str());
                                            if let Ok(mut u) = coord_c.last_loaded_url.lock() {
                                                *u = reqwest::Url::parse(nav_url_str).ok().or_else(|| Some(url.clone()));
                                            }
                                            result = Ok(val);
                                            break;
                                        }
                                    }
                                    std::thread::sleep(Duration::from_millis(75));
                                }
                                result
                            }
                        }
                    };
                    if let Ok(nav) = nav_out {
                        let nav_html = nav["html"].as_str().unwrap_or("");
                        let interstitial = nav["interstitial"].as_bool().unwrap_or(false)
                            || looks_like_challenge_html(nav_html.as_bytes());
                        let nav_url = nav["url"].as_str().unwrap_or(url.as_str()).replace(['\r', '\n'], "");
                        let nav_ct = nav["contentType"].as_str().unwrap_or("text/html; charset=utf-8").replace(['\r', '\n'], "");
                        if interstitial {
                            let hdrs = vec![
                                ("Content-Type", "text/html; charset=utf-8"),
                                ("X-Upstream-Status", "403"),
                                ("X-Upstream-Url", nav_url.as_str()),
                                ("X-Upstream-Cf-Mitigated", "challenge"),
                            ];
                            write_resp(&mut stream, "200 OK", &hdrs, nav_html.as_bytes());
                            return;
                        }
                        let nav_status = nav["status"].as_u64().unwrap_or(200);
                        if nav_status >= 200 && nav_status < 400 && !nav_html.is_empty() {
                            let ua = query_webview_user_agent(&win);
                            remember_webview_user_agent(app, &coord_c, &ua);
                            let cookies = collect_verify_cookies(&win, &url);
                            if !cookies.is_empty() {
                                let _ = post_verify_cookies_to_bridge(app, &url, None, &ua, cookies);
                            }
                            let st_str = nav_status.to_string();
                            let hdrs = vec![
                                ("Content-Type", nav_ct.as_str()),
                                ("X-Upstream-Status", st_str.as_str()),
                                ("X-Upstream-Url", nav_url.as_str()),
                            ];
                            write_resp(&mut stream, "200 OK", &hdrs, nav_html.as_bytes());
                            return;
                        }
                    }
                }

                if let Some(raw_bytes) = stage1_bytes {
                    let eff_status = if stage1_status == 0 { 403 } else { stage1_status };
                    let st_str = eff_status.to_string();
                    let mut hdrs = vec![
                        ("Content-Type", stage1_ct.as_str()),
                        ("X-Upstream-Status", st_str.as_str()),
                        ("X-Upstream-Url", stage1_url.as_str()),
                    ];
                    if !stage1_cf.is_empty() {
                        hdrs.push(("X-Upstream-Cf-Mitigated", stage1_cf.as_str()));
                    } else if looks_like_challenge_html(&raw_bytes) {
                        hdrs.push(("X-Upstream-Cf-Mitigated", "challenge"));
                    }
                    write_resp(&mut stream, "200 OK", &hdrs, &raw_bytes);
                } else {
                    write_resp(&mut stream, "502 Bad Gateway", &[], b"webview_fetch_failed");
                }
            });
        }
    });
    Ok((port, token))
}

#[tauri::command]
async fn open_verify_window(
    app: tauri::AppHandle,
    url: String,
    source: Option<String>,
) -> Result<(), String> {
    let raw_url = validate_external_url(&url)?;
    let requested_url = reqwest::Url::parse(&raw_url).map_err(|_| "Đường dẫn không hợp lệ")?;
    let source_clean = source.filter(|s| db::is_source_id(s));
    let (effective_url, verify_coord) = {
        let state = app.state::<State>();
        let bridge = state.0.wait_ready()?;
        let recorded = bridge.verify_urls.lock().ok().and_then(|map| {
            source_clean
                .as_deref()
                .and_then(|s| map.get(s).cloned())
                .or_else(|| {
                    requested_url
                        .host_str()
                        .and_then(|h| map.get(&registrable_domain(h)).cloned())
                })
        });
        let allow_qa_loopback = std::env::var("KOTATSU_QA_ALLOW_LOOPBACK_SOURCE").as_deref() == Ok("1");
        let eff = recorded
            .and_then(|r| reqwest::Url::parse(&r).ok())
            .filter(|r| is_same_verify_origin(&requested_url, r) || (allow_qa_loopback && r.host_str() == Some("127.0.0.1")))
            .unwrap_or(requested_url);
        (eff, bridge.verify_coord.clone())
    };
    if !is_verify_navigation(&effective_url) {
        return Err("Đường dẫn xác minh không hợp lệ".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = verify_coord.op_lock.lock().unwrap_or_else(|e| e.into_inner());
        verify_coord.wait_idle_fetches(Duration::from_secs(3));
        let _ = ensure_verify_window(&app, &verify_coord, &effective_url, source_clean, true)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    #[link(name="shell32")]
    extern "system" { fn ShellExecuteW(window:isize,operation:*const u16,file:*const u16,parameters:*const u16,directory:*const u16,show:i32)->isize; }
    let url=validate_external_url(&url)?.encode_utf16().chain([0]).collect::<Vec<_>>();
    let open=[111,112,101,110,0];
    // The UTF-16 buffers outlive this synchronous Win32 call.
    let result=unsafe { ShellExecuteW(0,open.as_ptr(),url.as_ptr(),std::ptr::null(),std::ptr::null(),1) };
    if result<=32 { return Err("Không mở được trình duyệt".into()); }
    Ok(())
}

#[repr(C)]
struct Guid { data1: u32, data2: u16, data3: u16, data4: [u8; 8] }

fn write_windows_lnk(lnk_path: &std::path::Path, target_exe: &std::path::Path, working_dir: &std::path::Path, arguments: &str, description: &str) -> Result<(), String> {
    use std::ffi::c_void;
    const CLSCTX_INPROC_SERVER: u32 = 1;
    const COINIT_APARTMENTTHREADED: u32 = 2;
    const CLSID_SHELL_LINK: Guid = Guid { data1: 0x00021401, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };
    const IID_ISHELL_LINK_W: Guid = Guid { data1: 0x000214F9, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };
    const IID_IPERSIST_FILE: Guid = Guid { data1: 0x0000010b, data2: 0, data3: 0, data4: [0xC0, 0, 0, 0, 0, 0, 0, 0x46] };
    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(rclsid: *const Guid, outer: *mut c_void, cls_context: u32, riid: *const Guid, ppv: *mut *mut c_void) -> i32;
    }
    #[repr(C)]
    struct ComObject { vtbl: *const *const usize }
    struct ComPtr(*mut ComObject);
    impl Drop for ComPtr {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let release: extern "system" fn(*mut ComObject) -> u32 = std::mem::transmute(*(*self.0).vtbl.add(2));
                    release(self.0);
                }
            }
        }
    }
    struct CoInit(bool);
    impl Drop for CoInit {
        fn drop(&mut self) { if self.0 { unsafe { CoUninitialize(); } } }
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let hr_init = unsafe { CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED) };
    // S_OK (0) or S_FALSE (1) both increment the STA count and require CoUninitialize.
    let _co = if hr_init == 0 || hr_init == 1 { CoInit(true) } else if hr_init == -2147417850_i32 /* RPC_E_CHANGED_MODE */ { CoInit(false) } else {
        return Err("Không khởi tạo được COM để tạo lối tắt".into());
    };
    let mut raw_link: *mut c_void = std::ptr::null_mut();
    let hr = unsafe { CoCreateInstance(&CLSID_SHELL_LINK, std::ptr::null_mut(), CLSCTX_INPROC_SERVER, &IID_ISHELL_LINK_W, &mut raw_link) };
    if hr < 0 || raw_link.is_null() { return Err("Không tạo được đối tượng lối tắt Windows".into()); }
    let link = ComPtr(raw_link.cast());
    let target_w = wide(&target_exe.to_string_lossy());
    let dir_w = wide(&working_dir.to_string_lossy());
    let args_w = wide(arguments);
    let desc_w = wide(description);
    let save_w = wide(&lnk_path.to_string_lossy());
    unsafe {
        let vtbl = (*link.0).vtbl;
        let query: extern "system" fn(*mut ComObject, *const Guid, *mut *mut c_void) -> i32 = std::mem::transmute(*vtbl.add(0));
        let set_desc: extern "system" fn(*mut ComObject, *const u16) -> i32 = std::mem::transmute(*vtbl.add(7));
        let set_dir: extern "system" fn(*mut ComObject, *const u16) -> i32 = std::mem::transmute(*vtbl.add(9));
        let set_args: extern "system" fn(*mut ComObject, *const u16) -> i32 = std::mem::transmute(*vtbl.add(11));
        let set_icon: extern "system" fn(*mut ComObject, *const u16, i32) -> i32 = std::mem::transmute(*vtbl.add(17));
        let set_path: extern "system" fn(*mut ComObject, *const u16) -> i32 = std::mem::transmute(*vtbl.add(20));
        if set_path(link.0, target_w.as_ptr()) < 0
            || set_args(link.0, args_w.as_ptr()) < 0
            || set_dir(link.0, dir_w.as_ptr()) < 0
            || set_desc(link.0, desc_w.as_ptr()) < 0
            || set_icon(link.0, target_w.as_ptr(), 0) < 0 {
            return Err("Không ghi được thuộc tính lối tắt".into());
        }
        let mut raw_persist: *mut c_void = std::ptr::null_mut();
        if query(link.0, &IID_IPERSIST_FILE, &mut raw_persist) < 0 || raw_persist.is_null() {
            return Err("Không mở được bộ lưu lối tắt".into());
        }
        let persist = ComPtr(raw_persist.cast());
        let save: extern "system" fn(*mut ComObject, *const u16, i32) -> i32 = std::mem::transmute(*(*persist.0).vtbl.add(6));
        if save(persist.0, save_w.as_ptr(), 1) < 0 {
            return Err("Không lưu được tệp lối tắt".into());
        }
    }
    Ok(())
}

fn create_manga_shortcut_at(path: &std::path::Path, target_exe: &std::path::Path, source: &str, manga_id: &str, title: &str, public_url: Option<&str>) -> Result<(), String> {
    if !db::is_source_id(source) || manga_id.parse::<i64>().is_err() {
        return Err("Thông tin truyện không hợp lệ".into());
    }
    let clean_title: String = title.chars().filter(|c| !c.is_control()).take(160).collect();
    if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("url")) {
        let url = validate_external_url(public_url.ok_or("Truyện chưa có đường dẫn web")?)?;
        return std::fs::write(path, format!("[InternetShortcut]\r\nURL={url}\r\n"))
            .map_err(|_| "Không ghi được tệp lối tắt web".to_string());
    }
    if !path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
        return Err("Chỉ hỗ trợ tệp .lnk hoặc .url".into());
    }
    let work_dir = target_exe.parent().ok_or("Không xác định được thư mục ứng dụng")?;
    write_windows_lnk(path, target_exe, work_dir, &format!("--open-manga {source} {manga_id}"), &clean_title)
}

#[tauri::command]
fn create_manga_shortcut(path: String, source: String, manga_id: String, title: String, public_url: Option<String>) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|_| "Không xác định được tệp ứng dụng".to_string())?;
    create_manga_shortcut_at(std::path::Path::new(&path), &exe, &source, &manga_id, &title, public_url.as_deref())
}

#[cfg(test)]
#[test]
fn creates_url_and_lnk_manga_shortcuts_and_parses_launch_args() {
    assert_eq!(parse_launch_target_from(["app.exe".into(), "--open-manga".into(), "TRUYENQQ".into(), "12345".into()]), Some(("TRUYENQQ".into(), "12345".into())));
    assert_eq!(parse_launch_target_from(["app.exe".into(), "--open-manga".into(), "bad!".into(), "12345".into()]), None);
    let dir = std::env::temp_dir().join(format!("kotatsu-shortcut-{:032x}", rand::random::<u128>()));
    std::fs::create_dir(&dir).unwrap();
    let exe = std::env::current_exe().unwrap();
    let lnk = dir.join("test.lnk");
    create_manga_shortcut_at(&lnk, &exe, "TRUYENQQ", "12345", "Test Manga", None).unwrap();
    assert!(std::fs::metadata(&lnk).unwrap().len() > 64);
    let url = dir.join("test.url");
    create_manga_shortcut_at(&url, &exe, "TRUYENQQ", "12345", "Test Manga", Some("https://example.org/m/1")).unwrap();
    assert_eq!(std::fs::read_to_string(&url).unwrap(), "[InternetShortcut]\r\nURL=https://example.org/m/1\r\n");
    let _ = std::fs::remove_dir_all(&dir);
}
#[cfg(test)]
#[test]
fn verify_window_rejects_local_app_origins_and_non_web_urls() {
    for raw in ["tauri://localhost/", "http://tauri.localhost/", "https://ipc.localhost./", "http://localhost/", "file:///C:/test", "https://user@example.org/"] {
        assert!(!is_verify_navigation(&reqwest::Url::parse(raw).unwrap()), "{raw}");
    }
    assert!(is_verify_navigation(&reqwest::Url::parse("https://example.org/truyen").unwrap()));
}

#[cfg(test)]
#[test]
fn external_urls_require_http_without_credentials() {
    assert!(validate_external_url("https://example.org/truyen").is_ok());
    for raw in ["javascript:alert(1)","file:///C:/test","https://user@example.org","https://example.org/a b","https://example.org/\"", "https://example.org/\\a"] { assert!(validate_external_url(raw).is_err()); }
}

#[cfg(test)]
#[test]
fn converts_chromium_timestamps_and_identifies_clearance_cookies() {
    assert_eq!(chromium_utc_to_unix_ms(0), None);
    assert_eq!(chromium_utc_to_unix_ms(11_644_473_600_000_000), None);
    // 2026-01-01T00:00:00Z = 1767225600000 ms unix => (11644473600000 + 1767225600000) * 1000 us
    let sample_us = (11_644_473_600_000_i64 + 1_767_225_600_000_i64) * 1000;
    assert_eq!(chromium_utc_to_unix_ms(sample_us), Some(1_767_225_600_000));
    assert!(is_clearance_cookie_name("cf_clearance"));
    assert!(is_clearance_cookie_name("__ddg2_"));
    assert!(!is_clearance_cookie_name("_ga"));
}

#[cfg(test)]
#[test]
fn computes_sha256_detects_challenge_html_and_roundtrips_disk_cache_frame() {
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert!(looks_like_challenge_html(
        b"<html><head><title>Just a moment...</title></head><body><div id=\"challenge-running\"></div></body></html>"
    ));
    assert!(!looks_like_challenge_html(
        b"<html><head><title>MeHentaiVN</title></head><body><article class=\"manga-card\">ok</article></body></html>"
    ));

    let unique = format!("kotatsu_cache_test_{}", rand::random::<u64>());
    let dir = std::env::temp_dir().join(unique);
    std::fs::create_dir_all(&dir).unwrap();
    let mut frame = vec![2u8];
    frame.extend_from_slice(b"\x89PNG\r\n\x1a\nfake-cover-bytes");
    write_disk_cache_frame(&dir, "k1", &frame);
    let loaded = read_disk_cache_frame(&dir, "k1", 4096, 5, Some(3600)).expect("disk cache frame must load");
    assert_eq!(loaded, frame);
    assert!(read_disk_cache_frame(&dir, "k1", 8, 5, None).is_none());
    assert!(read_disk_cache_frame(&dir, "k1", 4096, 1, None).is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(test)]
#[test]
fn resolves_portable_and_workspace_bridge_layouts() {
    let base = std::env::temp_dir().join(format!("kotatsu_bridge_layout_{}", rand::random::<u64>()));
    let portable_dir = base.join("portable");
    let p_jre = portable_dir.join("runtime/jre/bin");
    let p_jar = portable_dir.join("runtime/kotatsu-parser-bridge.jar");
    std::fs::create_dir_all(&p_jre).unwrap();
    std::fs::write(p_jre.join("java.exe"), b"").unwrap();
    std::fs::write(&p_jar, b"").unwrap();
    let (r1, j1, b1) = resolve_bridge_paths(&portable_dir.join("KotatsuDesktop.exe")).expect("portable layout");
    assert_eq!(r1, portable_dir);
    assert_eq!(j1, p_jre.join("java.exe"));
    assert_eq!(b1, p_jar);

    let ws_dir = base.join("ws");
    let w_jdk = ws_dir.join("runtime/jdk/bin");
    let w_jar = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v20.jar");
    std::fs::create_dir_all(&w_jdk).unwrap();
    std::fs::create_dir_all(w_jar.parent().unwrap()).unwrap();
    std::fs::write(w_jdk.join("java.exe"), b"").unwrap();
    std::fs::write(&w_jar, b"").unwrap();
    let (r2, j2, b2) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v38.exe")).expect("workspace v20 fallback");
    assert_eq!(r2, ws_dir);
    assert_eq!(j2, w_jdk.join("java.exe"));
    assert_eq!(b2, w_jar);

    let w_jar_v21 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v21.jar");
    std::fs::write(&w_jar_v21, b"").unwrap();
    let (r3, j3, b3) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v40.exe")).expect("workspace v21 preferred");
    assert_eq!(r3, ws_dir);
    assert_eq!(j3, w_jdk.join("java.exe"));
    assert_eq!(b3, w_jar_v21);

    let w_jar_v22 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v22.jar");
    std::fs::write(&w_jar_v22, b"").unwrap();
    let (r4, j4, b4) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v41.exe")).expect("workspace v22 preferred");
    assert_eq!(r4, ws_dir);
    assert_eq!(j4, w_jdk.join("java.exe"));
    assert_eq!(b4, w_jar_v22);

    let w_jar_v23 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v23.jar");
    std::fs::write(&w_jar_v23, b"").unwrap();
    let (r5, j5, b5) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v42.exe")).expect("workspace v23 preferred");
    assert_eq!(r5, ws_dir);
    assert_eq!(j5, w_jdk.join("java.exe"));
    assert_eq!(b5, w_jar_v23);

    let w_jar_v24 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v24.jar");
    std::fs::write(&w_jar_v24, b"").unwrap();
    let (r6, j6, b6) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v43.exe")).expect("workspace v24 preferred");
    assert_eq!(r6, ws_dir);
    assert_eq!(j6, w_jdk.join("java.exe"));
    assert_eq!(b6, w_jar_v24);

    let w_jar_v25 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v25.jar");
    std::fs::write(&w_jar_v25, b"").unwrap();
    let (r7, j7, b7) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v45.exe")).expect("workspace v25 preferred");
    assert_eq!(r7, ws_dir);
    assert_eq!(j7, w_jdk.join("java.exe"));
    assert_eq!(b7, w_jar_v25);

    let w_jar_v26 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v26.jar");
    std::fs::write(&w_jar_v26, b"").unwrap();
    let (r8, j8, b8) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v51.exe")).expect("workspace v26 preferred");
    assert_eq!(r8, ws_dir);
    assert_eq!(j8, w_jdk.join("java.exe"));
    assert_eq!(b8, w_jar_v26);

    let w_jar_v27 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v27.jar");
    std::fs::write(&w_jar_v27, b"").unwrap();
    let (r9, j9, b9) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v52.exe")).expect("workspace v27 preferred");
    assert_eq!(r9, ws_dir);
    assert_eq!(j9, w_jdk.join("java.exe"));
    assert_eq!(b9, w_jar_v27);

    let w_jar_v28 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v28.jar");
    std::fs::write(&w_jar_v28, b"").unwrap();
    let (r10, j10, b10) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v55.exe")).expect("workspace v28 preferred");
    assert_eq!(r10, ws_dir);
    assert_eq!(j10, w_jdk.join("java.exe"));
    assert_eq!(b10, w_jar_v28);

    let w_jar_v29 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v29.jar");
    std::fs::write(&w_jar_v29, b"").unwrap();
    let (r11, j11, b11) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v56.exe")).expect("workspace v29 preferred");
    assert_eq!(r11, ws_dir);
    assert_eq!(j11, w_jdk.join("java.exe"));
    assert_eq!(b11, w_jar_v29);

    let w_jar_v30 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v30.jar");
    std::fs::write(&w_jar_v30, b"").unwrap();
    let (r12, j12, b12) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v57.exe")).expect("workspace v30 preferred");
    assert_eq!(r12, ws_dir);
    assert_eq!(j12, w_jdk.join("java.exe"));
    assert_eq!(b12, w_jar_v30);

    let w_jar_v31 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v31.jar");
    std::fs::write(&w_jar_v31, b"").unwrap();
    let (r13, j13, b13) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v59.exe")).expect("workspace v31 preferred");
    assert_eq!(r13, ws_dir);
    assert_eq!(j13, w_jdk.join("java.exe"));
    assert_eq!(b13, w_jar_v31);

    let w_jar_v32 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v32.jar");
    std::fs::write(&w_jar_v32, b"").unwrap();
    let (r14, j14, b14) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v60.exe")).expect("workspace v32 preferred");
    assert_eq!(r14, ws_dir);
    assert_eq!(j14, w_jdk.join("java.exe"));
    assert_eq!(b14, w_jar_v32);

    let w_jar_v33 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v33.jar");
    std::fs::write(&w_jar_v33, b"").unwrap();
    let (r15, j15, b15) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v64.exe")).expect("workspace v33 preferred");
    assert_eq!(r15, ws_dir);
    assert_eq!(j15, w_jdk.join("java.exe"));
    assert_eq!(b15, w_jar_v33);

    let w_jar_v34 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v34.jar");
    std::fs::write(&w_jar_v34, b"").unwrap();
    let (r16, j16, b16) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v66.exe")).expect("workspace v34 preferred");
    assert_eq!(r16, ws_dir);
    assert_eq!(j16, w_jdk.join("java.exe"));
    assert_eq!(b16, w_jar_v34);

    let w_jar_v35 = ws_dir.join("parser-bridge/build/libs/kotatsu-parser-bridge-v35.jar");
    std::fs::write(&w_jar_v35, b"").unwrap();
    let (r17, j17, b17) = resolve_bridge_paths(&ws_dir.join("KotatsuDesktop-v70.exe")).expect("workspace v35 preferred");
    assert_eq!(r17, ws_dir);
    assert_eq!(j17, w_jdk.join("java.exe"));
    assert_eq!(b17, w_jar_v35);
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(test)]
#[test]
fn verify_origin_allows_oauth_and_auth_cookies() {
    let target = reqwest::Url::parse("https://luottruyen999.com/dang-nhap").unwrap();
    let google_auth = reqwest::Url::parse("https://accounts.google.com/o/oauth2/auth").unwrap();
    let youtube_auth = reqwest::Url::parse("https://accounts.youtube.com/accounts/CheckConnection").unwrap();
    let evil = reqwest::Url::parse("https://evil.example.com/").unwrap();
    assert!(is_same_verify_origin(&target, &google_auth));
    assert!(is_same_verify_origin(&target, &youtube_auth));
    assert!(!is_same_verify_origin(&target, &evil));
    assert!(is_clearance_cookie_name(".ASPXAUTH"));
    assert!(is_clearance_cookie_name(".AspNet.ApplicationCookie"));
}

#[cfg(test)]
#[test]
fn classifies_timeout_and_recovers_dead_lazy_bridge() {
    assert!(is_idempotent_bridge_action("alternatives"));
    assert!(is_idempotent_bridge_action("related"));
    assert!(!is_idempotent_bridge_action("erase_remember"));

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx_hold, rx_hold) = std::sync::mpsc::channel();
    let accept_thread = std::thread::spawn(move || {
        let _sock = listener.accept().ok();
        let _ = rx_hold.recv();
    });
    let short_client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(80))
        .build()
        .unwrap();
    let timeout_err = short_client
        .get(format!("http://127.0.0.1:{port}/alternatives"))
        .send()
        .unwrap_err();
    assert!(timeout_err.is_timeout());
    assert_eq!(
        classify_bridge_send_error(&timeout_err),
        "Nguồn phản hồi quá chậm, quá thời gian chờ. Vui lòng thử lại."
    );
    let _ = tx_hold.send(());
    let _ = accept_thread.join();

    let closed_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let closed_port = closed_listener.local_addr().unwrap().port();
    drop(closed_listener);
    let connect_client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let connect_err = connect_client
        .get(format!("http://127.0.0.1:{closed_port}/alternatives"))
        .send()
        .unwrap_err();
    assert!(!connect_err.is_timeout());
    assert_eq!(classify_bridge_send_error(&connect_err), "Không kết nối được cầu nối");

    let mut exited = Command::new("cmd")
        .args(["/C", "exit", "0"])
        .creation_flags(0x08000000)
        .spawn()
        .unwrap();
    let _ = exited.wait();
    let shared_coord = std::sync::Arc::new(VerifyCoordinator::new());
    let dead_bridge = std::sync::Arc::new(Bridge {
        domains_synced_fast: std::sync::atomic::AtomicBool::new(false),
        domains_synced: std::sync::Mutex::new(false),
        warmed: std::sync::atomic::AtomicBool::new(false),
        sync_lock: std::sync::Mutex::new(()),
        verify_urls: std::sync::Mutex::new(std::collections::HashMap::new()),
        verified_sources: std::sync::Mutex::new(Vec::new()),
        verify_coord: shared_coord.clone(),
        stdin: std::sync::Mutex::new(None),
        child: std::sync::Mutex::new(Some(exited)),
        port: closed_port,
        token: "test".into(),
        client: short_client,
    });
    assert!(!dead_bridge.is_alive());
    let lazy = LazyBridge {
        verify_coord: shared_coord.clone(),
        slot: std::sync::Mutex::new(BridgeSlot::Ready(dead_bridge)),
        cv: std::sync::Condvar::new(),
    };
    assert!(lazy.peek_ready().is_none());
    let ready_res = lazy.wait_ready();
    assert!(!shared_coord.shutting_down.load(std::sync::atomic::Ordering::SeqCst));
    match ready_res {
        Ok(recovered) => {
            assert!(recovered.is_alive());
            assert_ne!(recovered.port, closed_port);
            assert!(lazy.peek_ready().is_some());
        }
        Err(msg) => {
            assert_ne!(msg, "Ứng dụng đang đóng");
            assert!(lazy.peek_ready().is_none());
        }
    }
    lazy.shutdown();
    assert!(shared_coord.shutting_down.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(lazy.wait_ready().err().as_deref(), Some("Ứng dụng đang đóng"));
}

#[cfg(test)]
#[test]
fn retries_stale_keepalive_on_live_bridge_without_restart() {
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicUsize, Ordering};
    let srv = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = srv.local_addr().unwrap().port();
    let attempts = std::sync::Arc::new(AtomicUsize::new(0));
    let attempts_bg = attempts.clone();
    let handle = std::thread::spawn(move || {
        for incoming in srv.incoming() {
            let Ok(mut stream) = incoming else { break };
            let n = attempts_bg.fetch_add(1, Ordering::SeqCst) + 1;
            if n == 1 {
                drop(stream);
                continue;
            }
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
            break;
        }
    });
    let live_child = Command::new("ping")
        .args(["-n", "30", "127.0.0.1"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .spawn()
        .unwrap();
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .pool_idle_timeout(Some(Duration::from_secs(15)))
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let coord = std::sync::Arc::new(VerifyCoordinator::new());
    let bridge = Bridge {
        domains_synced_fast: std::sync::atomic::AtomicBool::new(true),
        domains_synced: std::sync::Mutex::new(true),
        warmed: std::sync::atomic::AtomicBool::new(true),
        sync_lock: std::sync::Mutex::new(()),
        verify_urls: std::sync::Mutex::new(std::collections::HashMap::new()),
        verified_sources: std::sync::Mutex::new(Vec::new()),
        verify_coord: coord.clone(),
        stdin: std::sync::Mutex::new(None),
        child: std::sync::Mutex::new(Some(live_child)),
        port,
        token: "tok".into(),
        client,
    };
    assert!(bridge.is_alive());
    let res = send_on_bridge_with_retry(&bridge, true, |b, close| {
        let mut req = b.client.get(format!("http://127.0.0.1:{}/sources", b.port));
        if close {
            req = req.header("Connection", "close");
        }
        req.send()
    });
    let resp = res.expect("stale keep-alive EOF should retry cleanly with Connection: close");
    assert_eq!(resp.status().as_u16(), 200);
    assert_eq!(resp.text().unwrap(), "ok");
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    assert!(bridge.is_alive());
    assert!(!coord.shutting_down.load(Ordering::SeqCst));
    bridge.shutdown();
    let _ = handle.join();
}

#[cfg(test)]
#[test]
fn cover_memory_cache_evicts_lru_and_validates_targets() {
    let mut cache = CoverMemoryCache::new(2, 10);
    let f1 = std::sync::Arc::new(vec![1u8, 2, 3, 4]);
    let f2 = std::sync::Arc::new(vec![2u8, 5, 6, 7]);
    let f3 = std::sync::Arc::new(vec![3u8, 8, 9, 10]);
    cache.insert("k1".into(), f1.clone());
    cache.insert("k2".into(), f2.clone());
    assert_eq!(cache.get("k1").as_deref(), Some(f1.as_ref())); // k1 becomes MRU, k2 becomes LRU
    cache.insert("k3".into(), f3.clone()); // evicts k2
    assert!(cache.get("k2").is_none());
    assert_eq!(cache.get("k1").as_deref(), Some(f1.as_ref()));
    assert_eq!(cache.get("k3").as_deref(), Some(f3.as_ref()));

    assert!(parse_cover_target(None, Some("TRUYENQQ".into()), Some("https://example.com/a.jpg".into())).is_ok());
    assert!(parse_cover_target(Some("00000000-0000-0000-0000-000000000001".into()), None, None).is_ok());
    assert!(parse_cover_target(Some("bad".into()), None, None).is_err());
    assert!(parse_cover_target(None, Some("bad-src".into()), Some("https://example.com/a.jpg".into())).is_err());
    assert!(parse_cover_target(None, Some("TRUYENQQ".into()), Some("ftp://example.com/a.jpg".into())).is_err());
}
