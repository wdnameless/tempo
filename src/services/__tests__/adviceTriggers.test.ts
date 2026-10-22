import { describe, it, expect } from 'vitest';
import { AICompilerService, SYSTEM_PROMPT, type LocalStatsInput } from '../aiCompiler';

describe('T3 AdviceTriggers (R03, R05i)', () => {
  const fixedNow = new Date('2026-10-21T12:00:00Z');

  describe('SYSTEM_PROMPT trigger contract (interfaces.md §4)', () => {
    it('contains all 5 frozen triggers with correct priorities and thresholds', () => {
      // Priority 1: low-adherence <70% za 7d
      expect(SYSTEM_PROMPT).toMatch(/low-adherence/i);
      expect(SYSTEM_PROMPT).toMatch(/<\s*70%/);

      // Priority 2: miss-streak >= 3
      expect(SYSTEM_PROMPT).toMatch(/miss-streak/i);
      expect(SYSTEM_PROMPT).toMatch(/(?:≥|>=)\s*3/);

      // Priority 3: wow-drop <= -20pp
      expect(SYSTEM_PROMPT).toMatch(/wow-drop/i);
      expect(SYSTEM_PROMPT).toMatch(/(?:≤|<=)\s*-20pp|-20/);

      // Priority 4: snooze-habit snoozed > done
      expect(SYSTEM_PROMPT).toMatch(/snooze-habit/i);
      expect(SYSTEM_PROMPT).toMatch(/snoozed\s*>\s*done/i);

      // Priority 5: dead-hour >50% misses in one hour
      expect(SYSTEM_PROMPT).toMatch(/dead-hour/i);
      expect(SYSTEM_PROMPT).toMatch(/>\s*50%/);
    });

    it('contains rules: top-2 by priority, cites numbers, none -> всё в норме + 1 figure, anti-hallucination', () => {
      expect(SYSTEM_PROMPT).toMatch(/топ-2|top-2/i);
      expect(SYSTEM_PROMPT).toMatch(/всё в норме/i);
      expect(SYSTEM_PROMPT).toMatch(/1/);
      expect(SYSTEM_PROMPT).toMatch(/анти-галлюцинац/i);
    });
  });

  describe('Trigger 1: low-adherence (<70% za 7d, p1)', () => {
    it('fires low-adherence trigger when completionPct < 70% and cites exact percentage', () => {
      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 12,
          missed: 6,
          snoozed: 2,
          completionRate: 0.6,
          completionPct: 60,
          perAlarm: [{ alarmId: 'a1', label: 'Утро', fired: 20, done: 12, adherencePct: 60, missStreak: 1 }],
          missedByWeekday: [1, 1, 1, 1, 1, 1, 2],
          missedByHour: Array(24).fill(0),
        },
      };

      const plan = AICompilerService.compileLocalIntent('дай совет по статистике', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';
      expect(text.toLowerCase()).toMatch(/низкая дисциплина|выполнение 60%/i);
      expect(text).toContain('60%');
    });
  });

  describe('Trigger 2: miss-streak (missStreak >= 3, p2)', () => {
    it('fires miss-streak trigger when an alarm has missStreak >= 3 and cites streak and label', () => {
      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 16,
          missed: 4,
          snoozed: 0,
          completionRate: 0.8,
          completionPct: 80,
          perAlarm: [
            { alarmId: 'a1', label: 'Зарядка', fired: 10, done: 10, adherencePct: 100, missStreak: 0 },
            { alarmId: 'a2', label: 'Бег', fired: 10, done: 6, adherencePct: 60, missStreak: 4 },
          ],
          missedByWeekday: [0, 1, 1, 1, 1, 0, 0],
          missedByHour: Array(24).fill(0),
        },
      };

      const plan = AICompilerService.compileLocalIntent('разбор пропусков', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';
      expect(text.toLowerCase()).toMatch(/серия пропусков/i);
      expect(text).toContain('Бег');
      expect(text).toContain('4');
    });
  });

  describe('Trigger 3: wow-drop (completionPctDelta <= -20pp, p3)', () => {
    it('fires wow-drop trigger when delta <= -20pp and cites delta magnitude', () => {
      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 15,
          missed: 5,
          snoozed: 0,
          completionRate: 0.75,
          completionPct: 75,
          perAlarm: [{ alarmId: 'a1', label: 'Подъём', fired: 20, done: 15, adherencePct: 75, missStreak: 0 }],
          missedByWeekday: [1, 1, 1, 1, 1, 0, 0],
          missedByHour: Array(24).fill(0),
        },
        weekCompare: {
          completionPctDelta: -25,
          focusSecDelta: 0,
          missedDelta: 3,
          insufficientData: false,
        },
      };

      const plan = AICompilerService.compileLocalIntent('сравнение недель и совет', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';
      expect(text.toLowerCase()).toMatch(/спад к прошлой неделе|падение к прошлой неделе/i);
      expect(text).toMatch(/25/);
    });
  });

  describe('Trigger 4: snooze-habit (snoozed > done za 7d, p4)', () => {
    it('fires snooze-habit trigger when snoozed > done and cites snoozed and done counts', () => {
      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 7,
          missed: 4,
          snoozed: 9,
          completionRate: 0.7,
          completionPct: 70,
          perAlarm: [{ alarmId: 'a1', label: 'Утро', fired: 20, done: 7, adherencePct: 70, missStreak: 0 }],
          missedByWeekday: [2, 2, 2, 2, 2, 1, 2],
          missedByHour: Array(24).fill(0),
        },
      };

      const plan = AICompilerService.compileLocalIntent('проанализируй статистику', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';
      expect(text.toLowerCase()).toMatch(/привычка откладывать|частые переносы/i);
      expect(text).toContain('9');
      expect(text).toContain('7');
    });
  });

  describe('Trigger 5: dead-hour (>50% пропусков в одном часе, p5)', () => {
    it('fires dead-hour trigger when >50% of misses occur in a single hour and cites hour and count', () => {
      const hourHistogram = Array(24).fill(0);
      hourHistogram[14] = 6;
      hourHistogram[9] = 2;
      hourHistogram[18] = 2;
      // total = 10, hour 14 has 6/10 = 60% > 50%

      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 16,
          missed: 10,
          snoozed: 0,
          completionRate: 0.8,
          completionPct: 80,
          perAlarm: [{ alarmId: 'a1', label: 'Утро', fired: 20, done: 16, adherencePct: 80, missStreak: 0 }],
          missedByWeekday: [2, 2, 2, 2, 2, 0, 0],
          missedByHour: hourHistogram,
          worstHour: 14,
        },
      };

      const plan = AICompilerService.compileLocalIntent('разбор пропусков по часам', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';
      expect(text.toLowerCase()).toMatch(/проблемный час/i);
      expect(text).toMatch(/14/);
      expect(text).toMatch(/6/);
    });
  });

  describe('Top-2 ranking rule (one разбор = top-2 by priority)', () => {
    it('selects strictly top-2 triggers by priority when all 5 triggers are active (p1 + p2 chosen)', () => {
      const hourHistogram = Array(24).fill(0);
      hourHistogram[14] = 6;
      hourHistogram[9] = 1;
      // total misses = 7, hour 14 has 6/7 > 50% (trigger 5)

      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 8, // snoozed 10 > done 8 (trigger 4)
          missed: 7,
          snoozed: 10,
          completionRate: 0.4,
          completionPct: 40, // < 70% (trigger 1)
          perAlarm: [
            { alarmId: 'a1', label: 'Утренняя зарядка', fired: 20, done: 8, adherencePct: 40, missStreak: 5 }, // >= 3 (trigger 2)
          ],
          missedByWeekday: [1, 2, 2, 2, 2, 3, 5],
          missedByHour: hourHistogram,
          worstHour: 14,
        },
        weekCompare: {
          completionPctDelta: -30, // <= -20 (trigger 3)
          insufficientData: false,
        },
      };

      const plan = AICompilerService.compileLocalIntent('полный разбор статистики', fixedNow, undefined, stats);
      const text = plan.explanation || '';

      // Priority 1 and 2 MUST be present
      expect(text.toLowerCase()).toMatch(/низкая дисциплина/i);
      expect(text.toLowerCase()).toMatch(/серия пропусков/i);

      // Priority 3, 4, 5 MUST NOT be present in top-2
      expect(text.toLowerCase()).not.toMatch(/спад к прошлой неделе|падение к прошлой неделе/i);
      expect(text.toLowerCase()).not.toMatch(/привычка откладывать|частые переносы/i);
      expect(text.toLowerCase()).not.toMatch(/проблемный час/i);
    });

    it('selects p2 and p3 when triggers 2, 3, 5 fire (p1 and p4 not met)', () => {
      const hourHistogram = Array(24).fill(0);
      hourHistogram[10] = 5;
      hourHistogram[11] = 1;
      // total misses = 6, hour 10 has 5/6 > 50% (trigger 5)

      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 16, // snoozed 2 <= done 16 (no trigger 4)
          missed: 6,
          snoozed: 2,
          completionRate: 0.8,
          completionPct: 80, // >= 70% (no trigger 1)
          perAlarm: [
            { alarmId: 'a1', label: 'Таймер', fired: 20, done: 16, adherencePct: 80, missStreak: 3 }, // trigger 2
          ],
          missedByWeekday: [1, 1, 1, 1, 1, 1, 2],
          missedByHour: hourHistogram,
          worstHour: 10,
        },
        weekCompare: {
          completionPctDelta: -22, // trigger 3
          insufficientData: false,
        },
      };

      const plan = AICompilerService.compileLocalIntent('дай совет', fixedNow, undefined, stats);
      const text = plan.explanation || '';

      // Priority 2 and 3 MUST be present
      expect(text.toLowerCase()).toMatch(/серия пропусков/i);
      expect(text.toLowerCase()).toMatch(/спад к прошлой неделе|падение к прошлой неделе/i);

      // Priority 5 MUST NOT be present
      expect(text.toLowerCase()).not.toMatch(/проблемный час/i);
    });
  });

  describe('Numbers-grounded rule (stage-1 anti-hallucination)', () => {
    it('guarantees every number in advice text exists in provided context data', () => {
      const hourHistogram = Array(24).fill(0);
      hourHistogram[14] = 6;
      hourHistogram[9] = 2;
      hourHistogram[18] = 2;

      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 10,
          missed: 10,
          snoozed: 3,
          completionRate: 0.5,
          completionPct: 50,
          perAlarm: [
            { alarmId: 'a1', label: 'Утро', fired: 20, done: 10, adherencePct: 50, missStreak: 4 },
          ],
          missedByWeekday: [1, 2, 2, 2, 2, 2, 2],
          missedByHour: hourHistogram,
          worstHour: 14,
        },
      };

      const plan = AICompilerService.compileLocalIntent('анализ и совет', fixedNow, undefined, stats);
      const text = plan.explanation || '';

      // Set of all allowed numbers from inputs:
      const allowedNumbers = new Set([
        20, 10, 3, 50, 4, 14, 6, 2, 1, 7, // week days, hours, streaks, pcts
      ]);

      const numbersInText = (text.match(/\b\d+\b/g) || []).map(Number);
      expect(numbersInText.length).toBeGreaterThan(0);
      for (const num of numbersInText) {
        expect(allowedNumbers.has(num)).toBe(true);
      }
    });
  });

  describe('No-trigger honesty rule', () => {
    it('says «всё в норме» with exactly 1 figure when all metrics are within normal ranges', () => {
      const stats: LocalStatsInput = {
        alarmStats: {
          fired: 20,
          done: 18,
          missed: 2,
          snoozed: 1, // 1 < 18
          completionRate: 0.9,
          completionPct: 90, // >= 70%
          perAlarm: [
            { alarmId: 'a1', label: 'Утро', fired: 20, done: 18, adherencePct: 90, missStreak: 0 }, // streak 0 < 3
          ],
          missedByWeekday: [1, 0, 0, 1, 0, 1, 0],
          missedByHour: Array(24).fill(0), // no dead hour
        },
        weekCompare: {
          completionPctDelta: 5, // > -20
          insufficientData: false,
        },
      };

      const plan = AICompilerService.compileLocalIntent('дай совет по будильникам', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';

      // Honest "всё в норме"
      expect(text.toLowerCase()).toContain('всё в норме');

      // Exactly 1 figure cited
      const numbersInText = (text.match(/\b\d+\b/g) || []).map(Number);
      expect(numbersInText).toEqual([90]);
    });

    it('honestly responds with «недостаточно данных» when stats are empty', () => {
      const stats: LocalStatsInput = {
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
      };

      const plan = AICompilerService.compileLocalIntent('дай совет', fixedNow, undefined, stats);
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';
      expect(text.toLowerCase()).toMatch(/недостаточно данных|мало данных/);
    });
  });
});
