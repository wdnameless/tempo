import {
  isValidHHMM,
  validateAlarmDraft,
  type AlarmDraft,
  type AlarmRepeat,
  type SetupAlarm,
} from './model';

export interface IntakeDraft {
  label: string;
  time: string; // HH:MM
  repeat: AlarmRepeat;
  days: number[];
  date: string | null;
  intervalMinutes: number | null;
  windowStart: string | null;
  windowEnd: string | null;
  note: string | null;
}

export type IntakePlan =
  | { ok: true; drafts: IntakeDraft[]; explanation: string }
  | { ok: false; error: string };

export const INTAKE_SYSTEM_PROMPT = `Ты — ассистент составления расписаний Tempo. Твоя задача: анализировать текст расписания пользователя и возвращать строго структурированное действие в формате JSON.

Ты умеешь создавать будильники и расписания: действие "create_alarms". Используется ВСЕГДА, когда пользователь присылает расписание, тренировки, распорядок дня со временем, напоминания по времени или интервальные повторения («расписание тренировок: Пн, Ср, Пт в 07:30 зал», «09:00 зарядка, 10:00 завтрак, 18:00 тренировка», «каждый час пить воду с 9 до 18», «поставь будильник на 8:00»). Для каждого пункта расписания создавай отдельный элемент в массиве "alarms". Для интервальных напоминаний («каждый час», «каждые 30 мин») используй repeat="interval", intervalMinutes (например 60 для «каждый час»), а также windowStart и windowEnd (например «с 9 до 18» -> windowStart="09:00", windowEnd="18:00", time="09:00").

Отвечай СТРОГО в формате JSON без markdown блоков (или внутри json блока):
{
  "action": "create_alarms",
  "explanation": "краткое понятное описание пользователю на русском языке",
  "alarms": [
    {
      "label": "Тренировка",
      "time": "07:30",
      "repeat": "days" | "once" | "daily" | "date" | "interval",
      "days": [1, 3, 5],
      "date": null,
      "intervalMinutes": null,
      "windowStart": null,
      "windowEnd": null,
      "note": null
    }
  ]
}`;

export const WEEKDAY_MAP: Record<string, number> = {
  вс: 0,
  воскресенье: 0,
  sun: 0,
  sunday: 0,
  пн: 1,
  понедельник: 1,
  mon: 1,
  monday: 1,
  вт: 2,
  вторник: 2,
  tue: 2,
  tuesday: 2,
  ср: 3,
  среда: 3,
  среду: 3,
  wed: 3,
  wednesday: 3,
  чт: 4,
  четверг: 4,
  thu: 4,
  thursday: 4,
  пт: 5,
  пятница: 5,
  пятницу: 5,
  fri: 5,
  friday: 5,
  сб: 6,
  суббота: 6,
  субботу: 6,
  sat: 6,
  saturday: 6,
};

export function extractWeekdaysFromText(text: string): number[] {
  const lower = text.toLowerCase();
  if (lower.includes('каждый день') || lower.includes('ежедневно') || lower.includes('daily')) {
    return [0, 1, 2, 3, 4, 5, 6];
  }
  if (lower.includes('по будням') || lower.includes('в будни') || lower.includes('weekdays')) {
    return [1, 2, 3, 4, 5];
  }
  if (lower.includes('по выходным') || lower.includes('в выходные') || lower.includes('weekends')) {
    return [0, 6];
  }
  const days = new Set<number>();
  for (const [name, dayNum] of Object.entries(WEEKDAY_MAP)) {
    const regex = new RegExp(`(?:^|[\\s,;:«"'(])${name}(?:$|[\\s,;:»"')])`, 'i');
    if (regex.test(lower)) {
      days.add(dayNum);
    }
  }
  return Array.from(days).sort((a, b) => a - b);
}

export function parseIntervalSegment(text: string): IntakeDraft | null {
  let step: number | null = null;
  let intervalMatchedText = '';

  const halfHourMatch = text.match(/(?:каждые\s+)?(?:полчаса|пол-часа)|every\s+half\s+hour/i);
  if (halfHourMatch) {
    step = 30;
    intervalMatchedText = halfHourMatch[0];
  }

  if (step === null) {
    const singleMatch = text.match(/(?:каждый|каждую|every)\s+(час|минуту|минут|hour|minute)(?=$|\s|[^\wа-яё])/i);
    if (singleMatch) {
      const unit = singleMatch[1].toLowerCase();
      step = /^(?:час|hour)$/i.test(unit) ? 60 : 1;
      intervalMatchedText = singleMatch[0];
    }
  }

  if (step === null) {
    const numMatch = text.match(
      /(?:каждые|every)\s+(\d+)\s*(часов|часа|час|минуты|минут|мин|minutes?|hours?|ч|h|m)(?=$|\s|[^\wа-яё])/i,
    );
    if (numMatch) {
      const rawVal = parseInt(numMatch[1], 10);
      const isHours = /^(?:ч|час|часа|часов|hours?|h)$/i.test(numMatch[2]);
      step = isHours ? rawVal * 60 : rawVal;
      intervalMatchedText = numMatch[0];
    }
  }

  if (step === null) {
    return null;
  }

  let windowStart = '09:00';
  let windowEnd = '21:00';
  let windowMatchedText = '';

  const windowMatch = text.match(
    /(?:с|from)\s*([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:до|to|по|until|-)\s*([01]?\d|2[0-3])(?::([0-5]\d))?/i,
  );
  if (windowMatch) {
    windowMatchedText = windowMatch[0];
    const startH = windowMatch[1].padStart(2, '0');
    const startM = windowMatch[2] ? windowMatch[2].padStart(2, '0') : '00';
    const endH = windowMatch[3].padStart(2, '0');
    const endM = windowMatch[4] ? windowMatch[4].padStart(2, '0') : '00';
    windowStart = `${startH}:${startM}`;
    windowEnd = `${endH}:${endM}`;
  }

  let label = text
    .replace(intervalMatchedText, '')
    .replace(windowMatchedText, '')
    .replace(/^(?:пожалуйста,?\s*)?(?:напоминай|напоминание|будильник|поставь|создай|делать|сделай)\s*:?/i, '')
    .replace(/[,\-;:]/g, ' ')
    .trim();
  label = label.replace(/^(?:в|на|во|at)\s+/i, '').trim();
  if (!label) label = 'Напоминание';
  else label = label.charAt(0).toUpperCase() + label.slice(1);

  return {
    label,
    time: windowStart,
    repeat: 'interval',
    days: [],
    date: null,
    intervalMinutes: step,
    windowStart,
    windowEnd,
    note: null,
  };
}

export function parseLocalAlarms(prompt: string): IntakeDraft[] {
  // 1. Specific date format: e.g. "поставь будильник на 2026-09-25 09:00 экзамен"
  const dateMatch = prompt.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (dateMatch) {
    const timeMatch = prompt.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/);
    if (!timeMatch) {
      return [];
    }
    const time = timeMatch[0].padStart(5, '0');
    let label = prompt
      .replace(dateMatch[0], '')
      .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/, '')
      .replace(/^(?:пожалуйста,?\s*)?(?:поставь|создай|добавь)?\s*(?:будильник|напоминание|alarm)?\s*(?:на|в)?\s*:?/i, '')
      .replace(/[,\-;:]/g, ' ')
      .trim();
    if (!label) label = 'Будильник';
    else label = label.charAt(0).toUpperCase() + label.slice(1);

    return [
      {
        label,
        time,
        repeat: 'date',
        days: [],
        date: dateMatch[1],
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
      },
    ];
  }

  // 2. Multi-line or comma-separated schedule / workout
  // Split prefix header only on colon that is NOT inside a time like HH:MM
  const colonIndex = prompt.search(/:(?!\d)/);
  let prefixHeader = '';
  let contentBody = prompt;
  if (colonIndex !== -1) {
    prefixHeader = prompt.slice(0, colonIndex);
    contentBody = prompt.slice(colonIndex + 1);
  }

  const rawSegments = contentBody.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const segments: string[] = [];
  for (const rawSeg of rawSegments) {
    if (rawSeg.includes(',')) {
      const sub = rawSeg.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      const hasMultipleCues =
        sub.filter(
          (s) =>
            /\b([01]?\d|2[0-3]):[0-5]\d\b/.test(s) ||
            /кажд|every|hour|час|мин/i.test(s) ||
            extractWeekdaysFromText(s).length > 0,
        ).length >= 2;
      if (hasMultipleCues || rawSegments.length === 1) {
        segments.push(...sub);
        continue;
      }
    }
    segments.push(rawSeg);
  }

  const promptDays = extractWeekdaysFromText(prompt);
  const alarms: IntakeDraft[] = [];
  let pendingDays: number[] = extractWeekdaysFromText(prefixHeader);

  for (const seg of segments) {
    const intervalDraft = parseIntervalSegment(seg);
    if (intervalDraft) {
      alarms.push(intervalDraft);
      continue;
    }

    const timeMatches = seg.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g);
    if (!timeMatches || timeMatches.length === 0) {
      const foundDays = extractWeekdaysFromText(seg);
      if (foundDays.length > 0) {
        pendingDays = Array.from(new Set([...pendingDays, ...foundDays])).sort((a, b) => a - b);
      }
      continue;
    }

    const segDays = extractWeekdaysFromText(seg);
    let effectiveDays: number[];
    if (segDays.length > 0 && pendingDays.length > 0) {
      effectiveDays = Array.from(new Set([...pendingDays, ...segDays])).sort((a, b) => a - b);
      pendingDays = effectiveDays;
    } else if (segDays.length > 0) {
      effectiveDays = segDays;
    } else if (pendingDays.length > 0) {
      effectiveDays = pendingDays;
    } else {
      effectiveDays = promptDays;
    }

    for (const rawTime of timeMatches) {
      const time = rawTime.padStart(5, '0');
      let label = seg
        .replace(rawTime, '')
        .replace(/(?:^|[\s,;:«"'(])(?:понедельник|пн|вторник|вт|среда|среду|ср|четверг|чт|пятница|пятницу|пт|суббота|субботу|сб|воскресенье|вс)(?=$|[\s,;:»"')])/gi, '')
        .replace(/[,\-;:]/g, ' ')
        .trim();
      label = label.replace(/^(?:в|на|во|at)\s+/i, '').trim();
      label = label
        .replace(
          /^(?:пожалуйста,?\s*)?(?:поставь|создай|добавь)?\s*(?:будильник|будильники|тренировка|тренировку|тренировки|тренирова|тренирови)?\s*:?/i,
          '',
        )
        .trim();
      label = label.replace(/^(?:в|на|во|at)\s+/i, '').trim();

      if (!label) {
        label = /трениров/i.test(prompt) ? 'Тренировка' : 'Будильник';
      }
      label = label.charAt(0).toUpperCase() + label.slice(1);

      let repeat: AlarmRepeat = 'once';
      if (effectiveDays.length === 7 || /каждый день|ежедневно/i.test(seg) || /каждый день|ежедневно/i.test(prompt)) {
        repeat = 'daily';
      } else if (effectiveDays.length > 0) {
        repeat = 'days';
      }

      alarms.push({
        label,
        time,
        repeat,
        days: effectiveDays,
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
      });
    }
  }

  if (alarms.length > 0) {
    return alarms;
  }

  // 3. Standalone interval fallback on full prompt if not captured in segments
  const standaloneInterval = parseIntervalSegment(prompt);
  if (standaloneInterval) {
    return [standaloneInterval];
  }

  // 4. Single alarm fallback if times are found anywhere
  const anyTimes = prompt.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g);
  if (anyTimes && anyTimes.length > 0) {
    const days = extractWeekdaysFromText(prompt);
    return anyTimes.map((t) => {
      const time = t.padStart(5, '0');
      let label = prompt
        .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/g, '')
        .replace(/(?:^|[\s,;:«"'(])(?:понедельник|пн|вторник|вт|среда|среду|ср|четверг|чт|пятница|пятницу|пт|суббота|субботу|сб|воскресенье|вс)(?=$|[\s,;:»"')])/gi, '')
        .replace(/[,\-;:]/g, ' ')
        .trim();
      label = label
        .replace(/^(?:пожалуйста,?\s*)?(?:поставь|создай|добавь)?\s*(?:будильник|напоминание|alarm)?\s*:?/i, '')
        .trim();
      label = label.replace(/^(?:в|на|во|at)\s+/i, '').trim();
      if (!label) label = /трениров/i.test(prompt) ? 'Тренировка' : 'Будильник';
      else label = label.charAt(0).toUpperCase() + label.slice(1);

      let repeat: AlarmRepeat = 'once';
      if (days.length === 7 || /каждый день|ежедневно/i.test(prompt)) {
        repeat = 'daily';
      } else if (days.length > 0) {
        repeat = 'days';
      }

      return {
        label,
        time,
        repeat,
        days,
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
      };
    });
  }

  // 5. If no times found at all: return empty array (no invented 08:00 fallback)
  return [];
}


export function parseModelJson(raw: string): IntakePlan {
  let clean = raw.trim();
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  try {
    const parsed = JSON.parse(clean);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        error: 'Не удалось разобрать ответ модели. Попробуйте переформулировать запрос.',
      };
    }
    const rawAlarms = 'alarms' in parsed ? parsed.alarms : undefined;

    const parsedAlarms: IntakeDraft[] = [];
    if (Array.isArray(rawAlarms)) {
      for (const item of rawAlarms) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
        const alarmObj = item as Record<string, unknown>;
        const windowStartRaw = typeof alarmObj.windowStart === 'string'
          ? alarmObj.windowStart
          : typeof alarmObj.window_start === 'string'
            ? alarmObj.window_start
            : null;
        const windowEndRaw = typeof alarmObj.windowEnd === 'string'
          ? alarmObj.windowEnd
          : typeof alarmObj.window_end === 'string'
            ? alarmObj.window_end
            : null;

        const windowStart = windowStartRaw && isValidHHMM(windowStartRaw) ? windowStartRaw.trim() : null;
        const windowEnd = windowEndRaw && isValidHHMM(windowEndRaw) ? windowEndRaw.trim() : null;

        const timeRaw = typeof alarmObj.time === 'string' ? alarmObj.time.trim() : '';
        const timeMatch = timeRaw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
        const validTime = timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : null;
        const effectiveTime = validTime ?? (windowStart ? windowStart : null);

        // Validation contract: no invented 08:00. Skip draft if time is missing/invalid.
        if (!effectiveTime || !isValidHHMM(effectiveTime)) {
          continue;
        }

        const repeatVal = typeof alarmObj.repeat === 'string' && alarmObj.repeat.trim() ? alarmObj.repeat.trim() : 'once';
        const repeat: AlarmRepeat = (['once', 'daily', 'days', 'date', 'interval'].includes(repeatVal)
          ? repeatVal
          : 'once') as AlarmRepeat;
        const days = Array.isArray(alarmObj.days)
          ? alarmObj.days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
          : [];

        let intervalMinutes: number | null = null;
        if (typeof alarmObj.intervalMinutes === 'number' && Number.isFinite(alarmObj.intervalMinutes)) {
          intervalMinutes = alarmObj.intervalMinutes;
        } else if (typeof alarmObj.interval_minutes === 'number' && Number.isFinite(alarmObj.interval_minutes)) {
          intervalMinutes = alarmObj.interval_minutes;
        } else if (typeof alarmObj.intervalMinutes === 'string') {
          const parsedMin = parseInt(alarmObj.intervalMinutes, 10);
          if (Number.isFinite(parsedMin)) intervalMinutes = parsedMin;
        } else if (repeat === 'interval') {
          intervalMinutes = 60;
        }

        const rawLabel = typeof alarmObj.label === 'string' && alarmObj.label.trim()
          ? alarmObj.label.trim()
          : typeof alarmObj.title === 'string' && alarmObj.title.trim()
            ? alarmObj.title.trim()
            : 'Будильник';
        const date = typeof alarmObj.date === 'string' && alarmObj.date.trim() ? alarmObj.date.trim() : null;
        const note = typeof alarmObj.note === 'string' && alarmObj.note.trim() ? alarmObj.note.trim() : null;

        parsedAlarms.push({
          label: rawLabel,
          time: effectiveTime,
          repeat,
          days,
          date,
          intervalMinutes,
          windowStart,
          windowEnd,
          note,
        });
      }
    }

    const defaultExplanation = parsedAlarms.length > 0
      ? 'Предлагаю настроить будильники'
      : 'Будильники не найдены в ответе модели.';

    const explanation =
      'explanation' in parsed && typeof parsed.explanation === 'string' && parsed.explanation.trim()
        ? parsed.explanation.trim()
        : 'reply' in parsed && typeof parsed.reply === 'string' && parsed.reply.trim()
          ? parsed.reply.trim()
          : 'answer' in parsed && typeof parsed.answer === 'string' && parsed.answer.trim()
            ? parsed.answer.trim()
            : defaultExplanation;

    return {
      ok: true,
      drafts: parsedAlarms,
      explanation,
    };
  } catch {
    return {
      ok: false,
      error: 'Модель вернула некорректный ответ (ошибка формата JSON).',
    };
  }
}

export function draftsToAlarms(drafts: IntakeDraft[], defaultSound: string): SetupAlarm[] {
  const result: SetupAlarm[] = [];
  const sound = typeof defaultSound === 'string' && defaultSound.trim() ? defaultSound.trim() : 'beep';

  for (const draft of drafts) {
    const repeat = draft.repeat;
    const days = repeat === 'daily'
      ? [0, 1, 2, 3, 4, 5, 6]
      : Array.isArray(draft.days)
        ? draft.days
        : [];
    const intervalMinutes = repeat === 'interval'
      ? (typeof draft.intervalMinutes === 'number' && draft.intervalMinutes > 0 ? draft.intervalMinutes : 60)
      : null;

    const alarmDraft: AlarmDraft = {
      label: draft.label,
      time: draft.time,
      repeat,
      days,
      date: draft.date,
      intervalMinutes,
      windowStart: draft.windowStart,
      windowEnd: draft.windowEnd,
      note: draft.note,
      sound,
      enabled: true,
    };

    const validation = validateAlarmDraft(alarmDraft);
    if (validation.ok) {
      if (repeat === 'daily') {
        validation.alarm.days = [0, 1, 2, 3, 4, 5, 6];
      }
      result.push(validation.alarm);
    }
  }

  return result;
}
