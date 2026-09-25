## ADDED Requirements

### Requirement: Plugin loads in the vault without errors
A community plugin MUST be installable into the vault and load cleanly: `onload()` registers its
views, commands and settings, `onunload()` removes them, and no error reaches the developer console on
either path (R01, R18).

#### Scenario: Enabling the plugin
- **WHEN** the plugin is enabled in a vault that has never run it
- **THEN** the console shows no error, the ribbon icon appears, and the settings tab is reachable.

#### Scenario: Disabling and re-enabling
- **WHEN** the user disables the plugin and enables it again
- **THEN** the widget, commands and ring timer are registered again exactly once (no duplicate ribbon
  icons, no duplicated command ids).

### Requirement: Pomodoro clock drives focus and rest cycles
The plugin MUST run a pomodoro clock with focus, short-rest and long-rest phases, a start/pause
control, a reset, a skip, a cycle counter «N из 4» and a completed-today counter (R02).

#### Scenario: Focus finishes
- **WHEN** a focus phase reaches zero
- **THEN** the clock rings, advances to the short-rest phase, and the completed-today counter increases by one.

#### Scenario: Fourth focus finishes
- **WHEN** the fourth focus phase of a cycle reaches zero
- **THEN** the next phase is a long rest and the cycle index returns to the first focus.

#### Scenario: Pause and resume
- **WHEN** the clock is paused mid-phase and resumed later
- **THEN** the remaining time continues from where it stopped, not from the phase start.

#### Scenario: Plugin restart with a running clock
- **WHEN** Obsidian restarts while a phase was running
- **THEN** the clock restores its phase, its cycle index and a remaining time that accounts for the
  elapsed wall-clock time (never a negative or a stalled value).

### Requirement: Timings come from the imported setup
Focus length, short-rest length, long-rest length, the number of focus phases before a long rest and
auto-start MUST come from the imported setup; the user MUST be able to override them in plugin settings
(R03, R17).

#### Scenario: Setup with 50/10/20 and long break every 4
- **WHEN** that setup is imported
- **THEN** the first focus phase is 50 minutes, a short rest is 10, the long rest is 20, and the long
  rest arrives after the fourth focus.

#### Scenario: Manual override
- **WHEN** the user changes the focus length in the plugin settings
- **THEN** the change applies to the next phase and survives a restart.

### Requirement: Imported alarms ring while Obsidian runs
Enabled alarms MUST ring at their scheduled local time while Obsidian is running: each occurrence must
produce exactly one ring, `once` and `date` alarms MUST be consumed, and nothing may ring for a disabled
alarm (R04, R15).

#### Scenario: Alarm fires
- **WHEN** the local time reaches an enabled alarm's slot
- **THEN** exactly one ring starts — sound plus the takeover screen — and the ring is not repeated for
  the same minute.

#### Scenario: Alarm during the first minutes after Obsidian starts
- **WHEN** an alarm's minute passed while Obsidian was closed
- **THEN** the plugin surfaces it as missed on the next start instead of ringing silently late.

#### Scenario: Disabled alarm
- **WHEN** an alarm has `enabled: false`
- **THEN** it never rings and its next occurrence is not scheduled.

#### Scenario: Once and date alarms
- **WHEN** a `once` or `date` alarm fires
- **THEN** it is disabled afterwards and does not ring again.

#### Scenario: Repeat kinds
- **WHEN** alarms with `daily`, `days`, `date` and `interval` repeats are imported
- **THEN** each rings only on the days and minutes its repetition describes, with `days` interpreted as
  Sunday-based indices.

### Requirement: The takeover shows the whole alarm and can be silenced
The ring screen MUST show the alarm's full label and note (complete text, wrapped, never truncated),
MUST offer a mute that silences the sound while keeping the screen, and MUST offer a done checkbox that
closes the screen and records exactly one completion (R04, R05).

#### Scenario: Full exercise text
- **WHEN** an alarm with a long note rings
- **THEN** the entire note is visible on the screen without ellipsis or scrolling past it.

#### Scenario: Mute toggled on
- **WHEN** the user mutes the ring
- **THEN** the sound stops, the screen stays, and no journal entry is written; toggling again restores the sound.

#### Scenario: Done checked
- **WHEN** the user checks «Сделал»
- **THEN** the screen closes and exactly one journal row is written, even if the control is pressed twice.

#### Scenario: Alarm rings while the user is elsewhere in Obsidian
- **WHEN** an alarm fires while another note has focus
- **THEN** the takeover appears above the workspace and is visible without switching views manually.

### Requirement: Ring sound comes from Tempo's profiles
The plugin MUST synthesize the seven built-in Tempo profiles (`gentle`, `chime`, `arpeggio`, `bell`,
`radar`, `energetic`, `beep`) and MUST play the alarm's imported profile at the imported volume. An
unknown profile (for example a user file path) MUST fall back to the default sound with a reported reason
(R12).

#### Scenario: Imported profile is used
- **WHEN** an alarm's imported sound is `beep`
- **THEN** the ring plays the beep motif, not a generic placeholder beep.

#### Scenario: Unknown profile
- **WHEN** an alarm's sound is a filesystem path
- **THEN** the ring plays the default profile and the import report lists that alarm with the reason.

### Requirement: Alarm list shows what rings next
The plugin MUST offer a list of upcoming rings with each alarm's time, label, repetition summary, a live
countdown to the next occurrence and an enable toggle that edits the stored alarm (R06).

#### Scenario: Sorted by next ring
- **WHEN** the list opens with several enabled alarms
- **THEN** the soonest ring is first and each row shows a countdown that decreases as time passes.

#### Scenario: Toggling from the list
- **WHEN** the user switches an alarm off in the list
- **THEN** that alarm stops ringing and the state is persisted for the next session.

### Requirement: Obsidian commands drive the plugin
The plugin MUST register commands for showing or hiding the widget, pausing or resuming the clock,
ringing the next alarm's information, importing a setup, exporting a setup and opening the journal, and
MUST expose a ribbon control for the widget (R07).

#### Scenario: Widget toggle command
- **WHEN** the command «Показать/скрыть виджет Tempo» is run from the palette
- **THEN** the floating widget appears or disappears without a reload.

#### Scenario: Import command
- **WHEN** the import command runs
- **THEN** a file picker opens, and after a successful import a notice reports how many alarms were
  imported and which entries were skipped.

### Requirement: Import replaces the list with a report
Importing a setup MUST replace the plugin's alarm list as a whole after confirmation, apply the pomodoro
timings, and report imported and skipped counts. An entry that cannot be used MUST be skipped with its
reason rather than failing the whole import (R10, R12, R13).

#### Scenario: Confirmation gate
- **WHEN** the user picks a valid file while alarms already exist
- **THEN** a confirmation states that the current list will be replaced, and cancelling changes nothing.

#### Scenario: Partially unusable file
- **WHEN** a document holds 3 valid alarms and 1 entry with an unreadable time
- **THEN** 3 alarms are imported, the fourth is listed in the report with its reason, and the settings
  and timings are applied.

#### Scenario: Import report is visible afterwards
- **WHEN** an import finishes
- **THEN** the settings tab shows the count and the time of the last import until the next one.

### Requirement: Focus and completions are journalled as markdown
A completed focus session and a checked alarm MUST be appended as one row to a monthly markdown journal
inside the vault (`Journal/Tempo/YYYY-MM.md` by default, folder configurable), in a table readable by
Dataview (R14).

#### Scenario: Focus session completes
- **WHEN** a focus phase finishes and the plugin is configured to journal it
- **THEN** one row with the local time, type `Помодоро`, the focus length and outcome `Завершено` is
  appended, and the file exists even if this is the first row of the month.

#### Scenario: Alarm done is checked
- **WHEN** the user checks «Сделал» on a ring
- **THEN** one row with type `Будильник`, the alarm label and outcome `Сделал` is appended.

#### Scenario: The journal cannot be written
- **WHEN** the configured folder is not writable
- **THEN** the plugin reports the failure once and keeps working; it does not retry in a loop or lose
  the alarm state.

### Requirement: State survives restarts and the vault is respected
Settings, alarms, counters and the journal folder MUST persist in the plugin's own data file, and the
plugin MUST NOT modify any vault file outside its journal folder and its own plugin folder (R19, R20).

#### Scenario: Restart restores the list
- **WHEN** Obsidian is restarted after an import and a settings change
- **THEN** the alarms, the timings, the default sound, the volume and the journal folder are all as they were.

#### Scenario: No stray writes
- **WHEN** the plugin runs for a day with the ring, the widget and the list in use
- **THEN** the only files it has written are its own `data.json`, the journal markdown files, and
  Obsidian's own plugin bookkeeping.
