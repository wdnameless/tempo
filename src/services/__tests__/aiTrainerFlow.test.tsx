import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AICompilerService, parseLocalAlarms } from '../aiCompiler';
import * as alarmsService from '../alarms';
import * as statsService from '../stats';
import { AIChatDrawer } from '../../components/AIChatDrawer';
import type { ThemeColors, DynamicUIConfig, AISettings } from '../../types';
import { DEFAULT_DYNAMIC_UI } from '../../types/dynamicUi';

vi.mock('../sound', () => ({
  soundService: {
    speak: vi.fn(),
    playTrack: vi.fn(),
    playCountdownTick: vi.fn(),
  },
}));

vi.mock('../aiGateway', () => ({
  AIGateway: {
    hasKey: vi.fn().mockResolvedValue(false),
    generateCompletion: vi.fn(),
    listModels: vi.fn().mockResolvedValue(['gpt-4o-mini']),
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
  apiKey: '',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  systemPrompt: 'Assistant prompt',
  enabled: true,
  autoAdjustIntervals: false,
};

describe('TrainerFlow regression tests (R02, R03, R04)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. Days map 0=Sunday (interfaces §2, full-qa-fixes)', () => {
    it('maps weekdays correctly where Sunday=0, Monday=1, ..., Saturday=6', () => {
      const planSun = parseLocalAlarms('поставь будильник на воскресенье 09:00 зарядка');
      expect(planSun[0].days).toEqual([0]);

      const planMonWedFri = parseLocalAlarms('составь программу тренировок на пн, ср, пт');
      const allDays = planMonWedFri.flatMap((a) => a.days || []);
      expect(Array.from(new Set(allDays)).sort()).toEqual([1, 3, 5]);

      const planSunTueThu = parseLocalAlarms('тренировки: вс 08:00 бег; вт 08:00 приседания; чт 08:00 планка');
      expect(planSunTueThu).toHaveLength(3);
      expect(planSunTueThu[0].days).toEqual([0]); // вс = 0
      expect(planSunTueThu[1].days).toEqual([2]); // вт = 2
      expect(planSunTueThu[2].days).toEqual([4]); // чт = 4
    });
  });

  describe('2. Plan dialogue → draft alarms with exercises & label <= 60', () => {
    it('creates draft alarms with exercise notes, voicePrompt, and label <= 60 for training plan request', () => {
      const plan = AICompilerService.compileLocalIntent('составь программу тренировок на пн, ср, пт');
      expect(plan.action).toBe('create_alarms');
      expect(plan.alarms).toBeDefined();
      expect(plan.alarms!.length).toBeGreaterThanOrEqual(3);

      for (const alarm of plan.alarms!) {
        expect(alarm.label.length).toBeLessThanOrEqual(60);
        expect(alarm.note).toBeDefined();
        expect(alarm.note!.length).toBeGreaterThan(0);
        expect(alarm.voicePrompt).toBeDefined();
        expect(alarm.repeat).toBe('days');
        expect(alarm.days?.length).toBeGreaterThan(0);
      }
    });

    it('extracts exercises from long prompt into note and keeps label <= 60', () => {
      const plan = AICompilerService.compileLocalIntent(
        'Понедельник 08:00 тренировка ног: интенсивные приседания со штангой 4x10, выпады с гантелями 3x12, планка 3 минуты',
      );
      expect(plan.action).toBe('create_alarms');
      expect(plan.alarms).toHaveLength(1);
      const alarm = plan.alarms![0];
      expect(alarm.label.length).toBeLessThanOrEqual(60);
      expect(alarm.days).toEqual([1]);
      expect(alarm.note).toContain('приседания со штангой');
      expect(alarm.voicePrompt).toContain('приседания со штангой');
    });
  });

  describe('3. Plan → preview → confirm creates alarms with notes; cancel creates nothing (R03, R04)', () => {
    it('preview card renders with ai-plan-preview and confirming creates alarms with notes', async () => {
      const applySpy = vi.spyOn(alarmsService, 'applyAlarms').mockResolvedValue([
        {
          id: 'alarm_1',
          label: 'Тренировка: ноги',
          time: '08:00',
          repeat: 'days',
          days: [1],
          enabled: true,
          sound: 'gentle',
          note: 'Приседания 4x12',
          voicePrompt: 'Приседания 4x12',
        },
      ]);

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

      // Send training plan request
      const input = container.querySelector('form input') as HTMLInputElement;
      const form = container.querySelector('form') as HTMLFormElement;

      fireEvent.change(input, { target: { value: 'составь программу тренировок на пн, ср, пт' } });
      fireEvent.submit(form);

      // Preview card should appear with exact testid ai-plan-preview
      await waitFor(() => {
        expect(screen.getByTestId('ai-plan-preview')).toBeDefined();
      });

      expect(screen.getByTestId('ai-plan-confirm')).toBeDefined();
      expect(screen.getByTestId('ai-plan-cancel')).toBeDefined();

      // Click confirm
      fireEvent.click(screen.getByTestId('ai-plan-confirm'));

      await waitFor(() => {
        expect(applySpy).toHaveBeenCalledTimes(1);
      });

      const createdAlarms = applySpy.mock.calls[0][0];
      expect(createdAlarms.length).toBeGreaterThan(0);
      expect(createdAlarms[0].note).toBeDefined();
      expect(createdAlarms[0].voicePrompt).toBeDefined();
      expect(createdAlarms[0].label.length).toBeLessThanOrEqual(60);
    });

    it('cancel button dismisses preview and creates nothing', async () => {
      const applySpy = vi.spyOn(alarmsService, 'applyAlarms').mockResolvedValue([]);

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

      // Click cancel
      fireEvent.click(screen.getByTestId('ai-plan-cancel'));

      await waitFor(() => {
        expect(screen.queryByTestId('ai-plan-preview')).toBeNull();
      });

      expect(applySpy).not.toHaveBeenCalled();
    });
  });

  describe('4. Answers cite real digest numbers (anti-hallucination, interfaces §4)', () => {
    it('returns honest insufficient-data message when stats history is empty', () => {
      vi.spyOn(statsService, 'currentStreak').mockReturnValue(0);
      vi.spyOn(statsService, 'longestStreak').mockReturnValue(0);
      vi.spyOn(statsService, 'pomodoroCount').mockReturnValue(0);

      const plan = AICompilerService.compileLocalIntent('дай совет по тренировкам на основе статистики');
      expect(plan.action).toBe('answer');
      expect(plan.explanation?.toLowerCase()).toContain('недостаточно данных');
    });

    it('cites only real stats numbers when stats data is available', () => {
      vi.spyOn(statsService, 'currentStreak').mockReturnValue(5);
      vi.spyOn(statsService, 'longestStreak').mockReturnValue(12);
      vi.spyOn(statsService, 'pomodoroCount').mockReturnValue(27);

      const plan = AICompilerService.compileLocalIntent(
        'проанализируй мою статистику и дай совет',
        new Date(),
        undefined,
        { currentStreak: 5, longestStreak: 12, pomodoroCount: 27 },
      );
      expect(plan.action).toBe('answer');
      const text = plan.explanation || '';

      // All digits extracted from the advice must be members of the real numbers set
      const allowedNumbers = new Set([5, 12, 27]);
      const numbersInText = (text.match(/\b\d+\b/g) || []).map(Number);

      expect(numbersInText.length).toBeGreaterThan(0);
      for (const num of numbersInText) {
        expect(allowedNumbers.has(num)).toBe(true);
      }
    });
  });
});
