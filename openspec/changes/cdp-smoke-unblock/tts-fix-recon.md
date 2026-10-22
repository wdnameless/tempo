# Recon: TTS 403 fix (msedge-tts 0.4.0 → 0.4.1)

## Report

User: translator and TTS do not work. Live probe via CDP on local debug build:
- `translate_text` en→ru/auto→ru/ru→en/en→de: ALL OK (gtx free tier live).
- TranslatorPanel UI renders (`mode-tab-docs` present after `tempo:navigate`).
- `synthesize_speech` (any voice): ERR `WebSocket connect failed: tungstenite HTTP 403`.

## Root cause

Microsoft made Sec-MS-GEC v2 tokens mandatory ~Oct 10 2026 (rany2/edge-tts#490):
old `speech.platform.bing.com` + v1 token (`1-*`, 64 hex) → 403 on handshake,
while the HTTPS voice list still returns 200. Our `msedge-tts 0.4.0` hardcodes
v1 (`gen_sec_ms_gec` + `1-130.0.2849.68`, private API — no override possible).

## Fix (1 line + lockfile)

- `src-tauri/Cargo.toml`: `msedge-tts = "0.4.1"` (ships drm v2 module + `SEC_MS_GEC_VERSION = "2-155.0.4283.45"`, ported from rany2/edge-tts#492).
- `src-tauri/Cargo.lock`: 0.4.0 → 0.4.1 (sha2 0.11 dropped).
- No code changes: crate API unchanged (`connect`, `synthesize`, `get_voices_list`).

## Verification (live, CDP port 53251)

- SvetlanaNeural ru: OK 23062 bytes MP3; DmitryNeural: OK 16726; JennyNeural: OK 16342.
- Translate pairs re-verified green after rebuild (unchanged path).
- `cargo test`: 374/374. `clippy -D warnings`: clean.

## Files touched

- src-tauri/Cargo.toml, src-tauri/Cargo.lock

## Acceptance

- [x] TTS synthesizes audio live (was 403)
- [x] Translator verified working (was reported broken, found healthy)
- [x] Rust gate green
