// src-tauri/src/lan_sync.rs — Rust / LocalSend-style LAN Wi-Fi Sync / Windows
use crate::db;
use reqwest::blocking::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub const LOCALSEND_MULTICAST: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 167);
pub const SYNC_PORT: u16 = 53319;
pub const APP_TAG: &str = "kotatsu-localsync";
pub const PROTOCOL_VERSION: &str = "1.0";
const MAX_HTTP_BODY_BYTES: usize = 4 * 1024 * 1024;
const PEER_STALE_MS: u64 = 900_000;

#[derive(Clone, Debug)]
pub struct PeerInfoDto {
    pub app: String,
    pub alias: String,
    pub version: String,
    pub device_model: String,
    pub device_type: String,
    pub fingerprint: String,
    pub port: u16,
    pub protocol: String,
    pub history_count: usize,
    pub latest_updated_at: u64,
    pub announcement: bool,
    pub ip: Option<String>,
    pub last_seen_at: Option<u64>,
    pub manual: bool,
}

impl PeerInfoDto {
    pub fn to_value(&self) -> Value {
        let mut obj = json!({
            "app": self.app,
            "alias": self.alias,
            "version": self.version,
            "deviceModel": self.device_model,
            "deviceType": self.device_type,
            "fingerprint": self.fingerprint,
            "port": self.port,
            "protocol": self.protocol,
            "historyCount": self.history_count,
            "latestUpdatedAt": self.latest_updated_at,
            "announcement": self.announcement,
            "manual": self.manual,
        });
        if let Some(ref ip) = self.ip {
            obj["ip"] = json!(ip);
        }
        if let Some(ts) = self.last_seen_at {
            obj["lastSeenAt"] = json!(ts);
        }
        obj
    }

    pub fn from_value(v: &Value) -> Option<Self> {
        let obj = v.as_object()?;
        let app = obj.get("app")?.as_str()?.to_owned();
        let fingerprint = obj.get("fingerprint")?.as_str()?.to_owned();
        let port = obj.get("port")?.as_u64().and_then(|p| u16::try_from(p).ok())?;
        Some(Self {
            app,
            alias: obj.get("alias").and_then(Value::as_str).unwrap_or("Kotatsu Peer").to_owned(),
            version: obj.get("version").and_then(Value::as_str).unwrap_or(PROTOCOL_VERSION).to_owned(),
            device_model: obj.get("deviceModel").and_then(Value::as_str).unwrap_or("Device").to_owned(),
            device_type: obj.get("deviceType").and_then(Value::as_str).unwrap_or("mobile").to_owned(),
            fingerprint,
            port,
            protocol: obj.get("protocol").and_then(Value::as_str).unwrap_or("http").to_owned(),
            history_count: obj.get("historyCount").and_then(Value::as_u64).unwrap_or(0) as usize,
            latest_updated_at: obj.get("latestUpdatedAt").and_then(Value::as_u64).unwrap_or(0),
            announcement: obj.get("announcement").and_then(Value::as_bool).unwrap_or(false),
            ip: obj.get("ip").and_then(Value::as_str).map(str::to_owned),
            last_seen_at: obj.get("lastSeenAt").and_then(Value::as_u64),
            manual: obj.get("manual").and_then(Value::as_bool).unwrap_or(false),
        })
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let v: Value = serde_json::from_slice(bytes).ok()?;
        Self::from_value(&v)
    }
}

#[derive(Clone, Debug)]
pub struct SyncRequestDto {
    pub peer: PeerInfoDto,
    pub since: u64,
    pub entries: Vec<Value>,
}

impl SyncRequestDto {
    pub fn to_value(&self) -> Value {
        json!({
            "peer": self.peer.to_value(),
            "since": self.since,
            "entries": self.entries,
        })
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let v: Value = serde_json::from_slice(bytes).ok()?;
        let peer = PeerInfoDto::from_value(v.get("peer")?)?;
        let since = v.get("since").and_then(Value::as_u64).unwrap_or(0);
        let entries = v.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
        Some(Self { peer, since, entries })
    }
}

#[derive(Clone, Debug)]
pub struct SyncResponseDto {
    pub peer: PeerInfoDto,
    pub applied: usize,
    pub entries: Vec<Value>,
}

impl SyncResponseDto {
    pub fn to_value(&self) -> Value {
        json!({
            "peer": self.peer.to_value(),
            "applied": self.applied,
            "entries": self.entries,
        })
    }

    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let v: Value = serde_json::from_slice(bytes).ok()?;
        let peer = PeerInfoDto::from_value(v.get("peer")?)?;
        let applied = v.get("applied").and_then(Value::as_u64).unwrap_or(0) as usize;
        let entries = v.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
        Some(Self { peer, applied, entries })
    }
}

#[derive(Clone, Debug)]
pub struct LanSyncStatusDto {
    pub enabled: bool,
    pub local: PeerInfoDto,
    pub local_ips: Vec<String>,
    pub peers: Vec<PeerInfoDto>,
    pub manual_peers: Vec<String>,
    pub last_sync_at: u64,
    pub last_sync_summary: String,
}

impl LanSyncStatusDto {
    pub fn to_value(&self) -> Value {
        json!({
            "enabled": self.enabled,
            "local": self.local.to_value(),
            "localIps": self.local_ips,
            "peers": self.peers.iter().map(PeerInfoDto::to_value).collect::<Vec<_>>(),
            "manualPeers": self.manual_peers,
            "lastSyncAt": self.last_sync_at,
            "lastSyncSummary": self.last_sync_summary,
        })
    }
}

#[derive(Clone, Debug)]
pub struct LanSyncRunResultDto {
    pub synced_peers: usize,
    pub applied: usize,
    pub peers: Vec<PeerInfoDto>,
    pub summary: String,
}

impl LanSyncRunResultDto {
    pub fn to_value(&self) -> Value {
        json!({
            "syncedPeers": self.synced_peers,
            "applied": self.applied,
            "peers": self.peers.iter().map(PeerInfoDto::to_value).collect::<Vec<_>>(),
            "summary": self.summary,
        })
    }
}

pub struct LanSyncService {
    db_path: PathBuf,
    app: Mutex<Option<AppHandle>>,
    enabled: AtomicBool,
    shutting_down: AtomicBool,
    http_port: Mutex<u16>,
    fingerprint: String,
    alias: String,
    peers: Mutex<HashMap<String, PeerInfoDto>>,
    manual_peers: Mutex<Vec<String>>,
    known_peers: Mutex<Vec<String>>,
    peer_sync_watermarks: Mutex<HashMap<String, (usize, u64, u64)>>,
    last_full_scan_ms: Mutex<u64>,
    sync_lock: Mutex<()>,
    last_sync_meta: Mutex<(u64, String)>,
    notify_cv: (Mutex<u64>, Condvar),
    client: Client,
    probe_client: Client,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn normalize_peer_address(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/');
    if trimmed.is_empty() || trimmed.len() > 128 || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Địa chỉ IP không hợp lệ".into());
    }
    let (host, port) = if let Some((h, p)) = trimmed.rsplit_once(':') {
        let port = p.parse::<u16>().map_err(|_| "Cổng kết nối không hợp lệ".to_string())?;
        if port == 0 {
            return Err("Cổng kết nối không hợp lệ".into());
        }
        (h.trim(), port)
    } else {
        (trimmed, SYNC_PORT)
    };
    let ip: Ipv4Addr = host.parse().map_err(|_| "Vui lòng nhập địa chỉ IPv4 hợp lệ (ví dụ 192.168.1.25)".to_string())?;
    if ip.is_unspecified() || ip.is_multicast() {
        return Err("Địa chỉ IP không hợp lệ".into());
    }
    Ok(format!("{ip}:{port}"))
}

pub fn detect_local_ipv4s() -> Vec<Ipv4Addr> {
    let mut ips = Vec::new();
    for probe in ["8.8.8.8:80", "192.168.1.1:80", "10.0.0.1:80"] {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(SocketAddr::V4(addr)) = sock.local_addr() {
                    let ip = *addr.ip();
                    if !ip.is_unspecified() && !ip.is_loopback() && !ips.contains(&ip) {
                        ips.push(ip);
                    }
                }
            }
        }
    }
    if let Ok(name) = std::env::var("COMPUTERNAME") {
        let _ = name;
    }
    ips
}

fn device_alias() -> String {
    let host = std::env::var("COMPUTERNAME")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    match host {
        Some(name) => format!("Kotatsu Desktop ({name})"),
        None => "Kotatsu Desktop (PC)".to_owned(),
    }
}

impl LanSyncService {
    pub fn start(db_path: PathBuf, app: Option<AppHandle>, enabled: bool) -> Arc<Self> {
        Self::start_with_options(db_path, app, enabled, true)
    }

    pub(crate) fn start_with_options(db_path: PathBuf, app: Option<AppHandle>, enabled: bool, bind_fixed_port: bool) -> Arc<Self> {
        let (_count, _latest, fingerprint, manual_peers) = db::lan_sync_stats_from_db(&db_path)
            .unwrap_or_else(|_| (0, 0, format!("{:032x}{:032x}", rand::random::<u128>(), rand::random::<u128>()), Vec::new()));
        let known_peers = db::load_lan_sync_known_peers_from_db(&db_path);
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(6000))
            .connect_timeout(Duration::from_millis(1800))
            .build()
            .unwrap_or_else(|_| Client::new());
        let probe_client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(900))
            .connect_timeout(Duration::from_millis(320))
            .build()
            .unwrap_or_else(|_| Client::new());

        let svc = Arc::new(Self {
            db_path,
            app: Mutex::new(app),
            enabled: AtomicBool::new(enabled),
            shutting_down: AtomicBool::new(false),
            http_port: Mutex::new(SYNC_PORT),
            fingerprint,
            alias: device_alias(),
            peers: Mutex::new(HashMap::new()),
            manual_peers: Mutex::new(manual_peers),
            known_peers: Mutex::new(known_peers),
            peer_sync_watermarks: Mutex::new(HashMap::new()),
            last_full_scan_ms: Mutex::new(0),
            sync_lock: Mutex::new(()),
            last_sync_meta: Mutex::new((0, String::new())),
            notify_cv: (Mutex::new(0), Condvar::new()),
            client,
            probe_client,
        });

        svc.spawn_servers(bind_fixed_port);
        svc
    }

    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let (lock, cv) = &self.notify_cv;
        if let Ok(mut seq) = lock.lock() {
            *seq = seq.wrapping_add(1);
            cv.notify_all();
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        let prev = self.enabled.swap(enabled, Ordering::SeqCst);
        if enabled && !prev {
            self.notify_local_change();
        }
    }

    pub fn notify_local_change(&self) {
        let (lock, cv) = &self.notify_cv;
        if let Ok(mut seq) = lock.lock() {
            *seq = seq.wrapping_add(1);
            cv.notify_all();
        }
    }

    pub fn local_port(&self) -> u16 {
        *self.http_port.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn local_info(&self, announcement: bool) -> PeerInfoDto {
        let (history_count, latest_updated_at, _, _) =
            db::lan_sync_stats_from_db(&self.db_path).unwrap_or((0, 0, String::new(), Vec::new()));
        PeerInfoDto {
            app: APP_TAG.to_owned(),
            alias: self.alias.clone(),
            version: PROTOCOL_VERSION.to_owned(),
            device_model: "Windows PC".to_owned(),
            device_type: "desktop".to_owned(),
            fingerprint: self.fingerprint.clone(),
            port: self.local_port(),
            protocol: "http".to_owned(),
            history_count,
            latest_updated_at,
            announcement,
            ip: None,
            last_seen_at: None,
            manual: false,
        }
    }

    fn record_peer(&self, mut info: PeerInfoDto, remote_ip: String, manual: bool) {
        if info.app != APP_TAG || info.fingerprint.is_empty() || info.fingerprint == self.fingerprint || info.port == 0 {
            return;
        }
        info.ip = Some(remote_ip.clone());
        info.last_seen_at = Some(now_ms());
        info.announcement = false;
        let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        let fp = info.fingerprint.clone();
        let was_manual = guard.get(&fp).map(|p| p.manual).unwrap_or(false);
        info.manual = manual || was_manual;
        if let Some(prev) = guard.get(&fp) {
            if remote_ip == "127.0.0.1" && prev.ip.as_deref().is_some_and(|p| p != "127.0.0.1" && !manual) {
                info.ip = prev.ip.clone();
            }
        }
        let effective_ip = info.ip.clone();
        let effective_port = info.port;
        guard.insert(fp, info);
        drop(guard);
        if let Some(ref ip_str) = effective_ip {
            if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_multicast() {
                    self.remember_known_peer(&format!("{ip}:{effective_port}"));
                }
            }
        }
    }

    fn remember_known_peer(&self, addr: &str) {
        let Ok(normalized) = normalize_peer_address(addr) else { return; };
        let to_save = {
            let mut guard = self.known_peers.lock().unwrap_or_else(|e| e.into_inner());
            if guard.first().map(|s| s.as_str()) == Some(normalized.as_str()) {
                return;
            }
            guard.retain(|item| item != &normalized);
            guard.insert(0, normalized);
            guard.truncate(8);
            guard.clone()
        };
        let _ = db::save_lan_sync_known_peers_in_db(&self.db_path, &to_save);
    }

    fn local_latest_updated_at(&self) -> u64 {
        db::lan_sync_stats_from_db(&self.db_path).map(|(_, latest, _, _)| latest).unwrap_or(0)
    }

    fn peer_needs_sync(&self, info: &PeerInfoDto) -> bool {
        let local_latest = self.local_latest_updated_at();
        let guard = self.peer_sync_watermarks.lock().unwrap_or_else(|e| e.into_inner());
        let Some(&(seen_count, seen_remote_latest, seen_local_latest)) = guard.get(&info.fingerprint) else {
            return true;
        };
        seen_count != info.history_count || seen_remote_latest != info.latest_updated_at || seen_local_latest != local_latest
    }

    fn record_sync_watermark(&self, info: &PeerInfoDto) {
        let local_latest = self.local_latest_updated_at();
        let mut guard = self.peer_sync_watermarks.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(info.fingerprint.clone(), (info.history_count, info.latest_updated_at, local_latest));
    }

    fn emit_updated(&self, applied: usize, summary: &str) {
        if let Some(app) = self.app.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            let _ = app.emit("lan-sync-updated", json!({ "applied": applied, "summary": summary }));
        }
    }

    fn spawn_servers(self: &Arc<Self>, bind_fixed_port: bool) {
        // 1. HTTP REST Server (0.0.0.0:53319 fallback ephemeral)
        let listener = if bind_fixed_port {
            TcpListener::bind(("0.0.0.0", SYNC_PORT)).or_else(|_| TcpListener::bind(("0.0.0.0", 0)))
        } else {
            TcpListener::bind(("127.0.0.1", 0))
        };
        if let Ok(listener) = listener {
            let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(SYNC_PORT);
            *self.http_port.lock().unwrap_or_else(|e| e.into_inner()) = bound_port;
            let _ = listener.set_nonblocking(true);
            let svc = Arc::clone(self);
            std::thread::spawn(move || {
                while !svc.shutting_down.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, addr)) => {
                            let s = Arc::clone(&svc);
                            std::thread::spawn(move || s.handle_http_client(stream, addr));
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(80));
                        }
                        Err(_) => {
                            std::thread::sleep(Duration::from_millis(120));
                        }
                    }
                }
            });
        }

        // 2. UDP Multicast / Broadcast Listener (224.0.0.167:53319)
        let udp_listener = if bind_fixed_port { Some(UdpSocket::bind(("0.0.0.0", SYNC_PORT))) } else { None };
        if let Some(Ok(sock)) = udp_listener {
            let _ = sock.set_broadcast(true);
            let _ = sock.join_multicast_v4(&LOCALSEND_MULTICAST, &Ipv4Addr::UNSPECIFIED);
            for ip in detect_local_ipv4s() {
                let _ = sock.join_multicast_v4(&LOCALSEND_MULTICAST, &ip);
            }
            let _ = sock.set_read_timeout(Some(Duration::from_millis(750)));
            let svc = Arc::clone(self);
            std::thread::spawn(move || {
                let mut buf = [0u8; 8192];
                while !svc.shutting_down.load(Ordering::Relaxed) {
                    if let Ok((len, SocketAddr::V4(src))) = sock.recv_from(&mut buf) {
                        if let Some(info) = PeerInfoDto::from_bytes(&buf[..len]) {
                            if info.app == APP_TAG && info.fingerprint != svc.fingerprint {
                                let ip = src.ip().to_string();
                                let port = info.port;
                                let enabled_now = svc.enabled.load(Ordering::Relaxed);
                                let should_register = info.announcement && enabled_now;
                                let should_sync = enabled_now && svc.peer_needs_sync(&info);
                                svc.record_peer(info, ip.clone(), false);
                                if should_register && port != 0 {
                                    let s2 = Arc::clone(&svc);
                                    std::thread::spawn(move || {
                                        let _ = s2.register_with_address(&format!("{ip}:{port}"));
                                    });
                                }
                                if should_sync {
                                    svc.notify_local_change();
                                }
                            }
                        }
                    }
                }
            });
        }

        // 3. Background announcer, auto-discovery & delta-pull coordinator
        let svc = Arc::clone(self);
        std::thread::spawn(move || {
            if !bind_fixed_port {
                return;
            }
            std::thread::sleep(Duration::from_millis(500));
            if svc.shutting_down.load(Ordering::Relaxed) {
                return;
            }
            if svc.enabled.load(Ordering::Relaxed) {
                svc.send_udp_announcement();
                svc.auto_discover_and_sync(false);
            }
            let mut last_seen_seq = 0u64;
            let mut ticks = 0u64;
            while !svc.shutting_down.load(Ordering::Relaxed) {
                let (lock, cv) = &svc.notify_cv;
                let triggered = {
                    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                    if *guard != last_seen_seq {
                        last_seen_seq = *guard;
                        true
                    } else {
                        let (g, _) = cv.wait_timeout(guard, Duration::from_secs(8)).unwrap_or_else(|e| e.into_inner());
                        let changed = *g != last_seen_seq;
                        last_seen_seq = *g;
                        changed
                    }
                };
                if svc.shutting_down.load(Ordering::Relaxed) {
                    break;
                }
                if !svc.enabled.load(Ordering::Relaxed) {
                    continue;
                }
                ticks += 1;
                if triggered {
                    std::thread::sleep(Duration::from_millis(400));
                    if svc.shutting_down.load(Ordering::Relaxed) {
                        break;
                    }
                    svc.send_udp_announcement();
                    svc.auto_discover_and_sync(true);
                } else {
                    if ticks % 3 == 0 {
                        svc.send_udp_announcement();
                    }
                    svc.auto_discover_and_sync(false);
                }
            }
        });
    }

    pub fn send_udp_announcement(&self) {
        if !self.enabled.load(Ordering::Relaxed) {
            return;
        }
        let Ok(payload) = serde_json::to_vec(&self.local_info(true).to_value()) else {
            return;
        };
        let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else {
            return;
        };
        let _ = sock.set_broadcast(true);
        let _ = sock.send_to(&payload, SocketAddr::from((LOCALSEND_MULTICAST, SYNC_PORT)));
        let _ = sock.send_to(&payload, SocketAddr::from((Ipv4Addr::BROADCAST, SYNC_PORT)));
        for ip in detect_local_ipv4s() {
            let [a, b, c, _] = ip.octets();
            let _ = sock.send_to(&payload, SocketAddr::from((Ipv4Addr::new(a, b, c, 255), SYNC_PORT)));
        }
    }

    fn handle_http_client(&self, mut stream: TcpStream, addr: SocketAddr) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(4)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(6)));
        let mut head_buf = Vec::with_capacity(4096);
        let mut tmp = [0u8; 2048];
        let mut header_end = None;
        while head_buf.len() < 16384 {
            let n = match stream.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => return,
            };
            head_buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = head_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos);
                break;
            }
        }
        let Some(pos) = header_end else { return; };
        let header_str = String::from_utf8_lossy(&head_buf[..pos]);
        let mut lines = header_str.lines();
        let req_line = lines.next().unwrap_or("");
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("").split('?').next().unwrap_or("");
        let mut content_len = 0usize;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("content-length") {
                    content_len = v.trim().parse::<usize>().unwrap_or(0);
                }
            }
        }
        if content_len > MAX_HTTP_BODY_BYTES {
            let _ = write_http_response(&mut stream, 413, &json!({"error":"Payload too large"}));
            return;
        }
        let mut body = head_buf[pos + 4..].to_vec();
        while body.len() < content_len {
            let want = (content_len - body.len()).min(tmp.len());
            match stream.read(&mut tmp[..want]) {
                Ok(0) | Err(_) => return,
                Ok(n) => body.extend_from_slice(&tmp[..n]),
            }
        }
        if body.len() > content_len && content_len > 0 {
            body.truncate(content_len);
        }

        let remote_ip = match addr.ip() {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => v6.to_ipv4_mapped().map(|v| v.to_string()).unwrap_or_else(|| v6.to_string()),
        };

        if !self.enabled.load(Ordering::Relaxed) && method != "GET" {
            let _ = write_http_response(&mut stream, 503, &json!({"error":"LAN sync disabled"}));
            return;
        }

        match (method, path) {
            ("GET", "/api/kotatsu-sync/v1/info") => {
                let _ = write_http_response(&mut stream, 200, &self.local_info(false).to_value());
            }
            ("POST", "/api/kotatsu-sync/v1/register") => {
                let Some(peer) = PeerInfoDto::from_bytes(&body) else {
                    let _ = write_http_response(&mut stream, 400, &json!({"error":"Invalid peer payload"}));
                    return;
                };
                let should_sync = self.enabled.load(Ordering::Relaxed) && self.peer_needs_sync(&peer);
                self.record_peer(peer, remote_ip, false);
                let _ = write_http_response(&mut stream, 200, &self.local_info(false).to_value());
                if should_sync {
                    self.notify_local_change();
                }
            }
            ("POST", "/api/kotatsu-sync/v1/sync") => {
                let Some(req) = SyncRequestDto::from_bytes(&body) else {
                    let _ = write_http_response(&mut stream, 400, &json!({"error":"Invalid sync request"}));
                    return;
                };
                let peer_alias = req.peer.alias.clone();
                let peer_copy = req.peer.clone();
                self.record_peer(req.peer, remote_ip, false);
                let outgoing = db::export_sync_history_from_db(&self.db_path).unwrap_or_default();
                let applied = db::merge_sync_history_in_db(&self.db_path, &req.entries).unwrap_or(0);
                self.record_sync_watermark(&peer_copy);
                let resp = SyncResponseDto {
                    peer: self.local_info(false),
                    applied,
                    entries: outgoing,
                };
                let _ = write_http_response(&mut stream, 200, &resp.to_value());
                let summary = format!("Nhận đồng bộ từ {peer_alias} (+{applied} cập nhật)");
                *self.last_sync_meta.lock().unwrap_or_else(|e| e.into_inner()) = (now_ms(), summary.clone());
                if applied > 0 {
                    self.emit_updated(applied, &summary);
                }
            }
            _ => {
                let _ = write_http_response(&mut stream, 404, &json!({"error":"Not found"}));
            }
        }
    }

    fn probe_info(&self, addr: &str, mark_manual: bool) -> Option<PeerInfoDto> {
        let url = format!("http://{addr}/api/kotatsu-sync/v1/info?fingerprint={}", self.fingerprint);
        let resp = self.probe_client.get(url).send().ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let val = resp.json::<Value>().ok()?;
        let info = PeerInfoDto::from_value(&val)?;
        if info.app != APP_TAG || info.fingerprint == self.fingerprint || info.fingerprint.is_empty() {
            return None;
        }
        let ip = addr.split(':').next().unwrap_or(addr).to_owned();
        let mut stored = info.clone();
        stored.port = addr.split(':').nth(1).and_then(|p| p.parse().ok()).unwrap_or(info.port);
        self.record_peer(stored.clone(), ip, mark_manual);
        Some(stored)
    }

    fn register_with_address(&self, addr: &str) -> Result<PeerInfoDto, String> {
        let url = format!("http://{addr}/api/kotatsu-sync/v1/register");
        let resp = self.client.post(url).json(&self.local_info(false).to_value()).send().map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        let val = resp.json::<Value>().map_err(|e| e.to_string())?;
        let info = PeerInfoDto::from_value(&val).ok_or_else(|| "Phản hồi register không hợp lệ".to_string())?;
        let ip = addr.split(':').next().unwrap_or(addr).to_owned();
        self.record_peer(info.clone(), ip, false);
        Ok(info)
    }

    pub fn discover_peers(&self) {
        self.send_udp_announcement();
        let manual = self.manual_peers.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let mut targets: Vec<(String, bool)> = manual.into_iter().map(|a| (a, true)).collect();
        let existing: Vec<String> = self.peers.lock().unwrap_or_else(|e| e.into_inner())
            .values()
            .filter_map(|p| p.ip.as_ref().map(|ip| format!("{ip}:{}", p.port)))
            .collect();
        for addr in existing {
            if !targets.iter().any(|(t, _)| t == &addr) {
                targets.push((addr, false));
            }
        }
        for ip in detect_local_ipv4s() {
            let [a, b, c, d] = ip.octets();
            for last in 1u8..=254u8 {
                if last == d {
                    continue;
                }
                let candidate = format!("{a}.{b}.{c}.{last}:{SYNC_PORT}");
                if !targets.iter().any(|(t, _)| t == &candidate) {
                    targets.push((candidate, false));
                }
            }
        }
        if targets.is_empty() {
            return;
        }
        let queue = Arc::new(Mutex::new(targets.into_iter()));
        let worker_count = 28;
        let mut handles = Vec::with_capacity(worker_count);
        for _ in 0..worker_count {
            let q = Arc::clone(&queue);
            let client = self.probe_client.clone();
            let self_fp = self.fingerprint.clone();
            let results: Arc<Mutex<Vec<(PeerInfoDto, String, bool)>>> = Arc::new(Mutex::new(Vec::new()));
            let _ = &results;
            handles.push(std::thread::spawn(move || {
                let mut found = Vec::new();
                while let Some((addr, mark_manual)) = {
                    let mut guard = q.lock().unwrap_or_else(|e| e.into_inner());
                    guard.next()
                } {
                    let url = format!("http://{addr}/api/kotatsu-sync/v1/info?fingerprint={self_fp}");
                    if let Ok(resp) = client.get(url).send() {
                        if resp.status().is_success() {
                            if let Ok(val) = resp.json::<Value>() {
                                if let Some(mut info) = PeerInfoDto::from_value(&val) {
                                    if info.app == APP_TAG && !info.fingerprint.is_empty() && info.fingerprint != self_fp {
                                        let ip = addr.split(':').next().unwrap_or(&addr).to_owned();
                                        info.port = addr.split(':').nth(1).and_then(|p| p.parse().ok()).unwrap_or(info.port);
                                        found.push((info, ip, mark_manual));
                                    }
                                }
                            }
                        }
                    }
                }
                found
            }));
        }
        for h in handles {
            if let Ok(list) = h.join() {
                for (info, ip, mark_manual) in list {
                    self.record_peer(info, ip, mark_manual);
                }
            }
        }
    }

    pub fn sync_with_address(&self, raw_addr: &str) -> Result<(PeerInfoDto, usize), String> {
        let addr = normalize_peer_address(raw_addr)?;
        let entries = db::export_sync_history_from_db(&self.db_path)?;
        let payload = SyncRequestDto {
            peer: self.local_info(false),
            since: 0,
            entries,
        };
        let url = format!("http://{addr}/api/kotatsu-sync/v1/sync");
        let resp = self.client.post(url).json(&payload.to_value()).send().map_err(|e| format!("Không kết nối được {addr}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Thiết bị {addr} trả về HTTP {}", resp.status().as_u16()));
        }
        let raw_bytes = resp.bytes().map_err(|e| format!("Phản hồi không hợp lệ: {e}"))?;
        let body = SyncResponseDto::from_bytes(&raw_bytes).ok_or_else(|| "Phản hồi đồng bộ không hợp lệ".to_string())?;
        let ip = addr.split(':').next().unwrap_or(&addr).to_owned();
        let mut peer_stored = body.peer.clone();
        peer_stored.port = addr.split(':').nth(1).and_then(|p| p.parse().ok()).unwrap_or(body.peer.port);
        self.record_peer(peer_stored.clone(), ip, false);
        let applied = db::merge_sync_history_in_db(&self.db_path, &body.entries)?;
        self.record_sync_watermark(&peer_stored);
        Ok((peer_stored, applied))
    }

    fn candidate_peer_addresses(&self) -> Vec<(String, bool)> {
        let manual = self.manual_peers.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let known = self.known_peers.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let mut targets: Vec<(String, bool)> = manual.into_iter().map(|a| (a, true)).collect();
        for addr in self.peers.lock().unwrap_or_else(|e| e.into_inner())
            .values()
            .filter_map(|p| p.ip.as_ref().map(|ip| format!("{ip}:{}", p.port)))
        {
            if !targets.iter().any(|(t, _)| t == &addr) {
                targets.push((addr, false));
            }
        }
        for addr in known {
            if !targets.iter().any(|(t, _)| t == &addr) {
                targets.push((addr, false));
            }
        }
        targets
    }

    fn probe_known_and_manual_peers(&self) -> usize {
        let targets = self.candidate_peer_addresses();
        if targets.is_empty() {
            return 0;
        }
        let mut handles = Vec::with_capacity(targets.len().min(16));
        let queue = Arc::new(Mutex::new(targets.into_iter()));
        let workers = 8usize;
        for _ in 0..workers {
            let q = Arc::clone(&queue);
            let client = self.probe_client.clone();
            let self_fp = self.fingerprint.clone();
            handles.push(std::thread::spawn(move || {
                let mut found = Vec::new();
                while let Some((addr, mark_manual)) = {
                    let mut guard = q.lock().unwrap_or_else(|e| e.into_inner());
                    guard.next()
                } {
                    let url = format!("http://{addr}/api/kotatsu-sync/v1/info?fingerprint={self_fp}");
                    if let Ok(resp) = client.get(url).send() {
                        if resp.status().is_success() {
                            if let Ok(val) = resp.json::<Value>() {
                                if let Some(mut info) = PeerInfoDto::from_value(&val) {
                                    if info.app == APP_TAG && !info.fingerprint.is_empty() && info.fingerprint != self_fp {
                                        let ip = addr.split(':').next().unwrap_or(&addr).to_owned();
                                        info.port = addr.split(':').nth(1).and_then(|p| p.parse().ok()).unwrap_or(info.port);
                                        found.push((info, ip, mark_manual));
                                    }
                                }
                            }
                        }
                    }
                }
                found
            }));
        }
        let mut reachable = 0usize;
        for h in handles {
            if let Ok(list) = h.join() {
                for (info, ip, mark_manual) in list {
                    reachable += 1;
                    self.record_peer(info, ip, mark_manual);
                }
            }
        }
        reachable
    }

    pub(crate) fn auto_discover_and_sync(&self, force_all: bool) -> (usize, usize) {
        let _sync_guard = self.sync_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut reachable = self.probe_known_and_manual_peers();
        if reachable == 0 {
            let now = now_ms();
            let min_gap = if force_all { 25_000 } else { 45_000 };
            let should_scan = {
                let mut last = self.last_full_scan_ms.lock().unwrap_or_else(|e| e.into_inner());
                if now.saturating_sub(*last) >= min_gap {
                    *last = now;
                    true
                } else {
                    false
                }
            };
            if should_scan {
                self.discover_peers();
                reachable = self.peers.lock().unwrap_or_else(|e| e.into_inner()).len();
            }
        }
        if reachable == 0 && !force_all {
            return (0, 0);
        }
        if force_all {
            let (synced, applied, _) = self.sync_with_known_peers();
            return (synced, applied);
        }
        let stale_targets: Vec<String> = {
            let guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
            guard.values()
                .filter(|p| self.peer_needs_sync(p))
                .filter_map(|p| p.ip.as_ref().map(|ip| format!("{ip}:{}", p.port)))
                .collect()
        };
        if stale_targets.is_empty() {
            return (0, 0);
        }
        let mut seen_fps = std::collections::HashSet::new();
        let mut synced = 0usize;
        let mut total_applied = 0usize;
        let mut names = Vec::new();
        for addr in stale_targets {
            if let Ok((peer, applied)) = self.sync_with_address(&addr) {
                if seen_fps.insert(peer.fingerprint.clone()) {
                    synced += 1;
                    names.push(peer.alias);
                }
                total_applied += applied;
            }
        }
        if synced > 0 {
            let summary = format!("Tự động đồng bộ với {} ({} cập nhật mới).", names.join(", "), total_applied);
            *self.last_sync_meta.lock().unwrap_or_else(|e| e.into_inner()) = (now_ms(), summary.clone());
            if total_applied > 0 {
                self.emit_updated(total_applied, &summary);
            }
        }
        (synced, total_applied)
    }

    fn sync_with_known_peers(&self) -> (usize, usize, String) {
        let mut addrs: Vec<String> = self
            .peers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter_map(|p| p.ip.as_ref().map(|ip| format!("{ip}:{}", p.port)))
            .collect();
        for m in self.manual_peers.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            if !addrs.contains(m) {
                addrs.push(m.clone());
            }
        }
        for k in self.known_peers.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            if !addrs.contains(k) {
                addrs.push(k.clone());
            }
        }
        let mut seen_fps = std::collections::HashSet::new();
        let mut synced = 0usize;
        let mut total_applied = 0usize;
        let mut names = Vec::new();
        for addr in addrs {
            if let Ok((peer, applied)) = self.sync_with_address(&addr) {
                if seen_fps.insert(peer.fingerprint.clone()) {
                    synced += 1;
                    names.push(peer.alias);
                }
                total_applied += applied;
            }
        }
        let summary = if synced == 0 {
            "Chưa tìm thấy thiết bị nào đang mở Kotatsu trên cùng Wi-Fi.".to_owned()
        } else {
            format!("Đã đồng bộ với {} ({} cập nhật mới).", names.join(", "), total_applied)
        };
        *self.last_sync_meta.lock().unwrap_or_else(|e| e.into_inner()) = (now_ms(), summary.clone());
        if total_applied > 0 {
            self.emit_updated(total_applied, &summary);
        }
        (synced, total_applied, summary)
    }

    pub fn add_manual_peer(&self, raw_addr: &str) -> Result<(), String> {
        let addr = normalize_peer_address(raw_addr)?;
        {
            let mut guard = self.manual_peers.lock().unwrap_or_else(|e| e.into_inner());
            if !guard.contains(&addr) {
                guard.push(addr.clone());
            }
            db::save_lan_sync_manual_peers_in_db(&self.db_path, &guard)?;
        }
        let _ = self.probe_info(&addr, true);
        Ok(())
    }

    pub fn remove_manual_peer(&self, raw_addr: &str) -> Result<(), String> {
        let addr = normalize_peer_address(raw_addr)?;
        {
            let mut guard = self.manual_peers.lock().unwrap_or_else(|e| e.into_inner());
            guard.retain(|p| p != &addr);
            db::save_lan_sync_manual_peers_in_db(&self.db_path, &guard)?;
        }
        for p in self.peers.lock().unwrap_or_else(|e| e.into_inner()).values_mut() {
            if p.ip.as_ref().map(|ip| format!("{ip}:{}", p.port)).as_deref() == Some(addr.as_str()) {
                p.manual = false;
            }
        }
        Ok(())
    }

    pub fn status(&self) -> LanSyncStatusDto {
        let cutoff = now_ms().saturating_sub(PEER_STALE_MS);
        let manual = self.manual_peers.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let peers = {
            let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
            guard.retain(|_, p| {
                let peer_addr = p.ip.as_ref().map(|ip| format!("{ip}:{}", p.port));
                p.manual || peer_addr.as_ref().is_some_and(|a| manual.contains(a)) || p.last_seen_at.unwrap_or(0) >= cutoff
            });
            let mut list: Vec<PeerInfoDto> = guard.values().cloned().collect();
            list.sort_by(|a, b| b.last_seen_at.cmp(&a.last_seen_at).then_with(|| a.alias.cmp(&b.alias)));
            list
        };
        let (last_sync_at, last_sync_summary) = self.last_sync_meta.lock().unwrap_or_else(|e| e.into_inner()).clone();
        LanSyncStatusDto {
            enabled: self.enabled.load(Ordering::Relaxed),
            local: self.local_info(false),
            local_ips: detect_local_ipv4s().into_iter().map(|ip| ip.to_string()).collect(),
            peers,
            manual_peers: manual,
            last_sync_at,
            last_sync_summary,
        }
    }

    pub fn sync_now(&self, address: Option<&str>) -> Result<LanSyncRunResultDto, String> {
        if let Some(addr) = address.map(str::trim).filter(|s| !s.is_empty()) {
            let (peer, applied) = self.sync_with_address(addr)?;
            let summary = format!("Đã đồng bộ với {} ({applied} cập nhật mới).", peer.alias);
            *self.last_sync_meta.lock().unwrap_or_else(|e| e.into_inner()) = (now_ms(), summary.clone());
            if applied > 0 {
                self.emit_updated(applied, &summary);
            }
            return Ok(LanSyncRunResultDto {
                synced_peers: 1,
                applied,
                peers: self.status().peers,
                summary,
            });
        }
        self.discover_peers();
        let (synced_peers, applied, summary) = self.sync_with_known_peers();
        Ok(LanSyncRunResultDto {
            synced_peers,
            applied,
            peers: self.status().peers,
            summary,
        })
    }
}

fn write_http_response(stream: &mut TcpStream, status: u16, body: &Value) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Service Unavailable",
    };
    let json_bytes = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        json_bytes.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(&json_bytes)?;
    stream.flush()
}

pub fn service_from_app(app: &AppHandle) -> Arc<LanSyncService> {
    app.state::<Arc<LanSyncService>>().inner().clone()
}

#[tauri::command]
pub fn lan_sync_status(app: AppHandle) -> Value {
    service_from_app(&app).status().to_value()
}

#[tauri::command]
pub fn lan_sync_set_enabled(app: AppHandle, enabled: bool) -> Value {
    let svc = service_from_app(&app);
    svc.set_enabled(enabled);
    svc.status().to_value()
}

#[tauri::command]
pub async fn lan_sync_discover(app: AppHandle) -> Result<Value, String> {
    let svc = service_from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        svc.discover_peers();
        svc.status().to_value()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lan_sync_sync_now(app: AppHandle, address: Option<String>) -> Result<Value, String> {
    let svc = service_from_app(&app);
    tauri::async_runtime::spawn_blocking(move || svc.sync_now(address.as_deref()).map(|r| r.to_value()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lan_sync_add_peer(app: AppHandle, address: String) -> Result<Value, String> {
    let svc = service_from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        svc.add_manual_peer(&address)?;
        Ok(svc.status().to_value())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lan_sync_remove_peer(app: AppHandle, address: String) -> Result<Value, String> {
    let svc = service_from_app(&app);
    tauri::async_runtime::spawn_blocking(move || {
        svc.remove_manual_peer(&address)?;
        Ok(svc.status().to_value())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn lan_sync_poke(app: AppHandle) {
    let svc = service_from_app(&app);
    if svc.enabled.load(Ordering::Relaxed) {
        svc.notify_local_change();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn bidirectional_lan_sync_converges_lww_and_preserves_64bit_ids() {
        let dir = Cleanup(std::env::temp_dir().join(format!("kotatsu-lansync-test-{:016x}", rand::random::<u64>())));
        fs::create_dir_all(&dir.0).unwrap();
        let db_a = dir.0.join("a.db");
        let db_b = dir.0.join("b.db");

        // Seed DB A: Manga 1 (t=2000), Manga 2 (t=1000)
        let m1 = json!({"id": i64::MAX.to_string(), "title": "Manga One", "source": "TRUYENQQ", "url": "/m/1", "public_url": "https://example.org/m/1", "tags": []});
        let m2 = json!({"id": i64::MIN.to_string(), "title": "Manga Two", "source": "DOCTRUYEN3Q", "url": "/m/2", "public_url": "https://example.org/m/2", "tags": []});
        let m3 = json!({"id": "55555", "title": "Manga Three", "source": "CUUTRUYEN", "url": "/m/3", "public_url": "https://example.org/m/3", "tags": []});

        db::seed_sync_history_for_test(&db_a, vec![
            json!({"manga_id": i64::MAX, "manga": m1, "chapter_id": 1001i64, "page": 12, "scroll": 340, "percent": 0.45, "chapters": 50, "created_at": 1000u64, "updated_at": 2000u64}),
            json!({"manga_id": i64::MIN, "manga": m2, "chapter_id": 2001i64, "page": 2, "scroll": 0, "percent": 0.10, "chapters": 20, "created_at": 900u64, "updated_at": 1000u64}),
        ]);
        // Seed DB B: Manga 2 (newer t=3000), Manga 3 (t=2500)
        db::seed_sync_history_for_test(&db_b, vec![
            json!({"manga_id": i64::MIN, "manga": m2, "chapter_id": 2099i64, "page": 18, "scroll": 620, "percent": 0.85, "chapters": 22, "created_at": 900u64, "updated_at": 3000u64}),
            json!({"manga_id": 55555i64, "manga": m3, "chapter_id": 3005i64, "page": 7, "scroll": 120, "percent": 0.25, "chapters": 40, "created_at": 2000u64, "updated_at": 2500u64}),
        ]);

        let svc_a = LanSyncService::start(db_a.clone(), None, true);
        let svc_b = LanSyncService::start(db_b.clone(), None, true);
        std::thread::sleep(Duration::from_millis(120));

        let addr_b = format!("127.0.0.1:{}", svc_b.local_port());
        let (_peer_b, applied_on_a) = svc_a.sync_with_address(&addr_b).unwrap();
        assert_eq!(applied_on_a, 2);

        let rows_a = db::export_sync_history_from_db(&db_a).unwrap();
        let rows_b = db::export_sync_history_from_db(&db_b).unwrap();
        assert_eq!(rows_a.len(), 3);
        assert_eq!(rows_b.len(), 3);

        let find = |rows: &[Value], id: &str| rows.iter().find(|r| r["manga_id"].as_str() == Some(id)).cloned().unwrap();
        assert_eq!(find(&rows_a, &i64::MIN.to_string())["page"], 18);
        assert_eq!(find(&rows_a, &i64::MIN.to_string())["chapter_id"], "2099");
        assert_eq!(find(&rows_b, &i64::MAX.to_string())["page"], 12);
        assert_eq!(find(&rows_b, &i64::MAX.to_string())["chapter_id"], "1001");
        assert_eq!(find(&rows_a, "55555")["page"], 7);

        // Register & info must ignore self-fingerprint cleanly
        assert!(svc_a.register_with_address(&addr_b).is_ok());
        assert_eq!(svc_a.status().peers.len(), 1);
        assert!(svc_a.probe_info(&format!("127.0.0.1:{}", svc_a.local_port()), false).is_none());

        svc_a.shutdown();
        svc_b.shutdown();
    }

    #[test]
    fn auto_sync_pulls_remote_progress_when_multicast_blocked() {
        let dir = Cleanup(std::env::temp_dir().join(format!("kotatsu-autosync-test-{:016x}", rand::random::<u64>())));
        fs::create_dir_all(&dir.0).unwrap();
        let db_desktop = dir.0.join("desktop.db");
        let db_phone = dir.0.join("phone.db");

        let manga = json!({"id": "777001", "title": "Manga Progress Test", "source": "NETTRUYEN", "url": "/truyen-tranh/demo", "public_url": "https://nettruyen.test/truyen-tranh/demo", "tags": []});
        db::seed_sync_history_for_test(&db_desktop, vec![
            json!({"manga_id": 777001i64, "manga": manga, "chapter_id": 100i64, "page": 10, "scroll": 0, "percent": 0.23, "chapters": 100, "created_at": 1000u64, "updated_at": 2000u64}),
        ]);
        db::seed_sync_history_for_test(&db_phone, vec![
            json!({"manga_id": 777001i64, "manga": manga, "chapter_id": 100i64, "page": 10, "scroll": 0, "percent": 0.23, "chapters": 100, "created_at": 1000u64, "updated_at": 2000u64}),
        ]);

        let svc_desktop = LanSyncService::start_with_options(db_desktop.clone(), None, true, false);
        let svc_phone = LanSyncService::start_with_options(db_phone.clone(), None, true, false);
        let phone_addr = format!("127.0.0.1:{}", svc_phone.local_port());

        // Seed phone peer as a remembered address with no UDP multicast needed.
        let phone_info = svc_desktop.probe_info(&phone_addr, false).expect("probe phone info");
        svc_desktop.record_sync_watermark(&phone_info);

        // Phone now advances reading to 43% (newer updated_at).
        db::seed_sync_history_for_test(&db_phone, vec![
            json!({"manga_id": 777001i64, "manga": manga, "chapter_id": 205i64, "page": 22, "scroll": 400, "percent": 0.43, "chapters": 100, "created_at": 1000u64, "updated_at": 5000u64}),
        ]);

        let (synced, applied) = svc_desktop.auto_discover_and_sync(false);
        assert_eq!(synced, 1);
        assert_eq!(applied, 1);

        let rows = db::export_sync_history_from_db(&db_desktop).unwrap();
        let row = rows.iter().find(|r| r["manga_id"].as_str() == Some("777001")).unwrap();
        assert!((row["percent"].as_f64().unwrap() - 0.43).abs() < 0.001);
        assert_eq!(row["chapter_id"], "205");
        assert_eq!(row["page"], 22);

        svc_desktop.shutdown();
        svc_phone.shutdown();
    }

    #[test]
    fn normalizes_peer_addresses_and_rejects_invalid() {
        assert_eq!(normalize_peer_address("192.168.1.45").unwrap(), format!("192.168.1.45:{SYNC_PORT}"));
        assert_eq!(normalize_peer_address("http://10.0.2.2:53320/").unwrap(), "10.0.2.2:53320");
        assert!(normalize_peer_address("224.0.0.167").is_err());
        assert!(normalize_peer_address("not an ip").is_err());
    }
}
