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
  },
} as const;

export type TranslationKey = keyof typeof STRINGS.ru;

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
