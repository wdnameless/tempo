import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ConfirmOsCard } from '../ConfirmOsCard';
import type { LiveConfirmRequest } from '../../services/liveVoice';

vi.mock('../../services/liveVoice', () => ({
  LiveVoice: {
    subscribe: vi.fn(() => () => {}),
    confirm: vi.fn(),
  },
}));

describe('ConfirmOsCard', () => {
  const defaultRequest: LiveConfirmRequest = {
    id: 'req-1',
    kind: 'shell',
    command: 'cmd.exe /c dir C:\\Users',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders exact command line in monospace block and action kind', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();

    render(
      <ConfirmOsCard
        request={defaultRequest}
        onApprove={onApprove}
        onDecline={onDecline}
      />,
    );

    const cmdEl = screen.getByTestId('confirm-os-command');
    expect(cmdEl).toBeTruthy();
    expect(cmdEl.textContent).toContain('cmd.exe /c dir C:\\Users');
    expect(screen.getByTestId('confirm-os-kind')).toBeTruthy();
  });

  it('calls onDecline and never onApprove when user clicks decline', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();

    render(
      <ConfirmOsCard
        request={defaultRequest}
        onApprove={onApprove}
        onDecline={onDecline}
      />,
    );

    const declineBtn = screen.getByTestId('confirm-os-decline-btn');
    fireEvent.click(declineBtn);

    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('calls onApprove when user clicks approve', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();

    render(
      <ConfirmOsCard
        request={defaultRequest}
        onApprove={onApprove}
        onDecline={onDecline}
      />,
    );

    const approveBtn = screen.getByTestId('confirm-os-approve-btn');
    fireEvent.click(approveBtn);

    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDecline).not.toHaveBeenCalled();
  });

  it('auto-declines after timeoutMs calling onDecline and never onApprove', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();

    render(
      <ConfirmOsCard
        request={defaultRequest}
        onApprove={onApprove}
        onDecline={onDecline}
        timeoutMs={5000}
      />,
    );

    expect(onDecline).not.toHaveBeenCalled();
    expect(onApprove).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('renders dev_task structured prompt with accent styling and approve label', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();
    const prompt = '# Цель\nРеализовать фичу\n\n## Ограничения\nНе трогать App.tsx';

    render(
      <ConfirmOsCard
        request={{ id: 'dev-1', kind: 'dev_task', command: prompt }}
        onApprove={onApprove}
        onDecline={onDecline}
      />,
    );

    expect(screen.getByTestId('confirm-os-kind').textContent).toContain('Задача разработки');
    expect(screen.getByTestId('confirm-os-card').textContent).toContain('OMP');
    expect(screen.getByTestId('confirm-os-card').textContent).toContain('Сформированный промпт:');
    const cmdEl = screen.getByTestId('confirm-os-command');
    expect(cmdEl.textContent).toBe(prompt);
    expect(cmdEl.className).toContain('max-h-60');
    expect(cmdEl.className).toContain('overflow-y-auto');

    const approveBtn = screen.getByTestId('confirm-os-approve-btn');
    expect(approveBtn.textContent).toContain('Запустить');
    fireEvent.click(approveBtn);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDecline).not.toHaveBeenCalled();
  });

  it('renders dev_followup send label and declines without approving', () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();

    render(
      <ConfirmOsCard
        request={{ id: 'dev-2', kind: 'dev_followup', command: 'Уточнение промпта' }}
        onApprove={onApprove}
        onDecline={onDecline}
      />,
    );

    expect(screen.getByTestId('confirm-os-kind').textContent).toContain('Уточнение в OMP-сессию');
    expect(screen.getByTestId('confirm-os-approve-btn').textContent).toContain('Отправить');
    fireEvent.click(screen.getByTestId('confirm-os-decline-btn'));
    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
  });
});
