# Tasks: deep-analytics

- [ ] T1 MissPatterns — агрегаты пропусков + экшен + тесты. R01 R04i. blocked-by: —.
- [ ] T2 WeekCompare — дельты недель + экшен + тесты. R02. blocked-by: —.
- [ ] T3 AdviceTriggers — промпт + localIntent + тесты триггеров. R03 R05i. blocked-by: T1, T2 (числа триггеров).
- [x] T4 BudgetGuard — тест размера дайджеста + лимиты. R06. blocked-by: T3.
- [ ] T5 VerifyMock — мок-пайплайн разборов (паттерны→советы, числа∈контексту). R03 R07. blocked-by: T3.
- [ ] T6 OracleBlind — слепая приёмка по manifest. blocked-by: T4, T5.
