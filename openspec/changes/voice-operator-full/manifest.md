# Requirements manifest: voice-operator-full (T3)

Source: user brief 2026-10-27 (Phases 1–3 task text) + Wave 1 recon. Verbatim
quotes per row; oracle judges the running product against these.

## R01 — Full-duplex Gemini Live in our stack
> «Connect to the Gemini Multimodal Live API (v1alpha / v1beta WebSocket
> bidirectional stream or via our stack's native SDK/Realtime framework)»
Already substantially built (`src-tauri/src/live/`, ~5200 lines): WS session,
16kHz mic pump, 24kHz rodio playback, `interrupted` → sink flush barge-in,
1 FPS vision pump. This program hardens gaps found against the reference
repos (turn-complete deferral, interaction status, resumption normalization).

## R02 — 3-tier hybrid action router
> «Route the assistant's tool_call requests through the fastest, most
> deterministic execution path»
Tier 0 = existing Tempo modules (os.rs OsAction 13 variants, hermes.rs
gateway client, allow-listed apps). Tier 1 = NEW: stdio MCP client +
Windows-MCP/DesktopCommander-class servers as child processes. Tier 2 =
existing raw mouse/keyboard primitives (`os.rs` Click/MoveMouse/PressKeys
+ vision frame coords).

## R03 — Non-blocking async dispatcher
> «Executing a shell script, scraping a page, or clicking through windows
> MUST NEVER block the WebSocket read/write loop or freeze the voice stream»
Tool calls dispatch to background tasks; FunctionResponse re-injected on
completion; progress narration for long runs (SSE). Execution guard:
existing access levels (ask/apps/full) + confirm cards.

## R04 — Native host binding
> «Wire the module into our existing application lifecycle, configuration
> manager, and UI state store»
Control via existing 15 `live_*` Tauri commands; state via `live://`
events; config via LiveSettings + prefs; no parallel lifecycle.
