# Spec delta — ai-schedule-intake

## ADDED: AI schedule intake

- Command `tempo-ai-intake` + «Вставить расписание» button in the alarms panel
  open `IntakeModal`: paste plan/workout text → Parse → editable preview →
  Create / Cancel.
- With API key: OpenAI-compatible `POST {baseUrl}/chat/completions` via
  `requestUrl` (`json_object`, temperature 0, 30 s timeout); system prompt
  restricted to `create_alarms`; malformed model JSON → honest error, zero alarms.
- Without key: verbatim port of Tempo's `parseLocalAlarms` (times, weekdays,
  intervals, multi-line); unparseable text → honest error, never invented alarms.
- R04 invariant: `settings.alarms` untouched until Create; creation appends via
  `validateAlarmDraft` + single `saveSettings()`.
- Settings `ai { apiKey, baseUrl, model }`, defaults
  `('', 'https://openrouter.ai/api/v1', 'gpt-4o-mini')`; plaintext-key warning
  next to the field (R05 accepted).

## Unchanged contracts

- `tempo-setup` import/export format untouched.
- `validateAlarmDraft` remains the single alarm validation gate.
- Sound references, stats/journal writes untouched.
