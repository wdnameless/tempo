# Interfaces — no-global-hotkeys

## Backend (hk-backend, src-tauri/**)
| Шов | Контракт |
|---|---|
| `register_global_shortcuts` (lib.rs) | После правок НЕ регистрирует timer/translate/ocr/screenshot/live; эти действия доступны только внутри приложения |
| `register_pill_shortcuts` (pill.rs) | Возвращает 0; Ctrl+\ и Ctrl+Shift+* нигде не регистрируются |
| `SpeechBindings::default` | transcribe = экзотический модифицированный аккорд (НЕ Ctrl+S, НЕ bare);cancel = Escape |
| `apply_bindings` | Отклоняет transcribe без модификаторов (как Esc раньше); bare-конфиг из префов → дефолт, не ошибка старта |
| Kill-switch | `tempo_global_hotkeys_enabled` (default true); выкл → `suspend()` + старт в suspended; `HotkeyStatus.suspended` истина |
| Probe PS1 | `check-context-hotkeys.ps1` расширен: Esc, Ctrl+Q/S/I, Alt+S/R, PrintScreen, Ctrl+Alt+Space, Ctrl+\, Ctrl+Shift+D (+дефолт PTT как HELD-контроль) |

## Frontend (hk-frontend, src/**)
| Шов | Контракт |
|---|---|
| Kill-switch UI | Тоггл + статус в существующих настройках хоткеев; suspend/resume через stt.ts |
| Translate hotkeys UI | Секция удалена (бэкенд больше не биндит); преф игнорируется |
| Scope flags | 'global' в дефах означает window-local внутри Tempo (как и было фактически); подписи не врут |

## Запреты
- Чужие зоны не трогать. Версию не бампать. Новых зависимостей нет.
- Никаких новых глобальных регистраций нигде (oracle greps `Shortcut::new` + `on_shortcut`).
