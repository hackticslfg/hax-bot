//! Native in-memory + atomic disk cache for the main window's conversation snapshots.
//!
//! On macOS WKWebView, IndexedDB incurs WebProcess SQLite IPC and rewrites the whole snapshot blob on every save.
//! Keeping a per-origin RAM mirror here (persisted asynchronously on a background writer thread under
//! `$APP_CACHE_DIR/web-cache/<origin-hash>/`) lets the web app:
//! - boot synchronously from `window.__agentesDesktopCache` on frame 0 (injected in `initialization_script`),
//! - hydrate any of the last ~40 conversations synchronously via tier-2 `chats.readNow`, and
//! - write updates off the UI thread with zero IndexedDB stalls.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

/// Maximum size of a single cached entry (2 MiB).
pub const MAX_VALUE_BYTES: usize = 2 * 1024 * 1024;
/// Maximum cached keys per origin (`shell` + up to 63 individual conversations).
const MAX_ENTRIES_PER_ORIGIN: usize = 64;
/// Maximum total bytes inlined into `window.__agentesDesktopCache` at webview creation (4 MiB).
const MAX_PRELOAD_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct OriginStore {
    loaded: bool,
    entries: HashMap<String, String>,
    /// Monotonic touch counter for simple LRU eviction in RAM.
    touched: HashMap<String, u64>,
    seq: u64,
}

impl OriginStore {
    fn touch(&mut self, key: &str) {
        self.seq = self.seq.wrapping_add(1);
        self.touched.insert(key.to_string(), self.seq);
    }

    fn insert(&mut self, key: String, value: String) -> Option<String> {
        self.touch(&key);
        self.entries.insert(key, value);
        if self.entries.len() <= MAX_ENTRIES_PER_ORIGIN {
            return None;
        }
        // Never evict the shell snapshot; evict the least recently touched chat entry.
        let victim = self
            .entries
            .keys()
            .filter(|k| k.as_str() != "shell")
            .min_by_key(|k| self.touched.get(*k).copied().unwrap_or(0))
            .cloned();
        if let Some(ref k) = victim {
            self.entries.remove(k);
            self.touched.remove(k);
        }
        victim
    }
}

enum DiskOp {
    Write { dir: PathBuf, file: String, value: String },
    Remove { dir: PathBuf, file: String },
    Clear { dir: PathBuf },
}

static STORE: OnceLock<Mutex<HashMap<String, OriginStore>>> = OnceLock::new();
static WRITER: OnceLock<Sender<DiskOp>> = OnceLock::new();

fn store() -> &'static Mutex<HashMap<String, OriginStore>> {
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn writer() -> &'static Sender<DiskOp> {
    WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<DiskOp>();
        let _ = std::thread::Builder::new().name("web-cache-writer".into()).spawn(move || {
            while let Ok(op) = rx.recv() {
                match op {
                    DiskOp::Write { dir, file, value } => {
                        if fs::create_dir_all(&dir).is_ok() {
                            let target = dir.join(&file);
                            let tmp = dir.join(format!("{file}.tmp"));
                            if fs::write(&tmp, value.as_bytes()).is_ok() {
                                let _ = fs::rename(&tmp, &target);
                            }
                        }
                    }
                    DiskOp::Remove { dir, file } => {
                        let _ = fs::remove_file(dir.join(&file));
                    }
                    DiskOp::Clear { dir } => {
                        let _ = fs::remove_dir_all(&dir);
                    }
                }
            }
        });
        tx
    })
}

fn origin_dir(app: &AppHandle, origin: &str) -> Option<PathBuf> {
    let base = app.path().app_cache_dir().ok()?;
    let digest = Sha256::digest(origin.as_bytes());
    let mut hex = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Some(base.join("web-cache").join(hex))
}

fn is_id_segment(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Validates a cache key (`shell` or `chat:<orgId>/<channelId>`) and maps it to a safe flat filename.
pub fn file_for_key(key: &str) -> Option<String> {
    if key == "shell" {
        return Some("shell.json".into());
    }
    let rest = key.strip_prefix("chat:")?;
    let (org, channel) = rest.split_once('/')?;
    if !is_id_segment(org) || !is_id_segment(channel) {
        return None;
    }
    Some(format!("chat__{org}__{channel}.json"))
}

fn key_for_file(name: &str) -> Option<String> {
    if name == "shell.json" {
        return Some("shell".into());
    }
    let stem = name.strip_prefix("chat__")?.strip_suffix(".json")?;
    let (org, channel) = stem.split_once("__")?;
    if !is_id_segment(org) || !is_id_segment(channel) {
        return None;
    }
    Some(format!("chat:{org}/{channel}"))
}

fn load_from_disk(dir: &Path) -> Vec<(String, String, SystemTime)> {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<(String, PathBuf, SystemTime)> = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(key) = key_for_file(name) else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() || meta.len() > MAX_VALUE_BYTES as u64 {
            continue;
        }
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((key, entry.path(), mtime));
    }
    // Newest first so the shell and most recent chats load before we hit any cap.
    files.sort_by(|a, b| {
        let a_shell = a.0 == "shell";
        let b_shell = b.0 == "shell";
        b_shell.cmp(&a_shell).then_with(|| b.2.cmp(&a.2))
    });
    let mut loaded = Vec::new();
    for (key, path, mtime) in files.into_iter().take(MAX_ENTRIES_PER_ORIGIN) {
        if let Ok(value) = fs::read_to_string(&path) {
            loaded.push((key, value, mtime));
        }
    }
    loaded
}

fn ensure_loaded(app: &AppHandle, origin: &str) {
    {
        let map = store().lock().unwrap_or_else(|e| e.into_inner());
        if map.get(origin).is_some_and(|s| s.loaded) {
            return;
        }
    }
    let disk = origin_dir(app, origin).map(|d| load_from_disk(&d)).unwrap_or_default();
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry(origin.to_string()).or_default();
    if entry.loaded {
        return;
    }
    // Insert oldest-to-newest so LRU touch counters reflect recency.
    for (key, value, _) in disk.into_iter().rev() {
        entry.entries.entry(key.clone()).or_insert(value);
        entry.touch(&key);
    }
    entry.loaded = true;
}

/// Reads a key from RAM (loading from disk once per origin).
pub fn get(app: &AppHandle, origin: &str, key: &str) -> Option<String> {
    file_for_key(key)?;
    ensure_loaded(app, origin);
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    let origin_store = map.get_mut(origin)?;
    let value = origin_store.entries.get(key).cloned();
    if value.is_some() {
        origin_store.touch(key);
    }
    value
}

/// Stores a key in RAM immediately and persists asynchronously on the background writer thread.
pub fn set(app: &AppHandle, origin: &str, key: &str, value: String) -> Result<(), String> {
    let file = file_for_key(key).ok_or("bad cache key")?;
    if value.len() > MAX_VALUE_BYTES {
        return Err("cache value too large".into());
    }
    ensure_loaded(app, origin);
    let evicted = {
        let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
        let origin_store = map.entry(origin.to_string()).or_default();
        origin_store.insert(key.to_string(), value.clone())
    };
    if let Some(dir) = origin_dir(app, origin) {
        let tx = writer();
        let _ = tx.send(DiskOp::Write { dir: dir.clone(), file, value });
        if let Some(evicted_key) = evicted {
            if let Some(evicted_file) = file_for_key(&evicted_key) {
                let _ = tx.send(DiskOp::Remove { dir, file: evicted_file });
            }
        }
    }
    Ok(())
}

/// Removes one key from RAM and disk.
pub fn remove(app: &AppHandle, origin: &str, key: &str) -> Result<(), String> {
    let file = file_for_key(key).ok_or("bad cache key")?;
    ensure_loaded(app, origin);
    {
        let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(origin_store) = map.get_mut(origin) {
            origin_store.entries.remove(key);
            origin_store.touched.remove(key);
        }
    }
    if let Some(dir) = origin_dir(app, origin) {
        let _ = writer().send(DiskOp::Remove { dir, file });
    }
    Ok(())
}

/// Clears all cached entries for an origin (e.g. on sign-out or account switch).
pub fn clear(app: &AppHandle, origin: &str) {
    {
        let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(origin.to_string()).or_default();
        entry.entries.clear();
        entry.touched.clear();
        entry.loaded = true;
    }
    if let Some(dir) = origin_dir(app, origin) {
        let _ = writer().send(DiskOp::Clear { dir });
    }
}

/// Builds a lightweight `initialization_script` that pre-populates `window.__agentesDesktopCache` synchronously
/// for `origin` before the web app's first line of JS executes (shell + most recent chats up to `MAX_PRELOAD_BYTES`).
pub fn preload_script(app: &AppHandle, origin: &str) -> String {
    ensure_loaded(app, origin);
    let mut payload = Map::new();
    let mut total_bytes: usize = 0;
    {
        let map = store().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(origin_store) = map.get(origin) {
            let mut keys: Vec<(&String, u64)> = origin_store
                .entries
                .keys()
                .map(|k| (k, origin_store.touched.get(k).copied().unwrap_or(0)))
                .collect();
            // Always prioritize `shell`, then most recently touched chats.
            keys.sort_by(|a, b| {
                let a_shell = a.0.as_str() == "shell";
                let b_shell = b.0.as_str() == "shell";
                b_shell.cmp(&a_shell).then_with(|| b.1.cmp(&a.1))
            });
            for (k, _) in keys {
                if let Some(v) = origin_store.entries.get(k) {
                    if total_bytes + v.len() > MAX_PRELOAD_BYTES && k.as_str() != "shell" {
                        continue;
                    }
                    total_bytes += v.len();
                    payload.insert(k.clone(), Value::String(v.clone()));
                }
            }
        }
    }
    let origin_json = serde_json::to_string(origin).unwrap_or_else(|_| "\"\"".into());
    let data_json = serde_json::to_string(&Value::Object(payload)).unwrap_or_else(|_| "{}".into());
    format!(
        "if (window.location && window.location.origin === {origin_json}) {{ window.__agentesDesktopCache = Object.assign(Object.create(null), {data_json}); }}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_roundtrips_keys() {
        assert_eq!(file_for_key("shell").as_deref(), Some("shell.json"));
        assert_eq!(key_for_file("shell.json").as_deref(), Some("shell"));

        let chat = "chat:org-123/chan_456";
        let file = file_for_key(chat).expect("valid chat key");
        assert_eq!(file, "chat__org-123__chan_456.json");
        assert_eq!(key_for_file(&file).as_deref(), Some(chat));

        for bad in [
            "",
            "other",
            "chat:",
            "chat:../etc/passwd",
            "chat:org/chan/extra",
            "chat:org/..",
            "chat:org/chan.json",
            "chat:org/a b",
        ] {
            assert_eq!(file_for_key(bad), None, "expected rejection for {bad:?}");
        }
    }

    #[test]
    fn lru_eviction_never_evicts_shell() {
        let mut store = OriginStore::default();
        assert_eq!(store.insert("shell".into(), "{\"v\":1}".into()), None);
        for i in 0..MAX_ENTRIES_PER_ORIGIN {
            let evicted = store.insert(format!("chat:org/c-{i}"), "{}".into());
            if i < MAX_ENTRIES_PER_ORIGIN - 1 {
                assert_eq!(evicted, None);
            } else {
                assert_eq!(evicted.as_deref(), Some("chat:org/c-0"));
            }
        }
        assert!(store.entries.contains_key("shell"));
        assert_eq!(store.entries.len(), MAX_ENTRIES_PER_ORIGIN);
    }

    #[test]
    fn load_from_disk_prioritizes_shell_and_skips_bad_or_oversized_files() {
        let dir = std::env::temp_dir().join(format!("agentes-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("shell.json"), "{\"shell\":true}").unwrap();
        fs::write(dir.join("chat__o1__c1.json"), "{\"c\":1}").unwrap();
        fs::write(dir.join("ignored.txt"), "nope").unwrap();

        let loaded = load_from_disk(&dir);
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].0, "shell");
        assert_eq!(loaded[1].0, "chat:o1/c1");
        let _ = fs::remove_dir_all(&dir);
    }
}
