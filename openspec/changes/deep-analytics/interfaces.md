# Interfaces: deep-analytics

## 1. Владельцы файлов

| Срез | Владелец | Файлы |
|---|---|---|
| MissPatterns | @fixer | src/services/alarmEvents.ts (агрегаты), src/services/aiCompiler.ts (экшен get_miss_patterns) |
| WeekCompare | @fixer | src/services/stats.ts (дельты), src/services/aiCompiler.ts (экшен get_week_compare) |
| AdviceTriggers | @fixer | src/services/aiCompiler.ts (промпт + compileLocalIntent), src/services/aiHistory.ts (только чтение/расширение, без смены формата) |
| BudgetGuard | @fixer | тесты размера контекста (новые), buildDomainContext лимиты при нужде |

Запретная зона: Rust, скрипты, компоненты (кроме чтения), чужие handy-parity файлы.

## 2. Замороженные контракты

- Stage-1 экшены/поля не переименовывать; только добавление.
- Дни 0=воскресенье везде. Анти-галлюцинация stage 1: числа ответа ∈ числам контекста.
- Дайджест ≤ ~40 скалярных полей (массив[7]/[24] считается за 1 поле-контейнер + элементы вне бюджета не учитываются, но сырые события запрещены).

## 3. Новые швы (имена стабильны)

```ts
get_miss_patterns { days?: 7|14|30 } -> {
  missedByWeekday: number[7],      // missed+snoozed, 0=Sun
  missedByHour: number[24],
  worstWeekday: number, worstHour: number,
  perAlarm: [{ alarmId, label, adherencePct, trend: 'up'|'flat'|'down', missStreak }]
}
get_week_compare {} -> {
  completionPctDelta, focusSecDelta, missedDelta,  // cur7d − prev7d
  insufficientData: boolean                         // true если prev7d пуста
}
// trend: сравнение adherence второй половины окна vs первой (±5pp = flat)
// missStreak: consecutive trailing missed/snoozed без done между
```

## 4. Пороги триггеров (заморожено)

| Триггер | Порог | Приоритет |
|---|---|---|
| low-adherence | completionPct < 70% за 7д | 1 |
| miss-streak | missStreak ≥ 3 по одному будильнику | 2 |
| wow-drop | completionPctDelta ≤ −20pp | 3 |
| snooze-habit | snoozed > done за 7д | 4 |
| dead-hour | >50% пропусков в одном часе | 5 |

Правила: один разбор = топ-2 триггера по приоритету; каждый триггер обязан цитировать
свои числа; нет триггеров → «всё в норме» + 1 поддерживающая цифра, без выдумок.
