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
});
