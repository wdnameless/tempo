# Delta — persistence

## Modified Requirements

### Requirement: REQ-BACKUP-CODEC
`exportJson` SHALL read current repo state (not the cache); `importJson` SHALL
restore alarms/tasks/notes/chat without field loss plus aiSettings/dynamicUi.
Legacy backups SHALL import or be rejected with an explicit error.

#### Scenario: backup-round-trip
- WHEN export → import runs on data with done tasks, chat roles, settings
- THEN all fields and settings survive the cycle.

### Requirement: REQ-NOTE-WRITE
Note file+DB write SHALL report success/failure; failure SHALL surface in UI,
preserve the draft, and offer retry. Silent `catch {}` on write paths is forbidden.

#### Scenario: write-failure
- WHEN the vault file write fails during save
- THEN the UI shows an error AND the editor text is preserved AND retry works.

### Requirement: REQ-ALARM-MAPPER
Alarm row↔entity mapping SHALL preserve date/intervalMinutes/windowStart/windowEnd.

#### Scenario: mapper-round-trip
- WHEN a date/interval alarm passes row→entity→row
- THEN all scheduling fields are unchanged.

### Requirement: REQ-SCHEDULER-ONCE
A missed `Repeat::Once` alarm SHALL be disabled (enabled=false) so it never
rings the next day. `Repeat::Date` behavior is unchanged.

#### Scenario: missed-once
- WHEN a Once alarm passes its slot beyond catch-up
- THEN it lands in missed AND enabled becomes false.
