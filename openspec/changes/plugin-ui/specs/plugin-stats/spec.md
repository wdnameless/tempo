## ADDED Requirements

### Requirement: Statistics are kept in the plugin's data file
Focus sessions and completed alarms MUST be recorded in the plugin's own `data.json` as they happen, so the
screen works with the markdown journal disabled or its folder unavailable (R11, R12).

#### Scenario: Session recorded on completion
- **WHEN** a focus phase completes
- **THEN** one session record (local date-time, minutes, phase) is added and persisted.

#### Scenario: Completion recorded once
- **WHEN** an alarm's «Сделал» is checked twice
- **THEN** exactly one completion record is stored, matching the journal's single row.

#### Scenario: Journal unavailable
- **WHEN** the journal folder cannot be written
- **THEN** statistics still record and display; the journal error is reported on its own, as today.

### Requirement: Statistics are presented without external tooling
The screen MUST render its numbers with the data already in memory — no vault read, no Dataview, no external
service — and MUST format counts and durations consistently (R10, R13).

#### Scenario: Opening the screen is instant
- **WHEN** the user opens the statistics screen
- **THEN** it renders from the plugin's own state without reading any file.

#### Scenario: Russian plurals and durations
- **WHEN** the totals are 1 session, 2 sessions and 5 sessions, and the duration is 8 hours 20 minutes
- **THEN** the labels read correctly for each count and the duration is shown as hours and minutes.

### Requirement: Retention is bounded
Raw event records MUST be pruned once they are older than the retention ceiling, while daily aggregates for
the same period MUST be preserved so long-range totals stay correct (R10).

#### Scenario: Old raw events are dropped, totals stay
- **WHEN** events older than the retention ceiling exist
- **THEN** the raw records are removed, and the today/7-day/30-day figures are unchanged from before pruning.

#### Scenario: Aggregates answer the long range
- **WHEN** a session is recorded
- **THEN** both the raw record and the per-day aggregate are updated.
