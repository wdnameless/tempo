# Recon: deep-analytics (T4 BudgetGuard)

## Context & Digest Token Budget (R06)

Evaluated `buildDomainContext` for heavy synthetic user (200 alarms, 30d sessions / 120 sessions, 50 raw alarm events, 50 calendar events).

### 1. StatsDigest Scalar Fields (count: 10 <= 40)
- `alarmCompletionPct`: scalar number
- `alarmDone`: scalar number
- `alarmMissed`: scalar number
- `alarmSnoozed`: scalar number
- `alarmFired`: scalar number
- `currentStreak`: scalar number
- `longestStreak`: scalar number
- `focusSecByDay`: number[7] container array (counted as 1 field container, elements outside budget)
- `peakHour`: scalar number | null
- `pomodoroCount`: scalar number

Raw event logs: 0 in digest (no raw events, no IDs, no individual timestamps).

### 2. Legacy Caps Enforcement
- `alarmHistory.items` & `events`: <= 50 (legacy limit preserved)
- `alarms.items`: <= 200 (legacy limit preserved, truncation flag set on overflow)
- `timerSessions.recent` & `items`: <= 20 (legacy limit preserved, aggregates: 5 compact scalars)
- `events.items`: <= 100 (legacy limit preserved)

### 3. Overrun Status
No overrun detected: `statsDigest` strictly maintains 10 fields <= 40 without requiring lossy field dropping; existing contracts preserved.
