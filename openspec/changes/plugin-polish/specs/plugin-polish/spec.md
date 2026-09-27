## ADDED Requirements

### Requirement: All sound settings live on one tab
Everything about alarm sound MUST live on the Audio tab: the built-in profiles, the vault audio file and the
user's melodies, each previewable from there (R01, R02).

#### Scenario: The Audio tab shows every source
- **WHEN** the user opens the Audio settings tab
- **THEN** the built-in profile picker, the vault file control and the melody list are all on that tab, each
  with a way to hear it.

#### Scenario: No separate custom sounds tab remains
- **WHEN** the settings tabs are listed
- **THEN** there is no separate "Custom Sounds" tab, and every control that used to live there is reachable on
  Audio.

#### Scenario: A previously chosen tab still opens somewhere
- **WHEN** a data file records that the user's last tab was the removed one
- **THEN** the settings open on the Audio tab instead of failing or opening nothing.

### Requirement: One sound list in the alarm editor
The alarm editor MUST offer a single sound list containing built-in profiles, user melodies and vault files
together, each labelled with its kind, and MUST NOT require a separate file-path field to use a file (R03).

#### Scenario: Choosing a file as an alarm's sound
- **WHEN** the user picks a vault file from the editor's sound list and saves
- **THEN** the alarm stores that file as its sound, and it rings with it.

#### Scenario: Kinds are distinguishable
- **WHEN** the list is opened
- **THEN** a profile, a melody and a file can be told apart without guessing, and the currently selected one is
  the one shown as chosen.

#### Scenario: The configured file is offered too
- **WHEN** a file is configured in the Audio settings tab
- **THEN** that file appears in the editor's sound list, so the same sound can be assigned without navigating
  the vault again.

### Requirement: The configured sound can be applied to an alarm in one press
The editor MUST offer a control that assigns the alarm the sound currently configured in settings (R04).

#### Scenario: Applying the configured sound
- **WHEN** the user presses "same as in settings" in the editor and saves
- **THEN** the alarm's sound is exactly the one configured on the Audio tab.

#### Scenario: Nothing configured
- **WHEN** no file is configured in settings and the user presses that control
- **THEN** nothing breaks: the alarm keeps a valid sound and the user is told why the control did nothing.

### Requirement: An alarm's sound is visible in the list
The alarms list MUST show which sound an alarm uses, distinguishing a profile, a melody and a file (R05).

#### Scenario: Reading a row
- **WHEN** an alarm uses a vault file or a melody
- **THEN** its row names that sound rather than showing nothing or a generic word.

### Requirement: Pomodoro settings explain the cycle and offer presets
The pomodoro settings MUST show what the numbers add up to, and MUST offer ready-made presets that apply in
one press (R06, R07).

#### Scenario: Reading the cycle
- **WHEN** the user looks at the timing fields
- **THEN** a hint states the resulting cycle (focus length, rest length, and after which focus the long rest
  comes).

#### Scenario: Applying a preset
- **WHEN** the user presses a preset
- **THEN** the timing fields take that preset's values, the hint updates, and the running clock uses them for
  the next phase.

#### Scenario: Editing after a preset
- **WHEN** the user changes one field after applying a preset
- **THEN** that change is kept and the other fields are untouched — a preset is a starting point, not a mode.

### Requirement: The timer shows progress as a ring
The widget's timer MUST show a progress ring alongside the remaining time, reflecting how much of the current
phase has passed, and MUST stop advancing while the clock is paused (R08, R09).

#### Scenario: Progress matches the phase
- **WHEN** a 25-minute focus phase has 10 minutes remaining
- **THEN** the ring is filled to roughly 60 percent, and the digits still read the remaining time.

#### Scenario: Paused
- **WHEN** the clock is paused
- **THEN** the ring stops where it is and does not drift while paused.

#### Scenario: Phase changes
- **WHEN** the phase changes between focus, short rest and long rest
- **THEN** the ring's appearance distinguishes the phases while the digits stay legible.

### Requirement: The widget animates an hourglass
The widget MUST show an hourglass whose sand drains over the current phase, reflecting the clock's real state
(R10, R11).

#### Scenario: Sand tracks the phase
- **WHEN** a phase runs from start to finish
- **THEN** the sand level moves from full to empty across that phase, read from the clock rather than a
  separate animation timer.

#### Scenario: Paused
- **WHEN** the clock is paused
- **THEN** the sand stops moving.

#### Scenario: Idle and phase change
- **WHEN** the clock is idle
- **THEN** the sand sits at the top, and when the phase changes the hourglass turns over.

### Requirement: Everything new respects the theme and breaks nothing
The new surfaces MUST use Obsidian's theme variables and stay legible in light and dark, and the ring screen,
deferral, marking done, the schedule switch, widget resizing, import/export and statistics MUST behave exactly
as before (R12, R13).

#### Scenario: Theme switch
- **WHEN** the theme changes between light and dark
- **THEN** the ring and the sand remain visible, with no hard-coded colour.

#### Scenario: Widget still fits
- **WHEN** the ring and the hourglass are added
- **THEN** the widget's controls still fit inside its frame at every allowed size, as before.
