# Interfaces: weakspot-qa-ui

## 1. Владельцы файлов (зоны не пересекаются)

| Срез | Владелец | Файлы |
|---|---|---|
| FixUiWeakspots | @fixer | src/main.tsx (экран ошибки), src/components/speech/SpeechPanel.tsx, src/components/player/PlayerView.tsx (только адаптив), src/components/NotesView.tsx (только выход из ловушки), src/components/DashboardView.tsx (только навигация с id), src/components/CalendarView.tsx:560 (клавиатурность), src/index.css (токены) |
| FlagshipDashboardAi | @designer | src/components/DashboardView.tsx (стиль/лейаут), src/components/AIChatDrawer.tsx (стиль/лейаут), src/index.css (новые токены), удаление ThemeColors-моста и хардкода в тронутых файлах |
| VerifyRustRisks | @fixer | src-tauri/** (только воспроизведённые падения), scripts/*.mjs (только чинка harness) |
| SmokeLive | @fixer | scripts/app-qa.mjs, scripts/cdp.mjs (сценарии), отчёт в recon.md |

Граница FixUiWeakspots ↔ FlagshipDashboardAi: механика/навигация vs стиль/лейаут.
Одни файлы — разные строки; порядок: сначала механика, потом стиль. Конфликт →
стиль ребейзится на механику. Соседний ai-trainer-access/T3 пишет в AIChatDrawer.tsx только рендер превью (контракт testid у соседа); порядок: T3-план → T2-стиль ребейзится, стиль превью не трогает до влития T3.

## 2. Замороженные контракты

- Токены: CSS-переменные в index.css — единственный источник. Новые цвета только туда.
- Существующие тесты вьюх — контракт; менять тест = намеренное изменение поведения + запись в recon.
- data-testid существующих элементов не переименовывать (их ест CDP smoke).
- Rust: формат БД/миграций не менять без воспроизведённого падения.

## 3. Швы

```tsx
// Экран ошибки БД (main.tsx)
<DbFatalError error={message} onRetry={() => location.reload()} />
// A11y: Toggle — единственный контрол; label отделён, связан через htmlFor/id
// PlayerView: брейкпоинты ≥1100px / <1100px (коллапс боковых панелей в табы)
// NotesView: кнопка «К списку» в пустом состоянии на узких экранах
// Dashboard: tempo:navigate с { noteId }
```

## 4. Smoke-сценарии (минимум)

1. Тревога→событие→статистика: создать once-будильник +1 мин, дождаться fired, проверить событие и StatsView.
2. Диалог→черновик→будильники: мок-диалог плана, превью, подтверждение, будильники в списке.
