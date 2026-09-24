## ADDED Requirements

### Requirement: Alarms view shares the Pomodoro surface language
The Alarms tab MUST render on a full-bleed ambient canvas with floating translucent panels, matching the Pomodoro/Dashboard surface, instead of a flat scrolling column (R01, R03, R04).

#### Scenario: User opens the Alarms tab
- **WHEN** user switches to the Alarms tab
- **THEN** the ambient canvas fills the content area edge to edge, the alarm list floats above it on translucent panels, and no flat opaque page background is visible.

### Requirement: Alarms list is the hero with generous free space
The alarm list MUST be the primary element; creation controls MUST NOT dominate the first screen (R01, R02).

#### Scenario: User has alarms
- **WHEN** the list is non-empty
- **THEN** rows show time, label, repeat summary and an enable toggle with comfortable spacing, and the only always-visible creation affordance is a single action (plus quick presets).

### Requirement: Alarm creation is one obvious, legible action
Creating an alarm MUST be reachable in one click from the view, and every primary button MUST be legible on the active theme — including a white accent (R02, R06).

#### Scenario: White accent theme
- **WHEN** the active accent colour is light (e.g. `#ffffff`)
- **THEN** primary buttons render with readable foreground/background contrast (no white-on-white) and remain visibly bordered or filled.

### Requirement: Alarms created outside the screen are never destroyed
Persisting an alarm list MUST NOT delete alarms the caller did not observe; alarms created by the AI intake MUST appear in the list and stay enabled (R05).

#### Scenario: AI intake applies a schedule
- **WHEN** the AI intake creates N alarms
- **THEN** the list shows N alarms, none of them soft-deleted (`deleted_at IS NULL`), and they survive the next persistence triggered by the screen.

#### Scenario: User deletes one alarm
- **WHEN** the user deletes an alarm in the UI
- **THEN** exactly that alarm is removed and every other alarm remains.

## ADDED Requirements

### Requirement: Alarms mount without the page gutter
The shell MUST mount the Alarms view without the standard content padding so the canvas can span the content area, matching the Pomodoro tab (R01, R03).

#### Scenario: Canvas spans the content area
- **WHEN** the Alarms tab is active
- **THEN** the view occupies the full content area with zero outer padding from the shell, so the canvas reaches the section-tab bar and the sidebar edge.
