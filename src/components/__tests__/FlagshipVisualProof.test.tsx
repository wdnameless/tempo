import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DashboardView } from '../DashboardView';
import { AIChatDrawer, ConfirmPreview } from '../AIChatDrawer';
import { DEFAULT_DYNAMIC_UI } from '../../types/dynamicUi';

vi.mock('../WinterCanvas', () => ({
  WinterCanvas: ({ className }: { className?: string }) => (
    <div data-testid="winter-canvas" className={className} />
  ),
}));

vi.mock('../WinterBottomPlayer', () => ({
  WinterBottomPlayer: () => <div data-testid="winter-bottom-player" />,
}));

vi.mock('../../services/timer', () => ({
  TimerService: {
    getState: vi.fn(() =>
      Promise.resolve({
        running: false,
        remaining_secs: 1500,
        total_secs: 1500,
        elapsed_secs: 0,
        pomodoro_index: 0,
        phase: 'focus' as const,
        mode: 'pomodoro' as const,
        focus_min: 25,
        short_rest_min: 5,
        long_rest_min: 15,
        auto_start: false,
        completed_today: 0,
      }),
    ),
    subscribe: vi.fn(() => () => {}),
  },
}));

vi.mock('../../services/sound', () => ({
  soundService: {
    speak: vi.fn(),
    playTrack: vi.fn(),
    playCountdownTick: vi.fn(),
  },
}));

vi.mock('../../services/aiGateway', () => ({
  AIGateway: {
    hasKey: vi.fn().mockResolvedValue(true),
    generateCompletion: vi.fn(),
    listModels: vi.fn().mockResolvedValue(['gpt-4o-mini']),
  },
}));

describe('Flagship Visual Proof (State Method: Dashboard + AIChatDrawer)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('1. DashboardView Flagship Visual Language', () => {
    it('renders empty states with tokenized glass panels and subtle text', () => {
      const { container } = render(
        <DashboardView
          alarms={[]}
          onUpdateAlarms={vi.fn()}
          tasks={[]}
          onUpdateTasks={vi.fn()}
          notes={[]}
          dynamicUi={DEFAULT_DYNAMIC_UI}
          aiSettings={{ apiKey: '', baseUrl: '', model: '', enabled: false }}
          onOpenAISettings={vi.fn()}
        />,
      );

      // Verify root tokens
      const root = container.firstElementChild as HTMLElement;
      expect(root.className).toContain('bg-[var(--bg)]');
      expect(root.className).toContain('text-[var(--text)]');

      // Next alarm pill empty state
      const alarmPill = screen.getByTestId('ambient-next-alarm');
      expect(alarmPill.className).toContain('bg-[var(--surface-glass)]');
      expect(alarmPill.className).toContain('border-[var(--border)]');
      expect(alarmPill.textContent).toContain('Нет активных будильников');

      // Tasks panel empty state
      const tasksPanel = screen.getByTestId('ambient-tasks-panel');
      expect(tasksPanel.className).toContain('bg-[var(--surface-glass)]');
      expect(tasksPanel.className).toContain('backdrop-blur-xl');

      // Notes panel empty state
      const notesPanel = screen.getByTestId('ambient-notes-panel');
      expect(notesPanel.className).toContain('bg-[var(--surface-glass)]');
      expect(notesPanel.className).toContain('backdrop-blur-xl');
    });

    it('renders populated state with glass panels, chips, and quick-add input', () => {
      render(
        <DashboardView
          alarms={[
            {
              id: 'a1',
              title: 'Фокус-блок',
              label: 'Фокус-блок',
              time: '09:00',
              days: [],
              enabled: true,
              repeat: 'daily',
              sound: 'gentle',
            },
          ]}
          onUpdateAlarms={vi.fn()}
          tasks={[
            {
              id: 't1',
              title: 'Разбор спринта',
              done: false,
              priority: 1,
              position: 0,
              createdAt: '2026-10-21T00:00:00Z',
            },
          ]}
          onUpdateTasks={vi.fn()}
          notes={[
            {
              id: 'n1',
              title: 'План дня',
              body: 'Заметки по архитектуре',
              updatedAt: '2026-10-21T00:00:00Z',
              createdAt: '2026-10-21T00:00:00Z',
              pinned: true,
            },
          ]}
          dynamicUi={DEFAULT_DYNAMIC_UI}
          aiSettings={{ apiKey: '', baseUrl: '', model: '', enabled: false }}
          onOpenAISettings={vi.fn()}
        />,
      );

      const alarmPill = screen.getByTestId('ambient-next-alarm');
      expect(alarmPill.textContent).toContain('09:00');
      expect(alarmPill.textContent).toContain('Фокус-блок');

      const taskToggle = screen.getByTestId('task-toggle-t1');
      expect(taskToggle.className).toContain('border-[var(--border-strong)]');

      const noteItem = screen.getByTestId('ambient-note-n1');
      expect(noteItem.textContent).toContain('План дня');
      expect(noteItem.textContent).toContain('★');
    });
  });

  describe('2. AIChatDrawer Flagship Visual Language & Preview Cards', () => {
    it('renders plan preview card with glass background, tokens and confirm/cancel controls', () => {
      render(
        <ConfirmPreview
          actionPlan={{
            action: 'delete_list',
            listId: 'sprint-list-1',
            explanation: 'Удаление списка',
          }}
          title="Удалить список"
          description="Список «Спринт» будет удалён без возможности восстановления"
          isDestructive={true}
          impactDetails={[{ label: 'Задач', value: '5 элементов' }]}
          onConfirm={vi.fn().mockResolvedValue(undefined)}
          onCancel={vi.fn()}
        />,
      );

      const card = screen.getByTestId('ai-confirm-preview-card');
      expect(card.className).toContain('bg-[var(--surface-glass)]');
      expect(card.className).toContain('backdrop-blur-xl');
      expect(card.className).toContain('border-[var(--border)]');

      const confirmBtn = screen.getByTestId('ai-confirm-btn');
      expect(confirmBtn.className).toContain('bg-[var(--danger)]');

      const cancelBtn = screen.getByTestId('ai-cancel-btn');
      expect(cancelBtn.className).toContain('border-[var(--border)]');
      expect(cancelBtn.className).toContain('text-[var(--text-muted)]');
    });

    it('renders AIChatDrawer container with tokenized background and no hardcoded theme bridge', () => {
      render(
        <AIChatDrawer
          isOpen={true}
          onClose={vi.fn()}
          currentUi={DEFAULT_DYNAMIC_UI}
          aiSettings={{
            apiKey: 'mock-key',
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4o-mini',
            enabled: true,
          }}
          messages={[]}
          onSendMessage={vi.fn()}
        />,
      );

      const drawer = screen.getByTestId('ai-chat-drawer');
      expect(drawer.className).toContain('bg-[var(--surface)]');
      expect(drawer.className).toContain('text-[var(--text)]');
      expect(drawer.className).toContain('border-[var(--border)]');
    });
  });
});
