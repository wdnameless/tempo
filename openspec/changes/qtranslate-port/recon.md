# Recon — qtranslate-port

Скаут: 7 доменов, отчёт agent://FatOrangutan. Вывод: готовые модули покрывают
~80% слайса 1; OCR и захват выделения — писать с нуля.

| Готово (reuse) | Файл |
|---|---|
| Парсинг акселераторов, apply_bindings, suspend/resume | `src-tauri/src/stt/shortcuts.rs` |
| SendInput-вставка, бэкап буфера, проверка UIPI | `src-tauri/src/stt/dictation.rs` |
| Reqwest-транспорт из Rust, TIMEOUT 60с | `src-tauri/src/ai.rs` |
| Ключ в OS keyring | `src-tauri/src/credentials.rs` |
| Нейро-TTS без ключа, очередь, кэш | `src/services/edgeTts.ts` |
| Второе always-on-top окно + `?window=` роутинг | `src-tauri/src/lib.rs`, `src/main.tsx` |
| Реактивные prefs поверх SQLite без миграций | `src/services/settings.ts` |
| Захват мониторов/окон (видео) | `src-tauri/src/recording/screen.rs` |

| Нет (писать) | Где ляжет |
|---|---|
| Plain-text режим ai.rs (сейчас форсит json_object) | `ai.rs::complete_plain` |
| Захват выделения из чужих окон (Ctrl+C emu) | `translate/selection.rs` |
| OCR-движок и скриншот региона | `translate/ocr.rs` |
| Словари/Commons/глоссарий | `translate/reference.rs` |
| Извлечение текста документов | `translate/docs.rs` |
| История переводов | миграция + `translate_history` |

Acceptance: слайс 1 проверяется в живом приложении — выделить текст в Блокноте,
`Ctrl+Q`, попап с переводом; замена по `Ctrl+Shift+T`; без сети — `offline`.
Источники QTranslate сверены: `Translator.kt` (request/response, batch-правила),
`Service.kt` (key/validate/options) — портируем идеи, не код (Kotlin→Rust/TS).
