# Manifest: cdp-smoke-unblock + E2E matrix

Выбор пользователя (виджет, 2026-10-21): «Добить smoke (CDP-блокер)» + «E2E-матрица».
Согласованный скоуп меню: «Чиню инициализацию webview в Rust (remote-debug порт за env-флагом, прод не тронут)»,
«CDP-матрица по всем 14 вьюхам». Стадия 1: smoke FAIL (WebView2 v155 + Wry режут remote-debug порт, weakspot-qa-ui/recon.md).

| R## | Требование | Источник | Статус | Проверка |
|---|---|---|---|---|
| R01 | CDP-порт открывается только под env+debug гейтом, прод не тронут | «remote-debug порт за env-флагом, прод не тронут» | done | Без флага порта нет; с флагом в debug — CDP отвечает; release без флага молчит |
| R02 | Сценарии A (тревога→событие→статистика) и B (диалог→черновик→будильники) зелёные | «Добить smoke (CDP-блокер)» | done | `node scripts/cdp.mjs --scenario A/B` PASS + скриншоты |
| R03 | E2E-матрица по всем 14 вьюхам зелёная | «E2E-матрица» | done | navigate→render→assert→screenshot × 14, ретраи, отчёт |
| R04i | Недостающие testid/навигация добавлены минимумом (подразумевается матрицей) | «E2E-матрица» | done | lists/recordings roots, player в allowlist `tempo:navigate` |
| R05 | Без регрессий | «чтобы весь наш функционал корректно работал» (stage 1) | done | `bun run check` + `cargo test` зелёные |

Не входит: интерактивная глубина вьюх сверх навигации (матрица = render+assert+screenshot);
починка flaky-аудио/таймеров в проде (матрица asserts по DOM, скриншот вторичен).
