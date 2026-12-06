# Tasks — no-global-hotkeys

## Backend (зона src-tauri/**, владелец: hk-backend)
- [ ] H1 снять статику: lib.rs timer/translate/ocr/screenshot/live + pill globals
- [ ] H2 STT: дефолт transcribe экзотический, bare reject + миграция на дефолт
- [ ] H3 kill-switch: преф + старт + (SHOULD) tray пункт
- [ ] H4 in-app пути: проверить каждый убранный глобал, дыры закрыть
- [ ] H5 cargo test scope (shortcuts/stt/lib) + extend hotkey-probe PS1 новыми ключами
Рёбра: H1..H4 -> H5.

## Frontend (зона src/**, владелец: hk-frontend)
- [ ] F1 тоггл kill-switch + статус в настройках хоткеев
- [ ] F2 убрать UI translate-hotkeys; scope-флаги к реальности
- [ ] F3 vitest затронутых suites + tsc/eslint
Рёбра: F1,F2 -> F3.

## Стык (оркестратор)
- [ ] J1 ревью диффов + scoped checks
- [ ] J2 локальная portable-сборка (.tmp) + живая OS-проба
- [ ] J3 oracle: слепая приёмка по manifest на поставленной portable
Рёбра: H5 -> J1; F3 -> J1; J1 -> J2 -> J3.
