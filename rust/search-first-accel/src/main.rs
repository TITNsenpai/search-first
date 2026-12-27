//! Optional zero-crate Rust native accelerator for `search-first` (v16.1.0).
//!
//! Subcommands:
//!   - `ping` / `--version`: health & thread-count probe (`{"ok":true,"version":"16.1.0",...}`)
//!   - `digest <cwd> [dataDir]`: multi-threaded workspace SHA-256 digest matching `src/integrity.mjs` byte-for-byte
//!   - `sha256-batch`: parallel SHA-256 file hasher reading newline-separated paths from stdin

mod sha256;

use sha256::{
    constant_time_eq, decode_hex_32, hmac_sha256, sha256_file_hex, sha256_hex, to_hex, Sha256,
};
use std::collections::HashSet;
use std::env;
use std::fs::{self, Metadata};
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::process::{self, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

const VERSION: &str = "16.1.0";
const MAX_ENTRIES: usize = 20_000;
const MAX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ELAPSED: Duration = Duration::from_millis(3_000);

fn strip_windows_verbatim(p: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = p.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{}", rest));
            }
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(rest);
            }
        }
    }
    p
}

fn canonical_clean(p: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(p).map(strip_windows_verbatim)
}

fn same_path(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

fn is_sub_path(child: &Path, base: &Path) -> bool {
    let sep = std::path::MAIN_SEPARATOR;
    let base_str = base.to_string_lossy();
    let prefix = if base_str.ends_with(sep) {
        base_str.into_owned()
    } else {
        format!("{}{}", base_str, sep)
    };
    let child_str = child.to_string_lossy();
    #[cfg(windows)]
    {
        child_str.to_lowercase().starts_with(&prefix.to_lowercase())
    }
    #[cfg(not(windows))]
    {
        child_str.starts_with(&prefix)
    }
}

fn is_state_filename(name: &str) -> bool {
    matches!(
        name,
        "audit-events.jsonl"
            | "audit-events.jsonl.prev"
            | "outcomes.jsonl"
            | "outcomes.jsonl.prev"
            | "audit.key"
            | "usage-memory.json"
            | "telemetry.json"
            | "skill-index.json"
            | "skill-paths.json"
            | "skill-scan-cache.json"
            | "t2-state.json"
            | "projects"
    )
}

fn should_skip(file: &Path, root: &Path, state: Option<&Path>) -> bool {
    let Some(st) = state else {
        return false;
    };
    if !same_path(st, root) && is_sub_path(st, root) {
        return same_path(file, st) || is_sub_path(file, st);
    }
    let Some(parent) = file.parent() else {
        return false;
    };
    let Some(fname) = file.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    same_path(parent, st) && is_state_filename(fname)
}

fn cmp_js_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn libuv_compatible_mode(path: &Path, meta: &Metadata) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let _ = path;
        meta.mode()
    }
    #[cfg(windows)]
    {
        let _ = path;
        let perm: u32 = if meta.permissions().readonly() { 0o444 } else { 0o666 };
        let ft = meta.file_type();
        if ft.is_symlink() {
            0o120000 | perm
        } else if ft.is_dir() {
            0o040000 | perm | 0o111
        } else {
            0o100000 | perm
        }
    }
}

fn json_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn resolve_git_rel_path(root: &Path, git_rel: &str) -> PathBuf {
    let mut out = root.to_path_buf();
    for part in git_rel.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        out.push(part);
    }
    out
}

struct FileEntry {
    path: PathBuf,
    rel: String,
    mode: u32,
    is_symlink: bool,
}

fn collect_walk_files(
    dir: &Path,
    root: &Path,
    state: Option<&Path>,
    started: Instant,
    count: &mut usize,
    bytes: &mut u64,
    verified_parents: &mut HashSet<PathBuf>,
    entries_out: &mut Vec<FileEntry>,
) -> Result<(), ()> {
    let read_dir = fs::read_dir(dir).map_err(|_| ())?;
    let mut dir_items: Vec<(String, fs::DirEntry)> = Vec::new();
    for item in read_dir {
        let entry = item.map_err(|_| ())?;
        let name = entry.file_name().to_str().ok_or(())?.to_string();
        dir_items.push((name, entry));
    }
    dir_items.sort_by(|(a, _), (b, _)| cmp_js_utf16(a, b));

    for (name, entry) in dir_items {
        if name == ".git" || name == "node_modules" {
            continue;
        }
        let file = dir.join(&name);
        if should_skip(&file, root, state) {
            continue;
        }
        *count += 1;
        if *count > MAX_ENTRIES || *bytes > MAX_BYTES || started.elapsed() > MAX_ELAPSED {
            return Err(());
        }
        let meta = entry.metadata().map_err(|_| ())?;
        if meta.file_type().is_dir() {
            collect_walk_files(
                &file,
                root,
                state,
                started,
                count,
                bytes,
                verified_parents,
                entries_out,
            )?;
        } else {
            push_validated_file(
                file,
                meta,
                root,
                state,
                started,
                count,
                bytes,
                verified_parents,
                entries_out,
            )?;
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn push_validated_file(
    file: PathBuf,
    meta: Metadata,
    root: &Path,
    state: Option<&Path>,
    started: Instant,
    count: &mut usize,
    bytes: &mut u64,
    verified_parents: &mut HashSet<PathBuf>,
    entries_out: &mut Vec<FileEntry>,
) -> Result<(), ()> {
    if should_skip(&file, root, state) {
        return Ok(());
    }
    let ft = meta.file_type();
    if ft.is_dir() {
        // Nested git submodule / worktree directory
        return Err(());
    }
    if !ft.is_file() && !ft.is_symlink() {
        return Err(());
    }
    *bytes = bytes.saturating_add(meta.len());
    *count += 1;
    if *count > MAX_ENTRIES || *bytes > MAX_BYTES || started.elapsed() > MAX_ELAPSED {
        return Err(());
    }
    let parent = file.parent().ok_or(())?;
    if !verified_parents.contains(parent) {
        let real_parent = canonical_clean(parent).map_err(|_| ())?;
        if !same_path(&real_parent, parent) {
            return Err(());
        }
        verified_parents.insert(parent.to_path_buf());
    }
    let rel_path = file.strip_prefix(root).map_err(|_| ())?;
    let rel = rel_path.to_str().ok_or(())?.to_string();
    let mode = libuv_compatible_mode(&file, &meta);
    entries_out.push(FileEntry {
        path: file,
        rel,
        mode,
        is_symlink: ft.is_symlink(),
    });
    Ok(())
}

fn compute_workspace_digest(cwd_arg: &str, data_dir_arg: Option<&str>) -> Result<String, ()> {
    let started = Instant::now();
    let cwd_abs = env::current_dir()
        .map_err(|_| ())?
        .join(cwd_arg);
    let root = canonical_clean(&cwd_abs).map_err(|_| ())?;
    let state: Option<PathBuf> = match data_dir_arg {
        Some(d) if !d.is_empty() => {
            let abs = env::current_dir().map_err(|_| ())?.join(d);
            if abs.exists() {
                Some(canonical_clean(&abs).map_err(|_| ())?)
            } else {
                Some(abs)
            }
        }
        _ => None,
    };

    let has_git_ancestor = root.ancestors().any(|anc| anc.join(".git").exists());
    let git_names: Option<Vec<String>> = if !has_git_ancestor {
        None
    } else {
        match Command::new("git")
            .args([
                "-c",
                "core.fsmonitor=false",
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
                "--",
                ".",
            ])
            .current_dir(&root)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
        {
            Ok(output) if output.status.success() => {
                if output.stdout.len() > 4 * 1024 * 1024 {
                    return Err(());
                }
                let text = String::from_utf8(output.stdout).map_err(|_| ())?;
                if text.contains('\u{FFFD}') {
                    return Err(());
                }
                let mut uniq: Vec<String> = text
                    .split('\0')
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .collect();
                uniq.sort_by(|a, b| cmp_js_utf16(a, b));
                uniq.dedup();
                Some(uniq)
            }
            Ok(output) if output.status.code() == Some(128) => None,
            Err(err) if err.kind() == io::ErrorKind::NotFound => None,
            _ => return Err(()),
        }
    };

    let mut count: usize = 0;
    let mut bytes: u64 = 0;
    let mut verified_parents: HashSet<PathBuf> = HashSet::new();
    verified_parents.insert(root.clone());
    let mut entries: Vec<FileEntry> = Vec::new();

    if let Some(names) = git_names {
        for name in names {
            if name.contains("..") {
                return Err(());
            }
            let file = resolve_git_rel_path(&root, &name);
            if !is_sub_path(&file, &root) {
                return Err(());
            }
            if should_skip(&file, &root, state.as_deref()) {
                continue;
            }
            match fs::symlink_metadata(&file) {
                Ok(meta) => {
                    push_validated_file(
                        file,
                        meta,
                        &root,
                        state.as_deref(),
                        started,
                        &mut count,
                        &mut bytes,
                        &mut verified_parents,
                        &mut entries,
                    )?;
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(_) => return Err(()),
            }
        }
    } else {
        collect_walk_files(
            &root,
            &root,
            state.as_deref(),
            started,
            &mut count,
            &mut bytes,
            &mut verified_parents,
            &mut entries,
        )?;
    }

    let n = entries.len();
    if n == 0 {
        return Ok(Sha256::new().finalize_hex());
    }

    let hw_threads = std::thread::available_parallelism()
        .map(|p| p.get())
        .unwrap_or(4);
    let worker_count = hw_threads.min(n).min(16).max(1);
    let mut tuples: Vec<String> = vec![String::new(); n];
    let failed = AtomicBool::new(false);

    if worker_count <= 1 || n < 8 {
        for (i, item) in entries.iter().enumerate() {
            if started.elapsed() > MAX_ELAPSED {
                return Err(());
            }
            let hash = hash_entry(item).map_err(|_| ())?;
            tuples[i] = format!("[{},{},\"{}\"]", json_quote(&item.rel), item.mode, hash);
        }
    } else {
        let cursor = AtomicUsize::new(0);
        let entries_ref = &entries;
        let tuples_ptr_addr = tuples.as_mut_ptr() as usize;

        std::thread::scope(|scope| {
            for _ in 0..worker_count {
                scope.spawn(|| {
                    while !failed.load(Ordering::Relaxed) {
                        let idx = cursor.fetch_add(1, Ordering::Relaxed);
                        if idx >= n {
                            break;
                        }
                        if started.elapsed() > MAX_ELAPSED {
                            failed.store(true, Ordering::Relaxed);
                            break;
                        }
                        match hash_entry(&entries_ref[idx]) {
                            Ok(hash) => {
                                let tuple = format!(
                                    "[{},{},\"{}\"]",
                                    json_quote(&entries_ref[idx].rel),
                                    entries_ref[idx].mode,
                                    hash
                                );
                                // SAFETY: Each index `idx < n` is claimed uniquely via `fetch_add(1)`.
                                unsafe {
                                    let slot = (tuples_ptr_addr as *mut String).add(idx);
                                    *slot = tuple;
                                }
                            }
                            Err(_) => {
                                failed.store(true, Ordering::Relaxed);
                                break;
                            }
                        }
                    }
                });
            }
        });
    }

    if failed.load(Ordering::Relaxed) {
        return Err(());
    }

    let mut outer = Sha256::new();
    for t in &tuples {
        outer.update(t.as_bytes());
    }
    Ok(outer.finalize_hex())
}

fn hash_entry(item: &FileEntry) -> io::Result<String> {
    if item.is_symlink {
        let target = fs::read_link(&item.path)?;
        let s = target.to_str().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "non-utf8 symlink"))?;
        Ok(sha256_hex(s.as_bytes()))
    } else {
        let (hex, _) = sha256_file_hex(&item.path)?;
        Ok(hex)
    }
}

fn run_sha256_batch() -> i32 {
    let stdin = io::stdin();
    let paths: Vec<PathBuf> = stdin
        .lock()
        .lines()
        .map_while(Result::ok)
        .filter(|l| !l.trim().is_empty())
        .map(PathBuf::from)
        .collect();
    let n = paths.len();
    if n == 0 {
        return 0;
    }
    let hw_threads = std::thread::available_parallelism()
        .map(|p| p.get())
        .unwrap_or(4);
    let worker_count = hw_threads.min(n).min(16).max(1);
    let mut results: Vec<String> = vec![String::new(); n];
    let cursor = AtomicUsize::new(0);
    let paths_ref = &paths;
    let res_ptr_addr = results.as_mut_ptr() as usize;

    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            scope.spawn(|| loop {
                let idx = cursor.fetch_add(1, Ordering::Relaxed);
                if idx >= n {
                    break;
                }
                let p = &paths_ref[idx];
                let line = match sha256_file_hex(p) {
                    Ok((hex, size)) => format!("{}\t{}\t{}", hex, size, p.to_string_lossy()),
                    Err(_) => format!("ERROR\t0\t{}", p.to_string_lossy()),
                };
                // SAFETY: Each `idx < n` is claimed uniquely by `fetch_add(1)`.
                unsafe {
                    let slot = (res_ptr_addr as *mut String).add(idx);
                    *slot = line;
                }
            });
        }
    });

    for line in results {
        println!("{}", line);
    }
    0
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("ping");

    match cmd {
        "ping" | "--version" | "-v" => {
            let threads = std::thread::available_parallelism()
                .map(|p| p.get())
                .unwrap_or(1);
            println!(
                "{{\"ok\":true,\"engine\":\"rust-std\",\"version\":\"{}\",\"threads\":{}}}",
                VERSION, threads
            );
        }
        "digest" => {
            let Some(cwd) = args.get(1) else {
                eprintln!("Usage: search-first-accel digest <cwd> [dataDir]");
                process::exit(1);
            };
            let data_dir = args.get(2).map(|s| s.as_str());
            match compute_workspace_digest(cwd, data_dir) {
                Ok(hex) => {
                    println!("{}", hex);
                    process::exit(0);
                }
                Err(()) => {
                    process::exit(2);
                }
            }
        }
        "sha256-batch" => {
            process::exit(run_sha256_batch());
        }
        "hmac-verify" => {
            let (Some(key_hex), Some(sig_hex), Some(msg)) = (args.get(1), args.get(2), args.get(3)) else {
                eprintln!("Usage: search-first-accel hmac-verify <64-hex-key> <64-hex-sig> <canonical-json>");
                process::exit(1);
            };
            let Some(expected_bytes) = decode_hex_32(sig_hex) else {
                process::exit(2);
            };
            if decode_hex_32(key_hex).is_none() {
                process::exit(2);
            }
            let mac = hmac_sha256(key_hex.as_bytes(), msg.as_bytes());
            if constant_time_eq(&mac, &expected_bytes) {
                println!("{}", to_hex(&mac));
                process::exit(0);
            } else {
                process::exit(2);
            }
        }
        _ => {
            eprintln!("Unknown search-first-accel command: {}", cmd);
            process::exit(1);
        }
    }
}
