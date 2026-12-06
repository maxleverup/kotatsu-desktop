// src-tauri/src/backup.rs — Rust / ZIP + JSON / Windows
use std::{collections::BTreeMap, io::{Read, Seek, Write}};
use serde_json::{json, Value};

pub const SECTIONS: [&str;14] = ["index","history","categories","favourites","settings","reader_grid","bookmarks","sources","scrobbling","statistics","saved_filters","identity","hidden_images","dismissed"];
const LIMIT: usize = 32 * 1024 * 1024;
pub type Sections = BTreeMap<String, Vec<u8>>;

pub fn decode(reader: impl Read + Seek) -> Result<Sections,String> {
    let mut zip = zip::ZipArchive::new(reader).map_err(|_| "Không mở được tệp ZIP")?;
    if zip.len() > 256 { return Err("Tệp ZIP có quá nhiều mục".into()); }
    let mut sections = Sections::new();
    let mut remaining = LIMIT;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|_| "Không đọc được mục ZIP")?;
        if !entry.is_file() { continue; }
        let base = entry.name().rsplit(['/', '\\']).next().unwrap_or("").to_ascii_lowercase();
        let name = base.strip_suffix(".json").unwrap_or(&base);
        if !SECTIONS.contains(&name) { continue; }
        if sections.contains_key(name) { return Err(format!("Mục bị lặp: {name}")); }
        let mut bytes = Vec::new();
        entry.take(remaining as u64 + 1).read_to_end(&mut bytes).map_err(|_| "Dữ liệu ZIP không hợp lệ")?;
        if bytes.len() > remaining { return Err("Backup vượt giới hạn 32 MiB sau giải nén".into()); }
        remaining -= bytes.len();
        count(name, &bytes)?;
        sections.insert(name.to_string(),bytes);
    }
    if !sections.contains_key("index") { return Err("Không tìm thấy mục index của backup Kotatsu".into()); }
    Ok(sections)
}

fn count(name: &str, bytes: &[u8]) -> Result<usize,String> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| format!("JSON không hợp lệ: {name}"))?;
    let rows = value.as_array().ok_or_else(||format!("Mục không phải mảng JSON: {name}"))?;
    if name == "index" && (rows.len() != 1 || !rows[0]["app_id"].is_string() || !rows[0]["app_version"].is_i64()) {
        return Err("Thông tin phiên bản backup không hợp lệ".into());
    }
    Ok(rows.len())
}

pub fn preview(sections: &Sections) -> Result<Value,String> {
    let mut counts = serde_json::Map::new();
    for (name, data) in sections { if name != "identity" { counts.insert(name.clone(), json!(count(name,data)?)); } }
    Ok(json!({"sections":counts,"identity_present":sections.contains_key("identity")}))
}

pub fn encode<W: Write + Seek>(writer: W, sections: &Sections) -> Result<W,String> {
    let mut zip = zip::ZipWriter::new(writer);
    for name in SECTIONS {
        if let Some(bytes) = sections.get(name) {
            zip.start_file(name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).map_err(|_| "Không tạo được mục ZIP")?;
            zip.write_all(bytes).map_err(|_| "Không ghi được mục ZIP")?;
        }
    }
    zip.finish().map_err(|_| "Không hoàn tất được tệp ZIP".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn real_backup_round_trip() {
        let Some(path) = std::env::var_os("KOTATSU_TEST_BACKUP") else { return };
        let sections = decode(std::fs::File::open(path).unwrap()).unwrap();
        assert_eq!(sections.len(), 14);
        let p = preview(&sections).unwrap();
        for (k,n) in [("history",690),("favourites",22),("categories",1),("bookmarks",4),("sources",34),("hidden_images",34)] { assert_eq!(p["sections"][k],json!(n)); }
        assert_eq!(p["identity_present"],true);
        assert!(p["sections"].get("identity").is_none());
        let rebuilt = decode(encode(Cursor::new(Vec::new()),&sections).unwrap()).unwrap();
        assert!(rebuilt == sections, "round-trip bytes differ");
    }
}
