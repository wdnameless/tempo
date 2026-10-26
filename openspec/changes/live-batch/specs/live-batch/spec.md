# Spec delta: live-batch

## MODIFIED Requirements

### Requirement: Live status emissions are crash-safe
`live://state` consumers SHALL merge partial payloads over the previous
status; producers SHALL send full `LiveStatus` at reconnect and await-arm.

#### Scenario: reconnect never crashes the panel
- GIVEN a live session that drops and reconnects
- WHEN the backend emits the reconnecting state
- THEN the panel keeps the previous model id visible and renders no error.

### Requirement: Conversation history shows both sides
Every spoken model turn SHALL appear in the panel list and persist via
`liveHistory` exactly like user turns.

#### Scenario: model answer survives a restart
- GIVEN a completed model turn in a call
- WHEN the app restarts and the panel opens
- THEN the model turn text is listed with role Gemini.

## ADDED Requirements

### Requirement: Single-config panel header
The panel header SHALL show one running-config line; mic level SHALL read as
a labelled row inside the orb block; the dictation pill SHALL NOT render
while the assistant drawer is open.

#### Scenario: no doubled config, no pill overlap
- GIVEN an open Live panel during a call
- WHEN the user looks at the header and the chat input
- THEN model+voice appear once, and no pill covers the input.

### Requirement: Hermes dispatch tools with access levels
The agent SHALL expose `hermes_dispatch` / `hermes_status` tools backed by
the local Hermes gateway, gated by the user's `accessLevel`
(`ask`/`apps`/`full`, default `ask`).

#### Scenario: voice task reaches Hermes and reports back
- GIVEN access level `full` and a running Hermes gateway
- WHEN the user says "открой Гермес и продолжи разработку"
- THEN a Hermes run is created, its completion is announced in the call,
  and the exchange is logged with prompt + result summary.
