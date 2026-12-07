// src-tauri/src/db.rs — Rust / SQLite / Windows
use crate::backup::{self,Sections};
use std::{collections::HashSet,fs::File,path::{Path,PathBuf},sync::{Mutex,OnceLock},time::Duration};
use rusqlite::{Connection,params};
use serde_json::{Value,json};
use tauri::{AppHandle,Manager};

fn initialized_dbs() -> &'static Mutex<HashSet<PathBuf>> {
    static INIT: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    INIT.get_or_init(|| Mutex::new(HashSet::new()))
}

fn open(path:&Path)->Result<Connection,String>{
 let existed=std::fs::metadata(path).map(|m|m.len()>0).unwrap_or(false);
 let db=Connection::open(path).map_err(|_|"Không mở được thư viện cục bộ")?;
 let _=db.busy_timeout(Duration::from_millis(4000));
 let canonical=path.to_path_buf();
 let needs_init={
  let mut guard=initialized_dbs().lock().unwrap_or_else(|e|e.into_inner());
  if !existed { guard.remove(&canonical); }
  !guard.contains(&canonical)
 };
 if needs_init {
  let schema_error = |_| "Không tạo được thư viện cục bộ";
  let _=db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16384; PRAGMA mmap_size=67108864;");
  let tx=db.unchecked_transaction().map_err(schema_error)?;
  tx.execute_batch("CREATE TABLE IF NOT EXISTS backup_sections(name TEXT PRIMARY KEY, data BLOB NOT NULL); CREATE TABLE IF NOT EXISTS source_domains(source TEXT PRIMARY KEY, domain TEXT NOT NULL, updated_at INTEGER NOT NULL, suffix TEXT NOT NULL DEFAULT ''); CREATE TABLE IF NOT EXISTS manga_overrides(manga_key TEXT PRIMARY KEY, source TEXT NOT NULL, manga_id TEXT NOT NULL, title TEXT, cover_url TEXT, content_rating TEXT, updated_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS dismissed_manga(manga_key TEXT PRIMARY KEY, source TEXT NOT NULL, manga_id TEXT NOT NULL, title TEXT NOT NULL, created_at INTEGER NOT NULL)").map_err(schema_error)?;
  let has_suffix: bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('source_domains') WHERE name='suffix')",[],|r|r.get(0)).map_err(schema_error)?;
  if !has_suffix {tx.execute_batch("ALTER TABLE source_domains ADD COLUMN suffix TEXT NOT NULL DEFAULT ''").map_err(schema_error)?;}
  tx.commit().map_err(schema_error)?;
  initialized_dbs().lock().unwrap_or_else(|e|e.into_inner()).insert(canonical);
 } else {
  let _=db.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16384; PRAGMA mmap_size=67108864;");
 }
 Ok(db)
}
fn database_path(app:&AppHandle)->Result<std::path::PathBuf,String>{
 let path=match std::env::var_os("KOTATSU_PROFILE_DIR").filter(|dir| !dir.is_empty()) {
  Some(dir)=>std::path::PathBuf::from(dir),
  None=>app.path().app_data_dir().map_err(|_|"Không tìm thấy thư mục dữ liệu")?,
 };
 std::fs::create_dir_all(&path).map_err(|_|"Không tạo được thư mục dữ liệu")?;
 Ok(path.join("kotatsu.db"))
}
pub(crate) fn app_database_path(app:&AppHandle)->Result<std::path::PathBuf,String>{database_path(app)}
fn database(app:&AppHandle)->Result<Connection,String>{open(&database_path(app)?)} 
pub(crate) fn is_source_id(source: &str) -> bool {
    !source.is_empty() && source.len() <= 80 && source.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
}

fn normalize_source_domain(input: &str) -> Option<String> {
    if !input.bytes().all(|c| (32..127).contains(&c)) { return None; }
    let lower = input.trim().to_ascii_lowercase();
    let host = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")).unwrap_or(&lower).trim_end_matches('/');
    let valid = host.len() <= 253 && host.split_once('.').is_some() &&
        host.rsplit('.').next()?.bytes().any(|c| c.is_ascii_lowercase()) &&
        host.split('.').all(|label| {
            let bytes = label.as_bytes();
            let alnum = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
            !bytes.is_empty() && bytes.len() <= 63 && alnum(bytes[0]) && alnum(bytes[bytes.len()-1]) &&
                bytes.iter().copied().all(|c| alnum(c) || c == b'-')
        });
    valid.then(|| host.to_owned())
}

fn normalize_source_suffix(input: &str) -> Option<String> {
    let input=input.trim();
    let value=if input.starts_with('?') {format!("/{input}")} else {input.to_owned()};
    (value.starts_with('/') && value.len() <= 256 && value.bytes().all(|c| (33..=126).contains(&c)) &&
        !["..", "\\", "://", "@", "#", "//"].iter().any(|part| value.contains(*part))).then_some(value)
}

pub(crate) type SourceDomains = std::collections::BTreeMap<String, serde_json::Map<String, Value>>;

fn read_source_domains(db: &Connection) -> Result<SourceDomains, String> {
    let error = || "Không đọc được tên miền cục bộ".to_string();
    let mut stmt = db.prepare("SELECT source, domain, suffix FROM source_domains").map_err(|_| error())?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?))).map_err(|_| error())?;
    let mut result = SourceDomains::new();
    for row in rows {
        let (source, domain, suffix)=row.map_err(|_| error())?;
        let mut value = serde_json::Map::new();
        if !domain.is_empty() { value.insert("domain".into(), Value::String(domain)); }
        if !suffix.is_empty() { value.insert("suffix".into(), Value::String(suffix)); }
        if !value.is_empty() { result.insert(source, value); }
    }
    Ok(result)
}

pub(crate) fn load_source_domains(app: &AppHandle) -> Result<SourceDomains, String> {
    read_source_domains(&database(app)?)
}

fn set_source_domain_in_db(path: &Path, source: &str, domain: Option<&str>, suffix: Option<&str>) -> Result<SourceDomains, String> {
    if !is_source_id(source) { return Err("Nguồn không hợp lệ".into()); }
    let domain = domain.filter(|d| !d.trim().is_empty()).map(|d| normalize_source_domain(d).ok_or("Tên miền không hợp lệ")).transpose()?;
    let suffix = suffix.filter(|s| !s.trim().is_empty()).map(|s| normalize_source_suffix(s).ok_or("Hậu tố không hợp lệ")).transpose()?;
    mutate(path, |db| {
        let error = || "Không lưu được tên miền cục bộ".to_string();
        if domain.is_none() && suffix.is_none() {
            db.execute("DELETE FROM source_domains WHERE source=?1", [source])
        } else {
            db.execute("INSERT INTO source_domains(source,domain,suffix,updated_at) VALUES (?1,?2,?3,?4) ON CONFLICT(source) DO UPDATE SET domain=excluded.domain,suffix=excluded.suffix,updated_at=excluded.updated_at", params![source,domain.as_deref().unwrap_or(""),suffix.as_deref().unwrap_or(""),now_ms()?])
        }.map_err(|_| error())?;
        let domains = read_source_domains(db)?;
        if domains.len() > 500 || serde_json::to_vec(&domains).map_err(|_| error())?.len() > 65536 {
            return Err("Đã đạt giới hạn cấu hình tên miền".into());
        }
        Ok(domains)
    })
}

pub(crate) fn save_source_domain(app: &AppHandle, source: &str, domain: Option<&str>, suffix: Option<&str>) -> Result<SourceDomains, String> {
    set_source_domain_in_db(&database_path(app)?, source, domain, suffix)
}

fn read_file(path:&Path)->Result<Sections,String>{backup::decode(File::open(path).map_err(|_|"Không mở được backup")?)}
#[tauri::command]
pub fn inspect_backup(path:String)->Result<Value,String>{backup::preview(&read_file(Path::new(&path))?)}
#[tauri::command]
pub fn import_backup(app:AppHandle,path:String)->Result<Value,String>{
 import_backup_to_db(&database_path(&app)?,Path::new(&path))
}
fn import_backup_to_db(db_path:&Path,zip_path:&Path)->Result<Value,String>{
 let sections=read_file(zip_path)?;
 let summary=backup::preview(&sections)?;
 let mut db=open(db_path)?;
 let tx=db.transaction().map_err(|_|"Không bắt đầu được nhập backup")?;
 for (name,data) in sections {
  tx.execute("INSERT INTO backup_sections(name,data) VALUES (?1,?2) ON CONFLICT(name) DO UPDATE SET data=excluded.data",params![name,data]).map_err(|_|"Không lưu được dữ liệu backup")?;
 }
 tx.commit().map_err(|_|"Không hoàn tất được nhập backup")?;
 Ok(summary)
}
fn stringify_ids(value:&mut Value) { match value { Value::Object(map)=>for (key,val) in map { if (key=="id" || key.ends_with("_id")) && val.is_number(){*val=Value::String(val.to_string());}else{stringify_ids(val);} }, Value::Array(items)=>for item in items{stringify_ids(item);}, _=>{} } }
#[tauri::command]
pub fn backup_view(app:AppHandle,section:String)->Result<Value,String>{
 backup_view_from_db(&database_path(&app)?,&section)
}
fn decode_backup_section_bytes(bytes: Option<&[u8]>) -> Result<Value, String> {
    match bytes {
        Some(raw) => {
            let mut value = serde_json::from_slice(raw).map_err(|_| "Không đọc được dữ liệu đã nhập")?;
            stringify_ids(&mut value);
            Ok(value)
        }
        None => Ok(json!([])),
    }
}
fn backup_section_from_conn(db:&Connection,section:&str)->Result<Value,String>{
 if !matches!(section,"history"|"favourites"|"categories"|"bookmarks"|"sources"|"statistics"){return Err("Mục không hiển thị được".into());}
 match db.query_row("SELECT data FROM backup_sections WHERE name=?1",[section],|r|r.get::<_,Vec<u8>>(0)) {
  Ok(bytes)=>decode_backup_section_bytes(Some(&bytes)),
  Err(rusqlite::Error::QueryReturnedNoRows)=>Ok(json!([])), Err(_)=>Err("Không đọc được thư viện cục bộ".into()),
 }
}
fn backup_view_from_db(db_path:&Path,section:&str)->Result<Value,String>{
 let db=open(db_path)?;
 backup_section_from_conn(&db,section)
}
#[tauri::command]
pub fn export_backup(app:AppHandle,path:String)->Result<(),String>{
 export_backup_from_db(&database_path(&app)?,Path::new(&path))
}
fn export_backup_from_db(db_path:&Path,out_path:&Path)->Result<(),String>{
 let db=open(db_path)?;
 let mut stmt=db.prepare("SELECT name,data FROM backup_sections").map_err(|_|"Không đọc được dữ liệu backup")?;
 let entries=stmt.query_map([],|row|Ok((row.get::<_,String>(0)?,row.get::<_,Vec<u8>>(1)?))).map_err(|_|"Không đọc được dữ liệu backup")?;
 let sections=entries.collect::<Result<Sections,_>>().map_err(|_|"Không đọc được dữ liệu backup")?;
 if !sections.contains_key("index"){return Err("Chưa có backup để xuất".into());}
 let bytes=backup::encode(std::io::Cursor::new(Vec::new()),&sections)?.into_inner();
 use std::io::Write;
 let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(out_path).map_err(|_|"Không tạo được tệp mới. Hãy chọn tên chưa tồn tại.")?;
 file.write_all(&bytes).map_err(|_|"Không ghi được backup".to_owned())
}

fn load_rows(db:&Connection,name:&str)->Result<Vec<Value>,String>{
 match db.query_row("SELECT data FROM backup_sections WHERE name=?1",[name],|r|r.get::<_,Vec<u8>>(0)){
 Ok(bytes)=>serde_json::from_slice(&bytes).map_err(|_|"Dữ liệu cục bộ không hợp lệ".into()),
 Err(rusqlite::Error::QueryReturnedNoRows)=>Ok(Vec::new()),Err(_)=>Err("Không đọc được dữ liệu cục bộ".into())}
}
fn store_rows(db:&Connection,name:&str,rows:&[Value])->Result<(),String>{
 let bytes=serde_json::to_vec(rows).map_err(|_|"Không mã hóa được dữ liệu")?;
 db.execute("INSERT INTO backup_sections(name,data) VALUES (?1,?2) ON CONFLICT(name) DO UPDATE SET data=excluded.data",params![name,bytes]).map_err(|_|"Không lưu được dữ liệu cục bộ".to_owned())?;Ok(())
}
fn manga_id(manga:&mut Value)->Result<i64,String>{
 let id=manga["id"].as_i64().or_else(||manga["id"].as_str()?.parse().ok()).ok_or("Mã truyện không hợp lệ")?;
 if !manga["title"].is_string() || !manga["source"].is_string(){return Err("Thông tin truyện không hợp lệ".into());}
 manga["id"]=json!(id); Ok(id)
}
fn now_ms()->Result<u64,String>{std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok().and_then(|v|u64::try_from(v.as_millis()).ok()).ok_or("Đồng hồ hệ thống không hợp lệ".into())}
#[tauri::command]
pub fn save_history_progress(app: AppHandle, manga:Value,chapter_id:String,page:i32,percent:f32,chapters_count:i32,scroll:Option<i32>) -> Result<(),String> {
    save_history_progress_in_db(&database_path(&app)?, manga,chapter_id,page,percent,chapters_count,scroll)?;
    if let Some(svc) = app.try_state::<std::sync::Arc<crate::lan_sync::LanSyncService>>() {
        svc.notify_local_change();
    }
    Ok(())
}
fn save_history_progress_in_db(path: &Path, mut manga:Value,chapter_id:String,page:i32,percent:f32,chapters_count:i32,scroll:Option<i32>) -> Result<(),String> {
 let id=manga_id(&mut manga)?;
 let chapter=chapter_id.parse::<i64>().map_err(|_|"Mã chương không hợp lệ")?;
 if page<0 || chapters_count<0 || !(0.0..=1.0).contains(&percent){return Err("Tiến độ không hợp lệ".into());}
 let mut db=open(path)?; let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_|"Không mở được giao dịch")?;
 let mut rows=load_rows(&tx,"history")?; let now=now_ms()?;
 let prior=rows.iter_mut().find(|r|r["manga_id"].as_i64()==Some(id));
 let created=prior.as_ref().and_then(|r|r["created_at"].as_u64()).unwrap_or(now);
 let mut row=prior.as_ref().map(|r|r.as_object().cloned().unwrap_or_default()).unwrap_or_default();
 let scroll=scroll.unwrap_or(0).clamp(0,1_000_000);
 let updated=json!({"manga_id":id,"manga":manga,"chapter_id":chapter,"page":page,"percent":percent,"scroll":scroll,"chapters":chapters_count,"created_at":created,"updated_at":now});
 row.extend(updated.as_object().expect("history object").clone());
 let row=Value::Object(row);
 if let Some(prior)=prior{*prior=row;}else{rows.push(row);}
 store_rows(&tx,"history",&rows)?;tx.commit().map_err(|_|"Không lưu được lịch sử".into())
}
#[tauri::command]
pub fn toggle_favourite(app: AppHandle, manga:Value,category_id:i64) -> Result<bool,String> {
    toggle_favourite_in_db(&database_path(&app)?, manga,category_id)
}
fn toggle_favourite_in_db(path: &Path, mut manga:Value,category_id:i64) -> Result<bool,String> {
 let id=manga_id(&mut manga)?; let mut db=open(path)?;
 let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_|"Không mở được giao dịch")?;
 let mut categories=load_rows(&tx,"categories")?;let now=now_ms()?;
 if categories.is_empty() && category_id==1{categories.push(json!({"category_id":1,"title":"Yêu thích","created_at":now,"sort_key":0,"order":"NEWEST","track":true,"show_in_lib":true}));store_rows(&tx,"categories",&categories)?;}
 if !categories.iter().any(|r|r["category_id"].as_i64()==Some(category_id)){return Err("Danh mục không tồn tại".into());}
 let mut rows=load_rows(&tx,"favourites")?;
 let size=rows.len(); rows.retain(|r|r["manga_id"].as_i64()!=Some(id)||r["category_id"].as_i64()!=Some(category_id));
 let added=rows.len()==size;
 if added{rows.push(json!({"manga_id":id,"manga":manga,"category_id":category_id,"created_at":now,"sort_key":0,"pinned":false}));}
 store_rows(&tx,"favourites",&rows)?;tx.commit().map_err(|_|"Không lưu được yêu thích")?;Ok(added)
}

#[cfg(test)]
mod tests {
 use super::*;
 struct Temp(std::path::PathBuf);
 impl Drop for Temp {fn drop(&mut self){let _=std::fs::remove_dir_all(&self.0);}}
 fn ids(raw:&Value,view:&Value){
  if let Some(map)=raw.as_object(){for (key,value) in map {
   if (key=="id"||key.ends_with("_id")) && value.is_number() {
    assert_eq!(view[key].as_str().and_then(|s|s.parse::<i64>().ok()),value.as_i64());
    assert!(view[key].is_string());
   }else{ids(value,&view[key]);}
  }}else if let Some(items)=raw.as_array(){for (i,item) in items.iter().enumerate(){ids(item,&view[i]);}}
 }
 #[test]
 fn source_suffix_migrates_and_persists_independently(){
   let dir=std::env::temp_dir().join(format!("kotatsu-suffix-test-{:032x}",rand::random::<u128>()));
   std::fs::create_dir(&dir).unwrap();
   let temp=Temp(dir);
   let path=temp.0.join("legacy.sqlite");
   Connection::open(&path).unwrap().execute_batch("CREATE TABLE source_domains(source TEXT PRIMARY KEY, domain TEXT NOT NULL, updated_at INTEGER NOT NULL); INSERT INTO source_domains VALUES('TRUYENQQ','legacy.example.com',0);").unwrap();
   let old=read_source_domains(&open(&path).unwrap()).unwrap();
   assert_eq!(old["TRUYENQQ"].get("domain").and_then(Value::as_str),Some("legacy.example.com"));
   assert!(!old["TRUYENQQ"].contains_key("suffix"));
   let saved=set_source_domain_in_db(&path,"TRUYENQQ",None,Some("?page=1")).unwrap();
   assert!(!saved["TRUYENQQ"].contains_key("domain"));
   assert_eq!(saved["TRUYENQQ"].get("suffix").and_then(Value::as_str),Some("/?page=1"));
   for invalid in ["//example.com", "/../page", "/a b", "/#page"] {
     assert!(set_source_domain_in_db(&path,"TRUYENQQ",None,Some(invalid)).is_err());
   }
   assert_eq!(read_source_domains(&open(&path).unwrap()).unwrap(),saved);
   assert_eq!(set_source_domain_in_db(&path,"TRUYENQQ",Some("mirror.example.com"),Some("/?page=2")).unwrap()["TRUYENQQ"].get("suffix").and_then(Value::as_str),Some("/?page=2"));
   assert!(set_source_domain_in_db(&path,"TRUYENQQ",None,None).unwrap().is_empty());
 }

 #[test]
 fn real_backup_db_round_trip(){
  let Ok(source)=std::env::var("KOTATSU_TEST_BACKUP") else{return};
  let zip=Path::new(&source);
  let before=std::fs::metadata(zip).unwrap();
  let summary=inspect_backup(source.clone()).unwrap();
  let expected=[("history",690),("favourites",22),("categories",1),("bookmarks",4),("sources",34),("hidden_images",34)];
  for (section,count) in expected {assert_eq!(summary["sections"][section],count);}
  assert_eq!(summary["identity_present"],true);
  assert_eq!(summary.as_object().unwrap().len(),2);
  assert!(summary["sections"].get("identity").is_none());
  let dir=std::env::temp_dir().join(format!("kotatsu-test-{:032x}",rand::random::<u128>()));
  std::fs::create_dir(&dir).unwrap();
  let temp=Temp(dir);
  let db1=temp.0.join("db1.sqlite");let db2=temp.0.join("db2.sqlite");
  let exported=temp.0.join("exported.bk.zip");let broken=temp.0.join("broken.zip");
  let sections=read_file(zip).unwrap();
   let domains = set_source_domain_in_db(&db1, "TRUYENQQ", Some(" HTTPS://New.Example.COM/ "), Some("?page=1")).unwrap();
   assert_eq!(domains["TRUYENQQ"].get("domain").and_then(Value::as_str), Some("new.example.com"));
   for invalid in ["127.0.0.1", "localhost", "example.com:443", "foo@example.com", "example.com/path", "a.com\n", "a..com"] {
       assert!(set_source_domain_in_db(&db1, "TRUYENQQ", Some(invalid), None).is_err());
   }
  for _ in 0..2 {
   assert_eq!(import_backup_to_db(&db1,zip).unwrap(),summary);
    assert_eq!(read_source_domains(&open(&db1).unwrap()).unwrap(), domains);
   for (section,count) in expected.into_iter().take(5){
    let view=backup_view_from_db(&db1,section).unwrap();
    assert_eq!(view.as_array().unwrap().len(),count as usize);
    ids(&serde_json::from_slice(&sections[section]).unwrap(),&view);
   }
  }
  let after=std::fs::metadata(zip).unwrap();
  assert_eq!(before.len(),after.len());assert_eq!(before.modified().unwrap(),after.modified().unwrap());
  std::fs::write(&broken,b"not a zip").unwrap();
  assert!(import_backup_to_db(&db1,&broken).is_err());
  assert!(export_backup_from_db(&db1,&broken).is_err());
  assert_eq!(std::fs::read(&broken).unwrap(),b"not a zip");
  export_backup_from_db(&db1,&exported).unwrap();
  assert_eq!(import_backup_to_db(&db2,&exported).unwrap(),summary);
  let reexport=temp.0.join("reexported.bk.zip");
  export_backup_from_db(&db2,&reexport).unwrap();
  assert!(read_file(&reexport).unwrap()==sections,"backup payloads changed");
 }
}

pub fn load_raw_hidden_images(app: &AppHandle) -> Result<Value, String> {
    Ok(Value::Array(load_rows(&database(app)?, "hidden_images")?))
}

#[tauri::command]
pub fn list_hidden_images(app: AppHandle) -> Result<Value, String> {
    list_hidden_images_in_db(&database_path(&app)?)
}
fn format_hidden_images_rows(mut rows: Vec<Value>) -> Value {
    for row in &mut rows {
        if let Some(fields) = row.as_object_mut() {
            let has_keypoints = fields.remove("keypoints").is_some_and(|value| !value.is_null());
            for key in ["signature", "colour", "hash_horizontal", "hash_vertical"] {
                fields.remove(key);
            }
            fields.insert("has_keypoints".into(), json!(has_keypoints));
        }
        stringify_ids(row);
    }
    Value::Array(rows)
}
fn list_hidden_images_from_conn(db: &Connection) -> Result<Value, String> {
    Ok(format_hidden_images_rows(load_rows(db, "hidden_images")?))
}
fn list_hidden_images_in_db(path: &Path) -> Result<Value, String> {
    list_hidden_images_from_conn(&open(path)?)
}

fn library_snapshot_in_db(path: &Path) -> Result<Value, String> {
    let db = open(path)?;
    let mut sections: std::collections::HashMap<String, Vec<u8>> = std::collections::HashMap::with_capacity(8);
    {
        let mut stmt = db.prepare(
            "SELECT name, data FROM backup_sections WHERE name IN ('history','favourites','bookmarks','categories','sources','hidden_images','settings')"
        ).map_err(|_| "Không đọc được thư viện cục bộ".to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)))
            .map_err(|_| "Không đọc được thư viện cục bộ".to_string())?;
        for row in rows {
            let (name, data) = row.map_err(|_| "Không đọc được thư viện cục bộ".to_string())?;
            sections.insert(name, data);
        }
    }
    let hidden_rows: Vec<Value> = match sections.get("hidden_images") {
        Some(raw) => serde_json::from_slice(raw).map_err(|_| "Dữ liệu cục bộ không hợp lệ".to_string())?,
        None => Vec::new(),
    };
    let settings_val: Value = match sections.get("settings") {
        Some(raw) => serde_json::from_slice(raw).map_err(|_| "Không đọc được cấu hình".to_string())?,
        None => json!([{}]),
    };
    Ok(json!({
        "history": decode_backup_section_bytes(sections.get("history").map(Vec::as_slice))?,
        "favourites": decode_backup_section_bytes(sections.get("favourites").map(Vec::as_slice))?,
        "bookmarks": decode_backup_section_bytes(sections.get("bookmarks").map(Vec::as_slice))?,
        "categories": decode_backup_section_bytes(sections.get("categories").map(Vec::as_slice))?,
        "sources": decode_backup_section_bytes(sections.get("sources").map(Vec::as_slice))?,
        "hidden": format_hidden_images_rows(hidden_rows),
        "overrides": read_overrides(&db)?,
        "dismissed": read_dismissed(&db)?,
        "sourceDomains": read_source_domains(&db)?,
        "settings": Value::Object(settings_object(&settings_val)?.clone()),
    }))
}

#[tauri::command]
pub async fn get_library_snapshot(app: AppHandle) -> Result<Value, String> {
    let path = database_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || library_snapshot_in_db(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn add_hidden_image(app: AppHandle, rule: Value) -> Result<u64, String> {
    add_hidden_image_in_db(&database_path(&app)?, rule)
}
fn add_hidden_image_in_db(path: &Path, mut rule: Value) -> Result<u64, String> {
    for field in ["hash_horizontal", "hash_vertical", "page_id"] {
        if let Some(value) = rule.get_mut(field) {
            if let Some(text) = value.as_str() {
                *value = json!(text.parse::<i64>().map_err(|_| "Mã ảnh không hợp lệ")?);
            }
        }
    }
    if !rule["hash_horizontal"].is_i64() || !rule["hash_vertical"].is_i64() || !rule["aspect"].as_f64().is_some_and(|v| v > 0.0) {
        return Err("Quy tắc tẩy ảnh không hợp lệ".into());
    }
    let mut db = open(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "Không mở được giao dịch")?;
    let mut rows = load_rows(&tx, "hidden_images")?;
    if rows.len() >= 2048 { return Err("Danh sách ảnh ẩn đã đầy".into()); }
    let mut id = now_ms()?;
    while rows.iter().any(|row| row["created_at"].as_u64() == Some(id)) { id += 1; }
    rule["created_at"] = json!(id);
    rows.push(rule);
    store_rows(&tx, "hidden_images", &rows)?;
    tx.commit().map_err(|_| "Không lưu được ảnh ẩn")?;
    Ok(id)
}

#[tauri::command]
pub fn delete_hidden_image(app: AppHandle, created_at: u64) -> Result<(), String> {
    delete_hidden_image_in_db(&database_path(&app)?, created_at)
}
fn delete_hidden_image_in_db(path: &Path, created_at: u64) -> Result<(), String> {
    let mut db = open(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "Không mở được giao dịch")?;
    let mut rows = load_rows(&tx, "hidden_images")?;
    let index = rows.iter().position(|row| row["created_at"].as_u64() == Some(created_at)).ok_or("Không tìm thấy ảnh ẩn")?;
    if rows.iter().filter(|row| row["created_at"].as_u64() == Some(created_at)).count() != 1 {
        return Err("Trùng mã ảnh ẩn; chưa thay đổi dữ liệu".into());
    }
    rows.remove(index);
    store_rows(&tx, "hidden_images", &rows)?;
    tx.commit().map_err(|_| "Không khôi phục được ảnh".into())
}

fn settings_object(value: &Value) -> Result<&serde_json::Map<String, Value>, String> {
    let item = if let Some(array) = value.as_array() {
        if array.len() != 1 { return Err("Cấu hình backup không hợp lệ".into()); }
        &array[0]
    } else { value };
    item.as_object().ok_or_else(|| "Cấu hình backup không hợp lệ".into())
}

fn read_settings(db: &Connection) -> Result<Value, String> {
    match db.query_row("SELECT data FROM backup_sections WHERE name='settings'", [], |row| row.get::<_, Vec<u8>>(0)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Không đọc được cấu hình".into()),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(json!([{}])),
        Err(_) => Err("Không đọc được cấu hình".into()),
    }
}

fn merge_settings(original: &Value, patch: &Value) -> Result<Value, String> {
    let mut result = settings_object(original)?.clone();
    let fields = patch.as_object().ok_or("Cấu hình cập nhật không hợp lệ")?;
    for (key, value) in fields { result.insert(key.clone(), value.clone()); }
    Ok(if original.is_array() { json!([result]) } else { Value::Object(result) })
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<Value, String> {
    Ok(Value::Object(settings_object(&read_settings(&database(&app)?)?)?.clone()))
}

#[tauri::command]
pub fn update_settings(app: AppHandle, patch: Value) -> Result<(), String> {
    let mut db = database(&app)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "Không mở được giao dịch")?;
    let updated = merge_settings(&read_settings(&tx)?, &patch)?;
    let data = serde_json::to_vec(&updated).map_err(|_| "Không mã hóa được cấu hình")?;
    tx.execute("INSERT INTO backup_sections(name,data) VALUES ('settings',?1) ON CONFLICT(name) DO UPDATE SET data=excluded.data", [data]).map_err(|_| "Không lưu được cấu hình")?;
    tx.commit().map_err(|_| "Không lưu được cấu hình".into())
}

#[cfg(test)]
#[test]
fn settings_merge_preserves_android_fields_and_wrapper() {
    let patch = json!({"reader_mode":"WEBTOON","grid_columns":5});
    let before = json!({"reader_mode":"STANDARD","unknown_android":true});
    let after = json!({"reader_mode":"WEBTOON","grid_columns":5,"unknown_android":true});
    assert_eq!(merge_settings(&before, &patch).unwrap(), after);
    assert_eq!(merge_settings(&json!([before]), &patch).unwrap(), json!([after]));
}

fn mutate<T>(path: &Path, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let mut db = open(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "Không mở được giao dịch")?;
    let result = f(&tx)?;
    tx.commit().map_err(|_| "Không lưu được thay đổi")?;
    Ok(result)
}
fn parse_id(id: &str) -> Result<i64, String> { id.parse().map_err(|_| "Mã không hợp lệ".into()) }
fn category_title(title: &str) -> Result<&str, String> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 80 { return Err("Tên danh mục phải có từ 1 đến 80 ký tự".into()); }
    Ok(title)
}
fn next_key(rows: &[Value], key: &str, floor: i64) -> Result<i64, String> {
    rows.iter().filter_map(|r| r[key].as_i64()).max().unwrap_or(floor).max(floor).checked_add(1).ok_or("Không còn mã trống".into())
}
#[tauri::command]
pub fn create_category(app: AppHandle, title: String) -> Result<Value, String> { create_category_in_db(&database_path(&app)?, &title) }
fn create_category_in_db(path: &Path, title: &str) -> Result<Value, String> {
    let title = category_title(title)?;
    mutate(path, |db| {
        let mut rows = load_rows(db, "categories")?;
        let mut row = json!({"category_id":next_key(&rows,"category_id",0)?,"sort_key":next_key(&rows,"sort_key",-1)?,"title":title,"created_at":now_ms()?,"order":"NEWEST","track":true,"show_in_lib":true});
        rows.push(row.clone());
        store_rows(db,"categories",&rows)?;
        stringify_ids(&mut row);
        Ok(row)
    })
}
#[tauri::command]
pub fn rename_category(app: AppHandle, category_id: String, title: String) -> Result<(), String> { rename_category_in_db(&database_path(&app)?, parse_id(&category_id)?, &title) }
fn rename_category_in_db(path: &Path, id: i64, title: &str) -> Result<(), String> {
    let title = category_title(title)?;
    mutate(path, |db| {
        let mut rows = load_rows(db, "categories")?;
        let row = rows.iter_mut().find(|r| r["category_id"].as_i64()==Some(id)).ok_or("Danh mục không tồn tại")?;
        row["title"] = json!(title);
        store_rows(db, "categories", &rows)
    })
}
#[tauri::command]
pub fn delete_category(app: AppHandle, category_id: String) -> Result<(), String> { delete_category_in_db(&database_path(&app)?, parse_id(&category_id)?) }
fn delete_category_in_db(path: &Path, id: i64) -> Result<(), String> {
    mutate(path, |db| {
        for section in ["categories", "favourites"] {
            let mut rows = load_rows(db, section)?;
            rows.retain(|r| r["category_id"].as_i64()!=Some(id));
            store_rows(db, section, &rows)?;
        }
        Ok(())
    })
}
#[tauri::command]
pub fn set_manga_categories(app: AppHandle, manga: Value, category_ids: Vec<String>) -> Result<(), String> {
    let ids = category_ids.iter().map(|v| parse_id(v)).collect::<Result<std::collections::BTreeSet<_>,_>>()?;
    set_manga_categories_in_db(&database_path(&app)?, manga, ids)?;
    if let Some(svc) = app.try_state::<std::sync::Arc<crate::lan_sync::LanSyncService>>() {
        svc.notify_local_change();
    }
    Ok(())
}
fn non_empty_http_url<'a>(v: Option<&'a str>) -> Option<&'a str> {
    v.map(str::trim).filter(|u| !u.is_empty() && u.len() <= 4096 && (u.starts_with("http://") || u.starts_with("https://")))
}
fn backfill_cover_fields(target: &mut Value, clean_cover: Option<&str>, clean_large: Option<&str>) -> bool {
    let Some(obj) = target.as_object_mut() else { return false; };
    let mut dirty = false;
    let cur_cover = obj.get("cover_url").and_then(Value::as_str).map(str::trim).unwrap_or("");
    if cur_cover.is_empty() {
        if let Some(cu) = clean_cover {
            obj.insert("cover_url".into(), json!(cu));
            dirty = true;
        }
    }
    let cur_large = obj.get("large_cover_url").and_then(Value::as_str).map(str::trim).unwrap_or("");
    if cur_large.is_empty() {
        if let Some(lu) = clean_large {
            obj.insert("large_cover_url".into(), json!(lu));
            dirty = true;
        }
    }
    dirty
}
fn set_manga_categories_in_db(path: &Path, mut manga: Value, ids: std::collections::BTreeSet<i64>) -> Result<(), String> {
    let id = manga_id(&mut manga)?;
    let in_cover = non_empty_http_url(manga.get("cover_url").and_then(Value::as_str)).map(str::to_owned);
    let in_large = non_empty_http_url(manga.get("large_cover_url").and_then(Value::as_str)).map(str::to_owned);
    mutate(path, |db| {
        let categories = load_rows(db, "categories")?;
        if ids.iter().any(|id| !categories.iter().any(|r| r["category_id"].as_i64()==Some(*id))) { return Err("Danh mục không tồn tại".into()); }
        let mut rows = load_rows(db, "favourites")?;
        rows.retain(|r| r["manga_id"].as_i64()!=Some(id) || r["category_id"].as_i64().is_some_and(|v| ids.contains(&v)));
        for row in &mut rows {
            if row["manga_id"].as_i64() == Some(id) {
                backfill_cover_fields(&mut row["manga"], in_cover.as_deref(), in_large.as_deref());
            }
        }
        for category in ids {
            if !rows.iter().any(|r| r["manga_id"].as_i64()==Some(id) && r["category_id"].as_i64()==Some(category)) {
                rows.push(json!({"manga_id":id,"manga":manga,"category_id":category,"created_at":now_ms()?,"sort_key":0,"pinned":false}));
            }
        }
        store_rows(db, "favourites", &rows)
    })
}
#[tauri::command]
pub fn update_saved_manga_cover(app: AppHandle, source: String, manga_id: String, cover_url: Option<String>, large_cover_url: Option<String>) -> Result<bool, String> {
    update_saved_manga_cover_in_db(&database_path(&app)?, &source, parse_id(&manga_id)?, cover_url.as_deref(), large_cover_url.as_deref())
}
fn update_saved_manga_cover_in_db(path: &Path, source: &str, id: i64, cover_url: Option<&str>, large_cover_url: Option<&str>) -> Result<bool, String> {
    if !is_source_id(source) { return Err("Nguồn không hợp lệ".into()); }
    let clean_cover = non_empty_http_url(cover_url);
    let clean_large = non_empty_http_url(large_cover_url);
    if clean_cover.is_none() && clean_large.is_none() { return Ok(false); }
    mutate(path, |db| {
        let mut any_changed = false;
        for section in ["favourites", "history"] {
            let mut rows = load_rows(db, section)?;
            let mut changed = false;
            for row in &mut rows {
                if parse_any_i64(&row["manga_id"]) == Some(id) && row["manga"]["source"].as_str() == Some(source) {
                    if backfill_cover_fields(&mut row["manga"], clean_cover, clean_large) {
                        changed = true;
                    }
                }
            }
            if changed {
                store_rows(db, section, &rows)?;
                any_changed = true;
            }
        }
        let mut marks = load_rows(db, "bookmarks")?;
        let mut marks_changed = false;
        for group in &mut marks {
            if parse_any_i64(&group["manga"]["id"]) == Some(id) && group["manga"]["source"].as_str() == Some(source) {
                if backfill_cover_fields(&mut group["manga"], clean_cover, clean_large) {
                    marks_changed = true;
                }
            }
        }
        if marks_changed {
            store_rows(db, "bookmarks", &marks)?;
            any_changed = true;
        }
        Ok(any_changed)
    })
}
#[tauri::command]
pub fn remove_history_item(app: AppHandle, manga_id: String) -> Result<(), String> {
    remove_history_item_in_db(&database_path(&app)?, parse_id(&manga_id)?)?;
    if let Some(svc) = app.try_state::<std::sync::Arc<crate::lan_sync::LanSyncService>>() {
        svc.notify_local_change();
    }
    Ok(())
}
fn remove_history_item_in_db(path: &Path, id: i64) -> Result<(), String> {
    mutate(path, |db| {
        let mut rows = load_rows(db, "history")?;
        rows.retain(|r| r["manga_id"].as_i64()!=Some(id));
        store_rows(db, "history", &rows)
    })
}
#[tauri::command]
pub fn update_source_state(app: AppHandle, source: String, enabled: Option<bool>, pinned: Option<bool>) -> Result<(), String> {
    update_source_state_in_db(&database_path(&app)?, &source, enabled, pinned)
}
#[tauri::command]
pub fn set_sources_enabled(app: AppHandle, sources: Vec<String>) -> Result<(), String> {
    set_sources_enabled_in_db(&database_path(&app)?, &sources)
}
fn valid_source_id(source: &str) -> bool {
    !source.is_empty() && source.len() <= 80 && source.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
}
fn set_sources_enabled_in_db(path: &Path, sources: &[String]) -> Result<(), String> {
    let mut wanted = std::collections::HashSet::with_capacity(sources.len());
    for source in sources {
        if !valid_source_id(source) { return Err("Nguồn không hợp lệ".into()); }
        wanted.insert(source.as_str());
    }
    mutate(path, |db| {
        let mut rows = load_rows(db, "sources")?;
        let now = now_ms()?;
        let mut seen = std::collections::HashSet::with_capacity(rows.len());
        for row in rows.iter_mut() {
            if let Some(name) = row["source"].as_str().map(str::to_owned) {
                let enable = wanted.contains(name.as_str());
                row["enabled"] = json!(enable);
                if enable { row["used_at"] = json!(now); }
                seen.insert(name);
            }
        }
        for source in sources {
            if seen.insert(source.clone()) {
                let sk = next_key(&rows, "sort_key", -1)?;
                rows.push(json!({"source":source,"sort_key":sk,"used_at":now,"added_in":0,"pinned":false,"enabled":true}));
            }
        }
        store_rows(db, "sources", &rows)
    })
}
fn update_source_state_in_db(path: &Path, source: &str, enabled: Option<bool>, pinned: Option<bool>) -> Result<(), String> {
    if !valid_source_id(source) { return Err("Nguồn không hợp lệ".into()); }
    mutate(path, |db| {
        let mut rows = load_rows(db, "sources")?;
        let now = now_ms()?;
        if let Some(row) = rows.iter_mut().find(|r| r["source"].as_str()==Some(source)) {
            if let Some(v)=enabled { row["enabled"]=json!(v); }
            if let Some(v)=pinned { row["pinned"]=json!(v); }
            row["used_at"]=json!(now);
        } else {
            rows.push(json!({"source":source,"sort_key":next_key(&rows,"sort_key",-1)?,"used_at":now,"added_in":0,"pinned":pinned.unwrap_or(false),"enabled":enabled.unwrap_or(false)}));
        }
        store_rows(db,"sources",&rows)
    })
}
#[derive(Clone, Copy)]
struct BookmarkKey { chapter: i64, page_id: i64, page: i32 }
impl BookmarkKey {
    fn matches(self, row: &Value) -> bool {
        row["chapter_id"].as_i64()==Some(self.chapter) && (row["page_id"].as_i64()==Some(self.page_id) || row["page"].as_i64()==Some(self.page.into()))
    }
}
#[tauri::command]
pub fn toggle_bookmark(app: AppHandle, manga: Value, chapter_id: String, page: i32, page_id: String, scroll: i32, percent: f32, image_url: Option<String>) -> Result<bool, String> {
    toggle_bookmark_in_db(&database_path(&app)?, manga, BookmarkKey { chapter:parse_id(&chapter_id)?,page_id:parse_id(&page_id)?,page }, scroll, percent, image_url)
}
fn toggle_bookmark_in_db(path: &Path, mut manga: Value, key: BookmarkKey, scroll: i32, percent: f32, image_url: Option<String>) -> Result<bool, String> {
    if key.page<0 || !(0.0..=1.0).contains(&percent) { return Err("Vị trí dấu trang không hợp lệ".into()); }
    let id=manga_id(&mut manga)?;
    mutate(path, |db| {
        let mut groups=load_rows(db,"bookmarks")?;
        let bookmark=json!({"manga_id":id,"chapter_id":key.chapter,"page_id":key.page_id,"page":key.page,"scroll":scroll,"percent":percent,"image_url":image_url.unwrap_or_default(),"created_at":now_ms()?});
        let mut added=true;
        if let Some(i)=groups.iter().position(|g|g["manga"]["id"].as_i64()==Some(id)) {
            let marks=groups[i]["bookmarks"].as_array_mut().ok_or("Dữ liệu dấu trang không hợp lệ")?;
            let len=marks.len();
            marks.retain(|b|!key.matches(b));
            added=marks.len()==len;
            if added { marks.push(bookmark); }
            if marks.is_empty() { groups.remove(i); }
        } else {
            let tags=manga["tags"].as_array().cloned().unwrap_or_default();
            groups.push(json!({"manga":manga,"tags":tags,"bookmarks":[bookmark]}));
        }
        store_rows(db,"bookmarks",&groups)?;
        Ok(added)
    })
}
#[tauri::command]
pub fn remove_bookmark(app: AppHandle, manga_id: String, chapter_id: String, page_id: String, page: i32) -> Result<(), String> {
    remove_bookmark_in_db(&database_path(&app)?, parse_id(&manga_id)?, BookmarkKey { chapter:parse_id(&chapter_id)?,page_id:parse_id(&page_id)?,page })
}
fn remove_bookmark_in_db(path: &Path, id: i64, key: BookmarkKey) -> Result<(), String> {
    mutate(path, |db| {
        let mut groups=load_rows(db,"bookmarks")?;
        if let Some(i)=groups.iter().position(|g|g["manga"]["id"].as_i64()==Some(id)) {
            let marks=groups[i]["bookmarks"].as_array_mut().ok_or("Dữ liệu dấu trang không hợp lệ")?;
            marks.retain(|b|!key.matches(b));
            if marks.is_empty() { groups.remove(i); }
        }
        store_rows(db,"bookmarks",&groups)
    })
}

fn manga_key(source: &str, manga_id: &str) -> Result<String, String> {
    if !is_source_id(source) { return Err("Nguồn không hợp lệ".into()); }
    let parsed = parse_id(manga_id)?;
    Ok(format!("{source}:{parsed}"))
}

fn validate_override_cover(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else { return Ok(None); };
    if text.len() > 2048 || text.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Đường dẫn ảnh bìa không hợp lệ".into());
    }
    let parsed = reqwest::Url::parse(text).map_err(|_| "Đường dẫn ảnh bìa không hợp lệ")?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none() {
        return Err("Ảnh bìa phải dùng đường dẫn http(s) hợp lệ".into());
    }
    Ok(Some(parsed.to_string()))
}

fn read_overrides(db: &Connection) -> Result<SourceDomains, String> {
    let error = || "Không đọc được chỉnh sửa truyện".to_string();
    let mut stmt = db.prepare("SELECT manga_key, title, cover_url, content_rating FROM manga_overrides").map_err(|_| error())?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?))
    }).map_err(|_| error())?;
    let mut result = SourceDomains::new();
    for row in rows {
        let (key, title, cover_url, content_rating) = row.map_err(|_| error())?;
        let mut entry = serde_json::Map::new();
        if let Some(v) = title.filter(|s| !s.is_empty()) { entry.insert("title".into(), Value::String(v)); }
        if let Some(v) = cover_url.filter(|s| !s.is_empty()) { entry.insert("coverUrl".into(), Value::String(v)); }
        if let Some(v) = content_rating.filter(|s| !s.is_empty()) { entry.insert("contentRating".into(), Value::String(v)); }
        if !entry.is_empty() { result.insert(key, entry); }
    }
    Ok(result)
}

#[tauri::command]
pub fn get_manga_overrides(app: AppHandle) -> Result<SourceDomains, String> {
    read_overrides(&database(&app)?)
}

#[tauri::command]
pub fn set_manga_override(
    app: AppHandle,
    source: String,
    manga_id: String,
    title: Option<String>,
    cover_url: Option<String>,
    content_rating: Option<String>,
) -> Result<SourceDomains, String> {
    set_manga_override_in_db(&database_path(&app)?, &source, &manga_id, title.as_deref(), cover_url.as_deref(), content_rating.as_deref())
}

fn set_manga_override_in_db(
    path: &Path,
    source: &str,
    manga_id: &str,
    title: Option<&str>,
    cover_url: Option<&str>,
    content_rating: Option<&str>,
) -> Result<SourceDomains, String> {
    let key = manga_key(source, manga_id)?;
    let title = title.map(str::trim).filter(|s| !s.is_empty()).map(|s| {
        if s.chars().count() > 300 { Err("Tên truyện quá dài") } else { Ok(s.to_owned()) }
    }).transpose()?;
    let cover_url = validate_override_cover(cover_url)?;
    let content_rating = content_rating.map(str::trim).filter(|s| !s.is_empty()).map(|s| {
        if matches!(s, "SAFE" | "SUGGESTIVE" | "ADULT" | "PORNOGRAPHIC") { Ok(s.to_owned()) }
        else { Err("Phân loại nội dung không hợp lệ") }
    }).transpose()?;
    mutate(path, |db| {
        let error = || "Không lưu được chỉnh sửa truyện".to_string();
        if title.is_none() && cover_url.is_none() && content_rating.is_none() {
            db.execute("DELETE FROM manga_overrides WHERE manga_key=?1", [&key]).map_err(|_| error())?;
        } else {
            db.execute(
                "INSERT INTO manga_overrides(manga_key,source,manga_id,title,cover_url,content_rating,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(manga_key) DO UPDATE SET title=excluded.title,cover_url=excluded.cover_url,content_rating=excluded.content_rating,updated_at=excluded.updated_at",
                params![key, source, manga_id, title, cover_url, content_rating, now_ms()?],
            ).map_err(|_| error())?;
        }
        read_overrides(db)
    })
}

fn read_dismissed(db: &Connection) -> Result<Value, String> {
    let error = || "Không đọc được danh sách đã ẩn".to_string();
    let mut stmt = db.prepare("SELECT manga_key, source, manga_id, title, created_at FROM dismissed_manga ORDER BY created_at DESC LIMIT 500").map_err(|_| error())?;
    let rows = stmt.query_map([], |r| {
        Ok(json!({
            "key": r.get::<_, String>(0)?,
            "source": r.get::<_, String>(1)?,
            "mangaId": r.get::<_, String>(2)?,
            "title": r.get::<_, String>(3)?,
            "createdAt": r.get::<_, u64>(4)?,
        }))
    }).map_err(|_| error())?;
    Ok(Value::Array(rows.collect::<Result<Vec<_>, _>>().map_err(|_| error())?))
}

#[tauri::command]
pub fn list_dismissed_manga(app: AppHandle) -> Result<Value, String> {
    read_dismissed(&database(&app)?)
}

#[tauri::command]
pub fn set_dismissed_manga(app: AppHandle, source: String, manga_id: String, title: String, dismissed: bool) -> Result<Value, String> {
    set_dismissed_manga_in_db(&database_path(&app)?, &source, &manga_id, &title, dismissed)
}

fn set_dismissed_manga_in_db(path: &Path, source: &str, manga_id: &str, title: &str, dismissed: bool) -> Result<Value, String> {
    let key = manga_key(source, manga_id)?;
    let title = title.trim();
    if dismissed && (title.is_empty() || title.chars().count() > 300) {
        return Err("Tên truyện không hợp lệ".into());
    }
    mutate(path, |db| {
        let error = || "Không cập nhật được trạng thái không quan tâm".to_string();
        if dismissed {
            db.execute(
                "INSERT INTO dismissed_manga(manga_key,source,manga_id,title,created_at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(manga_key) DO UPDATE SET title=excluded.title,created_at=excluded.created_at",
                params![key, source, manga_id, title, now_ms()?],
            ).map_err(|_| error())?;
        } else {
            db.execute("DELETE FROM dismissed_manga WHERE manga_key=?1", [&key]).map_err(|_| error())?;
        }
        read_dismissed(db)
    })
}

#[tauri::command]
pub fn replace_manga_source(
    app: AppHandle,
    old_source: String,
    old_id: String,
    new_manga: Value,
    migration: Option<Value>,
) -> Result<(), String> {
    replace_manga_source_in_db(&database_path(&app)?, &old_source, &old_id, new_manga, migration)?;
    if let Some(svc) = app.try_state::<std::sync::Arc<crate::lan_sync::LanSyncService>>() {
        svc.notify_local_change();
    }
    Ok(())
}

fn replace_manga_source_in_db(
    path: &Path,
    old_source: &str,
    old_id: &str,
    mut new_manga: Value,
    migration: Option<Value>,
) -> Result<(), String> {
    if !is_source_id(old_source) { return Err("Nguồn cũ không hợp lệ".into()); }
    let old_parsed = parse_id(old_id)?;
    let new_parsed = manga_id(&mut new_manga)?;
    let new_source = new_manga["source"].as_str().filter(|s| is_source_id(s)).ok_or("Nguồn mới không hợp lệ")?.to_owned();
    let mig_obj = migration.as_ref().and_then(Value::as_object);
    let mapped_chapter_id = mig_obj.and_then(|m| m.get("chapterId")).and_then(parse_any_i64);
    let mapped_page = mig_obj
        .and_then(|m| m.get("page"))
        .and_then(parse_any_i64)
        .and_then(|v| i32::try_from(v).ok())
        .filter(|v| *v >= 0);
    let mapped_scroll = mig_obj
        .and_then(|m| m.get("scroll"))
        .and_then(parse_any_i64)
        .and_then(|v| i32::try_from(v).ok())
        .map(|v| v.clamp(0, 1_000_000));
    let mapped_percent = mig_obj
        .and_then(|m| m.get("percent"))
        .and_then(Value::as_f64)
        .map(|v| v as f32)
        .filter(|v| v.is_finite() && (0.0..=1.0).contains(v));
    let mapped_chapters = mig_obj
        .and_then(|m| m.get("chapters"))
        .and_then(parse_any_i64)
        .and_then(|v| i32::try_from(v).ok())
        .filter(|v| *v >= 0);
    let mut bookmark_chapter_map = std::collections::HashMap::<i64, i64>::new();
    if let Some(map_obj) = mig_obj.and_then(|m| m.get("bookmarkChapterMap")).and_then(Value::as_object) {
        for (k, v) in map_obj {
            if let (Ok(old_ch), Some(new_ch)) = (k.trim().parse::<i64>(), parse_any_i64(v)) {
                bookmark_chapter_map.insert(old_ch, new_ch);
            }
        }
    }
    let matches_old = |m: &Value| {
        let id_ok = parse_any_i64(&m["id"]) == Some(old_parsed);
        let src_ok = m["source"].as_str().is_none_or(|s| s == old_source);
        id_ok && src_ok
    };
    let matches_row_old = |row: &Value| {
        (parse_any_i64(&row["manga_id"]) == Some(old_parsed) || matches_old(&row["manga"]))
            && matches_old(&row["manga"])
    };

    mutate(path, |db| {
        let mut history = load_rows(db, "history")?;
        let mut migrated_history: Option<Value> = None;
        let mut hist_changed = false;
        let mut next_history = Vec::with_capacity(history.len());
        for mut row in history.drain(..) {
            if matches_row_old(&row) {
                row["manga_id"] = json!(new_parsed);
                row["manga"] = new_manga.clone();
                if let Some(ch_id) = mapped_chapter_id { row["chapter_id"] = json!(ch_id); }
                if let Some(pg) = mapped_page { row["page"] = json!(pg); }
                if let Some(sc) = mapped_scroll { row["scroll"] = json!(sc); }
                if let Some(pct) = mapped_percent { row["percent"] = json!(pct); }
                if let Some(cnt) = mapped_chapters { row["chapters"] = json!(cnt); }
                migrated_history = Some(row);
                hist_changed = true;
            } else {
                next_history.push(row);
            }
        }
        if let Some(migrated) = migrated_history {
            if old_parsed != new_parsed {
                next_history.retain(|r| {
                    parse_any_i64(&r["manga_id"]) != Some(new_parsed)
                        && parse_any_i64(&r["manga"]["id"]) != Some(new_parsed)
                });
            }
            next_history.push(migrated);
        }
        if hist_changed { store_rows(db, "history", &next_history)?; }

        let mut favs = load_rows(db, "favourites")?;
        let mut moved_favs = Vec::new();
        let mut retained_favs = Vec::with_capacity(favs.len());
        for row in favs.drain(..) {
            if matches_row_old(&row) {
                moved_favs.push(row);
            } else {
                retained_favs.push(row);
            }
        }
        if !moved_favs.is_empty() {
            for mut fav in moved_favs {
                fav["manga_id"] = json!(new_parsed);
                fav["manga"] = new_manga.clone();
                let cat_id = parse_any_i64(&fav["category_id"]);
                if let Some(existing) = retained_favs.iter_mut().find(|r| {
                    parse_any_i64(&r["manga_id"]) == Some(new_parsed)
                        && parse_any_i64(&r["category_id"]) == cat_id
                }) {
                    existing["manga"] = new_manga.clone();
                } else {
                    retained_favs.push(fav);
                }
            }
            store_rows(db, "favourites", &retained_favs)?;
        }

        let mut bookmarks = load_rows(db, "bookmarks")?;
        let mut mark_changed = false;
        let new_tags = new_manga.get("tags").cloned().unwrap_or_else(|| json!([]));
        let mut migrated_group: Option<Value> = None;
        let mut next_bookmarks = Vec::with_capacity(bookmarks.len());
        for mut group in bookmarks.drain(..) {
            if matches_old(&group["manga"]) {
                group["manga"] = new_manga.clone();
                if new_tags.as_array().is_some_and(|a| !a.is_empty()) {
                    group["tags"] = new_tags.clone();
                }
                if let Some(marks) = group.get_mut("bookmarks").and_then(Value::as_array_mut) {
                    for mark in marks.iter_mut() {
                        mark["manga_id"] = json!(new_parsed);
                        if let Some(old_ch) = parse_any_i64(&mark["chapter_id"]) {
                            if let Some(&new_ch) = bookmark_chapter_map.get(&old_ch) {
                                mark["chapter_id"] = json!(new_ch);
                            }
                        }
                    }
                }
                migrated_group = Some(group);
                mark_changed = true;
            } else {
                next_bookmarks.push(group);
            }
        }
        if let Some(mut migrated) = migrated_group {
            if let Some(existing) = next_bookmarks
                .iter_mut()
                .find(|g| parse_any_i64(&g["manga"]["id"]) == Some(new_parsed))
            {
                existing["manga"] = new_manga.clone();
                if new_tags.as_array().is_some_and(|a| !a.is_empty()) {
                    existing["tags"] = new_tags.clone();
                }
                let moved_marks = migrated
                    .get_mut("bookmarks")
                    .and_then(Value::as_array_mut)
                    .map(std::mem::take)
                    .unwrap_or_default();
                if let Some(target_marks) = existing.get_mut("bookmarks").and_then(Value::as_array_mut) {
                    for m in moved_marks {
                        let ch = parse_any_i64(&m["chapter_id"]);
                        let pg_id = parse_any_i64(&m["page_id"]);
                        let pg = parse_any_i64(&m["page"]);
                        let dup = target_marks.iter().any(|t| {
                            parse_any_i64(&t["chapter_id"]) == ch
                                && parse_any_i64(&t["page_id"]) == pg_id
                                && parse_any_i64(&t["page"]) == pg
                        });
                        if !dup {
                            target_marks.push(m);
                        }
                    }
                }
            } else {
                next_bookmarks.push(migrated);
            }
        }
        if mark_changed { store_rows(db, "bookmarks", &next_bookmarks)?; }

        let old_key = format!("{old_source}:{old_parsed}");
        let new_key = format!("{new_source}:{new_parsed}");
        if old_key != new_key {
            let existing_override: Option<(Option<String>, Option<String>, Option<String>, i64)> = db
                .query_row(
                    "SELECT title, cover_url, content_rating, updated_at FROM manga_overrides WHERE manga_key=?1",
                    [&old_key],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .ok();
            if let Some((title, cover_url, content_rating, updated_at)) = existing_override {
                let _ = db.execute(
                    "INSERT OR IGNORE INTO manga_overrides(manga_key,source,manga_id,title,cover_url,content_rating,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    params![new_key, new_source, new_parsed.to_string(), title, cover_url, content_rating, updated_at],
                );
                let _ = db.execute("DELETE FROM manga_overrides WHERE manga_key=?1", [&old_key]);
            }
        }
        Ok(())
    })
}

pub(crate) fn is_lan_sync_enabled_in_db(path: &Path) -> bool {
    open(path)
        .and_then(|db| read_settings(&db))
        .ok()
        .and_then(|v| settings_object(&v).ok().and_then(|o| o.get("lan_sync_enabled")).and_then(Value::as_bool))
        .unwrap_or(true)
}

fn parse_any_i64(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str()?.trim().parse::<i64>().ok())
}

fn parse_any_u64(v: &Value) -> u64 {
    v.as_u64().or_else(|| v.as_i64().filter(|n| *n >= 0).map(|n| n as u64)).or_else(|| v.as_str()?.trim().parse::<u64>().ok()).unwrap_or(0)
}

pub(crate) fn lan_sync_stats_from_db(path: &Path) -> Result<(usize, u64, String, Vec<String>), String> {
    let mut db = open(path)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "Không mở được giao dịch")?;
    let rows = load_rows(&tx, "history")?;
    let count = rows.len();
    let latest = rows.iter().map(|r| parse_any_u64(&r["updated_at"])).max().unwrap_or(0);
    let mut meta: Value = match tx.query_row("SELECT data FROM backup_sections WHERE name='lan_sync_meta'", [], |r| r.get::<_, Vec<u8>>(0)) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({})),
        Err(_) => json!({}),
    };
    let mut dirty = false;
    let fp = meta.get("fingerprint").and_then(Value::as_str).filter(|s| s.len() >= 16).map(str::to_owned).unwrap_or_else(|| {
        dirty = true;
        format!("{:032x}{:032x}", rand::random::<u128>(), rand::random::<u128>())
    });
    if dirty {
        if !meta.is_object() { meta = json!({}); }
        meta["fingerprint"] = json!(fp.clone());
        let bytes = serde_json::to_vec(&meta).unwrap_or_default();
        let _ = tx.execute("INSERT INTO backup_sections(name,data) VALUES ('lan_sync_meta',?1) ON CONFLICT(name) DO UPDATE SET data=excluded.data", [bytes]);
    }
    let _ = tx.commit();
    let manual_peers = meta.get("manual_peers").and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    Ok((count, latest, fp, manual_peers))
}

pub(crate) fn save_lan_sync_manual_peers_in_db(path: &Path, manual_peers: &[String]) -> Result<(), String> {
    update_lan_sync_meta_field(path, "manual_peers", json!(manual_peers))
}

pub(crate) fn load_lan_sync_known_peers_from_db(path: &Path) -> Vec<String> {
    let Ok(db) = open(path) else { return Vec::new(); };
    let Ok(bytes) = db.query_row("SELECT data FROM backup_sections WHERE name='lan_sync_meta'", [], |r| r.get::<_, Vec<u8>>(0)) else {
        return Vec::new();
    };
    let Ok(meta) = serde_json::from_slice::<Value>(&bytes) else { return Vec::new(); };
    meta.get("known_peers")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default()
}

pub(crate) fn save_lan_sync_known_peers_in_db(path: &Path, known_peers: &[String]) -> Result<(), String> {
    update_lan_sync_meta_field(path, "known_peers", json!(known_peers))
}

fn update_lan_sync_meta_field(path: &Path, key: &str, field_value: Value) -> Result<(), String> {
    let (_c, _l, fp, _) = lan_sync_stats_from_db(path)?;
    mutate(path, |db| {
        let mut meta: Value = match db.query_row("SELECT data FROM backup_sections WHERE name='lan_sync_meta'", [], |r| r.get::<_, Vec<u8>>(0)) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({})),
            Err(_) => json!({}),
        };
        if !meta.is_object() { meta = json!({}); }
        meta["fingerprint"] = json!(fp);
        meta[key] = field_value;
        let bytes = serde_json::to_vec(&meta).map_err(|_| "Không mã hóa được cấu hình đồng bộ")?;
        db.execute("INSERT INTO backup_sections(name,data) VALUES ('lan_sync_meta',?1) ON CONFLICT(name) DO UPDATE SET data=excluded.data", [bytes])
            .map_err(|_| "Không lưu được danh sách thiết bị đồng bộ".to_string())?;
        Ok(())
    })
}

fn normalize_manga_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_scheme = trimmed.split_once("://").map(|(_, rest)| {
        rest.find('/').map(|idx| &rest[idx..]).unwrap_or("")
    }).unwrap_or(trimmed);
    without_scheme.trim_matches('/').to_ascii_lowercase()
}

pub(crate) fn export_sync_history_from_db(path: &Path) -> Result<Vec<Value>, String> {
    let db = open(path)?;
    let rows = load_rows(&db, "history")?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let Some(manga) = row.get("manga").and_then(Value::as_object) else { continue };
        let Some(mid) = parse_any_i64(&row["manga_id"]).or_else(|| manga.get("id").and_then(parse_any_i64)) else { continue };
        let Some(cid) = parse_any_i64(&row["chapter_id"]) else { continue };
        let source = manga.get("source").and_then(Value::as_str).unwrap_or("").trim();
        let title = manga.get("title").and_then(Value::as_str).unwrap_or("").trim();
        if !is_source_id(source) || title.is_empty() { continue; }
        let public_url = manga.get("public_url").and_then(Value::as_str).unwrap_or("");
        let url = manga.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(public_url);
        let updated_at = parse_any_u64(&row["updated_at"]);
        let created_at = parse_any_u64(&row["created_at"]).max(updated_at.min(parse_any_u64(&row["created_at"])));
        let tags: Vec<Value> = manga.get("tags").and_then(Value::as_array).map(|arr| {
            arr.iter().filter_map(|t| {
                let obj = t.as_object()?;
                let key = obj.get("key").and_then(Value::as_str)?;
                let ttitle = obj.get("title").and_then(Value::as_str).unwrap_or(key);
                let tsrc = obj.get("source").and_then(Value::as_str).unwrap_or(source);
                Some(json!({"key": key, "title": ttitle, "source": tsrc}))
            }).collect()
        }).unwrap_or_default();
        out.push(json!({
            "manga_id": mid.to_string(),
            "source": source,
            "url": url,
            "public_url": public_url,
            "title": title,
            "alt_title": manga.get("alt_title").and_then(Value::as_str).unwrap_or(""),
            "cover_url": manga.get("cover_url").and_then(Value::as_str).unwrap_or(""),
            "large_cover_url": manga.get("large_cover_url").and_then(Value::as_str).unwrap_or(""),
            "author": manga.get("author").and_then(Value::as_str).unwrap_or(""),
            "state": manga.get("state").and_then(Value::as_str).unwrap_or(""),
            "content_rating": manga.get("content_rating").and_then(Value::as_str).unwrap_or(""),
            "nsfw": manga.get("nsfw").and_then(Value::as_bool).unwrap_or(false),
            "rating": manga.get("rating").and_then(Value::as_f64).unwrap_or(-1.0),
            "tags": tags,
            "chapter_id": cid.to_string(),
            "page": row.get("page").and_then(Value::as_i64).unwrap_or(0).clamp(0, 100_000),
            "scroll": row.get("scroll").and_then(Value::as_i64).unwrap_or(0).clamp(0, 1_000_000),
            "percent": row.get("percent").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 1.0),
            "chapters": row.get("chapters").and_then(Value::as_i64).unwrap_or(0).clamp(0, 100_000),
            "created_at": created_at,
            "updated_at": updated_at,
            "deleted_at": parse_any_u64(&row["deleted_at"]),
        }));
    }
    Ok(out)
}

pub(crate) fn merge_sync_history_in_db(path: &Path, incoming: &[Value]) -> Result<usize, String> {
    if incoming.is_empty() { return Ok(0); }
    let now = now_ms()?;
    let ceiling = now.saturating_add(300_000);
    mutate(path, |db| {
        let mut rows = load_rows(db, "history")?;
        let mut applied = 0usize;
        for item in incoming {
            let Some(mid) = parse_any_i64(&item["manga_id"]) else { continue };
            let Some(cid) = parse_any_i64(&item["chapter_id"]) else { continue };
            let source = item.get("source").and_then(Value::as_str).unwrap_or("").trim();
            let title = item.get("title").and_then(Value::as_str).unwrap_or("").trim();
            if !is_source_id(source) || title.is_empty() { continue; }
            let inc_url = item.get("url").and_then(Value::as_str).unwrap_or("");
            let inc_pub = item.get("public_url").and_then(Value::as_str).unwrap_or("");
            let inc_updated = parse_any_u64(&item["updated_at"]).min(ceiling);
            let inc_deleted = parse_any_u64(&item["deleted_at"]).min(ceiling);
            let inc_created = parse_any_u64(&item["created_at"]).min(ceiling);

            let inc_path = normalize_manga_path(if inc_url.is_empty() { inc_pub } else { inc_url });

            let pos = rows.iter().position(|r| {
                if parse_any_i64(&r["manga_id"]) == Some(mid) {
                    return true;
                }
                let rs = r["manga"]["source"].as_str().unwrap_or("");
                let ru = r["manga"]["url"].as_str().unwrap_or("");
                rs == source && !inc_path.is_empty() && normalize_manga_path(ru) == inc_path
            });

            if inc_deleted > inc_updated {
                if let Some(idx) = pos {
                    let local_updated = parse_any_u64(&rows[idx]["updated_at"]);
                    if inc_deleted > local_updated {
                        rows.remove(idx);
                        applied += 1;
                    }
                }
                continue;
            }

            let inc_page = item.get("page").and_then(Value::as_i64).unwrap_or(0).clamp(0, 100_000);
            let inc_scroll = item.get("scroll").and_then(Value::as_i64).unwrap_or(0).clamp(0, 1_000_000);
            let inc_percent = item.get("percent").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 1.0);

            if let Some(idx) = pos {
                let local_updated = parse_any_u64(&rows[idx]["updated_at"]);
                let local_cid = parse_any_i64(&rows[idx]["chapter_id"]);
                let local_page = rows[idx].get("page").and_then(Value::as_i64).unwrap_or(0);
                let local_scroll = rows[idx].get("scroll").and_then(Value::as_i64).unwrap_or(0);
                let local_percent = rows[idx].get("percent").and_then(Value::as_f64).unwrap_or(0.0);
                if inc_updated < local_updated { continue; }
                if inc_updated == local_updated
                    && local_cid == Some(cid)
                    && local_page == inc_page
                    && local_scroll == inc_scroll
                    && (local_percent - inc_percent).abs() < 0.0005
                {
                    continue;
                }
            }

            let tags: Vec<Value> = item.get("tags").and_then(Value::as_array).map(|arr| {
                arr.iter().filter_map(|t| {
                    let obj = t.as_object()?;
                    let key = obj.get("key").and_then(Value::as_str)?;
                    let ttitle = obj.get("title").and_then(Value::as_str).unwrap_or(key);
                    let tsrc = obj.get("source").and_then(Value::as_str).unwrap_or(source);
                    Some(json!({"key": key, "title": ttitle, "source": tsrc}))
                }).collect()
            }).unwrap_or_default();

            let target_mid = pos
                .and_then(|idx| parse_any_i64(&rows[idx]["manga_id"]))
                .unwrap_or(mid);

            let mut manga_obj = serde_json::Map::new();
            manga_obj.insert("id".into(), json!(target_mid));
            manga_obj.insert("title".into(), json!(title));
            manga_obj.insert("source".into(), json!(source));
            manga_obj.insert("url".into(), json!(if inc_url.is_empty() { inc_pub } else { inc_url }));
            manga_obj.insert("public_url".into(), json!(inc_pub));
            manga_obj.insert("cover_url".into(), json!(item.get("cover_url").and_then(Value::as_str).unwrap_or("")));
            if let Some(v) = item.get("large_cover_url").and_then(Value::as_str).filter(|s| !s.is_empty()) { manga_obj.insert("large_cover_url".into(), json!(v)); }
            if let Some(v) = item.get("alt_title").and_then(Value::as_str).filter(|s| !s.is_empty()) { manga_obj.insert("alt_title".into(), json!(v)); }
            if let Some(v) = item.get("author").and_then(Value::as_str).filter(|s| !s.is_empty()) { manga_obj.insert("author".into(), json!(v)); }
            if let Some(v) = item.get("state").and_then(Value::as_str).filter(|s| !s.is_empty()) { manga_obj.insert("state".into(), json!(v)); }
            if let Some(v) = item.get("content_rating").and_then(Value::as_str).filter(|s| !s.is_empty()) { manga_obj.insert("content_rating".into(), json!(v)); }
            manga_obj.insert("nsfw".into(), json!(item.get("nsfw").and_then(Value::as_bool).unwrap_or(false)));
            manga_obj.insert("rating".into(), json!(item.get("rating").and_then(Value::as_f64).unwrap_or(-1.0)));
            manga_obj.insert("tags".into(), Value::Array(tags));

            let page = inc_page;
            let scroll = inc_scroll;
            let percent = inc_percent;
            let chapters = item.get("chapters").and_then(Value::as_i64).unwrap_or(0).clamp(0, 100_000);
            let created = if let Some(idx) = pos {
                parse_any_u64(&rows[idx]["created_at"]).max(1).min(inc_created.max(1))
            } else if inc_created > 0 { inc_created } else { inc_updated };

            let merged = json!({
                "manga_id": target_mid,
                "manga": Value::Object(manga_obj),
                "chapter_id": cid,
                "page": page,
                "scroll": scroll,
                "percent": percent,
                "chapters": chapters,
                "created_at": created,
                "updated_at": inc_updated,
            });
            if let Some(idx) = pos {
                rows[idx] = merged;
            } else {
                rows.push(merged);
            }
            applied += 1;
        }
        if applied > 0 {
            store_rows(db, "history", &rows)?;
        }
        Ok(applied)
    })
}

#[cfg(test)]
pub(crate) fn seed_sync_history_for_test(path: &Path, rows: Vec<Value>) {
    mutate(path, |db| store_rows(db, "history", &rows)).unwrap();
}

#[cfg(test)]
mod mutation_tests {
    use super::*;
    fn with_db(test: impl FnOnce(&Path)) {
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup { fn drop(&mut self) { let _=std::fs::remove_dir_all(&self.0); } }
        let dir=Cleanup(std::env::temp_dir().join(format!("kotatsu-mutations-{:032x}",rand::random::<u128>())));
        std::fs::create_dir(&dir.0).unwrap();
        test(&dir.0.join("test.db"));
    }
    fn manga()->Value { json!({"id":"9223372036854775807","source":"MANGADEX","title":"Fixture","tags":[]}) }
    #[test]
    fn category_and_favourites_crud_in_temp_db() { with_db(|p| {
        assert_eq!(create_category_in_db(p," First ").unwrap()["title"],"First");
        assert_eq!(create_category_in_db(p,"Second").unwrap()["category_id"],"2");
        rename_category_in_db(p,1,"New").unwrap();
        set_manga_categories_in_db(p,manga(),[1].into()).unwrap();
        let before=backup_view_from_db(p,"favourites").unwrap();
        set_manga_categories_in_db(p,manga(),[1,2].into()).unwrap();
        let both=backup_view_from_db(p,"favourites").unwrap();
        assert_eq!(both[0],before[0]);
        assert_eq!(both.as_array().unwrap().len(),2);
        delete_category_in_db(p,2).unwrap();
        assert_eq!(backup_view_from_db(p,"favourites").unwrap(),before);
        assert_eq!(backup_view_from_db(p,"categories").unwrap()[0]["title"],"New");
    }); }
    #[test]
    fn history_and_grouped_bookmarks_in_temp_db() { with_db(|p| {
        save_history_progress_in_db(p,manga(),"-9223372036854775808".into(),4,0.5,10,Some(420)).unwrap();
        assert_eq!(backup_view_from_db(p,"history").unwrap()[0]["scroll"],420);
        assert_eq!(backup_view_from_db(p,"history").unwrap()[0]["page"],4);
        remove_history_item_in_db(p,i64::MAX).unwrap();
        assert_eq!(backup_view_from_db(p,"history").unwrap(),json!([]));
        let key=BookmarkKey {chapter:i64::MIN,page_id:i64::MAX,page:4};
        assert!(toggle_bookmark_in_db(p,manga(),key,0,0.5,None).unwrap());
        let rows=backup_view_from_db(p,"bookmarks").unwrap();
        assert_eq!(rows[0]["bookmarks"][0]["chapter_id"],i64::MIN.to_string());
        assert_eq!(rows[0]["bookmarks"][0]["page_id"],i64::MAX.to_string());
        assert!(!toggle_bookmark_in_db(p,manga(),key,0,0.5,None).unwrap());
        assert_eq!(backup_view_from_db(p,"bookmarks").unwrap(),json!([]));
    }); }
    #[test]
    fn sources_and_hidden_images_crud_in_temp_db() { with_db(|p| {
        update_source_state_in_db(p,"MANGADEX",Some(false),None).unwrap();
        update_source_state_in_db(p,"MANGADEX",None,Some(true)).unwrap();
        let source=backup_view_from_db(p,"sources").unwrap();
        assert_eq!(source[0]["enabled"],false);
        assert_eq!(source[0]["pinned"],true);
        assert!(set_sources_enabled_in_db(p,&["bad-id".into()]).is_err());
        set_sources_enabled_in_db(p,&["TRUYENQQ".into(),"LUOTTRUYEN".into()]).unwrap();
        let after=backup_view_from_db(p,"sources").unwrap();
        let map: std::collections::HashMap<_,_> = after.as_array().unwrap().iter().filter_map(|r| Some((r["source"].as_str()?, r["enabled"].as_bool()?))).collect();
        assert_eq!(map.get("MANGADEX"), Some(&false));
        assert_eq!(map.get("TRUYENQQ"), Some(&true));
        assert_eq!(map.get("LUOTTRUYEN"), Some(&true));
        let rule=json!({"hash_horizontal":i64::MIN.to_string(),"hash_vertical":i64::MAX.to_string(),"page_id":i64::MAX.to_string(),"aspect":0.5,"keypoints":"fixture"});
        let first=add_hidden_image_in_db(p,rule.clone()).unwrap();
        let second=add_hidden_image_in_db(p,rule).unwrap();
        assert_ne!(first,second);
        assert_eq!(load_rows(&open(p).unwrap(),"hidden_images").unwrap()[0]["hash_vertical"],i64::MAX);
        let rows=list_hidden_images_in_db(p).unwrap();
        assert_eq!(rows[0]["page_id"],i64::MAX.to_string());
        assert_eq!(rows[0]["has_keypoints"],true);
        assert!(rows[0].get("keypoints").is_none());
        delete_hidden_image_in_db(p,first).unwrap();
        assert_eq!(list_hidden_images_in_db(p).unwrap().as_array().unwrap().len(),1);
    }); }
    #[test]
    fn overrides_dismissals_and_replace_source_in_temp_db() { with_db(|p| {
        let ov = set_manga_override_in_db(p,"MANGADEX","1",Some("Custom Title"),Some("https://example.com/c.jpg"),Some("ADULT")).unwrap();
        assert_eq!(ov["MANGADEX:1"]["title"], "Custom Title");
        assert!(set_manga_override_in_db(p,"MANGADEX","1",None,Some("javascript:alert(1)"),None).is_err());
        assert!(set_manga_override_in_db(p,"MANGADEX","1",None,None,None).unwrap().is_empty());

        let d = set_dismissed_manga_in_db(p,"MANGADEX","1","Fixture",true).unwrap();
        assert_eq!(d.as_array().unwrap().len(), 1);
        assert_eq!(set_dismissed_manga_in_db(p,"MANGADEX","1","Fixture",false).unwrap().as_array().unwrap().len(), 0);

        save_history_progress_in_db(p,manga(),"10".into(),3,0.4,12,Some(120)).unwrap();
        create_category_in_db(p,"First").unwrap();
        set_manga_categories_in_db(p,manga(),[1].into()).unwrap();
        toggle_bookmark_in_db(p,manga(),BookmarkKey{chapter:10,page_id:20,page:3},120,0.4,None).unwrap();
        let replacement = json!({"id":"42","source":"TRUYENQQ","title":"New Source Title","tags":[{"key":"action","title":"Action"}]});
        let migration = json!({"chapterId":"901","page":5,"scroll":240,"percent":0.5,"chapters":20,"bookmarkChapterMap":{"10":"901"}});
        replace_manga_source_in_db(p,"MANGADEX","9223372036854775807",replacement.clone(),Some(migration)).unwrap();
        let h = backup_view_from_db(p,"history").unwrap();
        assert_eq!(h.as_array().unwrap().len(), 1);
        assert_eq!(h[0]["manga_id"], "42");
        assert_eq!(h[0]["manga"]["source"], "TRUYENQQ");
        assert_eq!(h[0]["chapter_id"], "901");
        assert_eq!(h[0]["page"], 5);
        assert_eq!(h[0]["scroll"], 240);
        assert_eq!(h[0]["chapters"], 20);
        let f = backup_view_from_db(p,"favourites").unwrap();
        assert_eq!(f.as_array().unwrap().len(), 1);
        assert_eq!(f[0]["manga_id"], "42");
        assert_eq!(f[0]["manga"]["title"], "New Source Title");
        let b = backup_view_from_db(p,"bookmarks").unwrap();
        assert_eq!(b[0]["manga"]["id"], "42");
        assert_eq!(b[0]["bookmarks"][0]["manga_id"], "42");
        assert_eq!(b[0]["bookmarks"][0]["chapter_id"], "901");

        // Second migration to an ID already present in favourites/history must deduplicate cleanly.
        save_history_progress_in_db(p, json!({"id":"99","source":"NETTRUYEN","title":"Existing Target","tags":[]}), "77".into(), 0, 0.1, 10, None).unwrap();
        set_manga_categories_in_db(p, json!({"id":"99","source":"NETTRUYEN","title":"Existing Target","tags":[]}), [1].into()).unwrap();
        let target_99 = json!({"id":"99","source":"NETTRUYEN","title":"Existing Target","tags":[]});
        replace_manga_source_in_db(p,"TRUYENQQ","42",target_99,Some(json!({"chapterId":"888","page":2,"scroll":60,"percent":0.25,"chapters":15}))).unwrap();
        let h2 = backup_view_from_db(p,"history").unwrap();
        assert_eq!(h2.as_array().unwrap().len(), 1);
        assert_eq!(h2[0]["manga_id"], "99");
        assert_eq!(h2[0]["chapter_id"], "888");
        let f2 = backup_view_from_db(p,"favourites").unwrap();
        assert_eq!(f2.as_array().unwrap().len(), 1);
        assert_eq!(f2[0]["manga_id"], "99");

        let snap = library_snapshot_in_db(p).unwrap();
        assert_eq!(snap["history"][0]["manga_id"], "99");
        assert_eq!(snap["favourites"][0]["manga_id"], "99");
        assert_eq!(snap["categories"][0]["title"], "First");
        assert!(snap["settings"].is_object());
    }); }
}
