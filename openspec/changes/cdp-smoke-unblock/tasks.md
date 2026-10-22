# Tasks: cdp-smoke-unblock

- [ ] T1 CdpPort — тройной гейт + императивный builder + unit-тест. R01 R05. blocked-by: —.
- [ ] T2 SmokeGreen — env проброс + A/B до PASS + скриншоты. R02. blocked-by: T1.
- [ ] T3 MatrixIds — root testid lists/recordings + player allowlist. R04i. blocked-by: —.
- [ ] T4 MatrixRun — `--scenario matrix` 14 вьюх + отчёт. R03. blocked-by: T1, T3.
- [ ] T5 OracleBlind — слепая приёмка по manifest. blocked-by: T2, T4.
