# Oracle verdicts — alarms-canvas (double acceptance, flash-class model)

Verdict: ACCEPT

Model: nullform-gateway/gemini-3.8-flash-high → flash-class → two independent blind passes.

## CanvasOracle1 — VERDICT: ACCEPT
- R01 PROVEN: Alarms.tsx:334 (max-w-4xl flex-col h-full) & App.tsx:578 (p-0 container); hero list `flex-1 min-h-0`
- R02 PROVEN: Alarms.tsx:367 single `new-alarm-btn` + 388-412 quick chips + modal sheet reuse
- R03 PROVEN: Alarms.tsx:331 fullscreen WinterCanvas + floating `bg-black/40 backdrop-blur-xl border-white/10` cards (parity with DashboardView.tsx:160)
- R04 PROVEN: Alarms.tsx:506-540 big tabular-nums time, next-firing, repeat badge, compact sound row, collapsible AI schedule disclosure
- R05 PROVEN: store.ts:482-509 default persist upserts without deleting unmentioned alarms; `replaceAlarms:true` isolated to importJson:651; tasks/notes delete loops unchanged :512-546; store.test.ts:340-398
- R06 PROVEN: live-evaluated `rgb(0,0,0)` on `rgb(255,255,255)`; 0 `text-white` on accent
- SUITE: 78 files / 798 tests passed, exit 0
- RISKS (fixed after the pass): `<button>` wrapping `<Toggle>` → nested button; row edit trigger lacked keyboard semantics

## CanvasOracle2 — VERDICT: ACCEPT
- Same R01–R06 gates true, evidence at Alarms.tsx:331/334/367/506-535, store.ts:496-508, store.test.ts:308-390, AIScheduleIntake.tsx:214
- RISKS: same two (nested button, keyboard a11y) — both addressed in the follow-up commit

## Reconciliation + follow-up fixes
Both passes ACCEPT with matching gates → accepted. Both reported the same two defects; both were real and are fixed:
- the row's left side is now a real `<button>` (keyboard-reachable, `aria-label`), no `button` inside `button`;
- the toggle is no longer wrapped in a `<button>`: the wrapper carries the title, the switch itself handles click and keyboard.
Tests adapted to the corrected DOM (`Alarms.test.tsx`, `AlarmEditing.test.tsx`) — assertions moved to the `[role="switch"]` node, not weakened.
Post-fix gate: **802 tests passed (802)**, tsc + eslint clean.

## Runtime evidence (worktree app, Tauri dev + CDP on :9444)
- canvas present (`canvas 924x612`, parent `relative w-full h-full overflow-hidden bg-black`), app padding `0px`
- alarms created through the same service the intake uses survived the screen's own persist: DB rows `Проверка R05 (утро)` / `Проверка R05 (вода)` remain `deleted_at IS NULL` after `StoreService.persist({alarms})` — the exact path that killed them before
- live list renders both rows on the canvas surface (`.tmp/canvas-live-list.png`)
