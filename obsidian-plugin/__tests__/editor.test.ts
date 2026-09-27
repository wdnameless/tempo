import { describe, expect, it, vi } from 'vitest';
import {
  type AlarmDraft,
  isFileRef,
  isMelodyRef,
  melodyRefId,
  type SetupAlarm,
  validateAlarmDraft,
} from '../src/model';
import {
  alarmToDraft,
  buildSoundOptions,
  createDefaultDraft,
  EditorModal,
  updateAlarms,
} from '../src/editor';
import { RingEngine } from '../src/ringEngine';
import { AlarmsPanelModal, describeAlarmSound } from '../src/alarmsPanel';
import { TempoWidget } from '../src/widget';
import { PomodoroClock } from '../src/pomodoro';
import type { SoundPlayer } from '../src/sounds';
import { App, type TFile } from 'obsidian';
import type { MockHTMLElement } from './obsidianMock';
describe('Sound helpers', () => {
  it('correctly detects melody refs and extracts melody id', () => {
    expect(isMelodyRef('melody:my_song')).toBe(true);
    expect(isMelodyRef('melody:')).toBe(true);
    expect(isMelodyRef('beep')).toBe(false);
    expect(isMelodyRef('assets/tune.mp3')).toBe(false);

    expect(melodyRefId('melody:chime_123')).toBe('chime_123');
    expect(melodyRefId('beep')).toBeNull();
  });

  it('correctly detects vault file references', () => {
    expect(isFileRef('sound.mp3')).toBe(true);
    expect(isFileRef('assets/alarm.wav')).toBe(true);
    expect(isFileRef('Audio\\radar.ogg')).toBe(true);
    expect(isFileRef('melody:tune.mp3')).toBe(false);
    expect(isFileRef('beep')).toBe(false);
    expect(isFileRef('default')).toBe(false);
  });
});

describe('Alarm draft validation', () => {
  it('creates a new alarm with a generated id when existingId is absent', () => {
    const draft: AlarmDraft = {
      label: 'Wake Up',
      time: '07:30',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      note: 'Morning stretch',
      sound: 'gentle',
      enabled: true,
    };

    const res = validateAlarmDraft(draft);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.alarm.id).toBeTruthy();
    expect(res.alarm.id.startsWith('alarm_')).toBe(true);
    expect(res.alarm.label).toBe('Wake Up');
    expect(res.alarm.time).toBe('07:30');
    expect(res.alarm.repeat).toBe('daily');
    expect(res.alarm.sound).toBe('gentle');
    expect(res.alarm.note).toBe('Morning stretch');
    expect(res.alarm.enabled).toBe(true);
  });

  it('preserves existing id when editing an alarm', () => {
    const draft: AlarmDraft = {
      label: 'Updated Label',
      time: '08:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      note: null,
      sound: 'default',
      enabled: true,
    };

    const res = validateAlarmDraft(draft, 'existing_alarm_42');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.alarm.id).toBe('existing_alarm_42');
    expect(res.alarm.label).toBe('Updated Label');
    expect(res.alarm.time).toBe('08:00');
  });

  describe('Validation refusals for all five repeat kinds', () => {
    it('refuses bad time (once / daily / any kind)', () => {
      const draft: AlarmDraft = {
        label: 'Test',
        time: '25:99',
        repeat: 'once',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
        sound: 'default',
        enabled: true,
      };

      const res = validateAlarmDraft(draft);
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.field).toBe('time');
      expect(res.error).toContain('Invalid time format');
    });

    it('refuses repeat "days" when no days are selected or valid', () => {
      const emptyDaysDraft: AlarmDraft = {
        label: 'Weekdays',
        time: '12:00',
        repeat: 'days',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
        sound: 'default',
        enabled: true,
      };

      const resEmpty = validateAlarmDraft(emptyDaysDraft);
      expect(resEmpty.ok).toBe(false);
      if (resEmpty.ok) return;
      expect(resEmpty.field).toBe('days');
      expect(resEmpty.error).toContain('Repeat is "days" but days array is empty');

      const invalidDaysDraft: AlarmDraft = {
        ...emptyDaysDraft,
        days: [7, 8, -1],
      };
      const resInvalid = validateAlarmDraft(invalidDaysDraft);
      expect(resInvalid.ok).toBe(false);
      if (resInvalid.ok) return;
      expect(resInvalid.field).toBe('days');
      expect(resInvalid.error).toContain('No valid day numbers');
    });

    it('refuses repeat "date" when date is missing or invalid', () => {
      const missingDateDraft: AlarmDraft = {
        label: 'Dentist',
        time: '14:00',
        repeat: 'date',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        note: null,
        sound: 'default',
        enabled: true,
      };

      const resMissing = validateAlarmDraft(missingDateDraft);
      expect(resMissing.ok).toBe(false);
      if (resMissing.ok) return;
      expect(resMissing.field).toBe('date');
      expect(resMissing.error).toContain('Invalid date');

      const badDateDraft: AlarmDraft = {
        ...missingDateDraft,
        date: '2026-02-31',
      };
      const resBad = validateAlarmDraft(badDateDraft);
      expect(resBad.ok).toBe(false);
      if (resBad.ok) return;
      expect(resBad.field).toBe('date');
    });

    it('refuses repeat "interval" when intervalMinutes is non-positive or missing', () => {
      const zeroIntervalDraft: AlarmDraft = {
        label: 'Water',
        time: '09:00',
        repeat: 'interval',
        days: [],
        date: null,
        intervalMinutes: 0,
        windowStart: '09:00',
        windowEnd: '18:00',
        note: null,
        sound: 'default',
        enabled: true,
      };

      const resZero = validateAlarmDraft(zeroIntervalDraft);
      expect(resZero.ok).toBe(false);
      if (resZero.ok) return;
      expect(resZero.field).toBe('intervalMinutes');
      expect(resZero.error).toContain('Invalid intervalMinutes');

      const negativeIntervalDraft: AlarmDraft = {
        ...zeroIntervalDraft,
        intervalMinutes: -15,
      };
      const resNeg = validateAlarmDraft(negativeIntervalDraft);
      expect(resNeg.ok).toBe(false);
      if (resNeg.ok) return;
      expect(resNeg.field).toBe('intervalMinutes');
    });

    it('refuses repeat "interval" when window times are invalid', () => {
      const badWindowStartDraft: AlarmDraft = {
        label: 'Water',
        time: '09:00',
        repeat: 'interval',
        days: [],
        date: null,
        intervalMinutes: 30,
        windowStart: '99:00',
        windowEnd: '18:00',
        note: null,
        sound: 'default',
        enabled: true,
      };

      const resBadStart = validateAlarmDraft(badWindowStartDraft);
      expect(resBadStart.ok).toBe(false);
      if (resBadStart.ok) return;
      expect(resBadStart.field).toBe('windowStart');
      expect(resBadStart.error).toContain('Invalid windowStart');

      const badWindowEndDraft: AlarmDraft = {
        ...badWindowStartDraft,
        windowStart: '09:00',
        windowEnd: 'not-a-time',
      };
      const resBadEnd = validateAlarmDraft(badWindowEndDraft);
      expect(resBadEnd.ok).toBe(false);
      if (resBadEnd.ok) return;
      expect(resBadEnd.field).toBe('windowEnd');
      expect(resBadEnd.error).toContain('Invalid windowEnd');
    });
  });
});

describe('Editing leaves other alarms unchanged', () => {
  it('modifies only the target alarm and leaves other alarms byte-identical', () => {
    const alarm1: SetupAlarm = {
      id: 'alarm_1',
      label: 'First',
      time: '08:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'beep',
      voicePrompt: null,
      note: 'Note 1',
    };

    const alarm2: SetupAlarm = {
      id: 'alarm_2',
      label: 'Second',
      time: '09:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: false,
      sound: 'gentle',
      voicePrompt: null,
      note: 'Note 2',
    };

    const alarm3: SetupAlarm = {
      id: 'alarm_3',
      label: 'Third',
      time: '10:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'chime',
      voicePrompt: null,
      note: null,
    };

    const originalList = [alarm1, alarm2, alarm3];

    // Edit alarm 2
    const updatedAlarm2: SetupAlarm = {
      ...alarm2,
      label: 'Second (Renamed)',
      time: '09:30',
    };

    const newList = updateAlarms(originalList, updatedAlarm2);

    expect(newList).toHaveLength(3);
    // Target was updated
    expect(newList[1]).toBe(updatedAlarm2);
    expect(newList[1].label).toBe('Second (Renamed)');
    expect(newList[1].time).toBe('09:30');

    // Untouched alarms are strictly identical references
    expect(newList[0]).toBe(alarm1);
    expect(newList[2]).toBe(alarm3);

    // Serialization check: untouched alarm JSON is byte-for-byte identical
    expect(JSON.stringify(newList[0])).toBe(JSON.stringify(alarm1));
    expect(JSON.stringify(newList[2])).toBe(JSON.stringify(alarm3));
  });

  it('cancelling an edit does not invoke onSaved and leaves state untouched', () => {
    const app = new App();
    const onSaved = vi.fn();

    const originalAlarm: SetupAlarm = {
      id: 'alarm_keep',
      label: 'Original',
      time: '12:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'beep',
      voicePrompt: null,
      note: null,
    };

    const modal = new EditorModal(app, {
      alarm: originalAlarm,
      onSaved,
    });

    modal.open();
    // Simulate cancelling: close modal
    modal.close();

    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('Ring deferral (Snooze)', () => {
  it('rings once at the deferred time and NOT at its original minute', () => {
    const alarm: SetupAlarm = {
      id: 'snooze_target',
      label: 'Stand up',
      time: '11:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'beep',
      voicePrompt: null,
      note: null,
    };

    const engine = new RingEngine(() => [alarm]);

    // Defer for 10 minutes at 10:55 (so deferred time is 11:05)
    const snoozeIssuedAt = new Date(2026, 8, 25, 10, 55, 0);
    engine.snooze(alarm.id, 10, snoozeIssuedAt);

    // At 11:00:00 (the original scheduled minute), alarm MUST NOT ring because it is snoozed
    const originalTime = new Date(2026, 8, 25, 11, 0, 0);
    const dueAtOriginal = engine.due(originalTime);
    expect(dueAtOriginal).toHaveLength(0);

    // At 11:04:59, still snoozed
    const beforeDeferred = new Date(2026, 8, 25, 11, 4, 59);
    expect(engine.due(beforeDeferred)).toHaveLength(0);

    // At 11:05:00 (the deferred time), it rings exactly once
    const deferredTime = new Date(2026, 8, 25, 11, 5, 0);
    const dueAtDeferred = engine.due(deferredTime);
    expect(dueAtDeferred).toHaveLength(1);
    expect(dueAtDeferred[0].id).toBe(alarm.id);

    // Immediately after (at 11:05:01 / 11:06:00), snooze is consumed, so it does not ring again
    const afterDeferred = new Date(2026, 8, 25, 11, 6, 0);
    expect(engine.due(afterDeferred)).toHaveLength(0);
  });
});

describe('Editor helpers', () => {
  it('converts an existing alarm to draft and back', () => {
    const alarm: SetupAlarm = {
      id: 'custom_1',
      label: 'Exercise',
      time: '18:15',
      repeat: 'days',
      days: [1, 3, 5],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'melody:workout',
      voicePrompt: null,
      note: 'Gym session',
    };

    const draft = alarmToDraft(alarm);
    expect(draft.label).toBe('Exercise');
    expect(draft.time).toBe('18:15');
    expect(draft.days).toEqual([1, 3, 5]);
    expect(draft.sound).toBe('melody:workout');

    const validated = validateAlarmDraft(draft, alarm.id);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.alarm.id).toBe('custom_1');
    expect(validated.alarm.sound).toBe('melody:workout');
    expect(validated.alarm.days).toEqual([1, 3, 5]);
  });

  it('creates default draft with reasonable defaults', () => {
    const draft = createDefaultDraft();
    expect(draft.time).toBe('09:00');
    expect(draft.repeat).toBe('daily');
    expect(draft.enabled).toBe(true);
    expect(draft.sound).toBe('default');
  });
});

describe('EditorModal DOM interactions and repeat switching', () => {
  it('saves interval repeat successfully when switched without touching fields', async () => {
    const app = new App();
    const onSaved = vi.fn();
    const modal = new EditorModal(app, { onSaved });

    modal.open();
    const contentEl = modal.contentEl as unknown as MockHTMLElement;

    // Switch repeat select to interval
    const repeatSelect = contentEl.querySelector('.tempo-ed-field select') as unknown as MockHTMLElement;
    expect(repeatSelect).toBeTruthy();
    repeatSelect.value = 'interval';
    repeatSelect.onchange?.();

    // Press save button immediately without touching any inputs
    const saveBtn = contentEl.querySelector('.tempo-ed-actions .tempo-btn-primary') as unknown as MockHTMLElement;
    expect(saveBtn).toBeTruthy();
    await saveBtn.onclick?.();

    expect(onSaved).toHaveBeenCalledTimes(1);
    const savedAlarm: SetupAlarm = onSaved.mock.calls[0][0];
    expect(savedAlarm.repeat).toBe('interval');
    expect(savedAlarm.intervalMinutes).toBe(30);
    expect(savedAlarm.windowStart).toBe('09:00');
    expect(savedAlarm.windowEnd).toBe('18:00');
  });

  it('saves date repeat successfully when switched without touching fields', async () => {
    const app = new App();
    const onSaved = vi.fn();
    const modal = new EditorModal(app, { onSaved });

    modal.open();
    const contentEl = modal.contentEl as unknown as MockHTMLElement;

    const repeatSelect = contentEl.querySelector('.tempo-ed-field select') as unknown as MockHTMLElement;
    repeatSelect.value = 'date';
    repeatSelect.onchange?.();

    const saveBtn = contentEl.querySelector('.tempo-ed-actions .tempo-btn-primary') as unknown as MockHTMLElement;
    await saveBtn.onclick?.();

    expect(onSaved).toHaveBeenCalledTimes(1);
    const savedAlarm: SetupAlarm = onSaved.mock.calls[0][0];
    expect(savedAlarm.repeat).toBe('date');
    expect(savedAlarm.date).toBeTruthy();
    expect(savedAlarm.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('saves days repeat successfully when switched without touching fields', async () => {
    const app = new App();
    const onSaved = vi.fn();
    const modal = new EditorModal(app, { onSaved });

    modal.open();
    const contentEl = modal.contentEl as unknown as MockHTMLElement;

    const repeatSelect = contentEl.querySelector('.tempo-ed-field select') as unknown as MockHTMLElement;
    repeatSelect.value = 'days';
    repeatSelect.onchange?.();

    const saveBtn = contentEl.querySelector('.tempo-ed-actions .tempo-btn-primary') as unknown as MockHTMLElement;
    await saveBtn.onclick?.();

    expect(onSaved).toHaveBeenCalledTimes(1);
    const savedAlarm: SetupAlarm = onSaved.mock.calls[0][0];
    expect(savedAlarm.repeat).toBe('days');
    expect(savedAlarm.days.length).toBeGreaterThan(0);
  });
});

describe('buildSoundOptions and single sound select in editor', () => {
  it('buildSoundOptions yields four groups with distinct labels, includes configured file first and keeps current value', () => {
    const opts = buildSoundOptions({
      defaultSound: 'bell',
      melodies: {
        m1: { name: 'Sunrise' },
      },
      configuredFile: '0. Files/tick.mp3',
      vaultFiles: ['music/chime.wav', '0. Files/tick.mp3'],
      current: 'custom/unlisted.ogg',
    });

    const groups = Array.from(new Set(opts.map((o) => o.group)));
    expect(groups).toEqual(['default', 'profile', 'melody', 'file']);

    const profileOpt = opts.find((o) => o.value === 'gentle')!;
    const melodyOpt = opts.find((o) => o.value === 'melody:m1')!;
    const cfgFileOpt = opts.find((o) => o.value === '0. Files/tick.mp3')!;
    const curFileOpt = opts.find((o) => o.value === 'custom/unlisted.ogg')!;

    expect(profileOpt).toBeDefined();
    expect(melodyOpt).toBeDefined();
    expect(cfgFileOpt).toBeDefined();
    expect(curFileOpt).toBeDefined();

    // Distinct labels for profile, melody, and file
    expect(profileOpt.label).not.toBe(melodyOpt.label);
    expect(melodyOpt.label).not.toBe(cfgFileOpt.label);
    expect(melodyOpt.label).toContain('Sunrise');
    expect(cfgFileOpt.label).toContain('0. Files/tick.mp3');

    // Configured file is the first entry of the 'file' group and not duplicated
    const fileGroupOpts = opts.filter((o) => o.group === 'file');
    expect(fileGroupOpts.map((o) => o.value)).toEqual([
      '0. Files/tick.mp3',
      'music/chime.wav',
      'custom/unlisted.ogg',
    ]);
  });

  it('previews built-in profile, melody, and vault file from the single sound select, and stops on close', async () => {
    const app = new App();
    const mockPlayer = {
      playAlarm: vi.fn().mockResolvedValue({ playedProfile: 'beep', fallback: false }),
      stop: vi.fn(),
    } as unknown as SoundPlayer;

    const modal = new EditorModal(app, {
      previewPlayer: mockPlayer,
      melodies: {
        focus: { id: 'focus', name: 'Focus Tune', cadence: 2, notes: [] },
      },
      configuredFile: 'assets/bell.mp3',
      defaultSound: 'bell',
      volume: 0.8,
    });

    modal.open();
    const contentEl = modal.contentEl as unknown as MockHTMLElement;

    // Exactly ONE sound select; legacy file controls do not exist
    expect(contentEl.querySelectorAll('.tempo-ed-sound-select')).toHaveLength(1);
    expect(contentEl.querySelector('.tempo-ed-file-input')).toBeNull();
    expect(contentEl.querySelector('.tempo-ed-file-select')).toBeNull();

    const previewBtn = contentEl.querySelector('.tempo-ed-preview-btn') as unknown as MockHTMLElement;
    const soundSelect = contentEl.querySelector('.tempo-ed-sound-select') as unknown as MockHTMLElement;

    // 1. Preview builtin profile
    soundSelect.value = 'gentle';
    soundSelect.onchange?.();
    await previewBtn.onclick?.();
    expect(mockPlayer.playAlarm).toHaveBeenLastCalledWith(
      'gentle',
      expect.objectContaining({ defaultSound: 'bell', volume: 0.8 }),
    );

    // Toggle off
    await previewBtn.onclick?.();
    expect(mockPlayer.stop).toHaveBeenCalled();

    // 2. Preview melody ref
    soundSelect.value = 'melody:focus';
    soundSelect.onchange?.();
    await previewBtn.onclick?.();
    expect(mockPlayer.playAlarm).toHaveBeenLastCalledWith(
      'melody:focus',
      expect.objectContaining({ defaultSound: 'bell' }),
    );

    // Toggle off before third preview
    await previewBtn.onclick?.();

    // 3. Vault file selected from the same list
    soundSelect.value = 'assets/bell.mp3';
    soundSelect.onchange?.();
    await previewBtn.onclick?.();
    expect(mockPlayer.playAlarm).toHaveBeenLastCalledWith(
      'assets/bell.mp3',
      expect.anything(),
    );

    // Closing the modal stops preview
    modal.close();
    expect(mockPlayer.stop).toHaveBeenCalled();
  });

  it('assigns vault file from the single sound select to alarm sound and saves it', async () => {
    const app = new App();
    app.vault.getFiles = () => [
      { path: 'music/chime.wav', name: 'chime.wav', extension: 'wav' },
      { path: 'notes/doc.md', name: 'doc.md', extension: 'md' },
    ] as unknown as TFile[];
    const onSaved = vi.fn();
    const modal = new EditorModal(app, { onSaved });
    modal.open();

    const contentEl = modal.contentEl as unknown as MockHTMLElement;
    const soundSelect = contentEl.querySelector('.tempo-ed-sound-select') as unknown as MockHTMLElement;
    expect(soundSelect).toBeTruthy();

    const optionValues = soundSelect.querySelectorAll('option').map((o) => o.value);
    expect(optionValues).toContain('music/chime.wav');
    expect(optionValues).not.toContain('notes/doc.md');

    soundSelect.value = 'music/chime.wav';
    soundSelect.onchange?.();

    const saveBtn = contentEl.querySelector('.tempo-ed-actions .tempo-btn-primary') as unknown as MockHTMLElement;
    await saveBtn.onclick?.();

    expect(onSaved).toHaveBeenCalledTimes(1);
    const savedAlarm: SetupAlarm = onSaved.mock.calls[0][0];
    expect(savedAlarm.sound).toBe('music/chime.wav');
  });

  it('applies configured settings sound in one press, or explains why when none is configured', async () => {
    const app = new App();
    const onSaved = vi.fn();

    // 1. With configuredFile present
    const modalWithCfg = new EditorModal(app, {
      configuredFile: '0. Files/tick.mp3',
      onSaved,
    });
    modalWithCfg.open();
    const contentWithCfg = modalWithCfg.contentEl as unknown as MockHTMLElement;
    const useCurrentBtn = contentWithCfg.querySelector('.tempo-ed-sound-usecurrent') as unknown as MockHTMLElement;
    const soundSelect = contentWithCfg.querySelector('.tempo-ed-sound-select') as unknown as MockHTMLElement;
    expect(useCurrentBtn).toBeTruthy();

    useCurrentBtn.onclick?.();
    expect(soundSelect.value).toBe('0. Files/tick.mp3');

    const saveBtn = contentWithCfg.querySelector('.tempo-ed-actions .tempo-btn-primary') as unknown as MockHTMLElement;
    await saveBtn.onclick?.();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved.mock.calls[0][0].sound).toBe('0. Files/tick.mp3');

    // 2. Without configuredFile: keeps valid sound and informs the user
    const onSavedEmpty = vi.fn();
    const modalEmpty = new EditorModal(app, {
      configuredFile: null,
      onSaved: onSavedEmpty,
    });
    modalEmpty.open();
    const contentEmpty = modalEmpty.contentEl as unknown as MockHTMLElement;
    const useBtnEmpty = contentEmpty.querySelector('.tempo-ed-sound-usecurrent') as unknown as MockHTMLElement;
    const selectEmpty = contentEmpty.querySelector('.tempo-ed-sound-select') as unknown as MockHTMLElement;
    const errEmpty = contentEmpty.querySelector('.tempo-ed-error-text') as unknown as MockHTMLElement;

    useBtnEmpty.onclick?.();
    expect(selectEmpty.value).toBe('default');
    expect(errEmpty.getText().length).toBeGreaterThan(0);

    const saveBtnEmpty = contentEmpty.querySelector('.tempo-ed-actions .tempo-btn-primary') as unknown as MockHTMLElement;
    await saveBtnEmpty.onclick?.();
    expect(onSavedEmpty).toHaveBeenCalledTimes(1);
    expect(onSavedEmpty.mock.calls[0][0].sound).toBe('default');
  });
});

describe('AlarmsPanelModal initial rendering and live updates', () => {
  it('renders alarm rows on first paint (synchronously on open)', () => {
    const app = new App();
    const alarm: SetupAlarm = {
      id: 'alarm_init',
      label: 'Initial Alarm',
      time: '09:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'beep',
      voicePrompt: null,
      note: null,
    };

    const panel = new AlarmsPanelModal(app, [alarm], {
      onToggleAlarm: vi.fn(),
    });

    panel.open();
    const contentEl = panel.contentEl as unknown as MockHTMLElement;
    const rows = contentEl.querySelectorAll('.tempo-alarm-row');
    // Rows must exist immediately on open, not waiting 1 second for the interval
    expect(rows.length).toBe(1);
    panel.close();
  });

  it('reflects updated alarms when getAlarms is provided or setAlarms is called', () => {
    const app = new App();
    let alarms: SetupAlarm[] = [];
    const panel = new AlarmsPanelModal(app, alarms, {
      onToggleAlarm: vi.fn(),
      getAlarms: () => alarms,
    });

    panel.open();
    const contentEl = panel.contentEl as unknown as MockHTMLElement;
    expect(contentEl.querySelectorAll('.tempo-alarm-row')).toHaveLength(0);

    // Simulate adding an alarm and calling refresh
    alarms = [{
      id: 'alarm_added',
      label: 'Added',
      time: '14:00',
      repeat: 'daily',
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'beep',
      voicePrompt: null,
      note: null,
    }];
    panel.refresh();
    expect(contentEl.querySelectorAll('.tempo-alarm-row')).toHaveLength(1);

    panel.close();
  });

  it('shows each alarm sound in .tempo-alarm-sound distinguishing profile, melody, and file', () => {
    const melodies = {
      m1: { name: 'Sunrise Tune' },
    };
    expect(describeAlarmSound('gentle', melodies)).toContain('gentle');
    expect(describeAlarmSound('melody:m1', melodies)).toContain('Sunrise Tune');
    expect(describeAlarmSound('0. Files/tick.mp3', melodies)).toContain('0. Files/tick.mp3');
    expect(describeAlarmSound('gentle', melodies)).not.toBe(describeAlarmSound('melody:m1', melodies));
    expect(describeAlarmSound('melody:m1', melodies)).not.toBe(describeAlarmSound('0. Files/tick.mp3', melodies));

    const app = new App();
    const alarms: SetupAlarm[] = [
      {
        id: 'a_file',
        label: 'File Alarm',
        time: '09:00',
        repeat: 'daily',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        enabled: true,
        sound: '0. Files/tick.mp3',
        voicePrompt: null,
        note: null,
      },
      {
        id: 'a_melody',
        label: 'Melody Alarm',
        time: '10:00',
        repeat: 'daily',
        days: [],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        enabled: true,
        sound: 'melody:m1',
        voicePrompt: null,
        note: null,
      },
    ];
    const panel = new AlarmsPanelModal(app, alarms, {
      onToggleAlarm: vi.fn(),
      melodies,
    });
    panel.open();
    const contentEl = panel.contentEl as unknown as MockHTMLElement;
    const soundSpans = contentEl.querySelectorAll('.tempo-alarm-sound').map((el) => el.getText());
    expect(soundSpans.some((s) => s.includes('0. Files/tick.mp3'))).toBe(true);
    expect(soundSpans.some((s) => s.includes('Sunrise Tune'))).toBe(true);
    panel.close();
  });
});

describe('TempoWidget statistics control', () => {
  it('renders statistics button when onOpenStats is provided and omits it when absent', () => {
    const app = new App();
    const clock = new PomodoroClock({
      focusMin: 50,
      shortRestMin: 10,
      longRestMin: 20,
      longBreakEvery: 4,
      autoStart: false,
    });

    // 1. Without onOpenStats
    const widgetWithoutStats = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
    });
    const withoutEl = (widgetWithoutStats as unknown as { containerEl: MockHTMLElement }).containerEl;
    expect(withoutEl.querySelector('.tempo-widget-stats-btn')).toBeNull();

    // 2. With onOpenStats
    const onOpenStats = vi.fn();
    const widgetWithStats = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
      onOpenStats,
    });
    const withEl = (widgetWithStats as unknown as { containerEl: MockHTMLElement }).containerEl;
    const statsBtn = withEl.querySelector('.tempo-widget-stats-btn');
    expect(statsBtn).toBeTruthy();
    statsBtn?.onclick?.();
    expect(onOpenStats).toHaveBeenCalledTimes(1);
  });
});
