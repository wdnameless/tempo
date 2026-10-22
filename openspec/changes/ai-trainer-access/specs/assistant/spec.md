# Spec: ai-trainer-access

## ADDED Requirements

### Requirement: AI stats read actions

The AI compiler SHALL expose read actions for execution statistics.

#### Scenario: weekly digest query

- WHEN the compiler executes `get_stats_digest { period: 'week' }`
- THEN it returns alarm completion counts (done/missed/snoozed/fired), completion pct, current/longest streak, focus seconds by day, peak hour, pomodoro count.

#### Scenario: alarm history query

- WHEN the compiler executes `get_alarm_history { alarmId }`
- THEN it returns the alarm's lifecycle events (fired/done/missed/snoozed) newest-first up to limit.

### Requirement: stats digest in LLM context

The domain context builder SHALL inject precomputed stats aggregates.

#### Scenario: digest present

- WHEN the system prompt context is built for a user with alarm/focus history
- THEN the context contains statsDigest with the same numbers the read actions return (single source).

#### Scenario: no data honesty

- WHEN the user has no execution history
- THEN the assistant says data is insufficient instead of inventing numbers.

### Requirement: training plan to alarms flow

The assistant SHALL turn a training plan dialogue into alarms with exercise descriptions.

#### Scenario: plan to preview

- WHEN the user confirms a training plan (days + exercises)
- THEN the assistant proposes create_alarms with repeat/days and exercise text in note/voicePrompt, shown as a preview card before creation.

#### Scenario: tracking round-trip

- WHEN a training alarm fires and the user marks done/missed/snoozed
- THEN the event lands in alarm_events and is visible to get_alarm_history and the digest.

## MODIFIED Requirements

### Requirement: full domain context

The context builder SHALL include complete alarm rules (repeat/days/sound) instead of stripping them.

#### Scenario: repeat preserved

- WHEN context is built for a user with a Mon/Wed/Fri alarm
- THEN the context shows its repeat rule and days (0=Sunday).

### Requirement: update_alarm full patch

`update_alarm` SHALL accept days, repeat, intervalMinutes, sound, voicePrompt in addition to label/time/enabled/note.

#### Scenario: reschedule days

- WHEN the compiler executes update_alarm with days [1,3,5]
- THEN the alarm rings Mon/Wed/Fri and keeps other fields.

### Requirement: build_plan registered

`build_plan` SHALL be registered in KNOWN_ACTIONS so LLM proposals execute instead of falling back to noop.

#### Scenario: plan executes

- WHEN the LLM returns a build_plan action JSON
- THEN executeAction runs it (task batch created) instead of noop.
