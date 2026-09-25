const STRINGS = {
  ru: {
    pluginName: 'Tempo Companion',
    ribbonTooltip: 'Показать/скрыть виджет Tempo',
    cmdToggleWidget: 'Показать/скрыть виджет Tempo',
    cmdStartPausePomo: 'Старт/пауза помодоро',
    cmdSkipPomo: 'Пропустить фазу помодоро',
    cmdResetPomo: 'Сбросить помодоро',
    cmdNextAlarmInfo: 'Информация о следующем звонке',
    cmdImportSetup: 'Импортировать настройки Tempo',
    cmdExportSetup: 'Экспортировать настройки Tempo',
    cmdOpenJournal: 'Открыть журнал Tempo',
    cmdOpenAlarms: 'Открыть список будильников',

    // Pomodoro phases
    phaseFocus: 'Фокус',
    phaseShortRest: 'Короткий отдых',
    phaseLongRest: 'Длинный отдых',
    cycleCounter: (current: number, total: number) => `${current} из ${total}`,
    completedToday: (count: number) => `Сегодня: ${count}`,

    // Controls
    start: 'Старт',
    pause: 'Пауза',
    skip: 'Пропустить',
    reset: 'Сбросить',
    alarmsList: 'Будильники',

    // Ring Modal
    ringTitle: 'Будильник',
    mute: 'Заглушить',
    muted: 'Звук выключен',
    done: 'Сделал',
    dismiss: 'Закрыть',
    noNote: 'Нет заметок',

    // Alarms Panel
    alarmsPanelTitle: 'Ближайшие звонки',
    noAlarms: 'Нет активных будильников',
    inMinutes: (m: number) => (m === 0 ? 'сейчас' : `через ${m} мин`),
    inHoursAndMinutes: (h: number, m: number) => `через ${h} ч ${m} мин`,
    alarmDisabled: 'Отключен',
    repeatOnce: 'Один раз',
    repeatDaily: 'Каждый день',
    repeatDays: 'По дням',
    repeatDate: 'В дату',
    repeatInterval: 'Интервал',
    sun: 'Вс',
    mon: 'Пн',
    tue: 'Вт',
    wed: 'Ср',
    thu: 'Чт',
    fri: 'Пт',
    sat: 'Сб',


    // Today & Status (builder A)
    todayTitle: 'Сегодня',
    todayProgress: (done: number, total: number) => `сделано ${done} из ${total}`,
    todayRemaining: (n: number) => `осталось: ${n}`,
    statusDone: 'Сделано',
    statusPassed: 'Пропущено',
    statusWaiting: 'Ожидает',
    statusDisabled: 'Отключен',
    markDone: 'Сделал',
    markUndone: 'Снять отметку',
    dayPartMorning: 'Утро',
    dayPartDay: 'День',
    dayPartEvening: 'Вечер',
    dayPartNight: 'Ночь',
    groupCollapsed: 'Свернуто',
    // Settings
    settingsTitle: 'Настройки Tempo Companion',
    secTimings: 'Тайминги Помодоро',
    descTimings: 'Длительность фаз и циклы длинного отдыха',
    focusMin: 'Длительность фокуса (мин)',
    shortRestMin: 'Короткий отдых (мин)',
    longRestMin: 'Длинный отдых (мин)',
    longBreakEvery: 'Длинный отдых каждые N циклов',
    autoStart: 'Автостарт отдыха',
    secAudio: 'Звук и громкость',
    defaultSound: 'Звуковой профиль по умолчанию',
    alarmVolume: 'Громкость будильника',
    secJournal: 'Журнал активности',
    journalFolder: 'Папка журнала в хранилище',
    journalFolderDesc: 'Путь к ежемесячным файлам (по умолчанию: Journal/Tempo)',
    journalEnabled: 'Записывать завершения в журнал',
    secSync: 'Импорт и Экспорт',
    importBtn: 'Импортировать tempo-setup.json',
    importDesc: 'Заменяет текущий список будильников и применяет тайминги',
    exportBtn: 'Экспортировать tempo-setup.json',
    lastImport: (time: string, count: number) => `Последний импорт: ${time} (${count} будильников)`,
    neverImported: 'Импорт еще не выполнялся',

    // Settings Tabs & Actions (Builder B)
    setTabTimings: 'Тайминги',
    setTabAudio: 'Звук',
    setTabJournal: 'Журнал',
    setTabStats: 'Статистика',
    setTabCustomSounds: 'Свои звуки',
    setHintCycle: (focus: number, short: number, long: number, every: number) =>
      `фокус ${focus} → отдых ${short}, длинный ${long} после ${every}-го`,
    setActionCreate: 'Создать будильник',
    setActionStats: 'Открыть статистику',
    setActionExport: 'Экспорт',
    setActionImport: 'Импорт',

    // Widget Training (Builder B)
    widgetNextTraining: 'Следующая тренировка',
    widgetAllDoneToday: 'На сегодня всё',
    widgetDoneCount: (done: number, total: number) => `сделано ${done} из ${total}`,

    // Stats By Alarm (Builder B)
    statsByAlarmTitle: 'По тренировкам (7 дней)',
    statsByAlarmEmpty: 'Нет завершённых тренировок за 7 дней',

    // Notices & Dialogs
    confirmImportTitle: 'Заменить будильники?',
    confirmImportMsg: (count: number) =>
      `Импорт заменит все текущие будильники (${count} шт.). Продолжить?`,
    confirmBtn: 'Заменить',
    cancelBtn: 'Отмена',
    importSuccess: (imported: number, skipped: number) =>
      `Импортировано: ${imported}. Пропущено: ${skipped}.`,
    importFailed: (err: string) => `Ошибка импорта: ${err}`,
    exportSuccess: 'Настройки успешно экспортированы',
    missedAlarmNotice: (label: string, time: string) =>
      `Пропущен будильник: "${label}" (${time})`,
    journalWriteError: (file: string) => `Не удалось записать в журнал: ${file}`,

    // Custom Sounds
    soundSecCustom: 'Свои звуки',
    soundMelodyNew: 'Создать мелодию',
    soundMelodyName: 'Название мелодии',
    soundAddNote: 'Добавить ноту',
    soundFreq: 'Частота (Гц)',
    soundDuration: 'Длительность (сек)',
    soundCadence: 'Интервал повтора (сек)',
    soundPreview: 'Прослушать',
    soundStopPreview: 'Остановить',
    soundPickFile: 'Выбрать аудиофайл из хранилища',
    soundFileMissing: 'Файл не найден',
    soundFileMissingHint: (path: string) => `Файл не найден в хранилище: «${path}». Путь указывается относительно хранилища — например «0. Files/tick.mp3».`,
    soundDeleteMelody: 'Удалить мелодию',
    soundNoNotes: 'Мелодия должна содержать хотя бы одну ноту',
    soundNoteCount: (n: number) => `Нот: ${n}`,
    soundVaultFile: 'Аудиофайл',
    soundVaultFileDesc: 'Путь к аудиофайлу в хранилище (mp3, wav, ogg, m4a, 3gp, flac)',

    // Statistics
    statsTitle: 'Статистика',
    statsToday: 'Сегодня',
    stats7: 'За 7 дней',
    stats30: 'За 30 дней',
    statsSessions: 'Сессии',
    statsMinutes: 'Минуты',
    statsDone: 'Сделано',
    statsStreak: 'Серия дней',
    statsOpen: 'Открыть статистику',
    statsRetention: 'Срок хранения статистики (дней)',
    statsRetentionDesc: 'Сырые события старше этого срока удаляются, дневные итоги сохраняются',
    statsDaysUnit: (n: number) => `${n} дн.`,
    statsEmpty: 'Пока нет данных',

    // Editor & Snooze (builder UI)
    edTitleNew: 'Новый будильник',
    edTitleEdit: 'Редактировать будильник',
    edCreateBtn: 'Создать',
    edEditBtn: 'Изменить',
    edLabel: 'Название',
    edTime: 'Время',
    edRepeat: 'Повтор',
    edRepeatOnce: 'Один раз',
    edRepeatDaily: 'Каждый день',
    edRepeatDays: 'По дням недели',
    edRepeatDate: 'В дату',
    edRepeatInterval: 'Интервал',
    edDays: 'Дни недели',
    edDate: 'Дата',
    edInterval: 'Интервал (мин)',
    edWindow: 'Временное окно',
    edWindowStart: 'С',
    edWindowEnd: 'По',
    edNote: 'Заметка',
    edSound: 'Звук',
    edSoundDefault: 'Звук по умолчанию',
    edEnabled: 'Включен',
    edNextRing: 'Следующий звонок',
    edNextRingNever: 'Не запланирован',
    edNextRingDisabled: 'Будильник выключен',
    edSave: 'Сохранить',
    edCancel: 'Отмена',
    edErrTime: 'Неверный формат времени (HH:MM)',
    edErrDays: 'Выберите хотя бы один день недели',
    edErrDate: 'Неверный формат даты (ГГГГ-ММ-ДД)',
    edErrInterval: 'Интервал должен быть больше 0',
    edErrWindow: 'Неверный формат окна (HH:MM)',
    edSaved: 'Будильник сохранён',

    snoozeBtn: 'Отложить',
    snooze5: '+5 мин',
    snooze10: '+10 мин',
    snooze15: '+15 мин',
    snooze30: '+30 мин',
    snoozeUntil: (time: string) => `Отложен до ${time}`,
    snoozeCountdown: (min: number) => `Отложен: осталось ${min} мин`,
    snoozeFromList: 'Отложить звонок',
    snoozedNotice: (min: number) => `Отложено на ${min} мин`,
    cmdCreateAlarm: 'Создать будильник',
    cmdStats: 'Статистика Tempo',
  },
  en: {
    pluginName: 'Tempo Companion',
    ribbonTooltip: 'Toggle Tempo widget',
    cmdToggleWidget: 'Toggle Tempo widget',
    cmdStartPausePomo: 'Start/pause Pomodoro',
    cmdSkipPomo: 'Skip Pomodoro phase',
    cmdResetPomo: 'Reset Pomodoro',
    cmdNextAlarmInfo: 'Next alarm info',
    cmdImportSetup: 'Import Tempo setup',
    cmdExportSetup: 'Export Tempo setup',
    cmdOpenJournal: 'Open Tempo journal',
    cmdOpenAlarms: 'Open alarms list',

    // Pomodoro phases
    phaseFocus: 'Focus',
    phaseShortRest: 'Short Rest',
    phaseLongRest: 'Long Rest',
    cycleCounter: (current: number, total: number) => `${current} of ${total}`,
    completedToday: (count: number) => `Today: ${count}`,

    // Controls
    start: 'Start',
    pause: 'Pause',
    skip: 'Skip',
    reset: 'Reset',
    alarmsList: 'Alarms',

    // Ring Modal
    ringTitle: 'Alarm',
    mute: 'Mute',
    muted: 'Sound Muted',
    done: 'Done',
    dismiss: 'Dismiss',
    noNote: 'No notes',

    // Alarms Panel
    alarmsPanelTitle: 'Upcoming Alarms',
    noAlarms: 'No active alarms',
    inMinutes: (m: number) => (m === 0 ? 'now' : `in ${m}m`),
    inHoursAndMinutes: (h: number, m: number) => `in ${h}h ${m}m`,
    alarmDisabled: 'Disabled',
    repeatOnce: 'Once',
    repeatDaily: 'Every day',
    repeatDays: 'By days',
    repeatDate: 'On date',
    repeatInterval: 'Interval',
    sun: 'Sun',
    mon: 'Mon',
    tue: 'Tue',
    wed: 'Wed',
    thu: 'Thu',
    fri: 'Fri',
    sat: 'Sat',

    // Today & Status (builder A)
    todayTitle: 'Today',
    todayProgress: (done: number, total: number) => `done ${done} of ${total}`,
    todayRemaining: (n: number) => `remaining: ${n}`,
    statusDone: 'Done',
    statusPassed: 'Passed',
    statusWaiting: 'Waiting',
    statusDisabled: 'Disabled',
    markDone: 'Done',
    markUndone: 'Unmark',
    dayPartMorning: 'Morning',
    dayPartDay: 'Day',
    dayPartEvening: 'Evening',
    dayPartNight: 'Night',
    groupCollapsed: 'Collapsed',

    // Settings
    settingsTitle: 'Tempo Companion Settings',
    secTimings: 'Pomodoro Timings',
    descTimings: 'Phase durations and break cycles',
    focusMin: 'Focus duration (min)',
    shortRestMin: 'Short rest (min)',
    longRestMin: 'Long rest (min)',
    longBreakEvery: 'Long break every N cycles',
    autoStart: 'Auto-start breaks',
    secAudio: 'Audio & Volume',
    defaultSound: 'Default sound profile',
    alarmVolume: 'Alarm volume',
    secJournal: 'Activity Journal',
    journalFolder: 'Journal folder in vault',
    journalFolderDesc: 'Path for monthly files (default: Journal/Tempo)',
    journalEnabled: 'Record completions to journal',
    secSync: 'Import & Export',
    importBtn: 'Import tempo-setup.json',
    importDesc: 'Replaces alarm schedule and applies pomodoro timings',
    exportBtn: 'Export tempo-setup.json',
    lastImport: (time: string, count: number) => `Last import: ${time} (${count} alarms)`,
    neverImported: 'No imports yet',

    // Notices & Dialogs
    confirmImportTitle: 'Replace alarms?',
    confirmImportMsg: (count: number) =>
      `Import will replace all current alarms (${count} total). Proceed?`,
    confirmBtn: 'Replace',
    cancelBtn: 'Cancel',
    importSuccess: (imported: number, skipped: number) =>
      `Imported: ${imported}. Skipped: ${skipped}.`,
    importFailed: (err: string) => `Import failed: ${err}`,
    exportSuccess: 'Settings exported successfully',
    missedAlarmNotice: (label: string, time: string) =>
      `Missed alarm: "${label}" (${time})`,
    journalWriteError: (file: string) => `Failed to write to journal: ${file}`,

    // Custom Sounds
    soundSecCustom: 'Custom Sounds',

    // Settings Tabs & Actions (Builder B)
    setTabTimings: 'Timings',
    setTabAudio: 'Audio',
    setTabJournal: 'Journal',
    setTabStats: 'Statistics',
    setTabCustomSounds: 'Custom Sounds',
    setHintCycle: (focus: number, short: number, long: number, every: number) =>
      `focus ${focus} → rest ${short}, long ${long} after every ${every}`,
    setActionCreate: 'Create alarm',
    setActionStats: 'Open statistics',
    setActionExport: 'Export',
    setActionImport: 'Import',

    // Widget Training (Builder B)
    widgetNextTraining: 'Next training',
    widgetAllDoneToday: 'All done for today',
    widgetDoneCount: (done: number, total: number) => `done ${done} of ${total}`,

    // Stats By Alarm (Builder B)
    statsByAlarmTitle: 'By training (7 days)',
    statsByAlarmEmpty: 'No completed trainings in the last 7 days',
    soundMelodyNew: 'Create Melody',
    soundMelodyName: 'Melody name',
    soundAddNote: 'Add Note',
    soundFreq: 'Frequency (Hz)',
    soundDuration: 'Duration (sec)',
    soundCadence: 'Repeat interval (sec)',
    soundPreview: 'Preview',
    soundStopPreview: 'Stop',
    soundPickFile: 'Pick audio file from vault',
    soundFileMissing: 'File not found',
    soundFileMissingHint: (path: string) => `Not found in the vault: "${path}". Paths are relative to the vault root, e.g. "0. Files/tick.mp3".`,
    soundDeleteMelody: 'Delete melody',
    soundNoNotes: 'Melody must contain at least one note',
    soundNoteCount: (n: number) => `Notes: ${n}`,
    soundVaultFile: 'Audio file',
    soundVaultFileDesc: 'Path to audio file in vault (mp3, wav, ogg, m4a, 3gp, flac)',

    // Statistics
    statsTitle: 'Statistics',
    statsToday: 'Today',
    stats7: '7 days',
    stats30: '30 days',
    statsSessions: 'Sessions',
    statsMinutes: 'Minutes',
    statsDone: 'Completed',
    statsStreak: 'Day streak',
    statsOpen: 'Open Statistics',
    statsRetention: 'Statistics retention (days)',
    statsRetentionDesc: 'Raw events older than this are pruned, daily aggregates are kept',
    statsDaysUnit: (n: number) => `${n} d`,
    statsEmpty: 'No data yet',

    // Editor & Snooze (builder UI)
    edTitleNew: 'New alarm',
    edTitleEdit: 'Edit alarm',
    edCreateBtn: 'Create',
    edEditBtn: 'Edit',
    edLabel: 'Label',
    edTime: 'Time',
    edRepeat: 'Repeat',
    edRepeatOnce: 'Once',
    edRepeatDaily: 'Every day',
    edRepeatDays: 'By days of week',
    edRepeatDate: 'On specific date',
    edRepeatInterval: 'Interval',
    edDays: 'Days of week',
    edDate: 'Date',
    edInterval: 'Interval (min)',
    edWindow: 'Time window',
    edWindowStart: 'From',
    edWindowEnd: 'To',
    edNote: 'Note',
    edSound: 'Sound',
    edSoundDefault: 'Default sound',
    edEnabled: 'Enabled',
    edNextRing: 'Next ring',
    edNextRingNever: 'Not scheduled',
    edNextRingDisabled: 'Alarm is disabled',
    edSave: 'Save',
    edCancel: 'Cancel',
    edErrTime: 'Invalid time format (HH:MM)',
    edErrDays: 'Select at least one day',
    edErrDate: 'Invalid date format (YYYY-MM-DD)',
    edErrInterval: 'Interval must be greater than 0',
    edErrWindow: 'Invalid window time format (HH:MM)',
    edSaved: 'Alarm saved',

    snoozeBtn: 'Snooze',
    snooze5: '+5 min',
    snooze10: '+10 min',
    snooze15: '+15 min',
    snooze30: '+30 min',
    snoozeUntil: (time: string) => `Snoozed until ${time}`,
    snoozeCountdown: (min: number) => `Snoozed: ${min}m left`,
    snoozeFromList: 'Snooze alarm',
    snoozedNotice: (min: number) => `Snoozed for ${min}m`,
    cmdCreateAlarm: 'Create alarm',
    cmdStats: 'Tempo statistics',
  },
} as const;

export type TranslationKey = keyof typeof STRINGS.ru;
export type I18nStrings = typeof STRINGS.ru | typeof STRINGS.en;
export function resolveLanguage(): 'ru' | 'en' {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const obs = require('obsidian');
    if (typeof obs.getLanguage === 'function') {
      const lang = obs.getLanguage();
      if (typeof lang === 'string' && lang.toLowerCase().startsWith('ru')) {
        return 'ru';
      }
      return 'en';
    }
  } catch {
    // outside obsidian
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
  }
  return 'ru';
}

export function t(): typeof STRINGS.ru | typeof STRINGS.en {
  return STRINGS[resolveLanguage()];
}
