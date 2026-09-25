# Tasks — alarms-overhaul

## Slice A — alarm history (R04)
- [ ] 1. Add `alarm_events` to `src-tauri/src/storage/schema.rs` (`id, alarm_id, label, kind, fired_at, updated_at, deleted_at`) with SQL in `repo.rs`; idempotent migration so an existing DB gains the table.
- [ ] 2. `src/services/alarmEvents.ts`: `recordAlarmEvent(kind)`, `listAlarmEvents(range)`, aggregates (counts by kind, per-alarm, streak, completion rate).
- [ ] 3. Record `fired` and `missed` from the existing event listeners (`AlarmCenter.tsx`, `App.tsx` missed banner) — no scheduler change.

## Slice B — list, time, description, sound (R01, R02, R03, R05, R06)
- [ ] 4. Row hero time = next firing (from `previews`), start time as secondary; `formatCountdown(nextIso, now)` helper.
- [ ] 5. «Ближайшие» group + collapsed «Все будильники (N)»; ordering by time-to-next-ring; derived rows stay visible in the full list.
- [ ] 6. Render `note` in full on the row; keep it editable in the sheet.
- [ ] 7. Default sound: `tempo_alarm_sound_default` preference + «Default for all alarms» control; `resolveAlarmSound(alarm)` = per-alarm override else default; wire into `AlarmCenter` and the Rust hidden-window path payload.

## Slice C — ringing action + statistics UI (R04, R06)
- [ ] 8. «Сделал» action on the ringing screen → records `done`, stops the ring, closes the takeover.
- [ ] 9. Statistics: alarm block (fired / done / missed / completion % / streak, top alarms) fed by Slice A aggregates.

## Integration
- [ ] 10. Apply the user's schedule through the alarms service (not the chat): 10 chair micro-sets every 75–90 min alternating two variants, 16:45/17:00/17:25 strength block on alternating days, 19:00 walk, 23:30 nutrition check — every alarm carries its exercise text in `note`.
- [ ] 11. `bun run check` + `cargo test` green; verified in the running app via `scripts/app-qa.mjs` + `scripts/cdp.mjs`.
