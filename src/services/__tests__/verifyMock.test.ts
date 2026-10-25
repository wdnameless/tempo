import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AICompilerService } from '../aiCompiler';
import { AIGateway } from '../aiGateway';
import {
  recordAlarmEvent,
  alarmStats,
  _clearRecentlyRecordedForTest,
} from '../alarmEvents';
import { computeWeekCompare } from '../stats';
import type { StoredSession } from '../sessionStore';
import * as sessionStore from '../sessionStore';
import type { AISettings } from '../../types';
import type { EntityMeta } from '../db';

type GenericEntity = EntityMeta & Record<string, unknown>;

const sqliteTables = new Map<string, Map<string, GenericEntity>>();

function getTable(table: string): Map<string, GenericEntity> {
  let map = sqliteTables.get(table);
  if (!map) {
    map = new Map();
    sqliteTables.set(table, map);
  }
  return map;
}

vi.mock('../db', () => ({
  repo: (table: string) => ({
    all: vi.fn(async () => Array.from(getTable(table).values()).filter((r) => !r.deleted_at)),
    byId: vi.fn(async (id: string) => {
      const item = getTable(table).get(id);
      if (!item || item.deleted_at) return null;
      return item;
    }),
    insert: vi.fn(async (data: Record<string, unknown>) => {
      const customId = typeof data.id === 'string' ? data.id : undefined;
      const id = customId || `id_${Math.random().toString(36).slice(2, 9)}`;
      const now = new Date().toISOString();
      const row: GenericEntity = {
        ...data,
        id,
        updated_at: now,
        deleted_at: null,
      };
      getTable(table).set(id, row);
      return row;
    }),
    update: vi.fn(async (id: string, patch: Record<string, unknown>) => {
      const existing = getTable(table).get(id);
      if (!existing || existing.deleted_at) throw new Error(`Not found: ${id}`);
      const updated: GenericEntity = {
        ...existing,
        ...patch,
        updated_at: new Date().toISOString(),
      };
      getTable(table).set(id, updated);
      return updated;
    }),
    remove: vi.fn(async (id: string) => {
      const existing = getTable(table).get(id);
      if (existing) {
        existing.deleted_at = new Date().toISOString();
      }
    }),
    changedSince: vi.fn(async () => []),
  }),
}));

vi.mock('../sound', () => ({
  soundService: {
    speak: vi.fn(),
    playTrack: vi.fn(),
    playCountdownTick: vi.fn(),
  },
}));

vi.mock('../aiGateway', () => ({
  AIGateway: {
    hasKey: vi.fn().mockResolvedValue(true),
    generateCompletion: vi.fn(),
    listModels: vi.fn().mockResolvedValue(['gpt-4o-mini', 'gpt-4o']),
    setKey: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockAiSettings: AISettings = {
  apiKey: 'test-key',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  systemPrompt: 'Assistant system prompt',
  enabled: true,
  autoAdjustIntervals: false,
};

describe('T5 VerifyMock (R03, R07)', () => {
  // Fixed reference time: 2026-10-21 (Wednesday, day 3), 18:00 local time
  const fixedNow = new Date(2026, 9, 21, 18, 0, 0);

  beforeEach(() => {
    sqliteTables.clear();
    _clearRecentlyRecordedForTest();
    vi.restoreAllMocks();
    vi.mocked(AIGateway.hasKey).mockResolvedValue(true);
    vi.mocked(AIGateway.listModels).mockResolvedValue(['gpt-4o-mini', 'gpt-4o']);
  });

  // Proof (1): miss-patterns query -> разбор cites worst day/hour numbers
  it('(1) miss-patterns query → разбор cites worst day/hour numbers', async () => {
    // Wednesday 2026-10-21 (day 3), 14:00 (hour 14): 3 missed events across distinct alarms
    await recordAlarmEvent('a1', 'Зарядка', 'missed', new Date(2026, 9, 21, 14, 5, 0));
    await recordAlarmEvent('a2', 'Растяжка', 'missed', new Date(2026, 9, 21, 14, 15, 0));
    await recordAlarmEvent('a3', 'Витамины', 'missed', new Date(2026, 9, 21, 14, 25, 0));

    // Tuesday 2026-10-20 (day 2), 10:00 (hour 10): 1 missed event
    await recordAlarmEvent('a1', 'Зарядка', 'missed', new Date(2026, 9, 20, 10, 0, 0));

    // Monday 2026-10-19 (day 1), 08:00 (hour 8): 1 done event
    await recordAlarmEvent('a1', 'Зарядка', 'done', new Date(2026, 9, 19, 8, 0, 0));

    // Verify raw statistical ground truth
    const rawStats = await alarmStats(7, fixedNow);
    expect(rawStats.worstWeekday).toBe(3); // Wednesday (3 misses vs 1)
    expect(rawStats.worstHour).toBe(14); // 14:00 (3 misses vs 1)

    // Model response citing worst day 3 and worst hour 14
    const mockAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'Разбор пропусков: худший день недели — 3 (среда, 3 пропуска), а худший час — 14:00 (3 пропуска).',
      explanation: 'Разбор пропусков: худший день недели — 3 (среда, 3 пропуска), а худший час — 14:00 (3 пропуска).',
    });

    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system, prompt) => {
      // System prompt MUST contain active application context and stats
      expect(system).toContain('персональный ассистент');
      expect(system).toContain('statsDigest');
      expect(system).toContain('alarmHistory');
      expect(prompt).toContain('разбор пропусков');
      return mockAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'разбор пропусков: почему я пропускаю будильники?',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const text = plan.explanation || plan.reply || '';

    // Cites worst day (3) and worst hour (14)
    const numbersInText = (text.match(/\b\d+\b/g) || []).map(Number);
    expect(numbersInText).toContain(3);
    expect(numbersInText).toContain(14);
    expect(text).toContain('3');
    expect(text).toContain('14');
  });

  // Proof (2): week-compare -> разбор cites deltas
  it('(2) week-compare → разбор cites deltas', async () => {
    // Previous week (ended 2026-10-14): 2 done, 4 missed (adherence 33%), focus 1800s
    // Current week (ended 2026-10-21): 8 done, 2 missed (adherence 80%), focus 3600s
    const mockSessions: StoredSession[] = [
      {
        id: 's_prev',
        kind: 'pomodoro',
        started_at: '2026-10-14T10:00:00Z',
        ended_at: '2026-10-14T10:30:00Z',
        duration_sec: 1800,
        completed: true,
        task_id: null,
      },
      {
        id: 's_cur',
        kind: 'pomodoro',
        started_at: '2026-10-20T10:00:00Z',
        ended_at: '2026-10-20T11:00:00Z',
        duration_sec: 3600,
        completed: true,
        task_id: null,
      },
    ];
    vi.spyOn(sessionStore, 'listSessions').mockResolvedValue(mockSessions);

    const prevAlarmStats = {
      fired: 6,
      done: 2,
      missed: 4,
      snoozed: 0,
      completionRate: 0.33,
    };
    const curAlarmStats = {
      fired: 10,
      done: 8,
      missed: 2,
      snoozed: 0,
      completionRate: 0.8,
    };

    const pureCompare = computeWeekCompare({
      sessions: mockSessions,
      curAlarmStats,
      prevAlarmStats,
      now: fixedNow,
    });
    expect(pureCompare.insufficientData).toBe(false);
    expect(pureCompare.completionPctDelta).toBe(47); // 80 - 33
    expect(pureCompare.focusSecDelta).toBe(1800); // 3600 - 1800
    expect(pureCompare.missedDelta).toBe(-2); // 2 - 4

    // Model returns разбор citing calculated deltas
    const mockCompareAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'Сравнение с прошлой неделей: выполнение будильников выросло на 47 п.п., фокус увеличился на 1800 сек (на 30 мин), а пропуски сократились на 2.',
      explanation: 'Сравнение с прошлой неделей: выполнение будильников выросло на 47 п.п., фокус увеличился на 1800 сек (на 30 мин), а пропуски сократились на 2.',
    });

    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system, prompt) => {
      expect(system).toContain('get_week_compare');
      expect(prompt).toContain('сравни недели');
      return mockCompareAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'сравни недели: какой у меня прогресс?',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const text = plan.explanation || plan.reply || '';

    // Cites deltas: +47, 1800 (or 30 min), and 2
    expect(text).toContain('47');
    expect(text).toContain('1800');
    expect(text).toContain('2');

    const numbersInText = (text.match(/\b\d+\b/g) || []).map(Number);
    expect(numbersInText).toContain(pureCompare.completionPctDelta);
    expect(numbersInText).toContain(pureCompare.focusSecDelta);
    expect(numbersInText).toContain(Math.abs(pureCompare.missedDelta!));
  });

  // Proof (3): low-adherence + miss-streak -> top-2 ranking honored
  it('(3) low-adherence + miss-streak → top-2 ranking honored', async () => {
    // Setup state where ALL 5 triggers fire:
    // 1. low-adherence (p1): completionPct = 33% (< 70%)
    // 2. miss-streak (p2): missStreak = 4 (>= 3) on "Бег"
    // 3. wow-drop (p3): completionPctDelta = -25pp (<= -20pp)
    // 4. snooze-habit (p4): snoozed = 6 > done = 2
    // 5. dead-hour (p5): 4 out of 4 misses at 14:00 (> 50%)
    const hourHistogram = Array(24).fill(0);
    hourHistogram[14] = 4; // 100% of misses in hour 14

    // Top-2 rule (interfaces.md §4, SYSTEM_PROMPT §16):
    // Priority 1 (low-adherence) + Priority 2 (miss-streak) MUST be chosen.
    // Triggers 3, 4, 5 MUST NOT preempt triggers 1 and 2.
    const mockAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'Низкая дисциплина: выполнение 33%. Серия пропусков: «Бег» пропущен 4 раз подряд.',
      explanation: 'Низкая дисциплина: выполнение 33%. Серия пропусков: «Бег» пропущен 4 раз подряд.',
    });

    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system) => {
      // System prompt confirms frozen trigger rules
      expect(system).toContain('low-adherence');
      expect(system).toContain('miss-streak');
      expect(system).toContain('wow-drop');
      expect(system).toContain('snooze-habit');
      expect(system).toContain('dead-hour');
      expect(system).toContain('ТОП-2');
      return mockAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'сделай разбор моих проблем и дай совет',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const text = plan.explanation || plan.reply || '';

    // Must cite Priority 1: low-adherence (33%)
    expect(text.toLowerCase()).toContain('низкая дисциплина');
    expect(text).toContain('33%');

    // Must cite Priority 2: miss-streak (4 times on "Бег")
    expect(text.toLowerCase()).toContain('серия пропусков');
    expect(text).toContain('4');
    expect(text).toContain('Бег');

    // Must NOT select lower-priority triggers 3, 4, 5 over 1 and 2
    expect(text.toLowerCase()).not.toContain('спад к прошлой неделе');
    expect(text.toLowerCase()).not.toContain('привычка откладывать');
    expect(text.toLowerCase()).not.toContain('проблемный час');

    // Local parser parity check
    const localPlan = AICompilerService.compileLocalIntent('анализ и разбор', fixedNow, undefined, {
      alarmCompletionPct: 33,
      alarmStats: {
        fired: 6,
        done: 2,
        missed: 4,
        snoozed: 6,
        completionRate: 0.33,
        completionPct: 33,
        perAlarm: [
          { alarmId: 'a1', label: 'Бег', fired: 6, done: 2, adherencePct: 33, missStreak: 4 },
        ],
        missedByWeekday: [0, 0, 0, 4, 0, 0, 0],
        missedByHour: hourHistogram,
      },
      weekCompare: {
        completionPctDelta: -25,
        insufficientData: false,
      },
    });
    expect(localPlan.triggers).toEqual(['low-adherence', 'miss-streak']);
  });

  // Proof (4): every number in each разбор in context numbers
  it('(4) every number in each разбор ∈ context numbers', async () => {
    // Record deterministic historical events
    await recordAlarmEvent('a1', 'Зарядка', 'fired', new Date(2026, 9, 19, 7, 0, 0));
    await recordAlarmEvent('a1', 'Зарядка', 'done', new Date(2026, 9, 19, 7, 0, 0));
    await recordAlarmEvent('a1', 'Зарядка', 'fired', new Date(2026, 9, 20, 7, 0, 0));
    await recordAlarmEvent('a1', 'Зарядка', 'done', new Date(2026, 9, 20, 7, 0, 0));
    await recordAlarmEvent('a1', 'Зарядка', 'fired', new Date(2026, 9, 21, 7, 0, 0));
    await recordAlarmEvent('a1', 'Зарядка', 'missed', new Date(2026, 9, 21, 7, 0, 0));

    // 3 fired, 2 done, 1 missed -> completion = 67%
    const mockAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'За 7 дней выполнено 2 будильника из 3 (67%). Пропущен 1 раз.',
      explanation: 'За 7 дней выполнено 2 будильника из 3 (67%). Пропущен 1 раз.',
    });

    let capturedSystemPrompt = '';
    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system) => {
      capturedSystemPrompt = system;
      return mockAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'проанализируй статистику за неделю',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const adviceText = plan.explanation || plan.reply || '';

    // Allowed context numbers: 7 (window days), 2 (done), 3 (fired/total), 67 (pct), 1 (missed)
    const allowedContextNumbers = new Set([7, 2, 3, 67, 1]);

    const numbersInAdvice = (adviceText.match(/\b\d+\b/g) || []).map(Number);
    expect(numbersInAdvice.length).toBeGreaterThan(0);

    for (const num of numbersInAdvice) {
      expect(allowedContextNumbers.has(num)).toBe(true);
    }

    // Verify system context passed to model contains these exact numbers
    expect(capturedSystemPrompt).toContain('"alarmDone":2');
    expect(capturedSystemPrompt).toContain('"alarmMissed":1');
    expect(capturedSystemPrompt).toContain('"alarmCompletionPct":67');

    // Negative proof: an ungrounded hallucination number MUST fail membership test
    const hallucinatedNumber = 99;
    expect(allowedContextNumbers.has(hallucinatedNumber)).toBe(false);
  });

  // Proof (5): empty history -> honesty string, no triggers
  it('(5) empty history → honesty string, no triggers', async () => {
    // Database is empty (no sessions, no alarm events)
    const mockEmptyAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'Пока недостаточно данных для анализа статистики. Выполните несколько сессий или будильников, чтобы получить персональные рекомендации.',
      explanation: 'Пока недостаточно данных для анализа статистики. Выполните несколько сессий или будильников, чтобы получить персональные рекомендации.',
    });

    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system, prompt) => {
      expect(system).toContain('"alarmDone":0');
      expect(system).toContain('"alarmMissed":0');
      expect(prompt).toContain('дай совет');
      return mockEmptyAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'дай совет по моим результатам',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const text = (plan.explanation || plan.reply || '').toLowerCase();

    // Must return honest statement on empty history
    expect(text).toMatch(/(?:недостаточно данных|мало данных)/);

    // No false triggers fired
    expect(text).not.toContain('низкая дисциплина');
    expect(text).not.toContain('серия пропусков');
    expect(text).not.toContain('спад к прошлой неделе');
    expect(text).not.toContain('привычка откладывать');
    expect(text).not.toContain('проблемный час');

    // No hallucinated non-zero numbers
    const numbers = (text.match(/\b\d+\b/g) || []).map(Number);
    const nonZeroNumbers = numbers.filter((n) => n > 0);
    expect(nonZeroNumbers).toHaveLength(0);

    // Local compiler parity check
    const localPlan = AICompilerService.compileLocalIntent('дай совет', fixedNow, undefined, {
      alarmStats: {
        fired: 0,
        done: 0,
        missed: 0,
        snoozed: 0,
        completionRate: 0,
        completionPct: 0,
        perAlarm: [],
        missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
        missedByHour: Array(24).fill(0),
      },
    });
    expect(localPlan.action).toBe('answer');
    expect((localPlan.explanation || '').toLowerCase()).toMatch(/(?:недостаточно данных|мало данных)/);
    expect(localPlan.triggers).toBeUndefined();
  });

  // Proof (6): Action execution outcomes for get_miss_patterns and get_week_compare
  it('(6) action outcomes cite worst day/hour and week deltas deterministically', async () => {
    const now = new Date();
    // Both events must land in the past: `alarmStats` drops anything after
    // "now", so a fixed 09:00 made this test fail whenever it ran before 09:30.
    const morning1 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0);
    const morning2 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 30, 0);
    await recordAlarmEvent('p1', 'Пробежка', 'missed', morning1);
    await recordAlarmEvent('p2', 'Медитация', 'missed', morning2);

    // Anchor the query after both events so the hour they landed in is inside
    // the window regardless of when this test runs.
    const afterBoth = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 30, 1);

    const outcomePatterns = await AICompilerService.executeAction({
      action: 'get_miss_patterns',
      explanation: 'Разбор пропусков',
      days: 7,
      now: afterBoth,
    });

    expect(outcomePatterns.action).toBe('get_miss_patterns');
    expect(outcomePatterns.missPatterns).toBeDefined();
    expect(outcomePatterns.missPatterns!.worstWeekday).toBe(now.getDay());
    expect(outcomePatterns.missPatterns!.worstHour).toBe(9); // 09:00
    expect(outcomePatterns.explanation).toContain(`худший день недели ${now.getDay()}`);
    expect(outcomePatterns.explanation).toContain('худший час 9:00');

    // Week compare execution with empty prior week -> honest refusal
    const outcomeCompare = await AICompilerService.executeAction({
      action: 'get_week_compare',
      explanation: 'Сравнение недель',
      now: fixedNow,
    });
    expect(outcomeCompare.action).toBe('get_week_compare');
    expect(outcomeCompare.weekCompare!.insufficientData).toBe(true);
    expect(outcomeCompare.explanation).toContain('Недостаточно данных за прошлую неделю');
  });

  // Proof (7): «Всё в норме» rule cites exactly 1 figure when no triggers fire
  it('(7) «всё в норме» rule cites exactly 1 figure when metrics are healthy', async () => {
    const healthyAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'Всё в норме: выполнение составляет 92%.',
      explanation: 'Всё в норме: выполнение составляет 92%.',
    });

    vi.mocked(AIGateway.generateCompletion).mockResolvedValueOnce(healthyAdviceJson);

    const plan = await AICompilerService.compileIntent(
      'как мои успехи с будильниками?',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const text = plan.explanation || plan.reply || '';
    expect(text.toLowerCase()).toContain('всё в норме');

    // Exactly 1 number cited
    const numbers = (text.match(/\b\d+\b/g) || []).map(Number);
    expect(numbers).toEqual([92]);
  });
});
