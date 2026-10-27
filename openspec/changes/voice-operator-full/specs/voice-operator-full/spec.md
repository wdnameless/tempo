# Spec delta: voice-operator-full

## ADDED Requirements

### Requirement: MCP Tier 1 execution
The dispatcher SHALL route eligible tools through MCP stdio servers
supervised as child processes, with health checks and restart.

#### Scenario: shell via MCP sidecar
- GIVEN a configured MCP server exposing a shell tool
- WHEN the model calls it during a Live session
- THEN the call executes via JSON-RPC stdio and the result returns as a
  FunctionResponse without blocking the voice loop.

### Requirement: Async worker pool with re-injection
Tool calls SHALL run in background workers keyed by call id; results SHALL
re-inject into the active session; long runs SHALL narrate progress.

#### Scenario: long task doesn't freeze voice
- GIVEN a running Hermes task plus an active call
- WHEN the user keeps talking for 60s mid-task
- THEN the voice loop stays responsive and the result arrives as a model
  turn on completion.

### Requirement: Dynamic host control surface
The host SHALL expose tool register/unregister, silent context inject, mic
mute, vision target switch, and cursor-feedback events.

#### Scenario: tools update mid-call
- GIVEN an active Live session
- WHEN the UI registers a new tool declaration
- THEN the next model turn can call it without reconnecting.

## MODIFIED Requirements

### Requirement: Turn-taking hardening
Turn completion SHALL respect interaction status with an 800ms silence
watchdog; bundled server fields SHALL all be processed per message.

#### Scenario: no premature turn seal
- GIVEN a model still reasoning after `turn_complete`
- WHEN interaction status is active
- THEN the turn stays open and seals only after idle + silence.
