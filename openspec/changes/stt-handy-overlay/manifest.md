# Manifest: Handy-style STT overlay

## Verbatim user quotes
- "Посмотри, как реализованно в handy https://github.com/cjpais/Handy"
- "я хочу, чтобы анимация была тоже как в Хэнде, когда я зажимаю кнопки и диктую вот этот волна звуковая и текст отображался, если есть стреминговая модель, только она была в наших тонах"

## Wave 0 decisions (widget 2026-10-12)
- Live-текст: полный стриминг (feed чанков в Stream, committed+tentative в реальном времени)
- Поверхность: отдельное overlay-окно (поверх всех окон, без фокуса), как в Handy
- Нестриминговые модели: волна без текста + спиннер после отпускания

## Requirements
| ID | Requirement | Owner |
|----|-------------|-------|
| R01 | При записи поверх всех окон показана пилюля с волной из 9 баров в акцентных тонах Tempo | designer |
| R02 | Для streaming-моделей под пилюлей Live-панель с нарастающим текстом (committed стабильный + tentative) | designer+fixer |
| R03 | Бэкенд фидит PCM чанками в transcribe Stream и шлёт события stream-text/phase | fixer |
| R04 | Для нестриминговых моделей: волна без текста, после отпускания "Распознаём…" | designer |
| R05 | Overlay не крадёт фокус, скрывается по окончании/отмене/ошибке | fixer |
| R06 | Существующий DictationIndicator не дублирует overlay (скрыт пока overlay активен) | designer |
| R07 | cargo test + vitest зелёные; oracle blind-ACCEPT по R01–R06 | oracle |

## Scope OUT
- Позиция overlay top/bottom (только bottom)
- Скролл истории live-текста (только последние строки, без скроллбэка)
- Пост-процессинг в overlay
