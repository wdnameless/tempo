# Spec: cdp-smoke-unblock

## ADDED Requirements

### Requirement: gated remote debug port

The app SHALL open a CDP remote-debugging port only under a triple gate
(env flag + valid port + debug build).

#### Scenario: no flag, no port

- WHEN the app launches without TEMPO_ENABLE_REMOTE_DEBUG
- THEN no `--remote-debugging-port` argument is passed and CDP is unreachable.

#### Scenario: flag in debug opens CDP

- WHEN debug build launches with TEMPO_ENABLE_REMOTE_DEBUG=1 and
  TEMPO_REMOTE_DEBUG_PORT=9222
- THEN the main window carries `--remote-debugging-port=9222` and CDP answers.

#### Scenario: release stays silent

- WHEN a release build launches even with the env flag set
- THEN no debug port opens (`#[cfg(debug_assertions)]` gate).

#### Scenario: invalid port falls back

- WHEN the port value is empty, non-numeric, or outside 1024–65535
- THEN zero browser args are attached (safe fallback).

### Requirement: live smoke scenarios green

Scenarios A (alarm→event→stats) and B (dialogue→draft→alarms) SHALL pass
over CDP with screenshots.

#### Scenario: alarm round-trip

- WHEN scenario A runs against the debug port
- THEN a once-alarm fires, its event row exists, StatsView reflects it, screenshot saved.

#### Scenario: plan dialogue

- WHEN scenario B runs
- THEN the preview appears, confirm creates alarms, screenshot saved.

### Requirement: E2E view matrix

All 14 views SHALL pass navigate→render-signal→assert→screenshot via
`--scenario matrix`.

#### Scenario: matrix green

- WHEN the matrix runs
- THEN each of the 14 views renders its signal element and the report table shows PASS.
