# Proposal: cdp-smoke-unblock + E2E matrix

## Почему

Stage 1 доказал всё детерминированно, но живой CDP-прогон красный: WebView2 v155
игнорирует `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, потому что Wry сам вызывает
`put_AdditionalBrowserArguments` (autoplay + feature disables). Разведка нашла точку
впрыска: строить главное окно императивно в `.setup()` и цеплять
`.additional_browser_args("--remote-debugging-port=N")` по env-флагу. Без этого
сценарии A/B и вся E2E-матрица недостижимы.

## Что делаем

1. **CdpPort**: `tauri.conf.json` `app.windows[0]` → `"create": false`; главное окно
   строится в `lib.rs` `.setup()` через `WebviewWindowBuilder::from_config` + env-гейт
   `TEMPO_REMOTE_DEBUG_PORT` (u16 1024–65535) + `TEMPO_ENABLE_REMOTE_DEBUG=1` +
   `#[cfg(debug_assertions)]`. Вторичные окна делят аргумент (WebView2 требует
   идентичных args на один user-data-dir) или изолируются. Unit-тест парсинга/гейта.
2. **SmokeGreen**: app-qa прокидывает env в дочерний процесс; прогон A/B до PASS +
   скриншоты `.tmp/scenario-a|b-*.png`.
3. **MatrixIds**: минимальные root testid (lists, recordings) + player в allowlist
   `tempo:navigate` (App.tsx:327). Только навигационный минимум, без рестайла.
4. **MatrixRun**: `scripts/cdp.mjs --scenario matrix`: 14 вьюх ×
   navigate→render-signal→assert→screenshot, явные ожидания + ретраи, отчёт-таблица.

## Не делаем

- Интерактивную глубину вьюх (клики/создание/редактирование) — матрица про рендер.
- Починку продовых таймеров/аудио под скриншоты — asserts по DOM, скриншот вторичен.
- CDP в release без флага — тройной гейт неотключаем.

## Риски

| Риск | Ответ |
|---|---|
| `create:false` ломает запуск без флага | Регрессия: запуск без env = окно как раньше (тест + ручной smoke) |
| Вторичные окна падают 0x8007139F | Делят args или изолируют user-data-dir; проверяется открытием overlay/translate под флагом |
| WebView2 снова игнорирует порт | Фиксируем точную версию рантайма в recon; fallback — отчёт + потолок |
| Canvas/таймеры флейкают матрицу | Assert по DOM-сигналам, не по пикселям; ретраи 3× |
