import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AICompilerService } from '../aiCompiler';
import { listAlarms } from '../alarms';
import { recordAlarmEvent, alarmStats, getAlarmHistory, _clearRecentlyRecordedForTest } from '../alarmEvents';
import { computeStatsDigest } from '../stats';
import { AIGateway } from '../aiGateway';
import { AIChatDrawer } from '../../components/AIChatDrawer';
import type { ThemeColors, DynamicUIConfig, AISettings } from '../../types';
import { DEFAULT_DYNAMIC_UI } from '../../types/dynamicUi';
import type { EntityMeta } from '../db';

type GenericEntity = EntityMeta & Record<string, unknown>;

// In-memory SQLite tables
const sqliteTables = new Map<string, Map<string, GenericEntity>>();
function getTable(table: string) {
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
      const id = customId || ('id_' + Math.random().toString(36).slice(2, 9));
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
  },
}));

const mockTheme: ThemeColors = {
  id: 'dark',
  name: 'Dark',
  bg: '#111',
  surface: '#222',
  cardBg: '#2a2a2a',
  border: '#333',
  text: '#fff',
  subtext: '#aaa',
  accent: '#00ffff',
  accentGlow: 'rgba(0,255,255,0.2)',
  ringTrack: '#333',
  ringProgress: '#00ffff',
  ticks: '#555',
};

const mockUi: DynamicUIConfig = DEFAULT_DYNAMIC_UI;

const mockAiSettings: AISettings = {
  apiKey: 'test-key',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  systemPrompt: 'Trainer system prompt',
  enabled: true,
  autoAdjustIntervals: false,
};

describe('aiTrainerMock pipeline proof (R06, R07)', () => {
  beforeEach(() => {
    sqliteTables.clear();
    _clearRecentlyRecordedForTest();
    vi.clearAllMocks();
    vi.mocked(AIGateway.hasKey).mockResolvedValue(true);
    vi.mocked(AIGateway.listModels).mockResolvedValue(['gpt-4o-mini', 'gpt-4o']);
  });

  // Pipeline Step 1
  it('1. training-plan dialogue → draft alarms via mocked AIGateway', async () => {
    const mockPlanJson = JSON.stringify({
      action: 'create_alarms',
      explanation: 'Программа тренировок на 3 дня составлена.',
      reply: 'Программа тренировок на 3 дня составлена.',
      alarms: [
        {
          label: 'Тренировка: ноги и пресс',
          time: '08:00',
          repeat: 'days',
          days: [1],
          note: 'Приседания 4x10, выпады 3x12, планка 60с',
          voicePrompt: 'Время тренировки ног: приседания 4x10, выпады 3x12, планка 60с',
        },
        {
          label: 'Тренировка: грудь и трицепс',
          time: '08:00',
          repeat: 'days',
          days: [3],
          note: 'Жим лежа 4x10, отжимания на брусьях 3x12',
          voicePrompt: 'Тренировка груди: жим 4x10, брусья 3x12',
        },
        {
          label: 'Тренировка: спина и бицепс',
          time: '08:00',
          repeat: 'days',
          days: [5],
          note: 'Подтягивания 4x8, тяга штанги в наклоне 3x10',
          voicePrompt: 'Тренировка спины: подтягивания 4x8, тяга 3x10',
        },
      ],
    });

    vi.mocked(AIGateway.generateCompletion).mockResolvedValueOnce(mockPlanJson);

    const plan = await AICompilerService.compileIntent(
      'Составь мне программу тренировок на пн, ср, пт',
      mockAiSettings,
    );

    expect(AIGateway.generateCompletion).toHaveBeenCalledTimes(1);
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toBeDefined();
    expect(plan.alarms).toHaveLength(3);

    for (const alarm of plan.alarms!) {
      expect(alarm.label.length).toBeLessThanOrEqual(60);
      expect(alarm.note).toBeDefined();
      expect(alarm.note!.length).toBeGreaterThan(0);
      expect(alarm.voicePrompt).toBeDefined();
      expect(alarm.voicePrompt!.length).toBeGreaterThan(0);
      expect(alarm.repeat).toBe('days');
      expect(alarm.days?.length).toBeGreaterThan(0);
    }

    const allDays = plan.alarms!.flatMap((a) => a.days || []);
    expect(allDays.sort()).toEqual([1, 3, 5]);
  });

  // Pipeline Step 2
  it('2. draft → preview alarms with note/voicePrompt in UI', async () => {
    const mockPlanJson = JSON.stringify({
      action: 'create_alarms',
      explanation: 'Вот ваш тренировочный план на неделю.',
      reply: 'Вот ваш тренировочный план на неделю.',
      alarms: [
        {
          label: 'Тренировка: фуллбоди',
          time: '07:30',
          repeat: 'days',
          days: [1, 3, 5],
          note: 'Комплекс: 100 берпи, 50 подтягиваний, 200 приседаний',
          voicePrompt: 'Фуллбоди тренировка начинается',
        },
      ],
    });

    vi.mocked(AIGateway.generateCompletion).mockResolvedValueOnce(mockPlanJson);

    const { container } = render(
      <AIChatDrawer
        isOpen={true}
        onClose={vi.fn()}
        theme={mockTheme}
        currentUi={mockUi}
        aiSettings={mockAiSettings}
        messages={[]}
        onSendMessage={vi.fn()}
      />,
    );

    const input = container.querySelector('form input') as HTMLInputElement;
    const form = container.querySelector('form') as HTMLFormElement;

    fireEvent.change(input, { target: { value: 'составь программу тренировок на пн, ср, пт' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(screen.getByTestId('ai-plan-preview')).toBeDefined();
    });

    expect(screen.getByTestId('ai-plan-confirm')).toBeDefined();
    expect(screen.getByTestId('ai-plan-cancel')).toBeDefined();
    expect(screen.getByTestId('ai-alarm-preview-note')).toBeDefined();
    expect(screen.getByTestId('ai-alarm-preview-note').textContent).toContain('100 берпи');

    // Persistence has not occurred yet
    const preConfirmAlarms = await listAlarms();
    expect(preConfirmAlarms).toHaveLength(0);
  });

  // Pipeline Step 3
  it('3. confirm → alarms persisted to SQLite-memory with note and voicePrompt', async () => {
    const mockPlanJson = JSON.stringify({
      action: 'create_alarms',
      explanation: 'Предлагаю 2 тренировочных будильника.',
      alarms: [
        {
          label: 'Утренняя зарядка',
          time: '07:00',
          repeat: 'daily',
          note: '10 мин разминка суставов, 20 отжиманий',
          voicePrompt: 'Доброе утро! Время для разминки',
        },
        {
          label: 'Вечерняя растяжка',
          time: '21:00',
          repeat: 'daily',
          note: 'Растяжка мышц спины и ног 15 минут',
          voicePrompt: 'Вечерняя растяжка перед сном',
        },
      ],
    });

    vi.mocked(AIGateway.generateCompletion).mockResolvedValueOnce(mockPlanJson);

    const { container } = render(
      <AIChatDrawer
        isOpen={true}
        onClose={vi.fn()}
        theme={mockTheme}
        currentUi={mockUi}
        aiSettings={mockAiSettings}
        messages={[]}
        onSendMessage={vi.fn()}
      />,
    );

    const input = container.querySelector('form input') as HTMLInputElement;
    const form = container.querySelector('form') as HTMLFormElement;

    fireEvent.change(input, { target: { value: 'настрой тренировки' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(screen.getByTestId('ai-plan-preview')).toBeDefined();
    });

    fireEvent.click(screen.getByTestId('ai-plan-confirm'));

    await waitFor(async () => {
      const persisted = await listAlarms();
      expect(persisted).toHaveLength(2);
    });

    const persisted = await listAlarms();
    expect(persisted[0].label).toBe('Утренняя зарядка');
    expect(persisted[0].note).toContain('10 мин разминка');
    expect(persisted[0].voicePrompt).toBe('Доброе утро! Время для разминки');
    expect(persisted[0].enabled).toBe(true);

    expect(persisted[1].label).toBe('Вечерняя растяжка');
    expect(persisted[1].note).toContain('Растяжка мышц спины');
    expect(persisted[1].voicePrompt).toBe('Вечерняя растяжка перед сном');
    expect(persisted[1].enabled).toBe(true);
  });

  // Pipeline Step 4
  it('4. fire/done/missed events → digest numbers update in SQLite-memory', async () => {
    const fixedNow = new Date('2026-10-21T12:00:00Z');
    const d1Fired = new Date('2026-10-19T08:00:00Z');
    const d1Done = new Date('2026-10-19T08:30:00Z');
    const d2Fired = new Date('2026-10-20T08:00:00Z');
    const d2Done = new Date('2026-10-20T08:30:00Z');
    const d3Fired = new Date('2026-10-21T08:00:00Z');
    const d3Missed = new Date('2026-10-21T08:30:00Z');

    // Simulate lifecycle events for alarm_1: 3 fired, 2 done, 1 missed
    await recordAlarmEvent('alarm_1', 'Тренировка ног', 'fired', d1Fired);
    await recordAlarmEvent('alarm_1', 'Тренировка ног', 'done', d1Done);

    await recordAlarmEvent('alarm_1', 'Тренировка ног', 'fired', d2Fired);
    await recordAlarmEvent('alarm_1', 'Тренировка ног', 'done', d2Done);

    await recordAlarmEvent('alarm_1', 'Тренировка ног', 'fired', d3Fired);
    await recordAlarmEvent('alarm_1', 'Тренировка ног', 'missed', d3Missed);

    const stats = await alarmStats(7, fixedNow);
    expect(stats.fired).toBe(3);
    expect(stats.done).toBe(2);
    expect(stats.missed).toBe(1);
    expect(stats.completionRate).toBeCloseTo(2 / 3, 2);

    const history = await getAlarmHistory({ alarmId: 'alarm_1', limit: 10 });
    expect(history).toHaveLength(6);
    expect(history[0].kind).toBe('missed'); // newest first

    const digest = computeStatsDigest({
      sessions: [],
      alarmStats: stats,
      period: 'week',
      now: fixedNow,
    });

    expect(digest.alarmFired).toBe(3);
    expect(digest.alarmDone).toBe(2);
    expect(digest.alarmMissed).toBe(1);
    expect(digest.alarmCompletionPct).toBe(67);
  });

  // Pipeline Step 5
  it('5. advice answer cites ONLY context numbers (anti-hallucination, interfaces §4)', async () => {
    const fixedNow = new Date('2026-10-21T12:00:00Z');

    // Setup history: 3 fired, 2 done, 1 missed -> 67%
    await recordAlarmEvent('alarm_1', 'Тренировка', 'fired', new Date('2026-10-19T08:00:00Z'));
    await recordAlarmEvent('alarm_1', 'Тренировка', 'done', new Date('2026-10-19T08:00:00Z'));
    await recordAlarmEvent('alarm_1', 'Тренировка', 'fired', new Date('2026-10-20T08:00:00Z'));
    await recordAlarmEvent('alarm_1', 'Тренировка', 'done', new Date('2026-10-20T08:00:00Z'));
    await recordAlarmEvent('alarm_1', 'Тренировка', 'fired', new Date('2026-10-21T08:00:00Z'));
    await recordAlarmEvent('alarm_1', 'Тренировка', 'missed', new Date('2026-10-21T08:00:00Z'));

    const mockAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'За неделю выполнено 2 тренировки из 3, процент выполнения 67%. Пропущена 1 тренировка.',
      explanation: 'За неделю выполнено 2 тренировки из 3, процент выполнения 67%. Пропущена 1 тренировка.',
    });

    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system) => {
      // System prompt MUST contain the statsDigest injected by buildDomainContext
      expect(system).toContain('statsDigest');
      expect(system).toContain('"alarmDone":2');
      expect(system).toContain('"alarmMissed":1');
      expect(system).toContain('"alarmCompletionPct":67');
      return mockAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'Проанализируй мою статистику тренировок и дай совет',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const adviceText = plan.explanation || plan.reply || '';

    // Allowed numbers present in stats context
    const allowedContextNumbers = new Set([1, 2, 3, 67]);
    const numbersInAdvice = (adviceText.match(/\b\d+\b/g) || []).map(Number);

    expect(numbersInAdvice.length).toBeGreaterThan(0);
    for (const num of numbersInAdvice) {
      expect(allowedContextNumbers.has(num)).toBe(true);
    }
  });

  // Pipeline Step 6: Honesty string on empty history
  it('6. returns honesty string on empty history without inventing numbers (R06)', async () => {
    const fixedNow = new Date('2026-10-21T12:00:00Z');

    // Empty stats: model returns honest statement
    const mockEmptyAdviceJson = JSON.stringify({
      action: 'answer',
      reply: 'У вас пока недостаточно данных о выполнении тренировок для детального анализа.',
      explanation: 'У вас пока недостаточно данных о выполнении тренировок для детального анализа.',
    });

    vi.mocked(AIGateway.generateCompletion).mockImplementation(async (system) => {
      expect(system).toContain('statsDigest');
      expect(system).toContain('"alarmDone":0');
      return mockEmptyAdviceJson;
    });

    const plan = await AICompilerService.compileIntent(
      'Дай совет тренера по моим результатам',
      mockAiSettings,
      fixedNow,
    );

    expect(plan.action).toBe('answer');
    const text = (plan.explanation || plan.reply || '').toLowerCase();
    expect(text).toMatch(/(?:недостаточно данных|мало данных)/);

    // No invented non-zero numbers
    const numbers = (text.match(/\b\d+\b/g) || []).map(Number);
    expect(numbers.filter((n) => n > 0)).toHaveLength(0);
  });
});
