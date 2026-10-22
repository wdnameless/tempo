# Spec: deep-analytics

## ADDED Requirements

### Requirement: miss pattern analysis

The compiler SHALL expose missed/snoozed distributions by weekday and hour
plus per-alarm adherence trends.

#### Scenario: patterns query

- WHEN `get_miss_patterns { days: 7 }` executes
- THEN it returns missedByWeekday[7], missedByHour[24], worstWeekday, worstHour,
  and perAlarm adherencePct/trend/missStreak.

### Requirement: week-over-week comparison

The compiler SHALL compare the current 7 days against the prior 7 days.

#### Scenario: deltas present

- WHEN `get_week_compare` executes with data in both windows
- THEN it returns completionPctDelta, focusSecDelta, missedDelta with
  insufficientData=false.

#### Scenario: empty prior week honesty

- WHEN the prior 7-day window has no data
- THEN insufficientData=true and no deltas are fabricated.

### Requirement: grounded advice triggers

Advice SHALL cite pattern/delta/trend numbers from context using frozen thresholds.

#### Scenario: low adherence triggers

- WHEN 7-day completion is below 70%
- THEN the разбор leads with the low-adherence trigger and its exact numbers.

#### Scenario: numbers stay grounded

- WHEN advice is generated
- THEN every number in the answer exists in the provided context numbers.

### Requirement: context budget guard

The digest SHALL stay within ~40 scalar fields with no raw event logs.

#### Scenario: budget enforced

- WHEN the domain context is built for a heavy user
- THEN scalar field count is ≤ ~40 and raw events stay within legacy limits.
