# Proposal — no-global-hotkeys

## Проблема
~20 глобальных хоткеев (RegisterHotKey эксклюзивно): таймер, перевод
(Ctrl+Q!), OCR, скрин, голос, пилюля + дефолтный PTT **Ctrl+S**. В WoW и
других приложениях клавиши не доходят. Плюс пользователь запускает старый
бинарник — исходники с ESC-фиксом в него не входят.

## Решение (scope=ptt-only, стек поверх fix/audit-fixes)
Backend (`src-tauri`):
- Удалить все статические глобальные регистрации в `lib.rs` и
  `register_pill_shortcuts`. Pref `tempo_translate_hotkeys` игнорируется.
- STT остаётся единственным глобальным: дефолт transcribe —
  экзотический (не Ctrl+S); bare-клавиши для transcribe отклоняются
  (обобщение Esc-правила); bare-конфиги → дефолт.
- Kill-switch: команды `stt_suspend/resume_shortcuts` уже есть —
  добавить персист префа + применение на старте + (SHOULD) пункт трея.
- In-app пути для всего убранного проверить, дыры закрыть без новых экранов.

Frontend (`src/`):
- Тоггл kill-switch в настройках хоткеев + статус.
- Убрать UI настройки translate-hotkeys (мертв после бэкенда).
- Scope-флаги 'global' привести к window-local реальности (минимально).

Доставка: локальный unsigned portable ZIP из release-сборки
(`tauri build --no-bundle` + marker + zip по образцу release.mjs:166-177),
версию НЕ трогать (0.29.0, иначе update-loop).

## Риски
- Глобальный PTT из других окон — единственная оставшаяся глобалка;
  если конфликт с игрой — kill-switch (задокументировать в UI одной строкой).
- Unsigned exe → SmartScreen; апдейтер тих (версия равна latest).
- Два запущенных Tempo конфликтуют (БД/ключи): в инструкции — закрыть старый.
