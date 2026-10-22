# Tasks: weakspot-qa-ui

- [ ] T1 FixUiWeakspots — D-UI1–D-UI8, регрессионный тест на каждый. R01 R04.
- [ ] T2 FlagshipDashboardAi — фирменный Dashboard + AIChatDrawer, консистентность остальных. R02 R04. blocked-by: T1 (механика первее стиля в общих файлах).
- [ ] T3 VerifyRustRisks — cargo test + clippy, целевые проверки D-R1–D-R5, чиним только падения. R03. blocked-by: —.
- [ ] T4 SmokeLive — CDP smoke двух сценариев, отчёт. R03. blocked-by: T1, T2 (стабильный дровер), ai-trainer-access/T3 (сценарий 2 требует TrainerFlow).
- [ ] T5 OracleBlind — слепая приёмка по manifest. blocked-by: T2, T3, T4.
