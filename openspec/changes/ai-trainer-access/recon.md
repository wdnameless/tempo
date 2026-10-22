# Recon: ai-trainer-access + weakspot-qa-ui (T3 program)

## Wave 0 facts (4 scouts, 2026-10-21)

- AI tools: create/update/delete/toggle/snooze alarms, tasks/lists CRUD, notes/calendar CRUD,
  timer/focus controls, recording/STT/translate, billing, backup/navigate/settings, build_plan.
  Stats reads: NONE. aiHistory.buildHistoryDigest — dead code.
- AI context: buildDomainContext injects alarms ≤200 (STRIPPED repeat/days/sound),
  tasks ≤500, notes ≤200, recordings ≤100, events ≤100, raw sessions ≤50. No aggregates.
- Alarm model: id/label/time/repeat/days/date/intervalMinutes/windowStart/windowEnd/enabled/
  sound/voicePrompt/note/scheduleId. Events: fired/done/missed/snoozed in alarm_events.
- Stats API: focusByDay/Week/heatmap/hour, streaks, pomodoroCount; taskProgress;
  alarmStats/alarmStreak/topAlarmsByFired — all unread by AI.
- UI weak spots D-UI1–D-UI8 with file:line evidence (see weakspot-qa-ui/manifest.md).
- Rust risks D-R1–D-R5: migrations, toasts, audio, hotkeys, updater.
- QA harness: scripts/app-qa.mjs (free port + WebView2) + scripts/cdp.mjs (eval/screenshot).
- Suite: 91 Vitest files + 45+ Cargo tests. Baseline: unverified yet (scouts had no shell).

## G2 gate

- Verdict fail → fixed: T4 TaskIdPassthrough CUT (untraceable to brief),
  AIChatDrawer race sequenced (T3-plan → T2-style rebase), SmokeLive blocked on T2,
  preview testid contract added. Specs re-validated: both valid.

## Build waves (frontier order)

1. ai/T1 FixAiContext + qa/T1 FixUiWeakspots + qa/T3 VerifyRustRisks (disjoint).
2. ai/T2 AddStatsReads + ai/T3 TrainerFlow (both blocked on ai/T1; disjoint files per interfaces).
3. qa/T2 FlagshipDashboardAi (blocked on qa/T1 + ai/T3).
4. ai/T5 VerifyMock → ai/T6 OracleBlind; qa/T4 SmokeLive → qa/T5 OracleBlind.
5. ai/T7 LiveVerify (needs user key).
