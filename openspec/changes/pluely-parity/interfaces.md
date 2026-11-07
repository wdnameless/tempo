# Interfaces: pluely-parity

Ousterhout: narrow consumer seams, deep implementations. Clean-room: implementers MUST NOT open D:/WORK/Pluely sources; behavior source = manifest.md only.

## Shared contracts (frozen)

- Naming: `interview-pill` window label, `?window=interview-pill` route, `pill_*` commands, `Pill*` components. No `pluely` identifiers.
- Speaker tags: `me | them` on every assembled segment; dual events carry `{stream, text, final}`.
- No new npm/cargo deps without parent approval (PDF/DOCX decision lives in P5); no ports/binaries/sidecars ever.
- TTS stays OUT (user decision Oct 2026). TEMPO shell (tray/updater/autostart) untouched.
- Live loop keeps working in tab when pill closed (both render same feed store).

## Rust: pill + stealth + shortcuts (P1-rust, owner: fixer)

- `lib.rs`: `toggle_interview_pill(app, open?)` builder (transparent, decorations=false, always_on_top=true, skip_taskbar, 520x64 bar + resizable docked panel region); commands `pill_show/pill_hide/pill_set_opacity/pill_set_pinned/pill_set_stealth`; stealth via SetWindowDisplayAffinity + WS_EX_TOOLWINDOW in NEW `interview/stealth.rs` (Windows; other OS = no-op ok).
- `register_shortcuts` += 10 bindings (Ctrl+\, Esc-contextual, Ctrl+Shift+D/M/A/I/K/L/S, Ctrl+Arrows move); Esc: pill visible → hide, else existing dictation cancel path (call, don't duplicate).
- `capabilities/default.json` += `interview-pill` label. main.rsargen: no new windows in tauri.conf (dynamic builder only).
- Tests: stealth no-op + builder flags unit-testable parts; shortcut registration table test.

## Frontend: pill shell (P1-ui, owner: designer)

- NEW `src/components/interview/pill/PillBar.tsx` (`data-testid="pill-bar"`): drag region + no-drag controls, Dictation/Meeting switch, waveform/mic/AI dots, pin/stealth/code/opacity controls; docked `PillPanel` with feed.
- NEW route branch in `main.tsx` for `window=interview-pill` rendering PillRoot (no App shell).
- Shortcut manager screen (rebind + recorder + conflict detect + reset) reusing services/shortcuts.ts registry; register 10 defaults.
- Locales `pill_*`, `shortcut_*` RU+EN. No DOM unit tests (CDP parent-owned); pure helpers tested.

## Dual-stream loop (P2, owners: fixer/fixer)

- Rust `interview/loopback.rs`: WASAPI loopback pump → `interview://stream {stream:'them', pcm or text?}` — TEXT ONLY over IPC (transcribe in Rust via existing stt engine, reuse transcribe path; never ship PCM to JS).
- TS `dualStream.ts`: merges mic finals (me) + loopback finals (them) into tagged assembler; `turnGate.ts`: trailing-conjunction detector + banner state; `fillers.ts`: RU/EN filler pools; monologue buffer accumulate-until-manual.
- Pre-warm: `warm_llm_connection` command hit on first question detection (new tiny command or reuse vault/AI ping — T-rust picks minimal).

## Modes + feed + dashboard + RAG (P3–P5)

- P3: `ThoughtTrace` amber container (copy excludes trace), `LivecodeBlock` (plan + code + copy + narration), subtitle rows, vocab corrections (`interview_vocab_*` table), thumbs + 12 dislike reasons → style prefs, rule-candidate banner, behavior-watch counters.
- P4: extend History/Prompts panels (search/export/thread/audio/attach/manual-send, templates/wizard) + new screens for screenshot/audio/responses/models(TEMPO catalog)/dev-space — reuse TEMPO settings/stt/vault services, no duplication.
- P5: `interview_memory_fts` table + `memory_index/memory_search` commands (FTS5, no sqlite-vec); resume/vacancy/job-profile stores; prompt grounding block after Rules; PDF/DOCX: parent decides dep vs defer at slice start.

## Domain ownership

- src-tauri/src/interview/* → P1-rust/P2-rust/P5-rust (one per frontier, disjoint files). src/components/interview/pill/* → P1-ui. src/services/interview/* + panels → P2-ui/P3/P4/P5-ui (frontier-sequenced, never parallel on same file).
