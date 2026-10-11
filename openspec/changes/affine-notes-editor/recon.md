# Recon — affine-notes-editor

## Текущий стек заметок (скаут NotesStackRecon, прочитан код)

- Хранение двухслойное: канон — `.md` файлы vault через Tauri (`vault.ts`: `vault_read/write/list`), SQLite `notes` — индекс/метаданные, ID `file:<relPath>`. Файлы: `src/services/notes.ts`, `src/services/vault.ts`, `src/services/linking.ts`, `src/services/markdown.tsx`, `src/types/index.ts` (NoteItem).
- Редактор: CodeMirror 6 (`@codemirror/view ^6.43`, `state ^6.7`, `lang-markdown ^6.5`, `language ^6.12`) + кастомный `livePreviewPlugin` с декорациями (заголовки, цитаты, диминг разметки вне курсора, виджеты чекбоксов). Файл: `src/components/NotesEditor.tsx`.
- Открытие/сохранение (`NotesView.tsx`): список через `listNotes()`, чтение диска `readNoteFile` (fallback SQLite `body_md`); сейв — файл→SQLite→`upsertLinks`→`emitDataChanged('notes')`; Ctrl/Cmd+S и blur — сразу, печать — дебаунс 500мс. Переименование заголовка разносит `[[old]]`→`[[new]]` по бэклинкам. Конфликт диска-черновика — баннер «Reload / Keep Mine».
- Рисунки: отдельный `DrawingsView.tsx` на Excalidraw — не встроен в заметки.
- Perf-замечание скаута: `buildLivePreview` пересчитывается на каждое изменение дока И смену селекции — точка внимания при росте декораций.

## Точки расширения под AFFiNE-UX (скаут, без кода)

- Slash-меню: CodeMirror `CompletionSource`/tooltip или React-попап у `view.coordsAtPos(pos)`.
- Блочные ручки: gutter или ViewPlugin line-виджеты (`Decoration.line`/`widget`), hover на строку.
- Оглавление: правая панель NotesView, извлечение заголовков через regex/Lezer, скролл `EditorView.scrollIntoView(pos)`.

## AFFiNE/BlockSuite факты (скаут AffineWeightRecon, публичные источники)

- Рендер: Lit 3.2 Web Components (`<affine-editor-container>` и др.) через `@blocksuite/std`; React — обёртка.
- Пакеты: `@blocksuite/store` (Yjs Doc/блоки), `@blocksuite/sync` (синхронизация), `@blocksuite/global` (DI), `@blocksuite/std` (UI-фреймворк), `@blocksuite/affine` (готовые блоки). Yjs `^13.6.21` — рантайм в браузере; y-octo (Rust) — только бэкенд/натив.
- Вес минимального standalone (v0.22.4): распакованные пакеты >15МБ; бандл 1.5–2.5МБ JS (gzip ~450–700КБ): lit, yjs, shiki, katex, pdf-lib, unified/remark, drag-and-drop. → Против философии «легко и быстро», отклонено данными.
- MD: НЕ нативное хранение — блоки+Yjs, `MarkdownAdapter` (unified/remark) lossy: нормализует пробелы/пули/ссылки, богатые структуры (БД, канва) деградируют. → Round-trip без потерь невозможен, несовместимо с vault-.md.
- Лицензии: AFFiNE repo — гибрид (вне backend — MIT; `packages/backend` — Enterprise Edition, копирование запрещено). BlockSuite repo — MPL-2.0; npm `@blocksuite/*@0.22.4` — MIT в package.json. Clean-room вдохновение UX без копирования кода backend — безопасно.

## Inventарь контекста

- `context-inbox`: запросов нет; `context/product/invoic-video.md` — нерелевантен, новых запросов не регистрирую (ничего материального не отсутствует).
- `domain-context --domain notes`: файлы заметок, 8 коммитов (vault-.md, живые превью, вики-ссылки), релевантные решения — только прочее (alarms/markdown-vault упомянут самописный preview).
- `CONTEXT.md`: отсутствовал; `glossary.mjs draft` создал скелет с TODO-определениями — удалён как незаполненный шум (глоссарий создам только по требованию Oracle/пользователя).
- Память: Hindsight recall — timeout с одной попытки, иду на локальном контексте.

## Приёмка реконки

Скауты done со структурированными отчётами (`agent://NotesStackRecon`, `agent://AffineWeightRecon`); Wave 0 ответы: UX-на-нашем-движке / все 5 фич v1 / .md / фичи+скорость.
