# interview spec delta

## ADDED Requirements

### Requirement: Interview tab

The system SHALL render an «Интервью» sidebar section opening an interview view in the main window.

#### Scenario: open tab

- WHEN the user clicks «Интервью» THEN the interview view renders with session controls and an empty feed.

### Requirement: Live session loop

The system SHALL assemble final STT transcripts into questions and stream AI answers into the feed.

#### Scenario: question answered

- WHEN a session is live and finals stop for the scenario silence gap THEN one streaming answer turn appears under the assembled question.
- WHEN the user presses «Ответить» THEN the current buffer is answered immediately.

### Requirement: Interview storage

The system SHALL persist sessions, turns, and prompts in namespaced tempo.db tables via interview_* commands.

#### Scenario: round-trip

- WHEN a session is created, turns appended, and the session re-fetched THEN all turns return in order.

### Requirement: Clean-room boundary

The system SHALL contain no GPL-licensed Pluely code, identifiers, or binaries.

#### Scenario: tree audit

- WHEN the tree is grepped for pluely-asr/9877/ECHO_AI/com.srikanthnani THEN no matches exist outside openspec/workflow docs.
