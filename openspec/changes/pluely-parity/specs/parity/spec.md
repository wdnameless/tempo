# parity spec delta

## ADDED Requirements

### Requirement: Pill overlay

The system SHALL float an always-on-top draggable pill with Dictation/Meeting modes, indicators, pin, stealth, code-mode, and opacity control.

#### Scenario: float over a call

- WHEN the user invokes the pill THEN a transparent bar appears above other windows with live indicators and a dockable feed panel.

### Requirement: Dual-stream loop

The system SHALL ingest mic + loopback as tagged me/them streams with turn-gate, fillers, and auto-ask/manual modes.

#### Scenario: interview turn

- WHEN the interlocutor speaks THEN a `them` segment assembles, a filler shows instantly, and the answer streams after the silence gap.

### Requirement: Modes and learning feed

The system SHALL render thought-trace and livecode modes, corrections, thumbs/reasons, rule candidates, and behavior-watch prompts.

#### Scenario: capture learning

- WHEN the user thumbs-down an answer with a reason THEN a style rule is stored and applied to later answers.

### Requirement: Dashboard parity

The system SHALL provide chats export/thread, prompts search/templates/wizard, shortcuts/audio/screenshot/responses/models/dev-space management.

#### Scenario: manage providers

- WHEN the user opens dev-space THEN providers, keys, model discovery, and test pings work without leaving TEMPO.

### Requirement: RAG and memory

The system SHALL ground prompts in resume/vacancy/job profiles and FTS memory hits.

#### Scenario: grounded answer

- WHEN memory holds a past fact THEN the prompt contains the retrieved hit and the answer reflects it.
