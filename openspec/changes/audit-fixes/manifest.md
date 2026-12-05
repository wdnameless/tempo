# Manifest — audit-fixes

Источник: аудит TEMPO (7 находок, чат 2026-12-04) + жалоба пользователя.
Полная цитата пользователя: «фикси это все, и все еще когда программа работает блокируется кнопка esc».

| ID | Verbatim user words | Requirement + acceptance | Status |
|---|---|---|---|
| R01 | «фикси это все» | Live Stop завершает session loop и pumps (audio/vision/hermes), сбрасывает vision/state. Приёмка: после Stop нет отправки кадров/аудио; cargo test live | open |
| R02 | «фикси это все» | Pending Confirm блокирует GUI-tools модели; approve только доверенным UI-событием человека. Приёмка: при pending os_click отклоняется с confirm_pending | open |
| R03 | «фикси это все» | Guard и исполнитель клавиш используют одну нормализацию (LCTRL/RCTRL≡CTRL). Приёмка: ["LCTRL","J"] в терминале требует Confirm; unit-тест | open |
| R04 | «фикси это все» | Export/import симметричны: актуальные данные, без потерь полей, настройки восстанавливаются. Приёмка: round-trip хранит done/роли чата/настройки; vitest | open |
| R05 | «фикси это все» | Ошибка записи заметки видна, черновик цел, есть повтор. Приёмка: при отказе записи UI показывает ошибку, текст не теряется; vitest | open |
| R06 | «фикси это все» | Маппер будильников не теряет date/interval/windows. Приёмка: round-trip row↔entity lossless; vitest | open |
| R07 | «фикси это все» | Пропущенный Once-будильник отключается (Date не трогаем). Приёмка: missed Once → enabled=false; cargo test scheduler | open |
| R08 | «когда программа работает блокируется кнопка esc» | Esc свободен во всех приложениях при работе Tempo; отмена диктовки без RegisterHotKey. Приёмка: OS-проба scripts/check-context-hotkeys.ps1 — все FREE при запущенном Tempo и видимой пилюле | open |
