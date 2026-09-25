# Proposal — Alarms UX overhaul

## Why
User: «Не удобно пользоваться. Давай улучшим все». Concretely:
1. время на будильнике показывает старт, а не ближайший звонок;
2. все 18 будильников вывалены одним списком;
3. на будильнике нет описания упражнения (поле есть, но пустое);
4. срабатывания нигде не учитываются — истории нет вообще;
5. звук задаётся каждой строкой отдельно, общей настройки нет.

## What
- **Hero time = next firing.** The row's big time becomes the moment the alarm will actually ring (with the start time kept as secondary detail), computed from the existing preview pipeline — no new scheduling logic.
- **Nearest-first list.** A "Ближайшие" group (next few, each with a countdown like «через 2 ч 15 мин») and a collapsed «Все будильники (N)» for the rest.
- **Exercise description.** The alarm's `note` renders in full on the row and is editable in the sheet.
- **Alarm history → statistics.** A new `alarm_events` table records fired / snoozed / missed / done; the ringing screen gains «Сделал», and the Statistics screen shows alarm counts, completion rate and streaks.
- **Default sound for all.** One global sound profile applied to every alarm, with an explicit per-alarm override in the editor.

## Non-goals
- Scheduler tick logic, repeat semantics, ringing takeover beyond the «Сделал» action.
- Other tabs and the chat/AI surface.
