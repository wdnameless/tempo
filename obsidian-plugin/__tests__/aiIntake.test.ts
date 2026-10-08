import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian';
import {
  draftsToAlarms,
  extractWeekdaysFromText,
  INTAKE_SYSTEM_PROMPT,
  parseIntervalSegment,
  parseLocalAlarms,
  parseModelJson,
  type IntakeDraft,
} from '../src/aiIntake';
import { IntakeModal } from '../src/intakeModal';
import type { SetupAlarm } from '../src/model';

describe('aiIntake - extractWeekdaysFromText', () => {
  it('extracts everyday and daily', () => {
    expect(extractWeekdaysFromText('каждый день зарядка')).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(extractWeekdaysFromText('ежедневно тренировка')).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('extracts weekdays and weekends', () => {
    expect(extractWeekdaysFromText('по будням подъем')).toEqual([1, 2, 3, 4, 5]);
    expect(extractWeekdaysFromText('в выходные отдых')).toEqual([0, 6]);
  });

  it('extracts specific days', () => {
    expect(extractWeekdaysFromText('пн ср пт тренировка')).toEqual([1, 3, 5]);
  });
});

describe('aiIntake - parseIntervalSegment', () => {
  it('parses interval with step and window', () => {
    const draft = parseIntervalSegment('каждые 30 минут с 9 до 18 пить воду');
    expect(draft).not.toBeNull();
    expect(draft?.repeat).toBe('interval');
    expect(draft?.intervalMinutes).toBe(30);
    expect(draft?.windowStart).toBe('09:00');
    expect(draft?.windowEnd).toBe('18:00');
    expect(draft?.time).toBe('09:00');
    expect(draft?.label).toContain('Пить воду');
  });

  it('parses half-hour and hourly cues', () => {
    const half = parseIntervalSegment('каждые полчаса с 10:00 до 19:00 разминка');
    expect(half?.intervalMinutes).toBe(30);

    const hourly = parseIntervalSegment('каждый час отдых');
    expect(hourly?.intervalMinutes).toBe(60);
  });

  it('returns null when no interval step found', () => {
    expect(parseIntervalSegment('просто напоминание в 08:00')).toBeNull();
  });
});

describe('aiIntake - parseLocalAlarms', () => {
  it('parses single line with time and weekdays', () => {
    const drafts = parseLocalAlarms('07:30 зал пн ср пт');
    expect(drafts).toHaveLength(1);
    expect(drafts[0].time).toBe('07:30');
    expect(drafts[0].days).toEqual([1, 3, 5]);
    expect(drafts[0].repeat).toBe('days');
    expect(drafts[0].label).toBe('Зал');
  });

  it('parses multi-line workout plan', () => {
    const plan = `
      07:00 зарядка
      12:30 обед
      20:00 бег
    `;
    const drafts = parseLocalAlarms(plan);
    expect(drafts).toHaveLength(3);
    expect(drafts[0].time).toBe('07:00');
    expect(drafts[1].time).toBe('12:30');
    expect(drafts[2].time).toBe('20:00');
  });

  it('parses offline text "07:00 зарядка, 21:00 отбой, пн пт" giving at least 2 drafts', () => {
    const drafts = parseLocalAlarms('07:00 зарядка, 21:00 отбой, пн пт');
    expect(drafts.length).toBeGreaterThanOrEqual(2);
    expect(drafts[0].time).toBe('07:00');
    expect(drafts[1].time).toBe('21:00');
    expect(drafts[0].days).toEqual([1, 5]);
    expect(drafts[1].days).toEqual([1, 5]);
  });

  it('does not invent 08:00 when no time is given', () => {
    const drafts = parseLocalAlarms('потренироваться хорошенько');
    expect(drafts).toEqual([]);
  });

  it('parses date-specific alarm', () => {
    const drafts = parseLocalAlarms('поставь будильник на 2026-10-15 08:30 экзамен');
    expect(drafts).toHaveLength(1);
    expect(drafts[0].repeat).toBe('date');
    expect(drafts[0].date).toBe('2026-10-15');
    expect(drafts[0].time).toBe('08:30');
    expect(drafts[0].label).toBe('Экзамен');
  });
});

describe('aiIntake - parseModelJson', () => {
  it('parses valid model response with alarms and markdown wrapper', () => {
    const raw = `\`\`\`json
    {
      "action": "create_alarms",
      "explanation": "Настроил 2 будильника",
      "alarms": [
        {
          "label": "Подъем",
          "time": "06:45",
          "repeat": "daily"
        },
        {
          "label": "Тренировка",
          "time": "18:00",
          "repeat": "days",
          "days": [1, 3, 5]
        }
      ]
    }
    \`\`\``;

    const plan = parseModelJson(raw);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.drafts).toHaveLength(2);
      expect(plan.drafts[0].time).toBe('06:45');
      expect(plan.drafts[0].repeat).toBe('daily');
      expect(plan.drafts[1].days).toEqual([1, 3, 5]);
      expect(plan.explanation).toBe('Настроил 2 будильника');
    }
  });

  it('returns ok:false on malformed json without throwing', () => {
    const plan = parseModelJson('not a json at all {broken');
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.error).toContain('ошибка формата JSON');
    }
  });

  it('handles empty alarms gracefully', () => {
    const plan = parseModelJson('{"action": "create_alarms", "alarms": []}');
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.drafts).toEqual([]);
      expect(plan.explanation).toBe('Будильники не найдены в ответе модели.');
    }
  });

  it('skips alarms with invalid or missing time without inventing 08:00', () => {
    const raw = JSON.stringify({
      alarms: [
        { label: 'Без времени', repeat: 'daily' },
        { label: 'С валидным временем', time: '10:15', repeat: 'daily' },
      ],
    });
    const plan = parseModelJson(raw);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.drafts).toHaveLength(1);
      expect(plan.drafts[0].label).toBe('С валидным временем');
      expect(plan.drafts[0].time).toBe('10:15');
    }
  });
});

describe('aiIntake - draftsToAlarms', () => {
  it('converts drafts: sets default sound, fills daily days, defaults intervalMinutes to 60', () => {
    const drafts: IntakeDraft[] = [
      {
        label: 'Ежедневный',
        time: '07:00',
        repeat: 'daily',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
      },
      {
        label: 'Интервал',
        time: '09:00',
        repeat: 'interval',
        days: [],
        date: null,
        intervalMinutes: null, // should default to 60
        windowStart: '09:00',
        windowEnd: '18:00',
        note: 'Заметка',
      },
    ];

    const alarms = draftsToAlarms(drafts, 'chime');
    expect(alarms).toHaveLength(2);
    expect(alarms[0].sound).toBe('chime');
    expect(alarms[0].days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(alarms[1].intervalMinutes).toBe(60);
    expect(alarms[1].note).toBe('Заметка');
  });

  it('skips invalid drafts through validateAlarmDraft without failing the rest', () => {
    const drafts: IntakeDraft[] = [
      {
        label: 'Невалидное время',
        time: '99:99',
        repeat: 'once',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
      },
      {
        label: 'Валидный',
        time: '12:00',
        repeat: 'once',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
      },
    ];

    const alarms = draftsToAlarms(drafts, 'beep');
    expect(alarms).toHaveLength(1);
    expect(alarms[0].label).toBe('Валидный');
  });
});

describe('aiIntake - system prompt', () => {
  it('contains create_alarms only', () => {
    expect(INTAKE_SYSTEM_PROMPT).toContain('create_alarms');
    expect(INTAKE_SYSTEM_PROMPT).not.toContain('create_task');
    expect(INTAKE_SYSTEM_PROMPT).not.toContain('create_list');
    expect(INTAKE_SYSTEM_PROMPT).not.toContain('create_note');
  });
});

describe('aiIntake - R04 invariant (alarms unchanged until create)', () => {
  it('modal does not touch alarms array during parsing or cancelling', async () => {
    const initialAlarms: SetupAlarm[] = [
      {
        id: '1',
        label: 'Test',
        time: '10:00',
        repeat: 'once',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        enabled: true,
        sound: 'beep',
        voicePrompt: null,
        note: null,
      },
    ];

    let storedAlarms = [...initialAlarms];
    const onCreateMock = vi.fn().mockImplementation(async (created: SetupAlarm[]) => {
      storedAlarms = [...storedAlarms, ...created];
      return created.length;
    });

    const modal = new IntakeModal(
      new App(),
      {
        hasKey: () => false,
        parseWithModel: async () => ({ ok: true, drafts: [], explanation: '' }),
        onCreate: onCreateMock,
      },
      'beep',
    );

    modal.onOpen();
    // Invariant check: alarms must be completely untouched before onCreate
    expect(storedAlarms).toHaveLength(1);
    expect(onCreateMock).not.toHaveBeenCalled();

    modal.close();
    expect(storedAlarms).toHaveLength(1);
    expect(onCreateMock).not.toHaveBeenCalled();
  });
});
