//! Dynamic cross-platform hardware profiler and 1-click local CUA (Computer Use)
//! model manager for Tempo Live Agent.
//!
//! Zero hardcoding to any single machine:
//! - Inspects CPU cores, total/free RAM, free disk space, discrete/integrated GPUs
//!   and real 64-bit VRAM (avoiding the 4 GB WMI uint32 cap on Windows).
//! - Scores a curated catalog of free Apache-2.0 / open-weights Vision/GUI models
//!   against the user's actual machine and picks the optimal tier (including a
//!   zero-download OS-Native tier for low-RAM / CPU-only laptops).
//! - Detects, starts, or installs the local Ollama runtime, streams model downloads
//!   with live progress & cancellation, checks disk space beforehand, and applies
//!   the selected profile directly to `LiveSettings`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

pub const OLLAMA_API_BASE: &str = "http://127.0.0.1:11434";
pub const OLLAMA_OPENAI_BASE: &str = "http://127.0.0.1:11434/v1";
pub const LMSTUDIO_OPENAI_BASE: &str = "http://127.0.0.1:1234/v1";
pub const LLAMA_SERVER_OPENAI_BASE: &str = "http://127.0.0.1:11435/v1";
pub const LOCAL_CUA_PROGRESS_EVENT: &str = "live://local-cua-progress";

static PULL_CANCEL: LazyLock<Arc<AtomicBool>> = LazyLock::new(|| Arc::new(AtomicBool::new(false)));

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityTier {
    CpuOnly,
    EntryGpu,
    MidGpu,
    HighGpu,
    EnthusiastGpu,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompatibilityVerdict {
    Recommended,
    Compatible,
    CpuFallback,
    InsufficientDisk,
    InsufficientMemory,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub name: String,
    pub vendor: String,
    pub backend: String,
    pub vram_total_mb: u64,
    pub vram_free_mb: u64,
    pub is_discrete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HardwareProfile {
    pub os: String,
    pub arch: String,
    pub cpu_cores: usize,
    pub ram_total_mb: u64,
    pub ram_available_mb: u64,
    pub disk_free_mb: u64,
    pub gpus: Vec<GpuInfo>,
    pub best_gpu_name: Option<String>,
    pub best_backend: String,
    pub effective_vram_mb: u64,
    pub capability_tier: CapabilityTier,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub ollama_installed: bool,
    pub ollama_running: bool,
    pub ollama_binary_path: Option<String>,
    pub ollama_installed_models: Vec<String>,
    pub lmstudio_running: bool,
    pub llama_server_running: bool,
    pub active_endpoint: Option<String>,
    pub ollama_download_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalCuaModelStatus {
    pub id: String,
    pub ollama_tag: String,
    pub name: String,
    pub parameters: String,
    pub description_ru: String,
    pub min_vram_mb: u64,
    pub recommended_vram_mb: u64,
    pub min_ram_mb: u64,
    pub disk_mb: u64,
    pub supports_vision: bool,
    pub supports_no_think: bool,
    pub is_virtual_os_native: bool,
    pub installed: bool,
    pub verdict: CompatibilityVerdict,
    pub verdict_reason_ru: String,
    pub estimated_latency_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalCuaProbeReport {
    pub hardware: HardwareProfile,
    pub runtime: RuntimeStatus,
    pub models: Vec<LocalCuaModelStatus>,
    pub recommended_model_id: String,
    pub recommended_role: String,
    pub summary_ru: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCuaProgressEvent {
    pub model_id: String,
    pub phase: String, // "runtime" | "downloading" | "verifying" | "ready" | "cancelled" | "error"
    pub status: String,
    pub completed_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub error: Option<String>,
}

/// Live HuggingFace Hub GGUF model option scored dynamically against the user's hardware.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HfGgufModelOption {
    pub repo_id: String,
    pub ollama_pull_ref: String,
    pub quant: String,
    pub available_quants: Vec<String>,
    pub has_mmproj: bool,
    pub downloads: u64,
    pub likes: u64,
    pub estimated_params_b: f32,
    pub estimated_vram_mb: u64,
    pub estimated_disk_mb: u64,
    pub installed: bool,
    pub verdict: CompatibilityVerdict,
    pub verdict_reason_ru: String,
}

struct CatalogEntry {
    id: &'static str,
    ollama_tag: &'static str,
    name: &'static str,
    parameters: &'static str,
    description_ru: &'static str,
    min_vram_mb: u64,
    recommended_vram_mb: u64,
    min_ram_mb: u64,
    disk_mb: u64,
    supports_vision: bool,
    supports_no_think: bool,
    is_virtual_os_native: bool,
    gpu_latency_ms: u32,
    cpu_latency_ms: u32,
    quality_rank: u8,
}

const LOCAL_CUA_CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        id: "qwen3-vl:8b",
        ollama_tag: "qwen3-vl:8b",
        name: "Qwen3-VL 8B (Pro Local CUA)",
        parameters: "8B · Q4",
        description_ru: "Максимальная точность кликов, RU/EN интерфейсов и сложной навигации. Поддерживает быстрый режим без thinking.",
        min_vram_mb: 7_800,
        recommended_vram_mb: 10_500,
        min_ram_mb: 15_000,
        disk_mb: 6_100,
        supports_vision: true,
        supports_no_think: true,
        is_virtual_os_native: false,
        gpu_latency_ms: 360,
        cpu_latency_ms: 3200,
        quality_rank: 95,
    },
    CatalogEntry {
        id: "qwen2.5vl:7b",
        ollama_tag: "qwen2.5vl:7b",
        name: "Qwen2.5-VL 7B (Точный Grounder)",
        parameters: "7B · Q4",
        description_ru: "Проверенная модель для точного наведения на иконки, мелкие кнопки и формы без скрытого thinking.",
        min_vram_mb: 6_800,
        recommended_vram_mb: 8_500,
        min_ram_mb: 14_000,
        disk_mb: 5_600,
        supports_vision: true,
        supports_no_think: false,
        is_virtual_os_native: false,
        gpu_latency_ms: 320,
        cpu_latency_ms: 2800,
        quality_rank: 88,
    },
    CatalogEntry {
        id: "qwen3-vl:4b",
        ollama_tag: "qwen3-vl:4b",
        name: "Qwen3-VL 4B (Быстрый универсал)",
        parameters: "4B · Q4",
        description_ru: "Отличный баланс скорости и качества: мгновенные клики, сильный русский/английский OCR и низкое потребление VRAM.",
        min_vram_mb: 4_200,
        recommended_vram_mb: 5_800,
        min_ram_mb: 8_000,
        disk_mb: 3_300,
        supports_vision: true,
        supports_no_think: true,
        is_virtual_os_native: false,
        gpu_latency_ms: 210,
        cpu_latency_ms: 1500,
        quality_rank: 82,
    },
    CatalogEntry {
        id: "qwen3-vl:2b",
        ollama_tag: "qwen3-vl:2b",
        name: "Qwen3-VL 2B (Сверхлёгкий)",
        parameters: "2B · Q4",
        description_ru: "Минимальные требования к GPU/RAM (подойдёт для ноутбуков с 4 ГБ VRAM или запуска на CPU).",
        min_vram_mb: 2_600,
        recommended_vram_mb: 3_600,
        min_ram_mb: 6_000,
        disk_mb: 1_900,
        supports_vision: true,
        supports_no_think: true,
        is_virtual_os_native: false,
        gpu_latency_ms: 140,
        cpu_latency_ms: 850,
        quality_rank: 68,
    },
    CatalogEntry {
        id: "os-native-zero-gpu",
        ollama_tag: "",
        name: "OS-Native + SkyCUA-lite (0 ГБ скачивания)",
        parameters: "0 МБ · CPU",
        description_ru: "Максимальное ускорение без локальной нейросети: быстрые команды (<15 мс), UIA, WinRT OCR, Set-of-Mark и браузерный CDP.",
        min_vram_mb: 0,
        recommended_vram_mb: 0,
        min_ram_mb: 2_000,
        disk_mb: 0,
        supports_vision: false,
        supports_no_think: true,
        is_virtual_os_native: true,
        gpu_latency_ms: 60,
        cpu_latency_ms: 60,
        quality_rank: 50,
    },
];

// ---------------------------------------------------------------------------
// Cross-platform hardware detection
// ---------------------------------------------------------------------------

fn detect_ram_mb() -> (u64, u64) {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        }
        let mut status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok != 0 {
            return (
                status.ull_total_phys / (1024 * 1024),
                status.ull_avail_phys / (1024 * 1024),
            );
        }
        (0, 0)
    }

    #[cfg(target_os = "linux")]
    {
        let content = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let mut total_kb = 0u64;
        let mut avail_kb = 0u64;
        for line in content.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                total_kb = rest
                    .split_whitespace()
                    .next()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
            } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
                avail_kb = rest
                    .split_whitespace()
                    .next()
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);
            }
        }
        (total_kb / 1024, avail_kb / 1024)
    }

    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok();
        let total_mb = out
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().parse::<u64>().ok())
            .map(|b| b / (1024 * 1024))
            .unwrap_or(0);
        // Conservative available estimate on macOS
        (total_mb, total_mb / 2)
    }

    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        (0, 0)
    }
}

fn infer_vendor(name: &str) -> &'static str {
    let low = name.to_ascii_lowercase();
    if low.contains("nvidia") || low.contains("geforce") || low.contains("rtx") || low.contains("gtx") || low.contains("quadro") || low.contains("tesla") {
        "nvidia"
    } else if low.contains("amd") || low.contains("radeon") || low.contains("rx ") {
        "amd"
    } else if low.contains("apple") || low.contains("m1") || low.contains("m2") || low.contains("m3") || low.contains("m4") {
        "apple"
    } else if low.contains("intel") || low.contains("arc") || low.contains("iris") || low.contains("uhd") {
        "intel"
    } else {
        "other"
    }
}

fn hidden_command(program: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Parses CSV lines from `nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits`.
pub fn parse_nvidia_smi_csv(stdout: &str) -> Vec<GpuInfo> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.split(',').map(str::trim).collect();
        if parts.len() < 3 {
            continue;
        }
        let name = parts[0].to_string();
        let total_mb = parts[1].parse::<u64>().unwrap_or(0);
        let free_mb = parts[2].parse::<u64>().unwrap_or(0);
        if name.is_empty() || total_mb == 0 {
            continue;
        }
        out.push(GpuInfo {
            name,
            vendor: "nvidia".into(),
            backend: "cuda".into(),
            vram_total_mb: total_mb,
            vram_free_mb: free_mb,
            is_discrete: true,
        });
    }
    out
}

fn detect_nvidia_gpus() -> Vec<GpuInfo> {
    let output = hidden_command("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total,memory.free",
            "--format=csv,noheader,nounits",
        ])
        .output();
    match output {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            parse_nvidia_smi_csv(&text)
        }
        _ => Vec::new(),
    }
}

fn detect_gpus(ram_total_mb: u64) -> Vec<GpuInfo> {
    let mut gpus = detect_nvidia_gpus();

    // Merge devices discovered by transcribe-cpp (Vulkan / Metal / CUDA / ROCm)
    for acc in crate::stt::accel::accelerators() {
        if acc.is_cpu {
            continue;
        }
        let total_mb = acc.memory_total / (1024 * 1024);
        let free_mb = acc.memory_free / (1024 * 1024);
        let dup = gpus.iter().any(|g| {
            g.name.eq_ignore_ascii_case(&acc.name)
                || (g.vendor == "nvidia" && infer_vendor(&acc.name) == "nvidia" && g.vram_total_mb.abs_diff(total_mb) < 512)
        });
        if dup {
            continue;
        }
        let vendor = infer_vendor(&acc.name).to_string();
        let backend = if acc.kind.to_ascii_lowercase().contains("cuda") {
            "cuda"
        } else if acc.kind.to_ascii_lowercase().contains("metal") || vendor == "apple" {
            "metal"
        } else if acc.kind.to_ascii_lowercase().contains("vulkan") {
            "vulkan"
        } else if acc.kind.to_ascii_lowercase().contains("rocm") || acc.kind.to_ascii_lowercase().contains("hip") {
            "rocm"
        } else {
            "gpu"
        }
        .to_string();
        let is_discrete = acc.device_type != "igpu";
        gpus.push(GpuInfo {
            name: acc.name,
            vendor,
            backend,
            vram_total_mb: total_mb,
            vram_free_mb: free_mb,
            is_discrete,
        });
    }

    // Apple Silicon unified memory fallback when no explicit GPU VRAM was enumerated
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    if gpus.is_empty() && ram_total_mb >= 8_000 {
        let unified_budget = (ram_total_mb * 65) / 100;
        gpus.push(GpuInfo {
            name: "Apple Silicon Unified GPU".into(),
            vendor: "apple".into(),
            backend: "metal".into(),
            vram_total_mb: unified_budget,
            vram_free_mb: unified_budget / 2,
            is_discrete: true,
        });
    }

    // Windows 64-bit registry fallback for AMD/Intel GPUs (avoids WMI's broken 4 GB uint32 cap)
    #[cfg(windows)]
    if gpus.is_empty() {
        let ps = hidden_command("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | ForEach-Object { $n = $_.DriverDesc; $m = $_.'HardwareInformation.qwMemorySize'; if ($n -and $m -gt 0) { \"$n|$([math]::Floor($m / 1MB))\" } }",
            ])
            .output();
        if let Ok(out) = ps {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    let Some((name_raw, mb_raw)) = line.split_once('|') else { continue };
                    let name = name_raw.trim().to_string();
                    let mb = mb_raw.trim().parse::<u64>().unwrap_or(0);
                    if name.is_empty() || mb < 512 {
                        continue;
                    }
                    let vendor = infer_vendor(&name);
                    let backend = match vendor {
                        "nvidia" => "cuda",
                        "amd" | "intel" => "vulkan",
                        _ => "gpu",
                    };
                    let is_discrete = !(name.to_ascii_lowercase().contains("uhd")
                        || name.to_ascii_lowercase().contains("iris")
                        || name.to_ascii_lowercase().contains("radeon(tm) graphics"));
                    gpus.push(GpuInfo {
                        name,
                        vendor: vendor.into(),
                        backend: backend.into(),
                        vram_total_mb: mb,
                        vram_free_mb: mb,
                        is_discrete,
                    });
                }
            }
        }
    }

    let _ = ram_total_mb;
    gpus.sort_by(|a, b| {
        b.is_discrete
            .cmp(&a.is_discrete)
            .then_with(|| b.vram_total_mb.cmp(&a.vram_total_mb))
    });
    gpus
}

pub fn classify_capability_tier(effective_vram_mb: u64) -> CapabilityTier {
    if effective_vram_mb >= 20_000 {
        CapabilityTier::EnthusiastGpu
    } else if effective_vram_mb >= 11_500 {
        CapabilityTier::HighGpu
    } else if effective_vram_mb >= 7_500 {
        CapabilityTier::MidGpu
    } else if effective_vram_mb >= 3_500 {
        CapabilityTier::EntryGpu
    } else {
        CapabilityTier::CpuOnly
    }
}

pub fn probe_hardware(storage_hint: &Path) -> HardwareProfile {
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let (ram_total_mb, ram_available_mb) = detect_ram_mb();
    let disk_free_mb = crate::stt::models::check_disk_space(storage_hint)
        .map(|b| if b == u64::MAX { 0 } else { b / (1024 * 1024) })
        .unwrap_or(0);
    let gpus = detect_gpus(ram_total_mb);
    let best = gpus.first();
    let effective_vram_mb = best.map(|g| g.vram_total_mb).unwrap_or(0);
    let best_gpu_name = best.map(|g| g.name.clone());
    let best_backend = best
        .map(|g| g.backend.clone())
        .unwrap_or_else(|| "cpu".to_string());
    let capability_tier = classify_capability_tier(effective_vram_mb);

    HardwareProfile {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        cpu_cores,
        ram_total_mb,
        ram_available_mb,
        disk_free_mb,
        gpus,
        best_gpu_name,
        best_backend,
        effective_vram_mb,
        capability_tier,
    }
}

// ---------------------------------------------------------------------------
// Dynamic recommendation scoring (pure, 100% unit-testable for any hardware)
// ---------------------------------------------------------------------------

pub fn evaluate_catalog(
    hw: &HardwareProfile,
    installed_tags: &[String],
) -> (Vec<LocalCuaModelStatus>, String, String, String) {
    let is_installed = |tag: &str| -> bool {
        if tag.is_empty() {
            return true;
        }
        let target = tag.to_ascii_lowercase();
        installed_tags.iter().any(|t| {
            let low = t.trim().to_ascii_lowercase();
            low == target || low.starts_with(&format!("{target}:")) || low == format!("{target}-instruct")
        })
    };

    // Pass 1: score every catalog entry against the actual hardware
    let mut best_local_idx: Option<usize> = None;
    let mut best_local_rank: u8 = 0;

    let mut statuses: Vec<LocalCuaModelStatus> = Vec::with_capacity(LOCAL_CUA_CATALOG.len());

    for (idx, entry) in LOCAL_CUA_CATALOG.iter().enumerate() {
        let installed = is_installed(entry.ollama_tag);
        if entry.is_virtual_os_native {
            statuses.push(LocalCuaModelStatus {
                id: entry.id.into(),
                ollama_tag: String::new(),
                name: entry.name.into(),
                parameters: entry.parameters.into(),
                description_ru: entry.description_ru.into(),
                min_vram_mb: 0,
                recommended_vram_mb: 0,
                min_ram_mb: entry.min_ram_mb,
                disk_mb: 0,
                supports_vision: false,
                supports_no_think: true,
                is_virtual_os_native: true,
                installed: true,
                verdict: CompatibilityVerdict::Compatible,
                verdict_reason_ru: "Работает мгновенно на любом ПК без загрузки моделей".into(),
                estimated_latency_ms: entry.cpu_latency_ms,
            });
            continue;
        }

        let need_disk_mb = entry.disk_mb + 1_024; // 1 GB safety headroom
        let disk_ok = installed || hw.disk_free_mb == 0 || hw.disk_free_mb >= need_disk_mb;
        let vram_fits_rec = hw.effective_vram_mb >= entry.recommended_vram_mb;
        let vram_fits_min = hw.effective_vram_mb >= entry.min_vram_mb;
        let ram_ok = hw.ram_total_mb == 0 || hw.ram_total_mb >= entry.min_ram_mb;

        let (verdict, reason, est_ms) = if !disk_ok {
            (
                CompatibilityVerdict::InsufficientDisk,
                format!(
                    "Нужно ~{:.1} ГБ свободно на диске (доступно {:.1} ГБ)",
                    need_disk_mb as f64 / 1024.0,
                    hw.disk_free_mb as f64 / 1024.0
                ),
                entry.gpu_latency_ms,
            )
        } else if vram_fits_rec && ram_ok {
            if entry.quality_rank > best_local_rank {
                best_local_rank = entry.quality_rank;
                best_local_idx = Some(idx);
            }
            (
                CompatibilityVerdict::Compatible,
                format!(
                    "Полностью помещается в VRAM ({:.1} ГБ доступно)",
                    hw.effective_vram_mb as f64 / 1024.0
                ),
                entry.gpu_latency_ms,
            )
        } else if vram_fits_min && ram_ok {
            if best_local_idx.is_none() && entry.quality_rank > best_local_rank {
                best_local_rank = entry.quality_rank;
                best_local_idx = Some(idx);
            }
            (
                CompatibilityVerdict::Compatible,
                format!(
                    "Поместится в VRAM впритык ({:.1} ГБ)",
                    hw.effective_vram_mb as f64 / 1024.0
                ),
                (entry.gpu_latency_ms as f32 * 1.25) as u32,
            )
        } else if ram_ok && hw.ram_total_mb >= entry.min_ram_mb + 2_000 && entry.disk_mb <= 3_500 {
            (
                CompatibilityVerdict::CpuFallback,
                "Запустится на CPU/RAM (медленнее GPU, подходит для редких визуальных шагов)".into(),
                entry.cpu_latency_ms,
            )
        } else {
            (
                CompatibilityVerdict::InsufficientMemory,
                format!(
                    "Требуется GPU от {:.1} ГБ VRAM и {:.0} ГБ RAM",
                    entry.min_vram_mb as f64 / 1024.0,
                    entry.min_ram_mb as f64 / 1024.0
                ),
                entry.cpu_latency_ms,
            )
        };

        statuses.push(LocalCuaModelStatus {
            id: entry.id.into(),
            ollama_tag: entry.ollama_tag.into(),
            name: entry.name.into(),
            parameters: entry.parameters.into(),
            description_ru: entry.description_ru.into(),
            min_vram_mb: entry.min_vram_mb,
            recommended_vram_mb: entry.recommended_vram_mb,
            min_ram_mb: entry.min_ram_mb,
            disk_mb: entry.disk_mb,
            supports_vision: entry.supports_vision,
            supports_no_think: entry.supports_no_think,
            is_virtual_os_native: false,
            installed,
            verdict,
            verdict_reason_ru: reason,
            estimated_latency_ms: est_ms,
        });
    }

    // Mark the single winning recommendation dynamically
    let (rec_id, rec_role, summary) = if let Some(win_idx) = best_local_idx {
        statuses[win_idx].verdict = CompatibilityVerdict::Recommended;
        statuses[win_idx].verdict_reason_ru = format!(
            "Оптимально для вашего GPU ({}, {:.1} ГБ VRAM)",
            hw.best_gpu_name.as_deref().unwrap_or("GPU"),
            hw.effective_vram_mb as f64 / 1024.0
        );
        let m = &statuses[win_idx];
        let summary = format!(
            "Обнаружен {} ({:.1} ГБ VRAM, {:.0} ГБ RAM). Рекомендуем локальную {} (~{} мс/шаг, 0 ₽) в связке с UIA/OCR/SoM.",
            hw.best_gpu_name.as_deref().unwrap_or("GPU"),
            hw.effective_vram_mb as f64 / 1024.0,
            hw.ram_total_mb as f64 / 1024.0,
            m.name,
            m.estimated_latency_ms
        );
        (m.id.clone(), "tier1_fast".to_string(), summary)
    } else {
        // No GPU with enough VRAM -> recommend zero-download OS-Native + SkyCUA-lite
        if let Some(os_item) = statuses.iter_mut().find(|m| m.is_virtual_os_native) {
            os_item.verdict = CompatibilityVerdict::Recommended;
            os_item.verdict_reason_ru =
                "Лучший бесплатный режим для ПК без мощной дискретной GPU".into();
        }
        let summary = format!(
            "Дискретный GPU с ≥3.5 ГБ VRAM не обнаружен (RAM {:.0} ГБ, ядер CPU: {}). Рекомендуем бесплатный режим OS-Native + SkyCUA-lite (UIA, WinRT OCR, SoM, CDP и no-think без скачивания тяжёлых моделей).",
            hw.ram_total_mb as f64 / 1024.0,
            hw.cpu_cores
        );
        ("os-native-zero-gpu".to_string(), "os_native_only".to_string(), summary)
    };

    (statuses, rec_id, rec_role, summary)
}

// ---------------------------------------------------------------------------
// Local runtime discovery (Ollama / LM Studio / llama-server)
// ---------------------------------------------------------------------------

fn find_ollama_binary() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let candidate = PathBuf::from(local)
                .join("Programs")
                .join("Ollama")
                .join("ollama.exe");
            if candidate.exists() {
                return Some(candidate);
            }
        }
        if let Ok(out) = hidden_command("where").arg("ollama").output() {
            if out.status.success() {
                if let Some(first) = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                {
                    let p = PathBuf::from(first);
                    if p.exists() {
                        return Some(p);
                    }
                }
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        for p in ["/usr/local/bin/ollama", "/opt/homebrew/bin/ollama", "/usr/bin/ollama"] {
            let pb = PathBuf::from(p);
            if pb.exists() {
                return Some(pb);
            }
        }
        if let Ok(out) = hidden_command("which").arg("ollama").output() {
            if out.status.success() {
                let first = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !first.is_empty() {
                    return Some(PathBuf::from(first));
                }
            }
        }
        None
    }
}

fn ollama_installer_url() -> String {
    #[cfg(windows)]
    {
        "https://ollama.com/download/OllamaSetup.exe".to_string()
    }
    #[cfg(target_os = "macos")]
    {
        "https://ollama.com/download/Ollama-darwin.zip".to_string()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        "https://ollama.com/download/linux".to_string()
    }
}

async fn probe_ollama_tags(client: &reqwest::Client) -> Option<Vec<String>> {
    let resp = client
        .get(format!("{OLLAMA_API_BASE}/api/tags"))
        .timeout(Duration::from_millis(450))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;
    let models = val
        .get("models")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| m.get("name").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    Some(models)
}

async fn probe_openai_health(client: &reqwest::Client, base_v1: &str) -> bool {
    client
        .get(format!("{base_v1}/models"))
        .timeout(Duration::from_millis(350))
        .send()
        .await
        .is_ok_and(|r| r.status().is_success())
}

pub async fn probe_runtime() -> RuntimeStatus {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap_or_default();
    let binary = find_ollama_binary();
    let (ollama_tags, lmstudio_running, llama_server_running) = tokio::join!(
        probe_ollama_tags(&client),
        probe_openai_health(&client, LMSTUDIO_OPENAI_BASE),
        probe_openai_health(&client, LLAMA_SERVER_OPENAI_BASE),
    );
    let ollama_running = ollama_tags.is_some();
    let ollama_installed = binary.is_some() || ollama_running;
    let active_endpoint = if ollama_running {
        Some(OLLAMA_OPENAI_BASE.to_string())
    } else if llama_server_running {
        Some(LLAMA_SERVER_OPENAI_BASE.to_string())
    } else if lmstudio_running {
        Some(LMSTUDIO_OPENAI_BASE.to_string())
    } else {
        None
    };

    RuntimeStatus {
        ollama_installed,
        ollama_running,
        ollama_binary_path: binary.map(|p| p.to_string_lossy().to_string()),
        ollama_installed_models: ollama_tags.unwrap_or_default(),
        lmstudio_running,
        llama_server_running,
        active_endpoint,
        ollama_download_url: ollama_installer_url(),
    }
}

pub async fn build_probe_report(storage_hint: PathBuf) -> LocalCuaProbeReport {
    let hw_task = tokio::task::spawn_blocking(move || probe_hardware(&storage_hint));
    let (hw_res, runtime) = tokio::join!(hw_task, probe_runtime());
    let hardware = hw_res.unwrap_or_else(|_| HardwareProfile {
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        cpu_cores: 4,
        ram_total_mb: 0,
        ram_available_mb: 0,
        disk_free_mb: 0,
        gpus: Vec::new(),
        best_gpu_name: None,
        best_backend: "cpu".into(),
        effective_vram_mb: 0,
        capability_tier: CapabilityTier::CpuOnly,
    });
    let (models, recommended_model_id, recommended_role, summary_ru) =
        evaluate_catalog(&hardware, &runtime.ollama_installed_models);

    LocalCuaProbeReport {
        hardware,
        runtime,
        models,
        recommended_model_id,
        recommended_role,
        summary_ru,
    }
}

// ---------------------------------------------------------------------------
// Runtime startup / installation & streaming model pull
// ---------------------------------------------------------------------------

fn emit_progress(app: &AppHandle, ev: LocalCuaProgressEvent) {
    let _ = app.emit(LOCAL_CUA_PROGRESS_EVENT, ev);
}

pub fn cancel_active_pull() {
    PULL_CANCEL.store(true, Ordering::SeqCst);
}

/// Ensures the local Ollama runtime is running; if installed, starts `ollama serve`
/// silently in the background. If not installed on Windows, downloads the official
/// installer with live progress and launches it.
pub async fn ensure_runtime_ready(app: &AppHandle) -> Result<RuntimeStatus, String> {
    let current = probe_runtime().await;
    if current.ollama_running {
        return Ok(current);
    }

    if let Some(bin) = find_ollama_binary() {
        emit_progress(
            app,
            LocalCuaProgressEvent {
                model_id: "ollama".into(),
                phase: "runtime".into(),
                status: "Запуск локального движка Ollama…".into(),
                completed_bytes: 0,
                total_bytes: 0,
                percent: 0.0,
                error: None,
            },
        );
        let mut cmd = hidden_command(&bin.to_string_lossy());
        cmd.arg("serve")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        cmd.spawn()
            .map_err(|e| format!("ollama_spawn_failed: {e}"))?;

        let client = reqwest::Client::new();
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if probe_ollama_tags(&client).await.is_some() {
                let updated = probe_runtime().await;
                emit_progress(
                    app,
                    LocalCuaProgressEvent {
                        model_id: "ollama".into(),
                        phase: "ready".into(),
                        status: "Ollama запущен и готов".into(),
                        completed_bytes: 100,
                        total_bytes: 100,
                        percent: 100.0,
                        error: None,
                    },
                );
                return Ok(updated);
            }
        }
        return Err("ollama_start_timeout".into());
    }

    // Not installed yet — Windows automatic download + silent/guided install
    #[cfg(windows)]
    {
        PULL_CANCEL.store(false, Ordering::SeqCst);
        emit_progress(
            app,
            LocalCuaProgressEvent {
                model_id: "ollama".into(),
                phase: "runtime".into(),
                status: "Скачивание установщика Ollama…".into(),
                completed_bytes: 0,
                total_bytes: 0,
                percent: 0.0,
                error: None,
            },
        );
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("http_client_error: {e}"))?;
        let resp = client
            .get(ollama_installer_url())
            .send()
            .await
            .map_err(|e| format!("ollama_download_failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("ollama_download_http_{}", resp.status().as_u16()));
        }
        let total = resp.content_length().unwrap_or(0);
        let tmp_path = std::env::temp_dir().join("Tempo-OllamaSetup.exe");
        let mut file = std::fs::File::create(&tmp_path)
            .map_err(|e| format!("ollama_temp_file_error: {e}"))?;
        let mut stream = resp.bytes_stream();
        let mut received: u64 = 0;
        let mut last_emit = Instant::now();
        while let Some(chunk) = stream.next().await {
            if PULL_CANCEL.load(Ordering::SeqCst) {
                let _ = std::fs::remove_file(&tmp_path);
                emit_progress(
                    app,
                    LocalCuaProgressEvent {
                        model_id: "ollama".into(),
                        phase: "cancelled".into(),
                        status: "Установка отменена".into(),
                        completed_bytes: received,
                        total_bytes: total,
                        percent: 0.0,
                        error: None,
                    },
                );
                return Err("cancelled".into());
            }
            let bytes = chunk.map_err(|e| format!("ollama_stream_error: {e}"))?;
            use std::io::Write;
            file.write_all(&bytes)
                .map_err(|e| format!("ollama_write_error: {e}"))?;
            received += bytes.len() as u64;
            if last_emit.elapsed() >= Duration::from_millis(120) {
                let pct = if total > 0 {
                    (received as f64 / total as f64 * 100.0).min(99.0)
                } else {
                    0.0
                };
                emit_progress(
                    app,
                    LocalCuaProgressEvent {
                        model_id: "ollama".into(),
                        phase: "downloading".into(),
                        status: "Скачивание Ollama…".into(),
                        completed_bytes: received,
                        total_bytes: total,
                        percent: pct,
                        error: None,
                    },
                );
                last_emit = Instant::now();
            }
        }
        drop(file);

        emit_progress(
            app,
            LocalCuaProgressEvent {
                model_id: "ollama".into(),
                phase: "runtime".into(),
                status: "Установка Ollama (тихий режим)…".into(),
                completed_bytes: received,
                total_bytes: total,
                percent: 99.0,
                error: None,
            },
        );
        let tmp_clone = tmp_path.clone();
        let status = tokio::task::spawn_blocking(move || {
            hidden_command(&tmp_clone.to_string_lossy())
                .args(["/VERYSILENT", "/NORESTART"])
                .status()
        })
        .await
        .map_err(|_| "ollama_install_panicked".to_string())?
        .map_err(|e| format!("ollama_install_exec_failed: {e}"))?;
        let _ = std::fs::remove_file(&tmp_path);
        if !status.success() {
            return Err(format!("ollama_installer_exit_{:?}", status.code()));
        }

        // Wait for freshly installed Ollama service (or spawn `ollama serve`)
        if let Some(bin) = find_ollama_binary() {
            let mut cmd = hidden_command(&bin.to_string_lossy());
            cmd.arg("serve")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            let _ = cmd.spawn();
        }
        let check_client = reqwest::Client::new();
        for _ in 0..25 {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if probe_ollama_tags(&check_client).await.is_some() {
                let ready = probe_runtime().await;
                emit_progress(
                    app,
                    LocalCuaProgressEvent {
                        model_id: "ollama".into(),
                        phase: "ready".into(),
                        status: "Ollama установлен и готов".into(),
                        completed_bytes: 100,
                        total_bytes: 100,
                        percent: 100.0,
                        error: None,
                    },
                );
                return Ok(ready);
            }
        }
        Err("ollama_post_install_not_ready".into())
    }

    #[cfg(not(windows))]
    {
        Err(format!(
            "ollama_not_installed: установите Ollama с {}",
            ollama_installer_url()
        ))
    }
}

/// Pulls a local vision/CUA model via Ollama's streaming `/api/pull` endpoint,
/// checking free disk space first and emitting live progress events to the UI.
pub async fn pull_local_model(
    app: &AppHandle,
    model_id: &str,
    storage_hint: &Path,
) -> Result<(), String> {
    let trimmed = model_id.trim();
    if trimmed.is_empty() || trimmed == "os-native-zero-gpu" {
        return Ok(());
    }

    // Verify free disk space against catalog entry when known
    if let Some(entry) = LOCAL_CUA_CATALOG
        .iter()
        .find(|e| e.id.eq_ignore_ascii_case(trimmed) || e.ollama_tag.eq_ignore_ascii_case(trimmed))
    {
        let free_mb = crate::stt::models::check_disk_space(storage_hint)
            .map(|b| if b == u64::MAX { u64::MAX } else { b / (1024 * 1024) })
            .unwrap_or(u64::MAX);
        let need_mb = entry.disk_mb + 1_024;
        if free_mb < need_mb {
            return Err(format!(
                "insufficient_disk_space: нужно ~{:.1} ГБ, свободно {:.1} ГБ",
                need_mb as f64 / 1024.0,
                free_mb as f64 / 1024.0
            ));
        }
    }

    // Make sure runtime is alive before pulling
    let rt = ensure_runtime_ready(app).await?;
    if !rt.ollama_running {
        return Err("ollama_not_running".into());
    }

    PULL_CANCEL.store(false, Ordering::SeqCst);
    emit_progress(
        app,
        LocalCuaProgressEvent {
            model_id: trimmed.into(),
            phase: "downloading".into(),
            status: format!("Подготовка загрузки {trimmed}…"),
            completed_bytes: 0,
            total_bytes: 0,
            percent: 0.0,
            error: None,
        },
    );

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("http_client_error: {e}"))?;
    let resp = client
        .post(format!("{OLLAMA_API_BASE}/api/pull"))
        .json(&json!({ "name": trimmed, "stream": true }))
        .send()
        .await
        .map_err(|e| format!("ollama_pull_network_error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("ollama_pull_http_{}", resp.status().as_u16()));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = String::new();
    let mut last_emit = Instant::now();
    let mut completed = 0u64;
    let mut total = 0u64;

    while let Some(chunk) = stream.next().await {
        if PULL_CANCEL.load(Ordering::SeqCst) {
            emit_progress(
                app,
                LocalCuaProgressEvent {
                    model_id: trimmed.into(),
                    phase: "cancelled".into(),
                    status: "Загрузка отменена".into(),
                    completed_bytes: completed,
                    total_bytes: total,
                    percent: 0.0,
                    error: None,
                },
            );
            return Err("cancelled".into());
        }
        let bytes = chunk.map_err(|e| format!("ollama_pull_stream_error: {e}"))?;
        buf.push_str(&String::from_utf8_lossy(&bytes));
        while let Some(nl) = buf.find('\n') {
            let line = buf[..nl].trim().to_string();
            buf.drain(..=nl);
            if line.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(err) = v.get("error").and_then(Value::as_str) {
                emit_progress(
                    app,
                    LocalCuaProgressEvent {
                        model_id: trimmed.into(),
                        phase: "error".into(),
                        status: "Ошибка загрузки".into(),
                        completed_bytes: completed,
                        total_bytes: total,
                        percent: 0.0,
                        error: Some(err.to_string()),
                    },
                );
                return Err(format!("ollama_pull_error: {err}"));
            }
            let status_txt = v
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("Загрузка…")
                .to_string();
            if let Some(t) = v.get("total").and_then(Value::as_u64) {
                if t > 0 {
                    total = t;
                }
            }
            if let Some(c) = v.get("completed").and_then(Value::as_u64) {
                completed = c;
            }
            let pct = if total > 0 {
                (completed as f64 / total as f64 * 100.0).min(100.0)
            } else if status_txt.eq_ignore_ascii_case("success") {
                100.0
            } else {
                0.0
            };
            let phase = if status_txt.eq_ignore_ascii_case("success") {
                "ready"
            } else if status_txt.to_ascii_lowercase().contains("verif") {
                "verifying"
            } else {
                "downloading"
            };
            if phase != "downloading" || last_emit.elapsed() >= Duration::from_millis(120) {
                emit_progress(
                    app,
                    LocalCuaProgressEvent {
                        model_id: trimmed.into(),
                        phase: phase.into(),
                        status: status_txt,
                        completed_bytes: completed,
                        total_bytes: total,
                        percent: pct,
                        error: None,
                    },
                );
                last_emit = Instant::now();
            }
        }
    }

    emit_progress(
        app,
        LocalCuaProgressEvent {
            model_id: trimmed.into(),
            phase: "ready".into(),
            status: format!("{trimmed} готова к работе"),
            completed_bytes: total.max(completed),
            total_bytes: total.max(completed),
            percent: 100.0,
            error: None,
        },
    );
    Ok(())
}

/// Deletes a downloaded model from local Ollama storage to free disk space.
pub async fn delete_local_model(model_id: &str) -> Result<(), String> {
    let trimmed = model_id.trim();
    if trimmed.is_empty() || trimmed == "os-native-zero-gpu" {
        return Ok(());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("http_client_error: {e}"))?;
    let resp = client
        .delete(format!("{OLLAMA_API_BASE}/api/delete"))
        .json(&json!({ "name": trimmed }))
        .send()
        .await
        .map_err(|e| format!("ollama_delete_network_error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("ollama_delete_http_{}", resp.status().as_u16()));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Live HuggingFace Hub GGUF model discovery + dynamic hardware scoring
// ---------------------------------------------------------------------------

const QUANT_PRIORITY: &[&str] = &[
    "Q4_K_M", "Q4_K_S", "IQ4_XS", "IQ4_NL", "Q5_K_M", "Q5_K_S", "Q6_K", "Q8_0", "Q3_K_M", "Q2_K",
    "BF16", "F16",
];

fn extract_quant_from_gguf(filename: &str) -> Option<String> {
    let upper = filename.to_ascii_uppercase();
    if !upper.ends_with(".GGUF") || upper.contains("MMPROJ") {
        return None;
    }
    for &q in QUANT_PRIORITY {
        if upper.contains(q) {
            return Some(q.to_string());
        }
    }
    None
}

/// Extracts approximate parameter count in billions (e.g. `4B` -> `4.0`, `7.5B` -> `7.5`)
/// from a HuggingFace repo ID such as `Qwen/Qwen3-VL-4B-Instruct-GGUF`.
pub fn estimate_params_billions(repo_id: &str) -> f32 {
    let upper = repo_id.to_ascii_uppercase();
    for token in upper.split(|c: char| !c.is_ascii_alphanumeric() && c != '.') {
        if let Some(num_str) = token.strip_suffix('B') {
            if let Ok(v) = num_str.parse::<f32>() {
                if (0.4..=250.0).contains(&v) {
                    return v;
                }
            }
        }
    }
    4.0
}

fn quant_bytes_per_param(quant: &str) -> f32 {
    let q = quant.to_ascii_uppercase();
    if q.contains("Q2") {
        0.35
    } else if q.contains("Q3") {
        0.48
    } else if q.contains("Q4") || q.contains("IQ4") {
        0.62
    } else if q.contains("Q5") {
        0.74
    } else if q.contains("Q6") {
        0.84
    } else if q.contains("Q8") {
        1.10
    } else {
        2.05
    }
}

/// Parses HuggingFace `/api/models` JSON array into dynamically hardware-scored GGUF options.
pub fn parse_hf_gguf_models(
    raw: &Value,
    hw: &HardwareProfile,
    installed_tags: &[String],
) -> Vec<HfGgufModelOption> {
    let Some(arr) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(repo_id) = item
            .get("id")
            .or_else(|| item.get("modelId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let siblings = item
            .get("siblings")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut quants: Vec<String> = Vec::new();
        let mut has_mmproj = false;
        for sib in &siblings {
            let Some(name) = sib.get("rfilename").and_then(Value::as_str) else {
                continue;
            };
            let up = name.to_ascii_uppercase();
            if up.ends_with(".GGUF") && up.contains("MMPROJ") {
                has_mmproj = true;
            }
            if let Some(q) = extract_quant_from_gguf(name) {
                if !quants.contains(&q) {
                    quants.push(q);
                }
            }
        }
        if quants.is_empty() {
            // Keep GGUF repos even when `siblings` was omitted by a lightweight response
            if !repo_id.to_ascii_lowercase().contains("gguf") {
                continue;
            }
            quants.push("Q4_K_M".into());
        }
        quants.sort_by_key(|q| {
            QUANT_PRIORITY
                .iter()
                .position(|&p| p == q.as_str())
                .unwrap_or(99)
        });
        let preferred_quant = quants[0].clone();
        let ollama_pull_ref = format!("hf.co/{repo_id}:{preferred_quant}");
        let downloads = item.get("downloads").and_then(Value::as_u64).unwrap_or(0);
        let likes = item.get("likes").and_then(Value::as_u64).unwrap_or(0);

        let params_b = estimate_params_billions(repo_id);
        let mmproj_mb: u64 = if has_mmproj || repo_id.to_ascii_lowercase().contains("vl") {
            650
        } else {
            0
        };
        let estimated_disk_mb =
            ((params_b * quant_bytes_per_param(&preferred_quant) * 1024.0).round() as u64)
                + mmproj_mb;
        let estimated_vram_mb = ((estimated_disk_mb as f32 * 1.22).round() as u64) + 512;

        let need_disk = estimated_disk_mb + 1_024;
        let installed = installed_tags.iter().any(|t| {
            let low = t.to_ascii_lowercase();
            low.contains(&repo_id.to_ascii_lowercase())
        });
        let disk_ok = installed || hw.disk_free_mb == 0 || hw.disk_free_mb >= need_disk;
        let ram_ok = hw.ram_total_mb == 0 || hw.ram_total_mb >= estimated_vram_mb + 2_048;

        let (verdict, verdict_reason_ru) = if !disk_ok {
            (
                CompatibilityVerdict::InsufficientDisk,
                format!(
                    "Нужно ~{:.1} ГБ на диске (свободно {:.1} ГБ)",
                    need_disk as f64 / 1024.0,
                    hw.disk_free_mb as f64 / 1024.0
                ),
            )
        } else if hw.effective_vram_mb >= estimated_vram_mb && ram_ok {
            (
                CompatibilityVerdict::Compatible,
                format!(
                    "Поместится в VRAM (~{:.1} ГБ нужно, доступно {:.1} ГБ)",
                    estimated_vram_mb as f64 / 1024.0,
                    hw.effective_vram_mb as f64 / 1024.0
                ),
            )
        } else if ram_ok && estimated_disk_mb <= 4_500 {
            (
                CompatibilityVerdict::CpuFallback,
                "Поместится в RAM (запуск на CPU/частичный offload)".into(),
            )
        } else {
            (
                CompatibilityVerdict::InsufficientMemory,
                format!(
                    "Нужно ~{:.1} ГБ VRAM (у вас {:.1} ГБ)",
                    estimated_vram_mb as f64 / 1024.0,
                    hw.effective_vram_mb as f64 / 1024.0
                ),
            )
        };

        out.push(HfGgufModelOption {
            repo_id: repo_id.to_string(),
            ollama_pull_ref,
            quant: preferred_quant,
            available_quants: quants,
            has_mmproj,
            downloads,
            likes,
            estimated_params_b: params_b,
            estimated_vram_mb,
            estimated_disk_mb,
            installed,
            verdict,
            verdict_reason_ru,
        });
    }
    out
}

/// Queries HuggingFace Hub for GGUF vision/CUA models and scores them against this PC's hardware.
pub async fn search_hf_gguf_models(
    query: &str,
    storage_hint: PathBuf,
) -> Result<Vec<HfGgufModelOption>, String> {
    let q = query.trim();
    let effective_q = if q.is_empty() { "Qwen3-VL" } else { q };
    let encoded = percent_encoding::utf8_percent_encode(
        effective_q,
        percent_encoding::NON_ALPHANUMERIC,
    )
    .to_string();
    let url = format!(
        "https://huggingface.co/api/models?search={encoded}&filter=gguf&sort=downloads&direction=-1&limit=16&full=true"
    );

    let hw_task = tokio::task::spawn_blocking(move || probe_hardware(&storage_hint));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("Tempo-Live-CUA/1.0")
        .build()
        .map_err(|e| format!("http_client_error: {e}"))?;

    let http_task = client.get(&url).send();
    let (hw_res, rt, resp_res) = tokio::join!(hw_task, probe_runtime(), http_task);
    let resp = resp_res.map_err(|e| format!("hf_network_error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("hf_http_{}", resp.status().as_u16()));
    }
    let val: Value = resp
        .json()
        .await
        .map_err(|e| format!("hf_parse_error: {e}"))?;
    let hw = hw_res.map_err(|_| "hw_probe_panicked".to_string())?;
    Ok(parse_hf_gguf_models(&val, &hw, &rt.ollama_installed_models))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_hw(vram_mb: u64, ram_mb: u64, disk_mb: u64, gpu_name: Option<&str>) -> HardwareProfile {
        HardwareProfile {
            os: "windows".into(),
            arch: "x86_64".into(),
            cpu_cores: 8,
            ram_total_mb: ram_mb,
            ram_available_mb: ram_mb / 2,
            disk_free_mb: disk_mb,
            gpus: gpu_name
                .map(|n| {
                    vec![GpuInfo {
                        name: n.into(),
                        vendor: infer_vendor(n).into(),
                        backend: "cuda".into(),
                        vram_total_mb: vram_mb,
                        vram_free_mb: vram_mb,
                        is_discrete: vram_mb >= 2048,
                    }]
                })
                .unwrap_or_default(),
            best_gpu_name: gpu_name.map(str::to_string),
            best_backend: if gpu_name.is_some() { "cuda".into() } else { "cpu".into() },
            effective_vram_mb: vram_mb,
            capability_tier: classify_capability_tier(vram_mb),
        }
    }

    #[test]
    fn nvidia_smi_csv_parses_real_12gb_and_multi_gpu() {
        let csv = "NVIDIA GeForce RTX 3060, 12288, 11400\nNVIDIA GeForce RTX 4090, 24564, 24000\n";
        let gpus = parse_nvidia_smi_csv(csv);
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0].name, "NVIDIA GeForce RTX 3060");
        assert_eq!(gpus[0].vram_total_mb, 12288);
        assert_eq!(gpus[1].vram_total_mb, 24564);
    }

    #[test]
    fn recommends_8b_for_12gb_gpu_4b_for_6gb_and_os_native_for_cpu_only() {
        // High GPU (12 GB VRAM, 32 GB RAM) -> Qwen3-VL 8B
        let hw12 = mock_hw(12_288, 32_768, 50_000, Some("NVIDIA GeForce RTX 3060"));
        let (models12, rec12, role12, _) = evaluate_catalog(&hw12, &[]);
        assert_eq!(rec12, "qwen3-vl:8b");
        assert_eq!(role12, "tier1_fast");
        assert_eq!(
            models12.iter().find(|m| m.id == "qwen3-vl:8b").unwrap().verdict,
            CompatibilityVerdict::Recommended
        );

        // Entry GPU (6 GB VRAM, 16 GB RAM) -> Qwen3-VL 4B
        let hw6 = mock_hw(6_144, 16_384, 30_000, Some("NVIDIA GeForce RTX 3050 Laptop"));
        let (_, rec6, role6, _) = evaluate_catalog(&hw6, &[]);
        assert_eq!(rec6, "qwen3-vl:4b");
        assert_eq!(role6, "tier1_fast");

        // CPU-only office laptop (0 VRAM, 8 GB RAM) -> OS-Native zero-download
        let hw_cpu = mock_hw(0, 8_192, 40_000, None);
        let (models_cpu, rec_cpu, role_cpu, _) = evaluate_catalog(&hw_cpu, &[]);
        assert_eq!(rec_cpu, "os-native-zero-gpu");
        assert_eq!(role_cpu, "os_native_only");
        assert_eq!(
            models_cpu.iter().find(|m| m.id == "os-native-zero-gpu").unwrap().verdict,
            CompatibilityVerdict::Recommended
        );
    }

    #[test]
    fn insufficient_disk_space_blocks_heavy_models_and_falls_back_cleanly() {
        // 12 GB GPU but only 4.5 GB free disk -> 8B (needs 7.1 GB) & 7B blocked, 4B (needs 4.3 GB) wins
        let hw = mock_hw(12_288, 32_768, 4_500, Some("NVIDIA GeForce RTX 4070"));
        let (models, rec, _, _) = evaluate_catalog(&hw, &[]);
        assert_eq!(
            models.iter().find(|m| m.id == "qwen3-vl:8b").unwrap().verdict,
            CompatibilityVerdict::InsufficientDisk
        );
        assert_eq!(rec, "qwen3-vl:4b");
    }

    #[test]
    fn hf_gguf_parser_extracts_quants_mmproj_and_scores_against_hardware() {
        let raw = json!([
            {
                "id": "Qwen/Qwen3-VL-4B-Instruct-GGUF",
                "downloads": 1250000,
                "likes": 106,
                "siblings": [
                    {"rfilename": "Qwen3VL-4B-Instruct-Q4_K_M.gguf"},
                    {"rfilename": "Qwen3VL-4B-Instruct-Q8_0.gguf"},
                    {"rfilename": "mmproj-Qwen3VL-4B-Instruct-F16.gguf"}
                ]
            },
            {
                "id": "Qwen/Qwen3-VL-32B-Instruct-GGUF",
                "downloads": 90000,
                "likes": 50,
                "siblings": [
                    {"rfilename": "Qwen3VL-32B-Instruct-Q4_K_M.gguf"}
                ]
            }
        ]);
        let hw = mock_hw(8_192, 16_384, 50_000, Some("Sample 8GB GPU"));
        let list = parse_hf_gguf_models(&raw, &hw, &[]);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].ollama_pull_ref, "hf.co/Qwen/Qwen3-VL-4B-Instruct-GGUF:Q4_K_M");
        assert!(list[0].has_mmproj);
        assert_eq!(list[0].available_quants, vec!["Q4_K_M", "Q8_0"]);
        assert_eq!(list[0].verdict, CompatibilityVerdict::Compatible);
        assert_eq!(list[1].verdict, CompatibilityVerdict::InsufficientMemory);
    }

    #[test]
    fn benchmark_fast_cua_speedups_proof() {
        use std::time::Instant;
        // 1. Real 1920x1080 desktop-like textured RGBA frame: legacy 1440px q=78 vs fast 960px q=72
        let mut rgba = image::RgbaImage::new(1920, 1080);
        for (x, y, px) in rgba.enumerate_pixels_mut() {
            let r = ((x * 3 + y) % 256) as u8;
            let g = ((x + y * 5) % 256) as u8;
            let b = (((x ^ y) * 7) % 256) as u8;
            *px = image::Rgba([r, g, b, 255]);
        }
        let raw = super::super::vision::RawCapture {
            rgba,
            monitor: super::super::vision::MonitorRect { x: 0, y: 0, w: 1920, h: 1080, scale: 1.0 },
        };

        let iters = 5u32;
        let t_old = Instant::now();
        let mut old_bytes = 0usize;
        for _ in 0..iters {
            let f = super::super::vision::raw_to_jpeg_frame(&raw).unwrap();
            old_bytes = f.jpeg.len();
        }
        let old_ms = t_old.elapsed().as_secs_f64() * 1000.0 / f64::from(iters);

        let t_new = Instant::now();
        let mut new_bytes = 0usize;
        for _ in 0..iters {
            let f = super::super::vision::raw_to_jpeg_frame_sized(
                &raw,
                super::super::vision::FAST_TIER1_MAX_LONG_EDGE,
                super::super::vision::FAST_TIER1_JPEG_QUALITY,
            )
            .unwrap();
            new_bytes = f.jpeg.len();
        }
        let new_ms = t_new.elapsed().as_secs_f64() * 1000.0 / f64::from(iters);

        // 2. Real SoM cache resolve latency (0ms click_mark lookup vs extra VLM grounding call)
        let mut cache = super::super::som::SomCache::default();
        let marks: Vec<super::super::som::SomMark> = (1..=36)
            .map(|id| super::super::som::SomMark {
                id,
                name: format!("Button {id}"),
                control_type: "Button".into(),
                automation_id: format!("btn_{id}"),
                x: (id as i32 * 25) % 1000,
                y: (id as i32 * 20) % 1000,
                w: 80,
                h: 32,
            })
            .collect();
        cache.store(super::super::som::SomSnapshot {
            epoch: 7,
            monitor: raw.monitor,
            window_title: "Bench".into(),
            marks,
            captured_at: Instant::now(),
        });
        let t_som = Instant::now();
        for _ in 0..10_000 {
            let (m, _) = cache.resolve(24, 7).unwrap();
            assert_eq!(m.id, 24);
        }
        let som_us = t_som.elapsed().as_secs_f64() * 1_000_000.0 / 10_000.0;

        // 3. Real EscalationState Tier-2 budget efficiency: with slow_plan_handoff,
        //    a 6-step recovery needs only 1 Tier-2 call instead of 3 consecutive Tier-2 calls.
        let mut esc_no_handoff = super::super::escalation::EscalationState::default();
        esc_no_handoff.activate("visual_gui_miss");
        for step in 2..=4 {
            esc_no_handoff.note_tier2_call();
            let _ = esc_no_handoff.observe_turn(step, true, false, false, false);
        }
        let mut esc_with_handoff = super::super::escalation::EscalationState::default();
        esc_with_handoff.activate("visual_gui_miss");
        esc_with_handoff.note_tier2_call();
        assert!(esc_with_handoff.install_handoff_plan(
            vec!["click Save".into(), "click Confirm".into(), "press Enter".into()],
            2
        ));
        assert!(!esc_with_handoff.active);
        assert_eq!(esc_no_handoff.total_requests, 3);
        assert_eq!(esc_with_handoff.total_requests, 1);

        // 4. Real local hardware probe on this machine
        let t_hw = Instant::now();
        let hw = probe_hardware(&std::env::temp_dir());
        let hw_ms = t_hw.elapsed().as_secs_f64() * 1000.0;

        eprintln!(
            "BENCH_PROOF: jpeg_1440_ms={old_ms:.1} jpeg_960_ms={new_ms:.1} jpeg_1440_kb={:.1} jpeg_960_kb={:.1} som_resolve_us={som_us:.2} tier2_calls_before={} tier2_calls_after={} hw_probe_ms={hw_ms:.1} gpu={:?} vram_mb={} ram_mb={}",
            old_bytes as f64 / 1024.0,
            new_bytes as f64 / 1024.0,
            esc_no_handoff.total_requests,
            esc_with_handoff.total_requests,
            hw.best_gpu_name,
            hw.effective_vram_mb,
            hw.ram_total_mb
        );

        assert!(new_bytes < old_bytes, "960px q=72 JPEG must be smaller than 1440px q=78");
        assert!(new_ms <= old_ms * 1.1, "960px encode must be at least as fast as 1440px");
        assert!(som_us < 100.0, "SoM resolve must be sub-0.1ms");
    }
}
