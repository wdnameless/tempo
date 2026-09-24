# Tasks — alarms-canvas

- [ ] 1. Fix alarm loss: `StoreService.persist({alarms})` must not delete rows the caller never saw; App wiring passes the freshest list (R05)
- [ ] 2. Fix invisible primary buttons on white-accent theme (intake + editor + new-alarm) (R06)
- [ ] 3. Full-bleed canvas for the Alarms view (`WinterCanvas` background, transparent panels), App mounts Alarms with `p-0` like Pomodoro (R01, R03, R04)
- [ ] 4. Layout: generous spacing, list as hero, one clear create action, presets as chips, compact sound row (R01, R02)
- [ ] 5. Convenient creation flow: quick-time entry + editor sheet reuse, keyboard-friendly (R02)
- [ ] 6. Tests updated/extended: persist no longer deletes unseen rows; create→list round-trip; button contrast token; canvas mount (R05, R06)
- [ ] 7. `bun run check` green; live-app verification (screenshot + DB read)
