## ADDED Requirements

### Requirement: The alarms screen answers "what do I do today"
The panel MUST open as a today-first view: occurrences still ahead come first in time order, the ones whose
time passed follow and are marked as passed, and everything else stays reachable without being in the way
(R01, R07).

#### Scenario: Opening the panel mid-day
- **WHEN** the user opens the alarms panel at 14:00
- **THEN** the alarms still to come today are listed first in time order, the passed ones follow with a
  passed marker, and the remaining days are in collapsible groups.

#### Scenario: Grouping by time of day
- **WHEN** the alarms are displayed
- **THEN** they are grouped into morning, day, evening and night by their time, each group can be collapsed,
  and the collapsed state survives a restart.

#### Scenario: Nothing is hidden
- **WHEN** the user looks for an alarm that already passed or is far in the future
- **THEN** it is present in the panel with its status, not filtered away.

### Requirement: The row says what to do, not just when
Each row MUST show the alarm's exercise text (its note) readably, next to its time, label and repetition,
without needing to open the editor or wait for a ring (R02).

#### Scenario: A row with an exercise
- **WHEN** an alarm carries a note of 60–400 characters
- **THEN** the row shows that text (at least two lines before any expansion), and the full text is reachable
  in the row itself.

#### Scenario: A row without a note
- **WHEN** an alarm has no note
- **THEN** the row stays compact and does not reserve empty space for text that does not exist.

### Requirement: Today's status is visible and can be set from the row
Every row MUST show today's state — done, passed without a mark, or still waiting — and MUST let the user
mark an alarm done directly, and unmark it, without waiting for the ring (R03, R04, R05, R06).

#### Scenario: Marking from the list
- **WHEN** the user presses done on a row
- **THEN** the row shows done immediately, one completion is recorded in the statistics, and exactly one row
  is appended to the journal — the same outcome as checking «Сделал» on the ring screen.

#### Scenario: Marking ahead of time
- **WHEN** the user marks an alarm that has not rung yet today
- **THEN** it counts as done for today and does not ring again today.

#### Scenario: Marking a passed alarm
- **WHEN** the user marks an alarm whose time passed
- **THEN** its passed marker is replaced by done and the statistics count it.

#### Scenario: Pressing done twice
- **WHEN** the user presses done twice on the same alarm in the same minute
- **THEN** the statistics and the journal contain exactly one completion.

#### Scenario: Unmarking
- **WHEN** the user unmarks an alarm marked done today
- **THEN** that completion is removed from the statistics and its journal row is removed, while every other
  record and every other day stays untouched.

### Requirement: The day's progress is stated once and consistently
The panel MUST show how much of today is done and how much is left, and the same numbers MUST appear in the
widget and the statistics screen (R08).

#### Scenario: Progress line
- **WHEN** the panel opens with six alarms due today and three marked
- **THEN** it shows "done 3 of 6" and the remaining count.

#### Scenario: Disabled alarms are not counted
- **WHEN** an alarm is switched off
- **THEN** it is excluded from both the total and the done count.

#### Scenario: One source for the numbers
- **WHEN** the panel, the widget and the statistics screen show today's progress
- **THEN** all three show the same figures, because they are computed by one function.

### Requirement: Settings are organised into tabs with the actions on them
The plugin settings MUST present one tab at a time — timings, sound, journal, statistics, custom sounds —
and MUST expose the main actions (create an alarm, open statistics, export, import) from the settings
themselves, not only from the command palette (R09, R10).

#### Scenario: Switching tabs
- **WHEN** the user switches a settings tab
- **THEN** only that group of controls is shown, and returning to the settings opens the same tab as last time.

#### Scenario: Actions are reachable
- **WHEN** the user is in the settings
- **THEN** creating an alarm, opening statistics, exporting and importing are each one press away, and each
  does what its command-palette counterpart does.

#### Scenario: Numbers are explained
- **WHEN** a timing is changed
- **THEN** a live hint states the resulting cycle (for example "focus 25 → short rest 5, long rest after the
  4th"), so the value's meaning is visible without trying it.

### Requirement: The widget shows the next training
The floating widget MUST show the next alarm due today with its time, label and the day's progress (R12).

#### Scenario: Next training line
- **WHEN** at least one alarm is still due today
- **THEN** the widget shows its time and label plus "done N of M", and updates without a reload.

#### Scenario: Nothing left today
- **WHEN** every alarm due today is done or the day is over
- **THEN** the widget says so plainly instead of showing a stale entry.

### Requirement: Statistics break down by alarm
The statistics screen MUST add a per-alarm breakdown over the last 7 days: how many times each alarm was
marked done and which days were closed (R13).

#### Scenario: Per-alarm numbers
- **WHEN** the user opens statistics after marking three different alarms over a week
- **THEN** each of those alarms is listed with its count, alongside the existing totals.

#### Scenario: Days covered
- **WHEN** an alarm was marked on two of the last seven days
- **THEN** those days are distinguishable for that alarm, not only the total.

### Requirement: New surfaces respect the theme
The new screens MUST use Obsidian's own theme variables, MUST be legible in light and dark themes, and MUST
keep the existing markup contracts that the plugin's tests rely on (R14).

#### Scenario: Theme switch
- **WHEN** the user switches between a light and a dark theme
- **THEN** the panel, the settings tabs, the widget line and the statistics breakdown remain legible, with no
  hard-coded colour that ignores the theme.

#### Scenario: Existing behaviour intact
- **WHEN** the new views are in use
- **THEN** the ring screen, deferral, import/export, custom sounds and the journal behave exactly as before.
