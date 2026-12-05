# Tasks — audit-fixes

Зависимости: `A -> B` = B после A. Фронты backend/frontend независимы.

## Backend (src-tauri, владелец: fixer-backend)
- [ ] B1 live-stop (R01): отмена session loop + pumps в `stop()`, сброс vision/state
- [ ] B2 self-confirm gate (R02): блок GUI-tools при pending, доверенный approve
- [ ] B3 ctrl-normalize (R03): единая нормализация + тесты guard
- [ ] B4 scheduler-once (R07): missed Once → enabled=false + тест
- [ ] B5 timer-stats (аудит P2): истёкший дедлайн Focus при старте → completed:true
- [ ] B6 esc-verify (R08-be): подтвердить отсутствие RegisterHotKey-Esc, не переписывать WIP
- [ ] B7 cargo-test: `cargo test --manifest-path src-tauri/Cargo.toml` scope live,scheduler,timer,stt

Рёбра: B1..B6 -> B7.

## Frontend (src/, владелец: fixer-frontend)
- [ ] F1 backup-codec (R04): симметричный export/import + round-trip тест
- [ ] F2 note-writer (R05): ошибки записи видны, черновик, повтор + тест
- [ ] F3 alarm-mapper (R06): lossless date/interval/windows + тест
- [ ] F4 esc-verify (R08-fe): регресс-тесты уже в дереве, прогнать + доложить
- [ ] F5 vitest: затронутые suites + tsc/eslint scope

Рёбра: F1..F4 -> F5.

## Стык (оркестратор)
- [ ] J1 `bun run check` + scoped cargo test на стыке
- [ ] J2 reviewer: безопасность B2/B1/B3 (delete-list)
- [ ] J3 oracle: слепая приёмка по manifest.md + OS-проба Esc

Рёбра: B7 -> J1; F5 -> J1; J1 -> J2 -> J3.
