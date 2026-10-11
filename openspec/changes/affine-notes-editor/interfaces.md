# Interfaces — affine-notes-editor

Контракт вперёд кода: T1/T4/T5 строятся параллельно по этому файлу; T2/T3 — поверх T1.

## Границы модулей (владельцы)

- `src/components/notes/editor/` (T1): ядро — тема, live-preview, транзакции. Потребители НЕ лезут в CodeMirror напрямую.
- `src/components/notes/slash/` (T2): slash-меню поверх editor-API. Живёт ВНУТРИ NotesEditor.
- `src/components/notes/blocks/` (T3): ручки/drag поверх editor-API. Живёт ВНУТРИ NotesEditor.
- `src/components/notes/outline/` (T4): оглавление; только читает документ через editor-API.
- `src/services/linking.ts` + `src/components/notes/links/` (T5): связи; расширение существующего.
- `src/components/notes/canvas/` + `src/services/canvasEmbed.ts` (T6): встраивание рисунков.

Швы: всё взаимодействие с CodeMirror — через `NotesEditorHandle` (ниже); прямое `view.dispatch` вне editor-модуля запрещено.

## Волны и владение файлами (зоны не пересекаются внутри волны)

- Волна 3.1 EditorTrack (T1+T2+T3): `NotesEditor.tsx`, `notes/editor/**`, `notes/slash/**`, `notes/blocks/**`, `services/canvasEmbed.ts` (только `createCanvasForNote`), стили редактора, `services/i18n.ts` (только append ключей `notes_editor_*`), свои тесты.
- Волна 3.2a NotesUITrack (T4+T5): `NotesView.tsx`, `notes/outline/**`, `notes/links/**`, `services/linking.ts` (расширение), `i18n.ts` (append `notes_links_*`, `notes_outline_*`), свои тесты. ЗАПРЕТ: `NotesEditor.tsx`, `markdown.tsx`, `DrawingsView.tsx`.
- Волна 3.2b CanvasTrack (T6): `services/canvasEmbed.ts` (расширение: resolve/move), `notes/canvas/**`, `services/markdown.tsx` (рендер embed), `DrawingsView.tsx` (открытие по событию), `i18n.ts` (append `notes_canvas_*`), свои тесты. ЗАПРЕТ: `NotesView.tsx`, `NotesEditor.tsx`, `linking.ts`.
- Волна 3.3 PerfTrack (T7): чтение любых notes-файлов; правки только perf (декорации, мемоизация), методика замеров.

## Editor API (владелец T1, потребители T2–T6)

```ts
// NotesEditorHandle — единственный шов к CodeMirror. Владелец T1.
export interface NotesEditorHandle {
  insertBlock(kind: SlashBlockKind, pos?: number): void;   // T2: атомная MD-вставка
  moveLines(from: number, to: number, target: number): void; // T3: перемещение строк блока
  lineBlockAt(pos: number): { from: number; to: number };  // T3: границы абзаца
  headings(): Array<{ level: 1|2|3|4|5|6; text: string; pos: number }>; // T4
  scrollTo(pos: number): void;                             // T4
  currentHeadingPos(): number | null;                       // T4: подсветка текущего
  linksInDoc(): Array<{ text: string; from: number; to: number }>; // T5: [[ ]] диапазоны
  goToNoteByTitle(title: string): Promise<void>;           // T5: переход/создание
  insertCanvasEmbed(canvasId: string, pos?: number): void; // T6
}
export type SlashBlockKind =
  | 'h1'|'h2'|'h3'|'bullet'|'ordered'|'task'|'quote'|'code'|'hr'|'table3x3'|'canvas';
```

## NotesEditor props (владелец T1, wiring — 3.2a)

```ts
handleRef?: React.Ref<NotesEditorHandle>;  // T4: оглавление читает документ
notePath?: string | null;                  // T2: canvas item создаёт файл; null → пункт disabled с тултипом
onLinkClick?: (title: string) => void;     // T5: клик по [[ ]] (детект клика — T1, навигация — T5)
onNavigateNote?: (title: string) => void;  // T5: goToNoteByTitle делегирует сюда (NotesView селектит/создаёт)
knownTitles?: string[];                    // T5: для стиля битой ссылки (поставляет NotesView)
```

## Контракт рисунка (заморожен до кода)

- Формат в MD (одна строка): `![canvas:<canvasId>](<relpath>)`, где `relpath` — путь от `.md` к файлу канвы (дефолт `./assets/<canvasId>.excalidraw.json`).
- `canvasId`: `[a-z0-9-]{8,32}`.
- `src/services/canvasEmbed.ts`: `createCanvasForNote(notePath): Promise<canvasId>` — T2 (реальная запись минимального Excalidraw-JSON через существующий vault `writeNoteFile`); `resolveCanvas(notePath, relpath): string`, `moveCanvasesWithNote(oldPath, newPath): Promise<void>` — T6.
- Открытие канвы: клик по embed в превью → `window.dispatchEvent(new CustomEvent('tempo:open-canvas', { detail: canvasId }))`; слушает `DrawingsView` (T6). `App.tsx`/`main.tsx` не трогаем.
- Tauri: reuse существующих vault-команд чтения/записи; новых Rust-команд — ноль (канва — JSON-файл в vault).

## Существующие контракты (не ломать)

- Сейв-пайплайн `NotesView`: диск → `updateNote` → `upsertLinks` → `emitDataChanged('notes')`; дебаунс 500мс, Ctrl/Cmd+S + blur — сразу.
- `linking.ts`: `parseLinks`, `upsertLinks`, `backlinksOf` — сигнатуры стабильны; T5 только добавляет UI.
- `NoteItem`, ID `file:<relPath>` — стабильны.
- Переименование разносит `[[old]]`→`[[new]]` — регресс-тест обязателен.
- Подсветка `[[ ]]` (классы `cm-wikilink`, `cm-wikilink-broken`) — декорация T1; автодополнение/навигация/панель backlinks — T5 в NotesView.

## Стилевые токены (владелец T1)

- CSS-переменные `--note-*` в теме редактора: `--note-font`, `--note-line-height`, `--note-gutter`, `--note-mark-dim`, `--note-link`, `--note-link-broken`, `--note-handle`.
- Классы декораций с префиксом `cm-` (существующие) + новые `cm-wikilink`, `cm-wikilink-broken`, `cm-block-handle`.

## Перф-методика (владелец T7)

- Замер открытия: `performance.now()` вокруг `handleSelectNoteItem`→первый рендер, медиана 5 прогонов, заметка-фикстура 200 строк.
- Замер ввода: симуляция 100 вставок в документ 10k строк, p95 времени транзакции+декораций.
- Бандл: `vite build` + gzip-размер чанка заметок, было→стало в отчёте.
- Порог провала: любой MUST из перф-раздела спеки не сошёлся → T7 правит код, не методику.
