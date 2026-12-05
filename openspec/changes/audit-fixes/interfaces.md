# Interfaces — audit-fixes

Границы и владельцы. Швы на стороне потребителя; новых sharedзон нет.

## Backend (владелец: fixer-backend, зона: src-tauri/src/**)
| Шов | Файл | Контракт |
|---|---|---|
| `LiveManager::stop` | live/manager.rs | После вызова: session task + audio/vision/hermes pumps завершены, vision=off, state сброшен. Идемпотентен |
| Confirm gate | live/dispatch.rs | При непустом pending_os: GUI-tools (`os_click/move/scroll/press_keys/type_text`) возвращают `confirm_pending`, не исполняются |
| Trusted approve | live/commands.rs + ConfirmOsCard | `live_confirm(id, bool)` — единственный путь закрытия pending; tool-вызовы модели его не достигают |
| `normalize_key` | live/os.rs | Одна функция для guard и исполнителя; `LCTRL/RCTRL/CONTROL/CTRL` → один код |
| Scheduler missed | scheduler.rs | missed + `Repeat::Once` → `enabled=false` + событие consumed |
| Timer restore | timer.rs | `deadline<=now` в Focus при старте → сессия `completed:true`, фаза переключается |

## Frontend (владелец: fixer-frontend, зона: src/**)
| Шов | Файл | Контракт |
|---|---|---|
| BackupCodec | services/store.ts | `exportJson` читает актуальные репо; `importJson` восстанавливает tasks/notes/chat/alarms без потерь + aiSettings/dynamicUi; старые бэкапы: импорт или явная ошибка |
| NoteWriter | services/notes.ts + NotesView | запись файл+БД возвращает успех/ошибку; ошибка видна, черновик цел, есть повтор |
| AlarmMapper | services/store.ts + alarms.ts | round-trip row↔entity сохраняет date/intervalMinutes/windowStart/windowEnd |
| Esc regression | services/shortcuts.ts, PillBar | без изменений логики: тесты зелёные, window-local |

## Запреты
- Не трогать чужую зону. Backend не меняет src/, frontend не меняет src-tauri/.
- Пользовательский ESC-WIP (shortcuts.rs/mod.rs/pill.rs/shortcuts.ts/PillBar) —
  только verify + тесты, переписывание — после уведомления оркестратора.
- Без новых зависимостей и без изменений схемы БД (миграции не нужны).
