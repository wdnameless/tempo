## ADDED Requirements

### Requirement: The default sound offers every kind of sound
The default-sound setting MUST offer the same choices as the alarm editor: the built-in profiles, the vault
audio file and the user's melodies, so a custom sound can be made the default (R01).

#### Scenario: The list is as wide as the editor's
- **WHEN** the default-sound list is opened
- **THEN** it contains the built-in profiles, the configured vault file and every user melody, each
  distinguishable by kind.

#### Scenario: Choosing a custom default
- **WHEN** the user picks a vault file or a melody as the default and saves
- **THEN** the setting stores that choice, and an alarm whose sound is "default" rings with it.

#### Scenario: The choice survives a restart
- **WHEN** Obsidian is restarted after a custom default was chosen
- **THEN** the setting still holds that sound and alarms with "default" still ring with it.

### Requirement: A broken default sound reports instead of going silent
When the chosen default cannot be played — the file was moved, deleted or cannot be decoded — the ring MUST
fall back to a built-in profile and the user MUST be told why (R03).

#### Scenario: The file disappeared
- **WHEN** an alarm with the "default" sound rings and the configured file no longer exists
- **THEN** a built-in profile plays instead of silence, and a notice names the missing file.

#### Scenario: The listener is told once, not repeatedly
- **WHEN** the same broken default is used again
- **THEN** the ring still plays the fallback, and the user is not buried in repeated notices for the same
  cause.

### Requirement: Pomodoro presets are reachable from the widget
The floating widget MUST offer the pomodoro presets, applying one in a single press without opening the
settings (R04).

#### Scenario: Applying a preset from the widget
- **WHEN** the user presses a preset on the widget
- **THEN** the four timing values change to that preset, and the timer and the cycle hint reflect them
  immediately, with no restart and no settings screen.

#### Scenario: The timer follows while running
- **WHEN** a preset is applied while the clock is not running
- **THEN** the next phase uses the new durations, and the displayed remaining time matches the new focus
  length.

### Requirement: A preset is a starting point, not a mode
Applying a preset MUST write the same settings a manual edit writes, so a later manual change sticks and
leaves the other values alone (R06).

#### Scenario: Editing after a preset
- **WHEN** the user applies a preset and then changes one duration in the settings
- **THEN** only that duration changes and the rest keep the preset's values.

#### Scenario: No hidden mode
- **WHEN** the settings are inspected after a preset was applied and then a field was edited
- **THEN** they hold exactly the values on screen — there is no separate "active preset" overriding them.

### Requirement: The widget still fits after the presets are added
Adding the preset controls MUST NOT break the widget's geometry: at the minimum, the default and the user's
size, every control stays inside the frame without the body needing to scroll at the default (R07).

#### Scenario: Measured at three sizes
- **WHEN** the widget's controls are measured at the minimum, the default and a custom size
- **THEN** every control's rectangle lies inside the widget's rectangle, and at the default size nothing
  needs scrolling.

### Requirement: Nothing else changes
The ring, the hourglass, the schedule switch, resizing, deferral, marking a training done, the journal, the
statistics and the editor's single sound list MUST behave exactly as before (R08, R09).

#### Scenario: Earlier features intact
- **WHEN** the earlier features are used after this change
- **THEN** each behaves as it did, and the new controls use Obsidian theme variables so they stay legible in
  both themes.
