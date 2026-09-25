## ADDED Requirements

### Requirement: Setup export is one versioned document
Tempo MUST produce a single self-describing JSON document for the whole setup: it MUST carry
`format: "tempo-setup"` and an integer `version`, so a reader can reject a foreign file before
reading any field (R08).

#### Scenario: User exports from Settings → Integrations
- **WHEN** the user presses «Экспорт для Obsidian» in the Integrations section
- **THEN** an OS save dialog opens, and on confirm a `.json` file is written whose parsed `format` is
  `"tempo-setup"` and whose `version` is `1`.

#### Scenario: User cancels the dialog
- **WHEN** the user closes the save dialog without confirming
- **THEN** no file is written, no error is shown, and the button returns to its idle state.

#### Scenario: A foreign JSON file reaches a reader
- **WHEN** the document has no `format` field or a different one
- **THEN** it is rejected with a message naming the expected format, and no alarm or setting changes.

### Requirement: Export contains every live alarm, and nothing personal
The document MUST contain every alarm whose `deleted_at` is null — both enabled and disabled — with
its schedule, resolved sound and text, plus the pomodoro timings, end sound, tick settings, default
alarm sound and alarm volume. It MUST NOT contain AI keys, chat messages, tasks, notes, `preferences`
as a whole, or the contents of user audio files (R09, R21i).

#### Scenario: Alarms that Tempo itself would ring
- **WHEN** the database holds 16 live alarms, 9 enabled and 7 disabled
- **THEN** `alarms` has 16 entries and the disabled ones carry `enabled: false`.

#### Scenario: Re-export after deleting an alarm
- **WHEN** an alarm is deleted in Tempo and the export is repeated
- **THEN** the file no longer contains it.

#### Scenario: A secret is present in the app
- **WHEN** the user has configured an AI provider key
- **THEN** the exported document contains no key material and no `aiSettings` object at all.

### Requirement: Exported sounds are resolved, not tokens
Every alarm's `sound` field MUST be the profile that would actually ring — resolved through
override → alarm sound → default sound → fallback — never the literal `"default"` (R09, R12).

#### Scenario: Alarm using the app default
- **WHEN** an alarm stores `sound: "default"` and the app default is `beep`
- **THEN** the exported entry has `sound: "beep"`.

#### Scenario: Per-alarm override wins
- **WHEN** an alarm has a stored override for that alarm id
- **THEN** the exported entry carries the override, not the app default.

### Requirement: Repeating schedules survive the transfer unchanged
`repeat`, `days`, `date`, `intervalMinutes`, `windowStart` and `windowEnd` MUST be copied verbatim,
with `days` keeping Tempo's Sunday-based indexing (0 = Sunday … 6 = Saturday) (R11).

#### Scenario: Weekly alarm
- **WHEN** an alarm repeats on `days: [1, 3, 5]`
- **THEN** the document carries `days: [1, 3, 5]` and `repeat: "days"`, without re-indexing.

#### Scenario: Interval alarm with a window
- **WHEN** an alarm repeats `interval` with `intervalMinutes: 30`, `windowStart: "09:00"`, `windowEnd: "18:00"`
- **THEN** all three fields appear in the document unchanged.

### Requirement: Importing is read-only and idempotent
Importing a setup MUST only read the source file. Importing the same file twice MUST produce the same
state as importing it once: no duplicated alarms, no duplicated journal rows (R13).

#### Scenario: The same file imported twice
- **WHEN** a document with N alarms is imported twice in a row
- **THEN** the alarm list holds N alarms after the second import, and each alarm appears exactly once.

#### Scenario: A corrupt or truncated file
- **WHEN** the chosen file is not valid JSON, or lacks the `tempo-setup` format marker
- **THEN** the import aborts with a message stating the reason, and the existing alarms, settings and
  journal are untouched.

#### Scenario: Source file is left alone
- **WHEN** an import completes
- **THEN** the source file's bytes and modification time are unchanged.
