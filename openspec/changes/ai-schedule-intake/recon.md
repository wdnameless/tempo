# Recon — ai-schedule-intake

## Sources inventoried (before writing code)

- `src/services/aiCompiler.ts` (930 lines): `parseLocalAlarms`,
  `parseIntervalSegment`, `extractWeekdaysFromText`, alarms branch of
  `parseActionJson`, `AIActionPlan`; R04 invariant «alarms not written before
  confirmation» (line 872).
- `src/components/AIScheduleIntake.tsx`: parse → preview → apply flow,
  offline-parser badge, draft edit/delete.
- `src/services/aiGateway.ts`: single model transport (Rust-side in desktop);
  plugin instead uses `requestUrl` (no CSP issue in webview).
- `obsidian-plugin/src/model.ts`: `SetupAlarm`, `validateAlarmDraft` (single
  gate reused), `isValidHHMM`.
- `obsidian-plugin/main.ts`: command seams (`tempo-*`), `openAlarmsPanel`
  callbacks, `openIntake` insertion point.
- `obsidian-plugin/src/settings.ts` + `i18n.ts`: settings section + ru/en strings.

## Decision

Port, don't reinvent: pure functions copied with `IntakeDraft` shape,
transport/model-JSON narrowed to `create_alarms` only, modal rebuilt on
Obsidian `Modal` primitives. CSP lesson from desktop (BYOK blocked in webview)
does not apply — `requestUrl` bypasses CORS on desktop and mobile.
