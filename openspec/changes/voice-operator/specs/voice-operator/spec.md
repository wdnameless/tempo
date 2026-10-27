# Spec delta: voice-operator

## ADDED Requirements

### Requirement: Spoken Hermes progress narration
While a Hermes run is open, progress events SHALL be narrated aloud in
short Russian updates through the existing announcement path.

#### Scenario: user hears what Hermes is doing mid-run
- GIVEN an open Hermes run emitting `tool.started` SSE events
- WHEN 8+ seconds passed since the last narration and the user is silent
- THEN a model turn "Hermes: …" appears in the transcript and is spoken.

### Requirement: hermes_task delegate tool
Gemini SHALL have a `hermes_task` tool that delegates open-ended tasks to
Hermes with delegate-vs-local guidance, gated by access level.

#### Scenario: model delegates dev work
- GIVEN access level `full` and a "продолжи разработку" request
- WHEN the model calls `hermes_task`
- THEN a Hermes run is created without a confirm card and its completion
  is announced in the call.

### Requirement: cli-anything operator profile
Dispatched Hermes tasks SHALL carry a profile directing deterministic
app control via `cli-anything` CLIs with Windows invocation rules.

#### Scenario: profile attached to dispatch
- GIVEN a `hermes_task` dispatch
- WHEN the Hermes `input` is composed
- THEN it is prefixed with the operator profile block.
