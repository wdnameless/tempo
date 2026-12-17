//! Model management, download orchestration, disk verification, and catalog resolution.
//!
//! Provides resumable downloads with HTTP Range requests, multi-mirror fallback,
//! streaming sha256 verification in 64 KiB chunks, disk space safety checks,
//! and unified listing across catalog, disk-cached, and custom GGUF models.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::header::CONTENT_RANGE;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::stt::catalog::{self, QuantFile};

pub const DOWNLOAD_STALL_TIMEOUT: Duration = Duration::from_secs(60);
pub const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub const PROGRESS_EMIT_THROTTLE: Duration = Duration::from_millis(100);

pub const SILERO_VAD_MODEL_ID: &str = "silero-vad";
pub const SILERO_VAD_FILENAME: &str = "silero_vad.onnx";
pub const SILERO_VAD_SIZE_BYTES: u64 = 1_807_522;
pub const SILERO_VAD_SHA256: &str = "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28";
pub const SILERO_VAD_URLS: &[&str] = &[
    "https://raw.githubusercontent.com/snakers4/silero-vad/v4.0/files/silero_vad.onnx",
    "https://huggingface.co/onnx-community/silero-vad/resolve/main/onnx/model.onnx",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub description: String,
    pub filename: String,
    pub quant: String,
    pub quants: Vec<String>,
    pub bytes: u64,
    pub sha256: Option<String>,
    pub revision: Option<String>,
    pub languages: Vec<String>,
    pub language_count: u32,
    pub speed_score: f32,
    pub accuracy_score: f32,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub language_grades: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed_bars: Option<u8>,
    pub parameters: String,
    pub recommended: bool,
    pub supports_translation: bool,
    pub supports_language_detect: bool,
    pub installed: bool,
    pub path: Option<String>,
    pub is_downloading: bool,
    pub partial_bytes: u64,
    pub is_custom: bool,
    pub source: String, // "catalog" | "custom"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deletable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub streaming: Option<bool>,
    pub loaded: bool,
    pub loaded_location: Option<String>,
    pub recommended_rank: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub model_id: String,
    pub received: u64,
    pub total: u64,
    pub percentage: f64,
    pub speed_bps: f64,
    pub eta_secs: Option<u64>,
    pub phase: String, // "downloading" | "verifying" | "done" | "cancelled" | "error"
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadOutcome {
    Completed,
    Cancelled,
}

pub struct ActiveDownload {
    pub model_id: String,
    pub cancel: Arc<AtomicBool>,
    pub progress: Arc<Mutex<DownloadProgress>>,
}

pub struct ModelManager {
    models_dir: PathBuf,
    app_handle: Arc<std::sync::RwLock<Option<AppHandle>>>,
    active_downloads: Arc<Mutex<HashMap<String, Arc<ActiveDownload>>>>,
}

fn progress_event_payload(prog: &DownloadProgress) -> serde_json::Value {
    serde_json::json!({
        "modelId": prog.model_id,
        "model_id": prog.model_id,
        "received": prog.received,
        "total": prog.total,
        "percentage": prog.percentage,
        "speedBps": prog.speed_bps,
        "etaSecs": prog.eta_secs,
        "phase": prog.phase,
        "error": prog.error,
    })
}

fn emit_with_handle<S: Serialize + Clone>(
    handle: &std::sync::RwLock<Option<AppHandle>>,
    event: &str,
    payload: S,
) {
    if let Ok(guard) = handle.read() {
        if let Some(app) = guard.as_ref() {
            let _ = app.emit(event, payload);
        }
    }
}

impl ModelManager {
    pub fn new(models_dir: PathBuf) -> Self {
        Self::with_app(models_dir, None)
    }

    pub fn with_app(models_dir: PathBuf, app: Option<AppHandle>) -> Self {
        Self {
            models_dir,
            app_handle: Arc::new(std::sync::RwLock::new(app)),
            active_downloads: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn set_app_handle(&self, app: AppHandle) {
        if let Ok(mut lock) = self.app_handle.write() {
            *lock = Some(app);
        }
    }

    pub fn models_dir(&self) -> &Path {
        &self.models_dir
    }

    fn emit_event<S: Serialize + Clone>(&self, event: &str, payload: S) {
        emit_with_handle(&self.app_handle, event, payload);
    }

    /// Unified list of catalog models, installed files, and custom local models.
    pub async fn list(&self) -> Vec<ModelInfo> {
        let _ = fs::create_dir_all(&self.models_dir);
        let mut results = Vec::new();
        let mut seen_filenames = HashMap::new();
        let mut seen_paths = HashSet::new();
        let active = self.active_downloads.lock().await;

        // 1. Process catalog models
        for cat in catalog::CATALOG.iter() {
            let def_file = catalog::default_file(cat);
            let quants: Vec<String> = cat.files.iter().map(|f| f.quant.clone()).collect();

            let mut installed_file: Option<&QuantFile> = None;
            let mut installed_path: Option<PathBuf> = None;

            // Check if default quant exists first
            if let Some(df) = def_file {
                let p = self.models_dir.join(&df.filename);
                if p.is_file() {
                    installed_file = Some(df);
                    installed_path = Some(p);
                }
            }

            // If not found, check other quants
            if installed_file.is_none() {
                for f in &cat.files {
                    let p = self.models_dir.join(&f.filename);
                    if p.is_file() {
                        installed_file = Some(f);
                        installed_path = Some(p);
                        break;
                    }
                }
            }

            // Track claimed filenames
            for f in &cat.files {
                seen_filenames.insert(f.filename.clone(), cat.id.clone());
            }

            let active_dl = active.get(&cat.id);
            let is_downloading = active_dl.is_some();

            let is_arch = cat.archive.is_some();
            let (chosen_file, installed, path_str) = if is_arch {
                let p = self.models_dir.join(&cat.filename);
                let is_inst = p.is_dir() && p.join(".complete").is_file();
                let p_str = if is_inst { Some(p.to_string_lossy().to_string()) } else { None };
                (def_file.unwrap_or(&cat.files[0]), is_inst, p_str)
            } else {
                match (installed_file, installed_path) {
                    (Some(f), Some(p)) => (f, true, Some(p.to_string_lossy().to_string())),
                    _ => (def_file.unwrap_or(&cat.files[0]), false, None),
                }
            };
            let partial_path = self.models_dir.join(format!("{}.part", chosen_file.filename));
            let partial_bytes = if is_downloading {
                if let Some(dl) = active_dl {
                    let prog = dl.progress.lock().await;
                    prog.received
                } else {
                    partial_path.metadata().map(|m| m.len()).unwrap_or(0)
                }
            } else if partial_path.is_file() {
                partial_path.metadata().map(|m| m.len()).unwrap_or(0)
            } else {
                cat.files
                    .iter()
                    .filter_map(|f| {
                        let p = self.models_dir.join(format!("{}.part", f.filename));
                        p.metadata().ok().map(|m| m.len())
                    })
                    .max()
                    .unwrap_or(0)
            };

            // Only report `is_downloading` when an active task exists in memory.
            // Reporting orphaned `.part` files as `is_downloading` permanently locked
            // interrupted cards behind a stuck Cancel button.
            let effective_downloading = is_downloading;
            let is_streaming = cat.streaming
                || cat.id.to_lowercase().contains("streaming")
                || cat.name.to_lowercase().contains("streaming");

            if let Some(p_str) = &path_str {
                let p = PathBuf::from(p_str);
                seen_paths.insert(fs::canonicalize(&p).unwrap_or(p));
            }

            results.push(ModelInfo {
                id: cat.id.clone(),
                name: cat.name.clone(),
                engine: cat.engine.clone(),
                description: cat.description.clone(),
                filename: chosen_file.filename.clone(),
                quant: chosen_file.quant.clone(),
                quants,
                bytes: chosen_file.size_bytes,
                sha256: chosen_file.sha256.clone(),
                revision: Some(cat.revision.clone()),
                languages: cat.languages.clone(),
                language_count: cat.language_count,
                speed_score: cat.speed_score,
                accuracy_score: cat.accuracy_score,
                language_grades: cat.language_grades.clone(),
                speed_bars: cat.speed_bars,
                parameters: cat.parameters.clone(),
                recommended: cat.recommended,
                supports_translation: cat.supports_translation,
                supports_language_detect: cat.supports_language_detect,
                installed,
                path: path_str,
                is_downloading: effective_downloading,
                partial_bytes,
                is_custom: false,
                source: "catalog".to_string(),
                origin: Some("Tempo".to_string()),
                deletable: Some(true),
                streaming: Some(is_streaming),
                loaded: false,
                loaded_location: None,
                recommended_rank: cat.recommended_rank,
            });
        }
        // Silero VAD catalog entry
        let silero_installed_path = self.installed_path(SILERO_VAD_MODEL_ID);
        let silero_installed = silero_installed_path.is_some();
        if let Some(p) = &silero_installed_path {
            seen_paths.insert(fs::canonicalize(p).unwrap_or_else(|_| p.clone()));
        }
        // `active` is the guard taken at the top of this function: taking the
        // same mutex again here deadlocks, because a tokio Mutex is not reentrant.
        let (silero_is_downloading, silero_partial_bytes) = {
            if let Some(dl) = active.get(SILERO_VAD_MODEL_ID) {
                let p = dl.progress.lock().await;
                (true, p.received)
            } else {
                let part = self.models_dir.join(format!("{}.part", SILERO_VAD_FILENAME));
                let partial = part.metadata().map(|m| m.len()).unwrap_or(0);
                (false, partial)
            }
        };

        results.push(ModelInfo {
            id: SILERO_VAD_MODEL_ID.to_string(),
            name: "Silero VAD".to_string(),
            engine: "onnx".to_string(),
            description: "Neural Voice Activity Detection (Silero v4 ONNX)".to_string(),
            filename: SILERO_VAD_FILENAME.to_string(),
            quant: "ONNX".to_string(),
            quants: vec!["ONNX".to_string()],
            bytes: SILERO_VAD_SIZE_BYTES,
            sha256: Some(SILERO_VAD_SHA256.to_string()),
            revision: Some("v4.0".to_string()),
            languages: Vec::new(),
            language_count: 0,
            speed_score: 0.99,
            accuracy_score: 0.95,
            parameters: "4.2M".to_string(),
            recommended: false,
            supports_translation: false,
            supports_language_detect: false,
            installed: silero_installed,
            path: silero_installed_path.map(|p| p.to_string_lossy().to_string()),
            is_downloading: silero_is_downloading,
            partial_bytes: silero_partial_bytes,
            is_custom: false,
            source: "catalog".to_string(),
            origin: Some("Tempo".to_string()),
            deletable: Some(true),
            streaming: Some(false),
            loaded: false,
            loaded_location: None,
            recommended_rank: None,
            language_grades: HashMap::new(),
            speed_bars: Some(4),
        });
        // Both spellings the Silero file has shipped under; discovery must not
        // report them as custom models.
        seen_filenames.insert(SILERO_VAD_FILENAME.to_string(), SILERO_VAD_MODEL_ID.to_string());
        seen_filenames.insert("silero_vad_v4.onnx".to_string(), SILERO_VAD_MODEL_ID.to_string());


        // 2. Discover custom models in models_dir (*.gguf, *.bin not in catalog)
        if let Ok(entries) = fs::read_dir(&self.models_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }

                let filename = match path.file_name().and_then(|f| f.to_str()) {
                    Some(name) => name.to_string(),
                    None => continue,
                };

                // Skip partial download files and catalog files
                if filename.ends_with(".part") || seen_filenames.contains_key(&filename) {
                    continue;
                }

                let is_model_ext = filename.ends_with(".gguf") || filename.ends_with(".bin");
                if !is_model_ext {
                    continue;
                }

                let canonical = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                if seen_paths.contains(&canonical) {
                    continue;
                }
                seen_paths.insert(canonical);
                let size = path.metadata().map(|m| m.len()).unwrap_or(0);
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&filename);

                let id = stem.to_string();
                let name = clean_custom_name(stem);
                let quant = extract_quant(stem);
                let is_streaming = stem.to_lowercase().contains("streaming");

                results.push(ModelInfo {
                    id,
                    name,
                    engine: "whisper".to_string(),
                    description: "Custom local model".to_string(),
                    filename: filename.clone(),
                    quant: quant.clone(),
                    quants: vec![quant],
                    bytes: size,
                    sha256: None,
                    revision: None,
                    languages: vec!["multilingual".to_string()],
                    language_count: 0,
                    speed_score: 0.5,
                    accuracy_score: 0.5,
                    language_grades: HashMap::new(),
                    speed_bars: None,
                    parameters: "Custom".to_string(),
                    recommended: false,
                    supports_translation: true,
                    supports_language_detect: true,
                    installed: true,
                    path: Some(path.to_string_lossy().to_string()),
                    is_downloading: false,
                    partial_bytes: 0,
                    is_custom: true,
                    source: "custom".to_string(),
                    origin: Some("Tempo".to_string()),
                    deletable: Some(true),
                    streaming: Some(is_streaming),
                    loaded: false,
                    loaded_location: None,
                    recommended_rank: None,
                });
            }
        }

        results
    }

    /// Resolves the on-disk file path for an installed model.
    pub fn installed_path(&self, model_id: &str) -> Option<PathBuf> {
        let trimmed = model_id.trim();
        if trimmed.is_empty() {
            return None;
        }

        if trimmed.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) || trimmed.eq_ignore_ascii_case("silero_vad") {
            let p1 = self.models_dir.join(SILERO_VAD_FILENAME);
            if p1.is_file() {
                return Some(p1);
            }
            let p2 = self.models_dir.join("silero_vad_v4.onnx");
            if p2.is_file() {
                return Some(p2);
            }
        }
        // 1. If catalog model, check its files or archive directory in priority order
        if let Some(cat) = catalog::find(trimmed) {
            if cat.archive.is_some() {
                let p = self.models_dir.join(&cat.filename);
                if p.is_dir() && p.join(".complete").is_file() {
                    return Some(p);
                }
            } else {
                if let Some(def_file) = catalog::default_file(cat) {
                    let p = self.models_dir.join(&def_file.filename);
                    if p.is_file() {
                        return Some(p);
                    }
                }
                for f in &cat.files {
                    let p = self.models_dir.join(&f.filename);
                    if p.is_file() {
                        return Some(p);
                    }
                }
            }
        }
        // 2. Direct path check in models_dir
        let candidates = [
            self.models_dir.join(trimmed),
            self.models_dir.join(format!("{trimmed}.gguf")),
            self.models_dir.join(format!("{trimmed}.bin")),
        ];
        let dir_cand = self.models_dir.join(trimmed);
        if dir_cand.is_dir() && dir_cand.join(".complete").is_file() {
            return Some(dir_cand);
        }

        for cand in candidates {
            if cand.is_file() {
                return Some(cand);
            }
        }

        // 3. Scan directory for matching stem
        if let Ok(entries) = fs::read_dir(&self.models_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        if stem.eq_ignore_ascii_case(trimmed) {
                            return Some(path);
                        }
                    }
                }
            }
        }
        None
    }

    /// Returns the first installed speech-recognition (ASR) model on disk,
    /// strictly excluding VAD-only weights (`silero-vad`, `silero_vad*.onnx`).
    /// Synchronous so `TempoDictationDriver::start` can check readiness fast.
    pub fn first_installed_asr_model(&self) -> Option<(String, PathBuf)> {
        // 1. Catalog models first (preferring default quant files)
        for cat in catalog::CATALOG.iter() {
            if cat.id.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) {
                continue;
            }
            if let Some(path) = self.installed_path(&cat.id) {
                return Some((cat.id.clone(), path));
            }
        }
        // 2. Custom local `.gguf` / `.bin` files in `models_dir`
        if let Ok(entries) = fs::read_dir(&self.models_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let Some(fname) = path.file_name().and_then(|f| f.to_str()) else {
                    continue;
                };
                if fname.ends_with(".part")
                    || fname.eq_ignore_ascii_case(SILERO_VAD_FILENAME)
                    || fname.eq_ignore_ascii_case("silero_vad_v4.onnx")
                {
                    continue;
                }
                if fname.ends_with(".gguf") || fname.ends_with(".bin") {
                    let id = path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(fname)
                        .to_string();
                    return Some((id, path));
                }
            }
        }
        None
    }

    /// Resolves the engine name for a model in the catalog or in our own models dir.
    ///
    /// The catalog stays the primary source for known models.
    /// For custom models, the engine is retrieved from the unified model list (`self.list()`).
    /// If the model cannot be resolved, returns a clear error naming the model.
    pub async fn resolve_engine(&self, model_id: &str) -> Result<String, String> {
        let trimmed = model_id.trim();
        if trimmed.is_empty() {
            return Err("no_model: Model id cannot be empty".to_string());
        }

        // 1. Catalog is the first source for our own models
        if let Some(cat) = catalog::find(trimmed) {
            return Ok(cat.engine.clone());
        }
        if trimmed.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) || trimmed.eq_ignore_ascii_case("silero_vad") {
            return Ok("onnx".to_string());
        }

        // 2. Resolve from the unified model list (custom models only)
        let list = self.list().await;
        if let Some(model) = list.into_iter().find(|m| {
            m.id.eq_ignore_ascii_case(trimmed)
                || m.filename.eq_ignore_ascii_case(trimmed)
                || trimmed.ends_with(&m.filename)
                || m.name.eq_ignore_ascii_case(trimmed)
                || m.path.as_deref().map(|p| {
                    p.eq_ignore_ascii_case(trimmed)
                        || Path::new(p)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .map(|s| s.eq_ignore_ascii_case(trimmed))
                            .unwrap_or(false)
                        || Path::new(p)
                            .file_name()
                            .and_then(|f| f.to_str())
                            .map(|f| f.eq_ignore_ascii_case(trimmed))
                            .unwrap_or(false)
                }).unwrap_or(false)
        }) {
            return Ok(model.engine);
        }

        Err(format!("no_model: Model '{model_id}' cannot be resolved to any speech engine"))
    }

    /// Starts a resumable model download in the background.
    pub async fn start_download(
        &self,
        model_id: &str,
        quant: Option<String>,
    ) -> Result<(), String> {
        let explicit_quant = quant.is_some();
        let (
            canonical_id,
            filename,
            size_bytes,
            sha256_val,
            urls,
            is_archive,
            engine_name,
            archive_dir_name,
        ) = if model_id.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) {
            (
                SILERO_VAD_MODEL_ID.to_string(),
                SILERO_VAD_FILENAME.to_string(),
                SILERO_VAD_SIZE_BYTES,
                Some(SILERO_VAD_SHA256.to_string()),
                SILERO_VAD_URLS.iter().map(|s| s.to_string()).collect(),
                false,
                "onnx".to_string(),
                None,
            )
        } else {
            let cat = catalog::find(model_id)
                .ok_or_else(|| format!("no_model: Model '{model_id}' not found in catalog"))?;

            let quant_file = if let Some(q) = quant {
                cat.files
                    .iter()
                    .find(|f| f.quant.eq_ignore_ascii_case(&q))
                    .ok_or_else(|| format!("no_model: Quant '{q}' not found for model '{model_id}'"))?
            } else {
                catalog::default_file(cat)
                    .ok_or_else(|| format!("no_model: No quant files available for model '{model_id}'"))?
            };
            (
                cat.id.clone(),
                quant_file.filename.clone(),
                quant_file.size_bytes,
                quant_file.sha256.clone(),
                catalog::download_urls(cat, quant_file),
                cat.archive.is_some(),
                cat.engine.clone(),
                cat.archive.as_ref().map(|_| cat.filename.clone()),
            )
        };

        fs::create_dir_all(&self.models_dir).map_err(|e| {
            format!(
                "fs_error: Failed to create models directory '{}': {e}",
                self.models_dir.display()
            )
        })?;

        let target_installed = if let Some(ref dir_name) = archive_dir_name {
            let dir = self.models_dir.join(dir_name);
            dir.is_dir() && dir.join(".complete").is_file()
        } else {
            self.models_dir.join(&filename).is_file()
                || (!explicit_quant && self.installed_path(&canonical_id).is_some())
        };
        if target_installed {
            self.emit_event(
                "stt://model-complete",
                serde_json::json!({ "modelId": canonical_id }),
            );
            self.emit_event("stt://models-updated", serde_json::json!({}));
            return Ok(());
        }

        // Deduplicate: if this model is already downloading, re-emit current progress instead of
        // spawning a second concurrent writer on the same `.part` file.
        if let Some(existing) = self.active_downloads.lock().await.get(&canonical_id).cloned() {
            let prog = existing.progress.lock().await.clone();
            self.emit_event("stt://model-progress", progress_event_payload(&prog));
            return Ok(());
        }

        // Check available disk space
        let free_space = check_disk_space(&self.models_dir).unwrap_or(u64::MAX);
        if free_space < size_bytes {
            let err = format!(
                "disk_full: Not enough disk space. Required: {} MB, available: {} MB",
                size_bytes / (1024 * 1024),
                free_space / (1024 * 1024)
            );
            self.emit_event(
                "stt://model-failed",
                serde_json::json!({ "modelId": canonical_id, "error": err }),
            );
            return Err(err);
        }

        let partial_path = self.models_dir.join(format!("{}.part", filename));
        let initial_received = if partial_path.is_file() {
            partial_path
                .metadata()
                .map(|m| m.len())
                .unwrap_or(0)
                .min(size_bytes)
        } else {
            0
        };
        let initial_pct = if size_bytes > 0 {
            ((initial_received as f64 / size_bytes as f64) * 100.0).clamp(0.0, 100.0)
        } else {
            0.0
        };

        let cancel = Arc::new(AtomicBool::new(false));
        let initial_progress = DownloadProgress {
            model_id: canonical_id.clone(),
            received: initial_received,
            total: size_bytes,
            percentage: initial_pct,
            speed_bps: 0.0,
            eta_secs: None,
            phase: "downloading".to_string(),
            error: None,
        };
        let progress = Arc::new(Mutex::new(initial_progress.clone()));

        let active_dl = Arc::new(ActiveDownload {
            model_id: canonical_id.clone(),
            cancel: Arc::clone(&cancel),
            progress: Arc::clone(&progress),
        });

        {
            let mut active = self.active_downloads.lock().await;
            active.insert(canonical_id.clone(), Arc::clone(&active_dl));
        }

        self.emit_event(
            "stt://model-progress",
            progress_event_payload(&initial_progress),
        );
        self.emit_event("stt://models-updated", serde_json::json!({}));

        let expected_size = size_bytes;
        let expected_sha256 = sha256_val;
        let model_id_owned = canonical_id;
        let models_dir_owned = self.models_dir.clone();

        let app_handle_arc = Arc::clone(&self.app_handle);
        let active_downloads_arc = Arc::clone(&self.active_downloads);

        tokio::spawn(async move {
            let last_emit = std::sync::Mutex::new(Instant::now() - PROGRESS_EMIT_THROTTLE);
            let start_time = Instant::now();

            let progress_cb = Arc::clone(&progress);
            let app_cb = Arc::clone(&app_handle_arc);
            let model_id_cb = model_id_owned.clone();

            let on_progress = move |received: u64, total: u64| {
                let now = Instant::now();
                let elapsed = start_time.elapsed().as_secs_f64();
                let delta_bytes = received.saturating_sub(initial_received);
                let speed = if elapsed > 0.0 {
                    (delta_bytes as f64) / elapsed
                } else {
                    0.0
                };
                let eta = if speed > 0.0 && total > received {
                    Some(((total - received) as f64 / speed) as u64)
                } else {
                    None
                };
                let pct = if total > 0 {
                    ((received as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                };

                let snapshot = DownloadProgress {
                    model_id: model_id_cb.clone(),
                    received,
                    total,
                    percentage: pct,
                    speed_bps: speed,
                    eta_secs: eta,
                    phase: "downloading".to_string(),
                    error: None,
                };

                if let Ok(mut p) = progress_cb.try_lock() {
                    *p = snapshot.clone();
                }

                if let Ok(mut last) = last_emit.try_lock() {
                    let is_complete = total > 0 && received >= total;
                    if is_complete || last.elapsed() >= PROGRESS_EMIT_THROTTLE {
                        *last = now;
                        emit_with_handle(
                            &app_cb,
                            "stt://model-progress",
                            progress_event_payload(&snapshot),
                        );
                    }
                }
            };

            let progress_phase_cb = Arc::clone(&progress);
            let app_phase_cb = Arc::clone(&app_handle_arc);
            let model_id_phase_cb = model_id_owned.clone();
            let emit_phase = move |phase: &str| {
                let mut snapshot = DownloadProgress {
                    model_id: model_id_phase_cb.clone(),
                    received: expected_size,
                    total: expected_size,
                    percentage: 100.0,
                    speed_bps: 0.0,
                    eta_secs: None,
                    phase: phase.to_string(),
                    error: None,
                };
                if let Ok(mut p) = progress_phase_cb.try_lock() {
                    p.phase = phase.to_string();
                    p.percentage = 100.0;
                    p.received = p.total;
                    snapshot = p.clone();
                }
                emit_with_handle(
                    &app_phase_cb,
                    "stt://model-progress",
                    progress_event_payload(&snapshot),
                );
            };

            let outcome = download_resumable_with_phase(
                &urls,
                &partial_path,
                Some(expected_size),
                expected_sha256.as_deref(),
                &cancel,
                &on_progress,
                &emit_phase,
            )
            .await;

            match outcome {
                Ok(DownloadOutcome::Completed) => {
                    let final_path = if is_archive {
                        emit_phase("extracting");
                        let target_dir = archive_dir_name
                            .as_ref()
                            .map(|name| models_dir_owned.join(name))
                            .unwrap_or_else(|| partial_path.with_extension(""));

                        let partial_clone = partial_path.clone();
                        let target_clone = target_dir.clone();
                        let engine_clone = engine_name.clone();
                        let extract_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
                            extract_archive_safe(&partial_clone, &target_clone)
                                .map_err(|e| format!("extract_error: Failed to extract archive: {e}"))?;
                            if let Err(e) = verify_model_files(&target_clone, &engine_clone) {
                                let _ = fs::remove_dir_all(&target_clone);
                                return Err(format!("verify_error: Model verification failed: {e}"));
                            }
                            fs::write(target_clone.join(".complete"), "ok")
                                .map_err(|e| format!("fs_error: Failed to write marker: {e}"))?;
                            Ok(())
                        })
                        .await;

                        let _ = fs::remove_file(&partial_path);

                        let err_opt = match extract_res {
                            Ok(Ok(())) => None,
                            Ok(Err(e)) => Some(e),
                            Err(e) => Some(format!("extract_error: Archive task failed: {e}")),
                        };

                        if let Some(err_msg) = err_opt {
                            eprintln!("[stt/models] {err_msg}");
                            {
                                let mut active = active_downloads_arc.lock().await;
                                active.remove(&model_id_owned);
                            }
                            if let Ok(mut p) = progress.try_lock() {
                                p.phase = "error".to_string();
                                p.error = Some(err_msg.clone());
                            }
                            emit_with_handle(
                                &app_handle_arc,
                                "stt://model-failed",
                                serde_json::json!({
                                    "modelId": model_id_owned,
                                    "error": err_msg,
                                }),
                            );
                            emit_with_handle(
                                &app_handle_arc,
                                "stt://models-updated",
                                serde_json::json!({}),
                            );
                            return;
                        }
                        target_dir
                    } else {
                        let final_file = partial_path.with_extension("");
                        if final_file.exists() {
                            let _ = fs::remove_file(&final_file);
                        }
                        if let Err(e) = fs::rename(&partial_path, &final_file) {
                            let err_msg = format!("fs_error: Failed to rename partial file: {e}");
                            eprintln!("[stt/models] {err_msg}");
                            {
                                let mut active = active_downloads_arc.lock().await;
                                active.remove(&model_id_owned);
                            }
                            if let Ok(mut p) = progress.try_lock() {
                                p.phase = "error".to_string();
                                p.error = Some(err_msg.clone());
                            }
                            emit_with_handle(
                                &app_handle_arc,
                                "stt://model-failed",
                                serde_json::json!({
                                    "modelId": model_id_owned,
                                    "error": err_msg,
                                }),
                            );
                            emit_with_handle(
                                &app_handle_arc,
                                "stt://models-updated",
                                serde_json::json!({}),
                            );
                            return;
                        }
                        final_file
                    };

                    {
                        let mut active = active_downloads_arc.lock().await;
                        active.remove(&model_id_owned);
                    }
                    if let Ok(mut p) = progress.try_lock() {
                        p.percentage = 100.0;
                        p.received = p.total;
                        p.phase = "done".to_string();
                    }
                    // Auto-activate the newly downloaded ASR model when no valid
                    // model is currently selected, even if the user closed Settings
                    // while the download was running in the background.
                    if !model_id_owned.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) {
                        let app_opt = app_handle_arc.read().ok().and_then(|g| g.clone());
                        if let Some(app) = app_opt {
                            let cfg = crate::stt::load_speech_config(&app);
                            let temp_mgr = ModelManager::new(models_dir_owned.clone());
                            let current_valid = cfg
                                .model_id
                                .as_deref()
                                .filter(|id| !id.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID))
                                .and_then(|id| temp_mgr.installed_path(id))
                                .is_some();
                            if !current_valid {
                                let _ = crate::storage::with_db(&app, |conn| {
                                    crate::stt::pref_write(conn, "tempo_speech_model_id", &model_id_owned)?;
                                    crate::stt::pref_write(conn, "alarmer_speech_model_id", &model_id_owned)?;
                                    Ok(())
                                });
                            }
                        }
                    }
                    emit_with_handle(
                        &app_handle_arc,
                        "stt://model-complete",
                        serde_json::json!({
                            "modelId": model_id_owned,
                            "path": final_path.to_string_lossy(),
                        }),
                    );
                    emit_with_handle(&app_handle_arc, "stt://models-updated", serde_json::json!({}));
                }
                Ok(DownloadOutcome::Cancelled) => {
                    {
                        let mut active = active_downloads_arc.lock().await;
                        active.remove(&model_id_owned);
                    }
                    if let Ok(mut p) = progress.try_lock() {
                        p.phase = "cancelled".to_string();
                    }
                    let _ = fs::remove_file(&partial_path);
                    emit_with_handle(&app_handle_arc, "stt://models-updated", serde_json::json!({}));
                }
                Err(e) => {
                    {
                        let mut active = active_downloads_arc.lock().await;
                        active.remove(&model_id_owned);
                    }
                    if let Ok(mut p) = progress.try_lock() {
                        p.phase = "error".to_string();
                        p.error = Some(e.clone());
                    }
                    emit_with_handle(
                        &app_handle_arc,
                        "stt://model-failed",
                        serde_json::json!({
                            "modelId": model_id_owned,
                            "error": e,
                        }),
                    );
                    emit_with_handle(&app_handle_arc, "stt://models-updated", serde_json::json!({}));
                }
            }
        });

        Ok(())
    }

    /// Cancels an active download (or cleans up leftover `.part` files) for the given model ID.
    pub async fn cancel_download(&self, model_id: &str) -> Result<(), String> {
        let canonical_id = if model_id.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) {
            SILERO_VAD_MODEL_ID.to_string()
        } else {
            catalog::find(model_id)
                .map(|c| c.id.clone())
                .unwrap_or_else(|| model_id.to_string())
        };

        let mut was_active = false;
        {
            let active = self.active_downloads.lock().await;
            if let Some(dl) = active.get(&canonical_id).or_else(|| active.get(model_id)) {
                was_active = true;
                dl.cancel.store(true, Ordering::SeqCst);
                if let Ok(mut lock) = dl.progress.try_lock() {
                    lock.phase = "cancelled".to_string();
                }
            }
        }

        if !was_active {
            if canonical_id.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) {
                let p = self.models_dir.join(format!("{SILERO_VAD_FILENAME}.part"));
                if p.is_file() {
                    let _ = fs::remove_file(p);
                }
            } else if let Some(cat) = catalog::find(&canonical_id) {
                for f in &cat.files {
                    let p = self.models_dir.join(format!("{}.part", f.filename));
                    if p.is_file() {
                        let _ = fs::remove_file(p);
                    }
                }
            }
            self.emit_event("stt://models-updated", serde_json::json!({}));
        }

        Ok(())
    }

    /// Deletes all installed files and partial downloads for a model.
    pub fn delete(&self, model_id: &str) -> Result<(), String> {
        let mut deleted = false;

        if model_id.eq_ignore_ascii_case(SILERO_VAD_MODEL_ID) {
            let p1 = self.models_dir.join(SILERO_VAD_FILENAME);
            if p1.is_file() {
                fs::remove_file(p1).map_err(|e| format!("delete_error: {e}"))?;
            }
            let p2 = self.models_dir.join(format!("{}.part", SILERO_VAD_FILENAME));
            if p2.is_file() {
                let _ = fs::remove_file(p2);
            }
            return Ok(());
        }

        // If catalog model, delete its quant files AND extracted archive directory (ONNX models)
        if let Some(cat) = catalog::find(model_id) {
            for f in &cat.files {
                let target = self.models_dir.join(&f.filename);
                let partial = self.models_dir.join(format!("{}.part", f.filename));
                if target.is_file() {
                    fs::remove_file(&target)
                        .map_err(|e| format!("delete_error: failed to remove {}: {e}", f.filename))?;
                    deleted = true;
                } else if target.is_dir() {
                    fs::remove_dir_all(&target)
                        .map_err(|e| format!("delete_error: failed to remove dir {}: {e}", f.filename))?;
                    deleted = true;
                }
                if partial.is_file() {
                    let _ = fs::remove_file(partial);
                    deleted = true;
                }
            }
            let arch_dir = self.models_dir.join(&cat.filename);
            if arch_dir.is_dir() {
                fs::remove_dir_all(&arch_dir)
                    .map_err(|e| format!("delete_error: failed to remove dir {}: {e}", cat.filename))?;
                deleted = true;
            }
        }

        // Also check direct match (files or extracted folders)
        let direct_candidates = [
            self.models_dir.join(model_id),
            self.models_dir.join(format!("{model_id}.gguf")),
            self.models_dir.join(format!("{model_id}.bin")),
            self.models_dir.join(format!("{model_id}.part")),
        ];

        for cand in direct_candidates {
            if cand.is_file() {
                fs::remove_file(&cand)
                    .map_err(|e| format!("delete_error: failed to remove {}: {e}", cand.display()))?;
                deleted = true;
            } else if cand.is_dir() {
                fs::remove_dir_all(&cand)
                    .map_err(|e| format!("delete_error: failed to remove dir {}: {e}", cand.display()))?;
                deleted = true;
            }
        }

        if deleted {
            self.emit_event("stt://models-updated", serde_json::json!({}));
        }

        Ok(())
    }

    /// Rescans the models directory and emits models-updated event.
    pub async fn rescan(&self) -> Result<Vec<ModelInfo>, String> {
        let list = self.list().await;
        self.emit_event("stt://models-updated", serde_json::json!({}));
        Ok(list)
    }

    /// Imports a user-supplied `.gguf` or `.bin` model file into the models directory.
    pub fn import_file(&self, path_str: &str) -> Result<ModelInfo, String> {
        let src_path = Path::new(path_str);
        if !src_path.is_file() {
            return Err(format!("import_failed: Source file '{path_str}' not found"));
        }

        let filename = src_path
            .file_name()
            .and_then(|f| f.to_str())
            .ok_or_else(|| "import_failed: Invalid filename".to_string())?;

        let is_valid_ext = filename.ends_with(".gguf") || filename.ends_with(".bin");
        if !is_valid_ext {
            return Err("import_failed: Model file must have .gguf or .bin extension".to_string());
        }

        fs::create_dir_all(&self.models_dir)
            .map_err(|e| format!("import_failed: Failed to create models directory: {e}"))?;

        let dest_path = self.models_dir.join(filename);
        if src_path != dest_path {
            fs::copy(src_path, &dest_path)
                .map_err(|e| format!("import_failed: Failed to copy model file: {e}"))?;
        }

        let size = dest_path.metadata().map(|m| m.len()).unwrap_or(0);
        let stem = dest_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(filename);

        let id = stem.to_string();
        let name = clean_custom_name(stem);
        let quant = extract_quant(stem);

        let info = ModelInfo {
            id,
            name,
            engine: "whisper".to_string(),
            description: "Custom local model".to_string(),
            filename: filename.to_string(),
            quant: quant.clone(),
            quants: vec![quant],
            bytes: size,
            sha256: None,
            revision: None,
            languages: vec!["multilingual".to_string()],
            language_count: 0,
            speed_score: 0.5,
            accuracy_score: 0.5,
            language_grades: HashMap::new(),
            speed_bars: None,
            parameters: "Custom".to_string(),
            recommended: false,
            supports_translation: true,
            supports_language_detect: true,
            installed: true,
            path: Some(dest_path.to_string_lossy().to_string()),
            is_downloading: false,
            partial_bytes: 0,
            is_custom: true,
            source: "custom".to_string(),
            origin: Some("Tempo".to_string()),
            deletable: Some(true),
            streaming: Some(stem.to_lowercase().contains("streaming")),
            loaded: false,
            loaded_location: None,
            recommended_rank: None,
        };
        self.emit_event("stt://models-updated", serde_json::json!({}));
        Ok(info)
    }

    /// Snapshot of all currently active download progress.
    pub async fn progress(&self) -> Vec<DownloadProgress> {
        let active = self.active_downloads.lock().await;
        let mut list = Vec::with_capacity(active.len());
        for dl in active.values() {
            list.push(dl.progress.lock().await.clone());
        }
        list
    }
}

// ---------------------------------------------------------------------------
// Pure, Testable Helper Functions
// ---------------------------------------------------------------------------

/// Parses the start byte from a `Content-Range: bytes <start>-<end>/<total>` header.
pub(crate) fn parse_content_range_start(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    let range = trimmed.strip_prefix("bytes")?.trim_start();
    let first_token = range.split('-').next()?.trim();
    if first_token.is_empty() {
        return None;
    }
    first_token.parse().ok()
}

/// Verifies that a file's SHA-256 matches the expected hex hash, reading in 64 KiB chunks.
pub(crate) fn verify_sha256(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = File::open(path)
        .map_err(|e| format!("Failed to open file for sha256 check: {e}"))?;

    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024]; // 64 KiB buffer

    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|e| format!("Error reading file during sha256 check: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }

    let actual = format!("{:x}", hasher.finalize());
    let expected_trimmed = expected.trim();

    if actual.eq_ignore_ascii_case(expected_trimmed) {
        Ok(())
    } else {
        Err(format!(
            "sha256 mismatch: expected {}, got {}",
            expected_trimmed, actual
        ))
    }
}

/// Checks available free disk space on the drive holding `path`.
pub fn check_disk_space(path: &Path) -> Result<u64, String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

        let check_path = if path.exists() {
            path.to_path_buf()
        } else {
            path.parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| PathBuf::from("."))
        };

        let wide: Vec<u16> = check_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_bytes_available: u64 = 0;
        let mut total_number_of_bytes: u64 = 0;
        let mut total_number_of_free_bytes: u64 = 0;

        let ret = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_bytes_available,
                &mut total_number_of_bytes,
                &mut total_number_of_free_bytes,
            )
        };

        if ret != 0 {
            Ok(free_bytes_available)
        } else {
            Ok(u64::MAX)
        }
    }

    #[cfg(not(windows))]
    {
        Ok(u64::MAX)
    }
}

/// Executes a resumable download across a list of URLs (primary HF then fallback mirrors).
#[allow(dead_code)]
pub(crate) async fn download_resumable(
    urls: &[String],
    partial: &Path,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    cancel: &AtomicBool,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
) -> Result<DownloadOutcome, String> {
    download_resumable_with_phase(
        urls,
        partial,
        expected_size,
        expected_sha256,
        cancel,
        on_progress,
        &|_| {},
    )
    .await
}

/// Executes a resumable download across a list of URLs while reporting lifecycle phases.
pub(crate) async fn download_resumable_with_phase(
    urls: &[String],
    partial: &Path,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    cancel: &AtomicBool,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
    on_phase: &(dyn Fn(&str) + Send + Sync),
) -> Result<DownloadOutcome, String> {
    if urls.is_empty() {
        return Err("network_error: No download URLs provided".to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent("Tempo-Desktop/0.39 (+https://github.com/wdnameless/tempo)")
        .connect_timeout(HTTP_CONNECT_TIMEOUT)
        .build()
        .map_err(|e| format!("network_error: Failed to initialize HTTP client: {e}"))?;

    let mut last_error = "network_error: Download failed".to_string();

    for url in urls {
        if cancel.load(Ordering::SeqCst) {
            return Ok(DownloadOutcome::Cancelled);
        }

        match download_one_url(
            &client,
            url,
            partial,
            expected_size,
            expected_sha256,
            cancel,
            on_progress,
            on_phase,
        )
        .await
        {
            Ok(outcome) => return Ok(outcome),
            Err(e) => {
                eprintln!("[stt/models] Download attempt failed for URL '{}': {e}", url);
                last_error = e;
            }
        }
    }

    Err(last_error)
}

#[allow(clippy::too_many_arguments)]
async fn download_one_url(
    client: &reqwest::Client,
    url: &str,
    partial_path: &Path,
    expected_size: Option<u64>,
    expected_sha256: Option<&str>,
    cancel: &AtomicBool,
    on_progress: &(dyn Fn(u64, u64) + Send + Sync),
    on_phase: &(dyn Fn(&str) + Send + Sync),
) -> Result<DownloadOutcome, String> {
    let mut resume_from = if partial_path.is_file() {
        partial_path.metadata().map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };

    // If partial file is already full size, verify hash immediately
    if let (Some(expected), Some(sha)) = (expected_size, expected_sha256) {
        if resume_from == expected {
            on_phase("verifying");
            if verify_sha256(partial_path, sha).is_ok() {
                on_progress(expected, expected);
                return Ok(DownloadOutcome::Completed);
            } else {
                let _ = fs::remove_file(partial_path);
                resume_from = 0;
            }
        } else if resume_from > expected {
            let _ = fs::remove_file(partial_path);
            resume_from = 0;
        }
    }

    let mut request = client.get(url);
    if resume_from > 0 {
        request = request.header("Range", format!("bytes={resume_from}-"));
    }

    let response = tokio::select! {
        resp = tokio::time::timeout(DOWNLOAD_STALL_TIMEOUT, request.send()) => {
            match resp {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => return Err(format!("network_error: HTTP request failed: {e}")),
                Err(_) => return Err(format!("network_error: Connection timed out after {}s", DOWNLOAD_STALL_TIMEOUT.as_secs())),
            }
        }
        _ = async {
            while !cancel.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        } => {
            return Ok(DownloadOutcome::Cancelled);
        }
    };

    let status = response.status();

    // 416 Range Not Satisfiable
    if resume_from > 0 && status == StatusCode::RANGE_NOT_SATISFIABLE {
        if let Some(sha) = expected_sha256 {
            if verify_sha256(partial_path, sha).is_ok() {
                if let Some(total) = expected_size {
                    on_progress(total, total);
                }
                return Ok(DownloadOutcome::Completed);
            }
        }
        let _ = fs::remove_file(partial_path);
        return Err("network_error: Server rejected range request (HTTP 416)".to_string());
    }

    // 200 OK when we requested a Range: server ignored range, so restart fresh
    if resume_from > 0 && status == StatusCode::OK {
        let _ = fs::remove_file(partial_path);
        resume_from = 0;
    }

    if !status.is_success() {
        return Err(format!("network_error: Server returned HTTP {status}"));
    }

    // On 206 Partial Content, verify start offset matches resume_from
    if resume_from > 0 && status == StatusCode::PARTIAL_CONTENT {
        let starts_at = response
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range_start);

        if starts_at != Some(resume_from) {
            let _ = fs::remove_file(partial_path);
            return Err(format!(
                "network_error: Content-Range offset mismatch (expected {resume_from}, got {starts_at:?})"
            ));
        }
    }

    let total_size = expected_size.unwrap_or_else(|| {
        response
            .content_length()
            .map(|l| resume_from + l)
            .unwrap_or(0)
    });

    let mut file = if resume_from > 0 {
        OpenOptions::new()
            .append(true)
            .open(partial_path)
            .map_err(|e| format!("Failed to open partial file for append: {e}"))?
    } else {
        File::create(partial_path)
            .map_err(|e| format!("Failed to create partial file: {e}"))?
    };

    let mut downloaded = resume_from;
    on_progress(downloaded, total_size);

    let mut stream = response.bytes_stream();

    loop {
        if cancel.load(Ordering::SeqCst) {
            return Ok(DownloadOutcome::Cancelled);
        }

        let chunk = tokio::select! {
            next_item = tokio::time::timeout(DOWNLOAD_STALL_TIMEOUT, stream.next()) => {
                match next_item {
                    Ok(Some(Ok(bytes))) => bytes,
                    Ok(Some(Err(e))) => return Err(format!("network_error: Stream chunk read failed: {e}")),
                    Ok(None) => break, // Stream finished
                    Err(_) => return Err(format!("network_error: Stream stalled: no bytes for {}s", DOWNLOAD_STALL_TIMEOUT.as_secs())),
                }
            }
            _ = async {
                while !cancel.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            } => {
                return Ok(DownloadOutcome::Cancelled);
            }
        };

        file.write_all(&chunk)
            .map_err(|e| format!("Failed to write chunk to disk: {e}"))?;

        downloaded += chunk.len() as u64;
        on_progress(downloaded, total_size);
    }

    file.flush()
        .map_err(|e| format!("Failed to flush file to disk: {e}"))?;
    drop(file);

    if total_size > 0 && downloaded < total_size {
        return Err(format!(
            "network_error: Incomplete download (received {downloaded}, expected {total_size})"
        ));
    }

    if let Some(sha) = expected_sha256 {
        on_phase("verifying");
        let verify_path = partial_path.to_path_buf();
        let expected_owned = sha.to_string();
        let verification = tokio::task::spawn_blocking(move || verify_sha256(&verify_path, &expected_owned))
            .await
            .map_err(|e| format!("verify_error: sha256 task failed: {e}"))?;
        if let Err(e) = verification {
            // Remove corrupt partial file so the next mirror URL starts clean
            // (mirrors Handy's trust-anchor verification in download.rs).
            let _ = fs::remove_file(partial_path);
            return Err(format!("verify_error: {e}"));
        }
    }

    Ok(DownloadOutcome::Completed)
}




fn clean_custom_name(stem: &str) -> String {
    let clean = stem.replace(['-', '_'], " ");
    let mut words = Vec::new();
    for w in clean.split_whitespace() {
        let mut chars = w.chars();
        if let Some(first) = chars.next() {
            words.push(format!("{}{}", first.to_uppercase(), chars.as_str()));
        }
    }
    if words.is_empty() {
        stem.to_string()
    } else {
        words.join(" ")
    }
}

fn extract_quant(stem: &str) -> String {
    let upper = stem.to_uppercase();
    for q in [
        "Q4_K_M", "Q5_K_M", "Q6_K", "Q8_0", "Q4_0", "Q4_1", "Q5_0", "Q5_1", "F16", "F32",
    ] {
        if upper.contains(q) {
            return q.to_string();
        }
    }
    "custom".to_string()
}

/// Extracts a .tar.gz archive safely into target_dir with zip-slip prevention.
pub fn extract_archive_safe(archive_path: &Path, target_dir: &Path) -> Result<(), String> {
    use flate2::read::GzDecoder;
    use tar::Archive;

    let tar_gz = File::open(archive_path)
        .map_err(|e| format!("Failed to open archive: {e}"))?;
    let tar = GzDecoder::new(tar_gz);
    let mut archive = Archive::new(tar);

    let temp_extract_dir = target_dir.with_extension("extracting");
    if temp_extract_dir.exists() {
        let _ = fs::remove_dir_all(&temp_extract_dir);
    }
    fs::create_dir_all(&temp_extract_dir)
        .map_err(|e| format!("Failed to create temp extract dir: {e}"))?;

    for entry_res in archive.entries().map_err(|e| format!("Corrupt tar archive: {e}"))? {
        let mut entry = entry_res.map_err(|e| format!("Failed to read archive entry: {e}"))?;
        let path = entry.path().map_err(|e| format!("Invalid path in archive: {e}"))?;

        // Zip-slip defense: reject any parent dir components or prefix/root escapes
        for comp in path.components() {
            if matches!(comp, std::path::Component::ParentDir | std::path::Component::Prefix(_)) {
                let _ = fs::remove_dir_all(&temp_extract_dir);
                return Err("zip_slip: Archive member path escapes target directory".to_string());
            }
        }
        if path.is_absolute() {
            let _ = fs::remove_dir_all(&temp_extract_dir);
            return Err("zip_slip: Archive member path is absolute".to_string());
        }

        let out_path = temp_extract_dir.join(&path);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent dirs: {e}"))?;
        }

        entry.unpack(&out_path).map_err(|e| {
            let _ = fs::remove_dir_all(&temp_extract_dir);
            format!("Failed to unpack entry: {e}")
        })?;
    }

    // Check for nested single directory (e.g. archive unpacked into moonshine-tiny-streaming-en/...)
    let subdirs: Vec<_> = fs::read_dir(&temp_extract_dir)
        .map_err(|e| format!("Failed to read temp dir: {e}"))?
        .filter_map(|e| e.ok())
        .filter(|e| {
            let fname = e.file_name();
            let name_str = fname.to_string_lossy();
            !name_str.starts_with("._") && !name_str.starts_with("__MACOSX")
        })
        .collect();

    let is_single_subdir = subdirs.len() == 1 && subdirs[0].file_type().map(|ft| ft.is_dir()).unwrap_or(false);

    if target_dir.exists() {
        let _ = fs::remove_dir_all(target_dir);
    }

    if is_single_subdir {
        let inner_dir = subdirs[0].path();
        fs::rename(&inner_dir, target_dir)
            .map_err(|e| format!("Failed to move extracted dir: {e}"))?;
        let _ = fs::remove_dir_all(&temp_extract_dir);
    } else {
        fs::rename(&temp_extract_dir, target_dir)
            .map_err(|e| format!("Failed to move temp extract dir: {e}"))?;
    }

    Ok(())
}

/// Verifies that all expected model files exist in the model directory.
pub fn verify_model_files(model_dir: &Path, engine: &str) -> Result<(), String> {
    match engine.to_ascii_lowercase().as_str() {
        "gigaam" => {
            let has_model = model_dir.join("model.int8.onnx").is_file()
                || model_dir.join("model.onnx").is_file();
            let has_vocab = model_dir.join("vocab.txt").is_file();
            if !has_model || !has_vocab {
                return Err(format!("gigaam model incomplete: model={has_model}, vocab={has_vocab}"));
            }
        }
        "sensevoice" => {
            let has_model = model_dir.join("model.int8.onnx").is_file()
                || model_dir.join("model.onnx").is_file();
            let has_tokens = model_dir.join("tokens.txt").is_file();
            if !has_model || !has_tokens {
                return Err(format!("sensevoice model incomplete: model={has_model}, tokens={has_tokens}"));
            }
        }
        "parakeet" => {
            let has_pre = model_dir.join("nemo128.onnx").is_file();
            let has_vocab = model_dir.join("vocab.txt").is_file();
            if !has_pre || !has_vocab {
                return Err(format!("parakeet model incomplete: nemo128={has_pre}, vocab={has_vocab}"));
            }
        }
        "canary" => {
            let has_pre = model_dir.join("nemo128.onnx").is_file();
            let has_vocab = model_dir.join("vocab.txt").is_file();
            if !has_pre || !has_vocab {
                return Err(format!("canary model incomplete: nemo128={has_pre}, vocab={has_vocab}"));
            }
        }
        "cohere" => {
            let has_vocab = model_dir.join("tokens.txt").is_file()
                || model_dir.join("vocabulary.txt").is_file();
            if !has_vocab {
                return Err("cohere model incomplete: tokens.txt missing".to_string());
            }
        }
        "moonshine" => {
            let has_cfg = model_dir.join("streaming_config.json").is_file();
            let has_tok = model_dir.join("tokenizer.json").is_file();
            if !has_cfg && !has_tok {
                return Err("moonshine model incomplete: neither streaming_config.json nor tokenizer.json found".to_string());
            }
        }
        _ => {}
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parse_content_range_start_cases() {
        assert_eq!(parse_content_range_start("bytes 500-999/1000"), Some(500));
        assert_eq!(parse_content_range_start("bytes 0-499/1000"), Some(0));
        assert_eq!(parse_content_range_start("bytes 1048576-2097151/5242880"), Some(1048576));
        assert_eq!(parse_content_range_start("bytes 100-/*"), Some(100));

        // Malformed / invalid
        assert_eq!(parse_content_range_start("bytes */1000"), None);
        assert_eq!(parse_content_range_start("invalid-range"), None);
        assert_eq!(parse_content_range_start(""), None);
        assert_eq!(parse_content_range_start("bytes -500/1000"), None);
    }

    #[test]
    fn verify_sha256_match_and_mismatch() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("test.bin");

        let content = b"hello tempo whisper speech recognition";
        fs::write(&file_path, content).unwrap();

        let mut hasher = Sha256::new();
        hasher.update(content);
        let expected_hash = format!("{:x}", hasher.finalize());

        assert!(verify_sha256(&file_path, &expected_hash).is_ok());

        // Mismatch
        let bad_hash = "0000000000000000000000000000000000000000000000000000000000000000";
        assert!(verify_sha256(&file_path, bad_hash).is_err());
    }

    #[test]
    fn check_disk_space_returns_valid_value() {
        let dir = tempdir().unwrap();
        let space = check_disk_space(dir.path()).expect("disk space check failed");
        assert!(space > 0);
    }

    #[tokio::test]
    async fn model_manager_list_merges_catalog_and_custom() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().to_path_buf();

        // Put a fake catalog model on disk: whisper-tiny-Q8_0.gguf
        let cat_file = models_dir.join("whisper-tiny-Q8_0.gguf");
        fs::write(&cat_file, b"dummy gguf bytes").unwrap();

        // Put a fake custom model on disk: my-custom-model-q4_k_m.gguf
        let custom_file = models_dir.join("my-custom-model-q4_k_m.gguf");
        fs::write(&custom_file, b"custom gguf bytes").unwrap();

        let mgr = ModelManager::new(models_dir);
        let list = mgr.list().await;

        // Must include all 13 catalog models
        assert!(list.len() >= 14, "expected at least 13 catalog + 1 custom");

        let tiny = list.iter().find(|m| m.id == "whisper-tiny").expect("whisper-tiny not found");
        assert!(tiny.installed);
        assert_eq!(tiny.source, "catalog");
        assert!(!tiny.is_custom);
        assert!(tiny.path.is_some());

        let custom = list.iter().find(|m| m.filename == "my-custom-model-q4_k_m.gguf")
            .expect("custom model not found");
        assert!(custom.installed);
        assert!(custom.is_custom);
        assert_eq!(custom.source, "custom");
        assert_eq!(custom.quant, "Q4_K_M");
    }

    #[tokio::test]
    async fn resumable_bookkeeping_and_import() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().to_path_buf();
        let mgr = ModelManager::new(models_dir.clone());

        // Create a separate file to import
        let import_src = dir.path().join("external-speech-model-Q8_0.gguf");
        fs::write(&import_src, b"imported model content").unwrap();

        let imported = mgr.import_file(import_src.to_str().unwrap()).expect("import failed");
        assert_eq!(imported.filename, "external-speech-model-Q8_0.gguf");
        assert!(imported.installed);
        assert!(imported.is_custom);

        // Verify it resolves in installed_path
        let resolved = mgr.installed_path(&imported.id).expect("should resolve installed path");
        assert!(resolved.is_file());

        // Test delete
        mgr.delete(&imported.id).expect("delete failed");
        assert!(mgr.installed_path(&imported.id).is_none());
    }

    #[test]
    fn test_zip_slip_rejection() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use tar::Builder;

        let dir = tempdir().unwrap();
        let archive_path = dir.path().join("malicious.tar.gz");
        let dest_dir = dir.path().join("extracted");

        // Create a tar.gz with a path traversal entry "../evil.txt"
        {
            let f = File::create(&archive_path).unwrap();
            let gz = GzEncoder::new(f, Compression::default());
            let mut tar = Builder::new(gz);

            let mut header = tar::Header::new_gnu();
            header.as_mut_bytes()[..11].copy_from_slice(b"../evil.txt");
            header.set_size(12);
            header.set_cksum();
            tar.append(&header, &b"evil payload"[..]).unwrap();
            tar.finish().unwrap();
        }

        let res = extract_archive_safe(&archive_path, &dest_dir);
        assert!(res.is_err(), "Expected zip-slip error, got: {:?}", res);
        let err_msg = res.unwrap_err();
        assert!(err_msg.contains("zip_slip"), "Error message should mention zip_slip: {}", err_msg);
        assert!(!dir.path().join("evil.txt").exists(), "Evil file should NOT be written outside target dir");
    }

    #[tokio::test]
    async fn test_no_re_download_of_installed_model() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().to_path_buf();
        let mgr = ModelManager::new(models_dir.clone());

        // Fake an installed gigaam-v3 model directory with .complete marker
        let giga_dir = models_dir.join("giga-am-v3-int8");
        fs::create_dir_all(&giga_dir).unwrap();
        fs::write(giga_dir.join(".complete"), "ok").unwrap();

        // Verify installed_path finds it
        assert!(mgr.installed_path("gigaam-v3").is_some());

        // start_download should return Ok(()) immediately without downloading
        let res = mgr.start_download("gigaam-v3", None).await;
        assert!(res.is_ok());
        assert!(!models_dir.join("giga-am-v3-int8.part").exists(), "Should not create .part file for installed model");
    }

    #[tokio::test]
    async fn foreign_hf_cache_is_ignored() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().join("models");
        // A foreign HF-style cache: must NOT leak into our model list.
        let repo = dir.path().join("hf_cache").join("models--handy-computer--nemotron-test-streaming-0.6b-gguf");
        let snap = repo.join("snapshots").join("rev123");
        fs::create_dir_all(&snap).unwrap();
        fs::write(snap.join("nemotron-test-streaming-0.6b-Q8_0.gguf"), b"fake nemotron model content").unwrap();
        // Even a catalog filename in a foreign cache must not mark the model installed.
        let tiny_repo = dir.path().join("hf_cache").join("models--handy-computer--whisper-tiny-gguf");
        let tiny_snap = tiny_repo.join("snapshots").join("rev_tiny");
        fs::create_dir_all(&tiny_snap).unwrap();
        fs::write(tiny_snap.join("whisper-tiny-Q8_0.gguf"), b"whisper tiny bytes").unwrap();

        let mgr = ModelManager::new(models_dir);
        let list = mgr.list().await;

        assert!(
            list.iter().all(|m| m.source != "detected"),
            "no model may come from foreign caches"
        );
        assert!(
            list.iter().all(|m| m.filename != "nemotron-test-streaming-0.6b-Q8_0.gguf"),
            "foreign cache file must not be listed"
        );
        let tiny = list.iter().find(|m| m.id == "whisper-tiny").expect("whisper-tiny not found");
        assert!(!tiny.installed, "foreign cache must not mark catalog model installed");
        assert!(mgr.installed_path("nemotron-test-streaming-0.6b-Q8_0").is_none());
    }

    #[tokio::test]
    async fn loaded_fields_default_to_unloaded() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().to_path_buf();
        fs::write(models_dir.join("whisper-tiny-Q8_0.gguf"), b"dummy gguf bytes").unwrap();
        fs::write(models_dir.join("my-custom-model-q4_k_m.gguf"), b"custom gguf bytes").unwrap();

        let mgr = ModelManager::new(models_dir);
        for m in mgr.list().await {
            assert!(!m.loaded, "list() must not claim loaded without engine state: {}", m.id);
            assert_eq!(m.loaded_location, None);
        }
    }

    #[tokio::test]
    async fn test_resolve_engine_catalog_whisper_model_resolves_to_whisper() {
        let dir = tempdir().unwrap();
        let mgr = ModelManager::new(dir.path().to_path_buf());
        let engine = mgr
            .resolve_engine("whisper-small")
            .await
            .expect("catalog whisper model should resolve");
        assert_eq!(engine, "whisper");
    }

    #[tokio::test]
    async fn test_resolve_engine_unknown_id_produces_error_naming_model() {
        let dir = tempdir().unwrap();
        let mgr = ModelManager::new(dir.path().to_path_buf());
        let err = mgr
            .resolve_engine("nonexistent-model-xyz-98765")
            .await
            .expect_err("unknown model id must return error");
        assert!(
            err.contains("nonexistent-model-xyz-98765"),
            "error message should name the model, got: {err}"
        );
        assert!(
            err.contains("no_model"),
            "error message should have no_model code, got: {err}"
        );
    }

    #[tokio::test]
    async fn test_real_nemotron_pipeline_end_to_end() {
        let dir = tempdir().unwrap();
        let mgr = ModelManager::new(dir.path().to_path_buf());
        let model_id = "nemotron-3.5-asr-streaming-0.6b-Q8_0";

        // Pipeline step 1: resolve model path via ModelManager
        let model_path = match mgr.installed_path(model_id) {
            Some(p) => p,
            None => {
                eprintln!("Skipping test_real_nemotron_pipeline_end_to_end: nemotron model not installed");
                return;
            }
        };

        // Pipeline step 2: resolve engine via ModelManager::resolve_engine
        let engine_name = mgr
            .resolve_engine(model_id)
            .await
            .expect("nemotron must resolve to its engine");
        assert_eq!(engine_name, "transcribecpp", "nemotron must resolve to transcribecpp");

        let wav_path = PathBuf::from(r"D:\WORK\Alarmer\.tmp\ru16k.wav");
        if !wav_path.is_file() {
            eprintln!("Skipping test_real_nemotron_pipeline_end_to_end: ru16k.wav not found");
            return;
        }

        let mut reader = hound::WavReader::open(&wav_path).expect("open test wav");
        let pcm: Vec<f32> = reader
            .samples::<i16>()
            .map(|s| s.expect("sample") as f32 / i16::MAX as f32)
            .collect();

        // Pipeline step 3: transcribe through EngineManager with resolved engine and model_path
        let engine_mgr = crate::stt::engine::EngineManager::new();
        let run_options = transcribe_cpp::RunOptions {
            language: Some("ru".to_string()),
            ..Default::default()
        };
        let result = engine_mgr
            .transcribe_samples(&engine_name, model_path, &pcm, &run_options)
            .await;
        assert!(result.is_ok(), "transcription failed: {:?}", result);
        let text = result.unwrap();
        println!("Pipeline transcribed text: {:?}", text);
        assert!(
            text.contains("Привет"),
            "expected Russian transcription, got: {:?}",
            text
        );
    }

    #[tokio::test]
    async fn download_resumable_verifies_sha256_and_falls_back_to_mirror_on_corruption() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let good_body = b"verified handy model bytes payload";
        let bad_body = b"corrupted mirror bytes payload!!!!"; // same length, wrong hash
        assert_eq!(good_body.len(), bad_body.len());

        let mut hasher = Sha256::new();
        hasher.update(good_body);
        let expected_sha = format!("{:x}", hasher.finalize());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 1024];
                let n = socket.read(&mut req_buf).await.unwrap();
                let req = String::from_utf8_lossy(&req_buf[..n]);
                let body: &[u8] = if req.starts_with("GET /bad ") {
                    bad_body
                } else {
                    good_body
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                socket.write_all(resp.as_bytes()).await.unwrap();
                socket.write_all(body).await.unwrap();
                let _ = socket.shutdown().await;
            }
        });

        let dir = tempdir().unwrap();
        let partial = dir.path().join("model.gguf.part");
        let urls = vec![
            format!("http://{addr}/bad"),
            format!("http://{addr}/good"),
        ];
        let cancel = AtomicBool::new(false);

        let outcome = download_resumable(
            &urls,
            &partial,
            Some(good_body.len() as u64),
            Some(&expected_sha),
            &cancel,
            &|_, _| {},
        )
        .await
        .expect("should fall back to good mirror after sha256 mismatch");

        assert_eq!(outcome, DownloadOutcome::Completed);
        assert_eq!(fs::read(&partial).unwrap(), good_body);
        server.await.unwrap();
    }

    #[test]
    fn progress_event_payload_always_includes_downloading_phase() {
        let prog = DownloadProgress {
            model_id: "parakeet-ultra".to_string(),
            received: 512,
            total: 1024,
            percentage: 50.0,
            speed_bps: 256.0,
            eta_secs: Some(2),
            phase: "downloading".to_string(),
            error: None,
        };
        let payload = progress_event_payload(&prog);
        assert_eq!(payload["modelId"], "parakeet-ultra");
        assert_eq!(payload["model_id"], "parakeet-ultra");
        assert_eq!(payload["phase"], "downloading");
        assert_eq!(payload["percentage"], 50.0);
    }

    #[tokio::test]
    async fn orphaned_part_file_does_not_lock_model_into_fake_downloading_state() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().to_path_buf();
        fs::create_dir_all(&models_dir).unwrap();

        let part_file = models_dir.join("whisper-tiny-Q8_0.gguf.part");
        fs::write(&part_file, b"partial-bytes-left-from-interrupted-run").unwrap();

        let mgr = ModelManager::new(models_dir.clone());
        let list = mgr.list().await;
        let tiny = list
            .iter()
            .find(|m| m.id == "whisper-tiny")
            .expect("whisper-tiny must exist in catalog");

        assert!(
            !tiny.is_downloading,
            "orphaned .part file must not report is_downloading=true without an active task"
        );
        assert!(tiny.partial_bytes > 0);

        mgr.cancel_download("whisper-tiny")
            .await
            .expect("cancel_download should succeed");
        assert!(
            !part_file.exists(),
            "cancel_download should clean up orphaned .part file"
        );
    }

    #[tokio::test]
    async fn download_resumable_reports_verifying_phase_before_completion() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let body = b"model payload with verifying phase";
        let mut hasher = Sha256::new();
        hasher.update(body);
        let expected_sha = format!("{:x}", hasher.finalize());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut req_buf = [0u8; 1024];
            let _ = socket.read(&mut req_buf).await.unwrap();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            let _ = socket.shutdown().await;
        });

        let dir = tempdir().unwrap();
        let partial = dir.path().join("model.gguf.part");
        let urls = vec![format!("http://{addr}/model.gguf")];
        let cancel = AtomicBool::new(false);
        let phases = std::sync::Mutex::new(Vec::<String>::new());

        let outcome = download_resumable_with_phase(
            &urls,
            &partial,
            Some(body.len() as u64),
            Some(&expected_sha),
            &cancel,
            &|_, _| {},
            &|phase| {
                if let Ok(mut list) = phases.lock() {
                    list.push(phase.to_string());
                }
            },
        )
        .await
        .expect("download should succeed");

        assert_eq!(outcome, DownloadOutcome::Completed);
        assert_eq!(phases.lock().unwrap().as_slice(), &["verifying"]);
        server.await.unwrap();
    }

    #[test]
    fn first_installed_asr_model_skips_silero_vad_and_finds_catalog_or_custom() {
        let dir = tempdir().unwrap();
        let models_dir = dir.path().to_path_buf();
        fs::create_dir_all(&models_dir).unwrap();
        // Silero VAD alone must never be selected as a speech recognition model.
        fs::write(models_dir.join(SILERO_VAD_FILENAME), b"vad").unwrap();
        fs::write(models_dir.join("whisper-tiny-Q8_0.gguf.part"), b"partial").unwrap();

        let mgr = ModelManager::new(models_dir.clone());
        assert!(mgr.first_installed_asr_model().is_none());

        // Custom model is found when no catalog model is installed.
        let custom = models_dir.join("custom-asr-q8_0.gguf");
        fs::write(&custom, b"gguf").unwrap();
        let found_custom = mgr.first_installed_asr_model().expect("custom model should be found");
        assert_eq!(found_custom.0, "custom-asr-q8_0");
        assert_eq!(found_custom.1, custom);

        // Catalog model takes precedence when installed.
        let catalog_file = models_dir.join("whisper-tiny-Q8_0.gguf");
        fs::write(&catalog_file, b"gguf").unwrap();
        let found_cat = mgr.first_installed_asr_model().expect("catalog model should be found");
        assert_eq!(found_cat.0, "whisper-tiny");
        assert_eq!(found_cat.1, catalog_file);
    }
}
