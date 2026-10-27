# Proposal: voice-operator-full

## Why
Tempo Live already holds a full-duplex Gemini session with OS tools and
Hermes delegation, but four gaps block the "universal voice operator" goal:
turn-taking is server-signal-only (no endpointing/interruption tuning),
reconnects can break on tool history, tool routing is flat (no tiers, no
grouping, no MCP), and host control lacks dynamic tool registration plus
GUI-fallback coordinates. Reference implementations (LiveKit Agents
realtime session, ADK tool/MCP model) show exactly how to close each gap
without leaving our Rust/Tauri stack.

## What changes (4 slices, T2 each)
1. **Live duplex hardening** — endpointing/interruption tunables in
   settings, bundled-field message handling, interaction-status
   TurnComplete deferral, resumption history normalization (tool calls →
   text), per-model tool behavior notes.
2. **3-tier router** — Tier 0 internal modules, Tier 1 MCP stdio client +
   server supervisor (Windows-MCP/DesktopCommander-class sidecars),
   Tier 2 GUI fallback with audited [0,1000]→DPI mapping; grouped parallel
   calls with shared group id; per-call cancel semantics.
3. **Async dispatcher** — background worker pool keyed by call id,
   FunctionResponse re-injection, progress narration reuse, execution
   guard matrix (existing access levels + auto_approve flag).
4. **Host binding** — dynamic tool register/unregister commands, silent
   context inject, mic mute toggle, cursor-feedback event coordinates,
   monitor/window switch for vision.

## Non-goals
No Python runtime in the product; no new access levels; no changes to
Hermes/cli-anything/MCP servers upstream; no STT pipeline changes.
