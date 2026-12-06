import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';
import type { AlarmItem } from '../../types';

/**
 * Handlers registered through the Tauri event bridge, so a test can deliver an
 * `alarm://fired` event the way the Rust scheduler does.
 */
const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler);
    return Promise.resolve(() => listeners.delete(event));
  },
}));

const invokeMock = vi.fn((cmd: string, args?: Record<string, unknown>) =>
  Promise.resolve<void>(undefined).then(() => ({ cmd, args })),
);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
}));

vi.mock('../../services/sound', () => ({
  soundService: {
    startAlarmRamp: vi.fn(),
    stopAlarmRamp: vi.fn(),
    playCountdownTick: vi.fn(),
  },
}));
const recordAlarmEventMock = vi.fn().mockResolvedValue(undefined);
vi.mock('../../services/alarmEvents', () => ({
  recordAlarmEvent: (...args: unknown[]) => recordAlarmEventMock(...args),
}));
import { soundService } from '../../services/sound';
import { AlarmCenter } from '../AlarmCenter';
import { getDefaultAlarmSound } from '../../services/alarmSound';
import { resetSettingsCacheForTesting } from '../../services/settings';
import { saveNotificationSettings } from '../../services/notificationSettings';

const alarm: AlarmItem = {
  id: 'a1',
  title: 'Подъём',
  label: 'Подъём',
  time: '07:00',
  days: [1, 2, 3, 4, 5],
  repeat: 'days',
  enabled: true,
  sound: 'gentle',
  voicePrompt: 'Доброе утро!',
};

const theme = {
  id: 'winter' as const,
  name: 'Winter',
  bg: '#050505',
  surface: '#0a0a0a',
  cardBg: '#0f0f0f',
  border: '#27272a',
  text: '#fafafa',
  subtext: '#a1a1aa',
  accent: '#ff7a1a',
  accentGlow: 'rgba(255,122,26,0.28)',
  ringTrack: '#1c1c1f',
  ringProgress: '#ff7a1a',
  ticks: '#3f3f46',
};

/** Delivers a fire event exactly as `scheduler.rs` emits it. */
async function fireAlarm(overrides: Partial<Record<string, unknown>> = {}) {
  await act(async () => {
    listeners.get('alarm://fired')?.({
      payload: {
        id: 'a1',
        label: 'Подъём',
        time: '07:00',
        voice_prompt: 'Доброе утро!',
        snoozed_for: 0,
        late_by_minutes: 0,
        consumed: false,
        ...overrides,
      },
    });
  });
}

describe('AlarmCenter', () => {
  beforeEach(() => {
    listeners.clear();
    invokeMock.mockClear();
    recordAlarmEventMock.mockClear();
    vi.mocked(soundService.startAlarmRamp).mockClear();
    vi.mocked(soundService.stopAlarmRamp).mockClear();
    cleanup();
  });

  it('pushes the effective schedule to the backend', async () => {
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );

    const syncCall = invokeMock.mock.calls.find(([cmd]) => cmd === 'sync_alarms');
    expect(syncCall).toBeDefined();
    const payload = syncCall?.[1] as { alarms: Array<Record<string, unknown>> } | undefined;
    expect(payload?.alarms[0]).toMatchObject({ id: 'a1', time: '07:00', repeat: 'days' });
  });

  it('shows the ringing takeover whichever screen is mounted underneath', async () => {
    // Regression: ringing used to live inside the Alarms sub-tab, so an alarm
    // that fired while the user was on any other screen made no sound and no
    // visible takeover. Children here stand in for that other screen.
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div data-testid="other-screen">Сегодня</div>
      </AlarmCenter>,
    );

    expect(screen.queryByText('Остановить')).toBeNull();
    await fireAlarm();

    expect(screen.getByText('Остановить')).toBeDefined();
    expect(screen.getByText('07:00')).toBeDefined();
    // The underlying screen stays mounted; ringing is an overlay, not a swap.
    expect(screen.getByTestId('other-screen')).toBeDefined();
  });

  it('rings with the app-wide default sound when the alarm carries no choice of its own', async () => {
    // Regression: the ring passed `alarm.sound` straight through, so an alarm
    // whose value is the sentinel 'default' sounded as the quiet 'gentle'
    // fallback — the user's default-sound setting had no audible effect.
    const noChoice: AlarmItem = { ...alarm, id: 'a2', label: 'Сет на стуле', sound: 'default' };
    render(
      <AlarmCenter theme={theme} firings={[noChoice]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );

    await fireAlarm({ id: 'a2', label: 'Сет на стуле' });

    const { soundService } = await import('../../services/sound');
    const profile = (soundService.startAlarmRamp as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(-1)?.[0];
    expect(profile).toBe(getDefaultAlarmSound());
    expect(profile).not.toBe('default');
  });

  it('tells the backend to dismiss and closes the takeover on Stop', async () => {
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );
    await fireAlarm();

    act(() => {
      screen.getByText('Остановить').click();
    });

    expect(invokeMock).toHaveBeenCalledWith('dismiss_alarm', { id: 'a1' });
    expect(screen.queryByText('Остановить')).toBeNull();
  });

  it('snoozes for the chosen number of minutes', async () => {
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );
    await fireAlarm();

    act(() => {
      screen.getByText('+10 мин').click();
    });

    expect(invokeMock).toHaveBeenCalledWith('snooze_alarm', { id: 'a1', minutes: 10 });
    expect(screen.queryByText('Остановить')).toBeNull();
  });

  it('mirrors a consumed one-shot alarm as switched off', async () => {
    const onDisable = vi.fn();
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated onDisableAlarm={onDisable}>
        <div />
      </AlarmCenter>,
    );

    await fireAlarm({ consumed: true });

    expect(onDisable).toHaveBeenCalledWith('a1');
  });


  it('silences the backend ringer before the webview starts its own', async () => {
    // Regression: the backend rings only while the window is hidden, then
    // reveals it — at which point this listener fires and played a second copy
    // of the alarm over the first.
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );

    await fireAlarm();

    expect(invokeMock).toHaveBeenCalledWith('stop_alarm_sound', undefined);
  });

  it('shows alarms that were missed instead of hiding them', async () => {
    const missed = [
      { id: 'a9', label: 'Тренировка', time: '07:15', late_by_minutes: 90 },
    ];

    render(
      <AlarmCenter
        theme={theme}
        firings={[]}
        alarmVolume={0.8}
        alarmEnabled
        missed={missed}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );

    expect(screen.getByText('Пропущено сегодня: 1')).toBeDefined();
    expect(screen.getByText(/07:15 · Тренировка · на 1 ч 30 мин позже/)).toBeDefined();
  });

  it('lets the missed list be acknowledged', async () => {
    const onDismiss = vi.fn();
    render(
      <AlarmCenter
        theme={theme}
        firings={[]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[{ id: 'a9', label: 'X', time: '07:15', late_by_minutes: 30 }]}
        onDismissMissed={onDismiss}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );

    act(() => {
      screen.getByLabelText('Скрыть список пропущенных').click();
    });

    expect(onDismiss).toHaveBeenCalled();
  });

  it('keeps the missed banner out of the way while an alarm is ringing', async () => {
    render(
      <AlarmCenter
        theme={theme}
        firings={[alarm]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[{ id: 'a9', label: 'X', time: '07:15', late_by_minutes: 30 }]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );

    await fireAlarm();

    // The takeover owns the screen; a second notice on top of it is noise.
    expect(screen.queryByText('Пропущено сегодня: 1')).toBeNull();
  });

  it('records fired when an alarm fires', async () => {
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );

    await fireAlarm({ id: 'a1', label: 'Подъём' });

    expect(recordAlarmEventMock).toHaveBeenCalledWith('a1', 'Подъём', 'fired');
  });

  it('records snoozed on snooze', async () => {
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );
    await fireAlarm({ id: 'a1', label: 'Подъём' });

    act(() => {
      screen.getByText('+5 мин').click();
    });

    expect(recordAlarmEventMock).toHaveBeenCalledWith('a1', 'Подъём', 'snoozed');
  });

  it('records missed on missed banner', () => {
    render(
      <AlarmCenter
        theme={theme}
        firings={[]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[{ id: 'm1', label: 'Зарядка', time: '08:00', late_by_minutes: 15 }]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );

    expect(recordAlarmEventMock).toHaveBeenCalledWith('m1', 'Зарядка', 'missed');
  });

  it('records done once and closes overlay on «Сделал», preventing duplicate records', async () => {
    render(
      <AlarmCenter theme={theme} firings={[alarm]} alarmVolume={0.8} alarmEnabled missed={[]} onDismissMissed={() => {}} hydrated>
        <div />
      </AlarmCenter>,
    );
    await fireAlarm({ id: 'a1', label: 'Подъём' });

    const doneButton = screen.getByText('Сделал');
    expect(doneButton).toBeDefined();

    act(() => {
      doneButton.click();
      // immediate double click attempt
      doneButton.click();
    });

    const doneCalls = recordAlarmEventMock.mock.calls.filter((call) => call[2] === 'done');
    expect(doneCalls).toHaveLength(1);
    expect(doneCalls[0]).toEqual(['a1', 'Подъём', 'done']);

    expect(invokeMock).toHaveBeenCalledWith('dismiss_alarm', { id: 'a1' });
    expect(screen.queryByText('Сделал')).toBeNull();
    expect(screen.queryByText('Остановить')).toBeNull();
  });

  it('renders full description from note without truncate and renders full label', async () => {
    const longLabel = 'Сет на стуле (Осанка и кровоток с глубоким дыханием и раскрытием плеч)';
    const longExerciseText =
      'Сет на стуле (3 мин): 20 перекатов «пятка-носок» для вен + 20 сведений лопаток с раскрытием груди. Выпрями спину.';
    const exerciseAlarm: AlarmItem = {
      ...alarm,
      id: 'sched_chair_1245',
      label: longLabel,
      note: longExerciseText,
    };

    render(
      <AlarmCenter
        theme={theme}
        firings={[exerciseAlarm]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );

    await fireAlarm({ id: 'sched_chair_1245', label: longLabel });

    const noteEl = screen.getByText(longExerciseText);
    expect(noteEl).toBeDefined();
    expect(noteEl.textContent).toBe(longExerciseText);
    expect(noteEl.className).not.toContain('truncate');

    const labelEl = screen.getByText(longLabel);
    expect(labelEl).toBeDefined();
    expect(labelEl.textContent).toBe(longLabel);
    expect(labelEl.className).not.toContain('truncate');
  });

  it('does not repeat the same sentence twice when label and note/voicePrompt match', async () => {
    const duplicateAlarm: AlarmItem = {
      ...alarm,
      id: 'dup1',
      label: 'Пора на зарядку',
      voicePrompt: 'Пора на зарядку',
      note: 'Пора на зарядку',
    };

    render(
      <AlarmCenter
        theme={theme}
        firings={[duplicateAlarm]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );

    await fireAlarm({ id: 'dup1', label: 'Пора на зарядку' });

    const matching = screen.getAllByText('Пора на зарядку');
    expect(matching).toHaveLength(1);
  });

  it('mutes sound without dismissing takeover and without recording events, and allows unmuting', async () => {
    render(
      <AlarmCenter
        theme={theme}
        firings={[alarm]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );
    await fireAlarm({ id: 'a1', label: 'Подъём' });

    const muteBtn = screen.getByRole('button', { name: /заглушить/i });
    expect(muteBtn).toBeDefined();
    expect(screen.getByText('Заглушить')).toBeDefined();

    act(() => {
      muteBtn.click();
    });

    expect(soundService.stopAlarmRamp).toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith('stop_alarm_sound', undefined);

    expect(screen.getByText('Остановить')).toBeDefined();
    expect(screen.getByText('07:00')).toBeDefined();

    expect(screen.getByText('Звук выключен')).toBeDefined();
    expect(muteBtn.getAttribute('aria-pressed')).toBe('true');

    const recordedEvents = recordAlarmEventMock.mock.calls.map((c) => c[2]);
    expect(recordedEvents).not.toContain('done');
    expect(recordedEvents).not.toContain('missed');

    act(() => {
      muteBtn.click();
    });

    expect(soundService.startAlarmRamp).toHaveBeenCalledWith('gentle', 'a1');
    expect(screen.getByText('Заглушить')).toBeDefined();
    expect(muteBtn.getAttribute('aria-pressed')).toBe('false');
  });

  it('renders a «Сделал» checkbox that records exactly one done and closes the overlay', async () => {
    render(
      <AlarmCenter
        theme={theme}
        firings={[alarm]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );
    await fireAlarm({ id: 'a1', label: 'Подъём' });

    const checkbox = screen.getByRole('checkbox', { name: 'Сделал' }) as HTMLInputElement;
    expect(checkbox).toBeDefined();
    expect(checkbox.checked).toBe(false);

    act(() => {
      checkbox.click();
      checkbox.click();
    });

    const doneCalls = recordAlarmEventMock.mock.calls.filter((call) => call[2] === 'done');
    expect(doneCalls).toHaveLength(1);
    expect(doneCalls[0]).toEqual(['a1', 'Подъём', 'done']);
    expect(invokeMock).toHaveBeenCalledWith('dismiss_alarm', { id: 'a1' });
    expect(screen.queryByRole('checkbox', { name: 'Сделал' })).toBeNull();
    expect(screen.queryByText('Остановить')).toBeNull();
  });

  it('closes takeover on Stop without recording done, snoozed, or missed', async () => {
    render(
      <AlarmCenter
        theme={theme}
        firings={[alarm]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );
    await fireAlarm({ id: 'a1', label: 'Подъём' });

    act(() => {
      screen.getByText('Остановить').click();
    });

    expect(invokeMock).toHaveBeenCalledWith('dismiss_alarm', { id: 'a1' });
    expect(screen.queryByText('Остановить')).toBeNull();

    const nonFiredCalls = recordAlarmEventMock.mock.calls.filter((call) => call[2] !== 'fired');
    expect(nonFiredCalls).toHaveLength(0);
  });

  it('hides the missed digest when disabled in notification settings', async () => {
    resetSettingsCacheForTesting();
    await saveNotificationSettings({ missedDigestEnabled: false });
    render(
      <AlarmCenter
        theme={theme}
        firings={[]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[{ id: 'a9', label: 'X', time: '07:15', late_by_minutes: 30 }]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );
    expect(screen.queryByText('Пропущено сегодня: 1')).toBeNull();
    resetSettingsCacheForTesting();
  });

  it('limits digest rows to the configured max', async () => {
    resetSettingsCacheForTesting();
    await saveNotificationSettings({ missedDigestMax: 1 });
    render(
      <AlarmCenter
        theme={theme}
        firings={[]}
        alarmVolume={0.8}
        alarmEnabled
        missed={[
          { id: 'a9', label: 'X', time: '07:15', late_by_minutes: 30 },
          { id: 'a10', label: 'Y', time: '08:00', late_by_minutes: 10 },
        ]}
        onDismissMissed={() => {}}
        hydrated
      >
        <div />
      </AlarmCenter>,
    );
    expect(screen.getByText('Пропущено сегодня: 2')).toBeDefined();
    expect(screen.getByText(/07:15/)).toBeDefined();
    expect(screen.queryByText(/08:00/)).toBeNull();
    expect(screen.getByText(/и ещё 1/)).toBeDefined();
    resetSettingsCacheForTesting();
  });
});
