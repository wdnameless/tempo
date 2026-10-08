# Tasks — ai-schedule-intake

- [ ] 1. `obsidian-plugin/src/aiIntake.ts` — чистый порт из `src/services/aiCompiler.ts`:
      `parseLocalAlarms`, `parseIntervalSegment`, `extractWeekdaysFromText`,
      alarms-ветка `parseActionJson`, системный промпт (только `create_alarms`),
      `draftsToAlarms` (через `validateAlarmDraft`, звук по умолчанию
      `defaultAlarmSound`, `days=[0..6]` при `daily`, `intervalMinutes=60`
      при `interval` без шага).
- [ ] 2. `obsidian-plugin/src/aiClient.ts` — `requestModelJson({ baseUrl, model, apiKey, system, user })`
      через `requestUrl`, транспорт инжектируется для тестов; ошибки сети/401/
      таймаута → `Error` с человеческим текстом, не исключения наружу без текста.
- [ ] 3. `obsidian-plugin/src/intakeModal.ts` — `IntakeModal`: textarea +
      «Разобрать» → превью черновиков (инлайн-правка метки/времени, удаление) →
      «Создать» (атомарно дописывает в `settings.alarms`, один `saveSettings`)
      / «Отмена»; бейдж «офлайн-парсер», спиннер, строка ошибки.
- [ ] 4. Settings + i18n: секция `ai` в `settings.ts` (ключ/URL/модель +
      предупреждение про `data.json`), строки в `i18n.ts` (ru/en).
- [ ] 5. Wiring в `main.ts`: команда `tempo-ai-intake`, кнопка в панели
      будильников (`onIntakeClick`), метод `openIntake()`.
- [ ] 6. Тесты (`__tests__/aiIntake.test.ts`, `aiClient.test.ts`): порт
      представительных кейсов `parseLocalAlarms` (время+будни, «каждые N мин»,
      multi-line), `parseActionJson` (валидный/битый JSON), маппинг черновиков,
      инвариант «до Create alarms не меняются», мок транспорта для клиента.
- [ ] 7. `tsc --noEmit` + `vitest run` + `esbuild production` зелёные;
      деплой `main.js` в волт, живой смоук модалки (офлайн-парсинг + создание).
