## ADDED Requirements

### Requirement: Row time is the next ring
An alarm row MUST present the moment the alarm will next ring as its primary time, not the alarm's configured start time (R01, R06).

#### Scenario: Interval alarm mid-window
- **WHEN** an alarm repeats every 60 minutes inside a 09:00–18:00 window and the current time is 13:20
- **THEN** the row shows the next ring (14:00) as the hero time, with the start time available as secondary detail.

#### Scenario: Daily alarm already passed today
- **WHEN** a daily 09:00 alarm is viewed at 11:00
- **THEN** the row shows tomorrow's ring as the hero time, never the past one.

### Requirement: Nearest alarms first
The Alarms tab MUST show the nearest alarms as the primary group and keep the remaining alarms behind an explicit collapse (R02, R06).

#### Scenario: Many alarms
- **WHEN** the user has more than five enabled alarms
- **THEN** the nearest ones appear first, each with a human countdown, and the rest are reachable through a collapsed group showing how many are hidden.

#### Scenario: Nothing scheduled soon
- **WHEN** no alarm is enabled
- **THEN** the primary group is empty with a clear empty state and no orphaned countdowns.

### Requirement: Exercise description on the row
An alarm's description (`note`) MUST be visible in full on its row and editable in the editor sheet (R03).

#### Scenario: Alarm with an exercise text
- **WHEN** an alarm carries «20 подтягиваний коленей к груди + фиксации уголка»
- **THEN** the whole text is readable on the row without being truncated to an ellipsis.

### Requirement: Alarm history feeds statistics
Every fired, snoozed, missed and completed alarm MUST be recorded, and the Statistics screen MUST show alarm totals, completion rate and streaks derived from that record (R04).

#### Scenario: Alarm rings and the user acts
- **WHEN** an alarm rings and the user presses «Сделал»
- **THEN** a `done` event is recorded for that alarm and the Statistics screen reflects it (count, completion rate, streak).

#### Scenario: Alarm rings while the app is closed
- **WHEN** the user opens the app after a missed alarm
- **THEN** the miss is recorded once and appears in the statistics, without duplicating on every launch.

### Requirement: One default sound with per-alarm override
The app MUST offer a default alarm sound applied to every alarm, which an individual alarm MAY override (R05).

#### Scenario: Default changes
- **WHEN** the user changes the default sound
- **THEN** every alarm without its own override rings with the new default — without editing each alarm.

#### Scenario: Per-alarm override
- **WHEN** one alarm has an explicit sound and the default changes
- **THEN** that alarm keeps its own sound.

### Requirement: List ordering
The alarm list MUST be ordered by time-to-next-ring rather than by the database's insertion order (R02).

#### Scenario: Ordering is deterministic
- **WHEN** the tab renders several enabled alarms
- **THEN** the one that will ring soonest is first, and the order does not depend on how rows were inserted.
