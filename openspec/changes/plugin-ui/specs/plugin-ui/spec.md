## ADDED Requirements

### Requirement: An alarm can be created and edited in the plugin
The plugin MUST let the user create a new alarm and edit any existing one from the alarms list, with every
field the importer understands: label, time, repeat kind, days, date, interval and its window, note, sound
and enabled state (R01, R02, R03).

#### Scenario: Creating an alarm from the list
- **WHEN** the user presses «Создать» in the alarms list, fills the label and time and saves
- **THEN** the alarm appears in the list with its next-ring countdown, and it rings at that time.

#### Scenario: Editing an existing alarm
- **WHEN** the user presses «Изменить» on a row, changes the label and time and saves
- **THEN** the row shows the new values, every other alarm is unchanged, and the new time is what rings.

#### Scenario: Cancelling an edit
- **WHEN** the user opens the editor and closes it without saving
- **THEN** nothing changes — not the alarm, not the list order, not the statistics.

#### Scenario: Every repeat kind is reachable
- **WHEN** the user chooses «по дням», «в дату» or «интервал»
- **THEN** the fields for that kind appear (weekday toggles, a date field, or interval minutes plus the
  window), and the saved alarm rings exactly on those occurrences.

#### Scenario: An invalid draft is refused with a reason
- **WHEN** the time is not `HH:MM`, or «по дням» is chosen with no day, or «интервал» with no positive step
- **THEN** saving is refused, the offending field is marked, and the message names what is wrong.

### Requirement: A ring can be deferred by 5, 10, 15 or 30 minutes
Every ring MUST offer «+5», «+10», «+15» and «+30»; deferring MUST silence the current ring and close the
takeover, and the same alarm MUST ring again after exactly that delay. Deferring MUST also be reachable from
the alarms list without waiting for a ring (R04, R05).

#### Scenario: Deferring from the ring screen
- **WHEN** an alarm rings and the user presses «+5»
- **THEN** the sound stops, the screen closes, and that alarm rings again five minutes later.

#### Scenario: Deferring from the list
- **WHEN** the user presses «Отложить» on an enabled alarm and chooses 10 minutes
- **THEN** the row shows it as deferred with a countdown, its scheduled time is suppressed, and it rings
  after ten minutes.

#### Scenario: A deferred alarm is not rung twice
- **WHEN** an alarm is deferred across the minute it would normally have rung in
- **THEN** it rings once, at the deferred time, and not at the original minute.

#### Scenario: Deferring does not change the schedule
- **WHEN** an alarm is deferred and later Obsidian is restarted
- **THEN** the alarm's own schedule is exactly as configured — the deferral did not rewrite its time, repeat
  or window.

### Requirement: An alarm can use a sound chosen from the vault
The user MUST be able to assign an audio file from the vault (mp3, wav, ogg, m4a, 3gp, flac) to an alarm;
that file MUST play at the alarm's volume and loop until the ring is stopped (R06, R08, R09).

#### Scenario: Assigning a file
- **WHEN** the user picks a vault file in the editor and saves
- **THEN** the alarm rings with that file, and the choice survives a restart.

#### Scenario: Previewing before saving
- **WHEN** the user presses play next to the chosen file
- **THEN** the file is heard at the configured volume, and stopping preview stops it.

#### Scenario: The file is missing or undecodable
- **WHEN** the referenced file was deleted, renamed or cannot be decoded
- **THEN** the alarm rings with the default sound and a notice states the reason; no silent ring occurs.

### Requirement: An alarm can use a melody built from notes
The user MUST be able to build a melody from notes (frequency and duration, several notes) and assign it to
an alarm; it MUST play on the same synthesizer as the built-in profiles (R07, R08, R09).

#### Scenario: Building and hearing a melody
- **WHEN** the user adds two or more notes, presses play, and saves the melody
- **THEN** the notes are heard as entered, the melody appears in the sound picker, and an alarm assigned to it
  rings with it.

#### Scenario: Saving a melody without notes
- **WHEN** the user tries to save a melody with no notes
- **THEN** saving is refused with a message naming the reason.

### Requirement: Statistics show focus and completed alarms
The plugin MUST show focus sessions and minutes, and completed alarms, for today, the last 7 days and the
last 30 days, plus a consecutive-day streak and a per-day strip (R10, R12, R13).

#### Scenario: Numbers grow on their own events
- **WHEN** a focus phase completes and an alarm's «Сделал» is checked
- **THEN** the statistics screen shows the session and the completion immediately, without a restart.

#### Scenario: Periods are correct
- **WHEN** a session happened 8 days ago
- **THEN** it is counted in the 30-day figure and not in the 7-day or today figures.

#### Scenario: Streak counts consecutive days
- **WHEN** the last three days each have at least one focus session and the day before that has none
- **THEN** the streak reads 3.

#### Scenario: Reaching the screen
- **WHEN** the user runs the statistics command, or opens it from the widget or the alarms list
- **THEN** the screen opens with the current numbers.

### Requirement: Statistics survive restarts and imports
Statistics MUST be stored in the plugin's own data file, MUST work whether or not the markdown journal is
enabled, and MUST NOT be erased by importing a setup (R11, R14).

#### Scenario: Restart keeps the numbers
- **WHEN** Obsidian is restarted after sessions were recorded
- **THEN** the same totals are shown.

#### Scenario: Import does not touch them
- **WHEN** a setup file is imported (replacing the alarm list)
- **THEN** the focus and completion totals are unchanged, and custom sounds remain assigned.

#### Scenario: Journal disabled
- **WHEN** journalling is switched off
- **THEN** statistics still accumulate and display.

#### Scenario: Existing data file without statistics
- **WHEN** the plugin loads a `data.json` written before this change
- **THEN** it reads it without error and shows zeroed statistics.

### Requirement: The plugin does not write outside its own folders
New features MUST keep the vault untouched apart from the plugin's own folder and the configured journal
folder; a chosen audio file MUST only be read (R17).

#### Scenario: Assigning a file leaves it alone
- **WHEN** an audio file is assigned and played
- **THEN** the file's bytes and modification time are unchanged.

#### Scenario: Nothing else is created
- **WHEN** the user creates alarms, defers rings, builds sounds and browses statistics
- **THEN** the only files touched are `data.json`, the plugin folder and the configured journal folder.
