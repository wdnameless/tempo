# Interfaces: ai-trainer-access

Глубокие модули, узкие швы. Швы живут на стороне потребителя (компилятор зовёт
сервисы, а не наоборот).

## 1. Владельцы файлов (зоны не пересекаются)

| Срез | Владелец | Файлы |
|---|---|---|
| FixAiContext | @fixer | src/services/aiCompiler.ts, src/services/alarms.ts (только комментарий days + extractLabelAndNote при нужде) |
| AddStatsReads | @fixer | src/services/aiCompiler.ts (read-actions + контекст), src/services/aiHistory.ts (оживление), src/services/stats.ts + alarmEvents.ts (только чтение, без смены формата хранения) |
| TrainerFlow | @fixer | src/services/aiCompiler.ts (план-диалог), src/components/AIScheduleIntake.tsx, src/components/AIChatDrawer.tsx (только рендер превью плана; стиль — чужой срез) |
| VerifyMock | @fixer | src/services/__tests__/aiTrainer*.test.ts (новые), моки AIGateway |

Контракт превью для CDP smoke: `data-testid="ai-plan-preview"`, кнопки `ai-plan-confirm` / `ai-plan-cancel`.

Запретная зона: src/components/AIChatDrawer.tsx стили/лейаут (владелец — weakspot-qa-ui/FlagshipDashboardAi).

## 2. Замороженные контракты

- Дни недели: 0=воскресенье везде (TS + Rust + промпты). Регрессионный тест обязателен.
- Существующие тесты aiCompiler* — контракт: зелёные до и после.
- Формат StoredSession/alarm_events в SQLite не меняется; только новые чтения.

## 3. Новые/расширенные швы

```ts
// aiCompiler: read-actions (имена стабильны, поля — минимум)
get_stats_digest { period: 'week' | 'month' } -> {
  alarmCompletionPct, alarmDone, alarmMissed, alarmSnoozed,
  currentStreak, longestStreak, focusSecByDay[7], peakHour, pomodoroCount
}
get_alarm_history { alarmId?, limit } -> AlarmEvent[]  // fired/done/missed/snoozed
query_focus { days } -> { totalSec, byDay, byHour, streaks }
// update_alarm расширяется: days?, repeat?, intervalMinutes?, sound?, voicePrompt?
// build_plan: регистрация в KNOWN_ACTIONS (без смены семантики executeAction)
```

```ts
// Контекст: агрегаты вместо обрезки
buildDomainContext: alarms (полные repeat/days/sound, ≤200) + statsDigest + alarmHistory(≤50, агрегаты по будильнику)
```

## 4. Промпт-контракт (анти-галлюцинация)

- Совет обязан ссылаться только на числа из `statsDigest`/`alarmHistory`.
- Нет данных → «пока мало данных», а не выдуманные цифры.
- Мок-тест проверяет: цифры в ответе ∈ цифрам контекста.
