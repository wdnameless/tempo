# Interfaces — qtranslate-port

Контракт вперёд кода: T1 (Rust) и T2 (TS) строятся параллельно по этому файлу.

## Rust: новый модуль `src-tauri/src/translate/`

Владелец: T1. Граница: весь переводческий HTTP и Win32 — здесь, UI только вызывает.

```rust
// mod.rs — ядро, владелец T1
pub struct TranslateRequest { pub text: String, pub source: String, pub target: String }
pub struct TranslateResponse { pub translated_text: String, pub detected_language: Option<String> }
pub async fn translate_text(req: TranslateRequest, endpoint: &Endpoint) -> Result<TranslateResponse, TranslateError>;
pub struct Endpoint { pub base_url: String, pub model: String, pub api_key: String }
pub enum TranslateError { Empty, Offline(String), Auth, Timeout, Model(String) }
// selection.rs — владелец T1
pub fn capture_selection() -> Result<String, SelectionError>; // Ctrl+C emu + restore
pub enum SelectionError { NoChange, Elevated }
// ocr.rs — владелец T5
pub async fn ocr_region(png: &[u8]) -> Result<String, OcrError>;
// reference.rs — владелец T6
pub async fn define(term: &str, lang: &str) -> Result<Definition, RefError>;
pub async fn commons_images(term: &str) -> Result<Vec<RefImage>, RefError>;
pub fn glossary_lookup(path: &str, term_col: usize, def_col: usize, term: &str) -> Option<String>;
// docs.rs — владелец T8
pub async fn translate_document(path: &str, source: &str, target: &str, job: JobHandle) -> Result<String, DocError>;
```

## Rust: правки существующего

- `ai.rs`: `complete_plain(base_url, key, model, system, user) -> ChatOutcome`
  (тот же транспорт, без json_object). Владелец T1.
- `credentials.rs`: ключ на эндпоинт `translate_key_<id>`. Владелец T4 (T1 — один дефолтный).
- `lib.rs`: команды + регистрация хоткеев перевода + окно попапа
  (`WebviewWindowBuilder`, label `translate-popup`, always-on-top). Владелец T1/T2.
- `dictation.rs`: reuse `deliver_text` без правок.

## Tauri-команды (имена заморожены)

```
translate_text {text, source, target} -> {translated_text, detected_language?}
translate_back {text, source, target} -> то же (вызывает T3, реализует T1)
capture_selection {} -> {text}
inject_translation {text} -> {outcome: inserted|copied}
ocr_translate_region {x,y,w,h} -> {text, translated_text?}
define_term {term, lang} -> {wiktionary?, wikipedia?, images[]}
glossary_lookup {term} -> {meaning?}
translate_document {path, source, target} -> {job_id} + события translate-doc-progress/done
translate_key_set {id, key} -> {} · translate_key_has {id} -> bool (T4; ключи пресетов, id [a-z0-9-])
translate_summarize {text, length} -> {text} · translate_rewrite {text, style} -> {text} (T7)

Ошибки — строкой `код: детали`, коды: `empty|offline|auth|timeout|model|no_selection|elevated|ocr_empty|cancelled`. `SelectionError` Display: `no_selection: …` / `elevated: …`.

## TypeScript: `src/services/translate.ts` (владелец T2/T3)

```ts
export interface TranslatePair { source: string; target: string } // 'auto' только source
export async function translateText(text: string, pair: TranslatePair): Promise<TranslateResponse>
export async function captureSelection(): Promise<string>
export async function injectTranslation(text: string): Promise<'inserted'|'copied'>
export const TRANSLATE_ERRORS: Record<string, string> // коды выше -> ключи i18n tempo_translate_err_*
```

```ts
export const PREF_TRANSLATE_SOURCE/TARGET/HOTKEYS + DEFAULT_* // tempo_translate_source|target|hotkeys (auto/ru, Ctrl+Q/Ctrl+Shift+T)
export const COMMON_TRANSLATE_LANGUAGES: LanguageOption[] // 14 языков попапа
export function get/setTranslate{Source,Target,Hotkeys}Pref // обёртки settings.ts
```

## UI

- Попап: роут `?window=translate-popup` в `main.tsx`, компонент
  `src/components/translate/QuickPopup.tsx` (владелец T2). Позиция у курсора —
  координаты из Rust при создании окна.
- Кабинет: `src/components/translate/TranslatorPanel.tsx` + секция настроек
  (владелец T3/T4).
- Prefs: `tempo_translate_{source,target,pinned,presets,rules,hotkeys,glossary}` (settings.ts как есть). Слайс 1 пишет: source/target/hotkeys.
- Слайс 1 verified: cargo test translate 10/10, clippy 0 warning, vitest translate.test.ts 14/14, tsc 0, eslint 0.

## События

- `translate-doc-progress {job_id, done, total}`, `translate-doc-done {job_id, path?}`,
  отмена — команда `translate_doc_cancel {job_id}`.
