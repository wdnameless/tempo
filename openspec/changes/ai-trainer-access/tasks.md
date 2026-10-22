# Tasks: ai-trainer-access

- [ ] T1 FixAiContext — полный контекст, build_plan в KNOWN_ACTIONS, update_alarm расширен, комментарий дней. R01 R03 R07.
- [ ] T2 AddStatsReads — read-actions статистики + дайджест в контекст + оживление aiHistory. R01 R05. blocked-by: T1 (контекст-builder).
- [ ] T3 TrainerFlow — диалог плана → превью будильников с описаниями → подтверждение. R02 R03 R04. blocked-by: T1.
- [ ] T5 VerifyMock — мок AIGateway + детерминированные тесты пайплайна + анти-галлюцинация. R06 R07. blocked-by: T2, T3.
- [ ] T6 OracleBlind — слепая приёмка по manifest (этап 1, мок). blocked-by: T5.
- [ ] T7 LiveVerify — живая проверка с ключом пользователя (этап 2, CDP). blocked-by: T6 + ключ от пользователя.
