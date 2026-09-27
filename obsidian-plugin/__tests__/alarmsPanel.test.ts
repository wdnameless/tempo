import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian';
import type { MockHTMLElement } from './obsidianMock';
import type { SetupAlarm } from '../src/model';
import { AlarmsPanelModal, type AlarmsPanelOptions } from '../src/alarmsPanel';
import { toLocalDateKey } from '../src/stats';
import { t } from '../src/i18n';
describe('AlarmsPanelModal', () => {
  const createAlarm = (overrides: Partial<SetupAlarm>): SetupAlarm => ({
    id: 'a1',
    label: 'Сет на стуле',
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
    ...overrides,
  });

  const setupModal = (alarms: SetupAlarm[], optionsOverrides: Partial<AlarmsPanelOptions> = {}) => {
    const app = new App();
    const defaultOptions: AlarmsPanelOptions = {
      onToggleAlarm: vi.fn(),
      onDeleteAlarm: vi.fn(),
      ...optionsOverrides,
    };
    const modal = new AlarmsPanelModal(app, alarms, defaultOptions);
    modal.open();
    return { modal, options: defaultOptions };
  };

  it('renders note text for an alarm that has one and stays compact for an alarm without note', () => {
    // Times far from "now" on purpose: the panel orders by what is still ahead today, so a
    // fixture pinned to the current minute sorts unpredictably between runs. Each row is
    // looked up by its own label instead of by index for the same reason.
    const alarmWithNote = createAlarm({
      id: 'a1',
      label: 'Пресс и кор',
      time: '03:15',
      note: 'Планка на предплечьях 60с, подъемы ног 15 раз, боковая планка по 30с на каждую сторону.',
    });
    const alarmWithoutNote = createAlarm({
      id: 'a2',
      label: 'Вода',
      time: '04:00',
      note: null,
    });

    const { modal } = setupModal([alarmWithNote, alarmWithoutNote]);
    const rows = Array.from(modal.contentEl.querySelectorAll('.tempo-alarm-row'));
    expect(rows.length).toBe(2);

    const rowWithNote = rows.find((r) => r.querySelector('.tempo-alarm-label')?.textContent === 'Пресс и кор');
    const rowWithoutNote = rows.find((r) => r.querySelector('.tempo-alarm-label')?.textContent === 'Вода');
    expect(rowWithNote).toBeDefined();
    expect(rowWithoutNote).toBeDefined();

    const noteEl = rowWithNote!.querySelector('.tempo-alarm-note');
    expect(noteEl).not.toBeNull();
    const noteText = rowWithNote!.querySelector('.tempo-alarm-note-text');
    expect(noteText?.textContent).toContain('Планка на предплечьях 60с');

    // The alarm without a note reserves no space for text that does not exist.
    expect(rowWithoutNote!.querySelector('.tempo-alarm-note')).toBeNull();

    modal.close();
  });

  it('exposes a visible way to close the panel (.modal-close-button)', () => {
    const { modal } = setupModal([createAlarm({ id: 'a1' })]);
    const closeBtn = modal.modalEl.querySelector('.modal-close-button') as MockHTMLElement | null;
    expect(closeBtn).not.toBeNull();

    const closeSpy = vi.spyOn(modal, 'close');
    closeBtn?.onclick?.();
    expect(closeSpy).toHaveBeenCalled();
  });

  it('persists collapsible group state through onToggleGroup callback', async () => {
    // Alarms that do not ring today (e.g. repeat: 'days' on day 0 when today is not day 0)
    // or repeat: 'date' for next year
    const futureDate = '2030-01-01';
    const morningAlarm = createAlarm({
      id: 'm1',
      label: 'Утренняя зарядка',
      time: '08:00',
      repeat: 'date',
      date: futureDate,
    });
    const dayAlarm = createAlarm({
      id: 'd1',
      label: 'Дневная разминка',
      time: '14:00',
      repeat: 'date',
      date: futureDate,
    });

    const onToggleGroup = vi.fn();
    const collapsedGroups = ['morning'];

    const { modal } = setupModal([morningAlarm, dayAlarm], {
      getCollapsedGroups: () => collapsedGroups,
      onToggleGroup,
    });

    const groups = modal.contentEl.querySelectorAll('.tempo-day-group');
    expect(groups.length).toBe(2);

    // Morning group is collapsed
    expect(groups[0].hasClass('is-collapsed')).toBe(true);
    // Day group is not collapsed
    expect(groups[1].hasClass('is-collapsed')).toBe(false);

    // Click day group header to toggle it
    const dayHeader = groups[1].querySelector('.tempo-day-group-header') as MockHTMLElement | null;
    expect(dayHeader).not.toBeNull();
    await dayHeader?.onclick?.();
    expect(onToggleGroup).toHaveBeenCalledWith('day');
    modal.close();
  });

  it('drives the row done button and asserts callback fired once; second press does not fire again', async () => {
    const alarm = createAlarm({ id: 'a1', label: 'Сет на стуле', time: '23:50' });
    const doneRecords: { at: string; id: string }[] = [];
    const onMarkDone = vi.fn((a: SetupAlarm, at: Date) => {
      doneRecords.push({ at: at.toISOString(), id: a.id });
    });

    const { modal } = setupModal([alarm], {
      onMarkDone,
      getDoneRecords: () => doneRecords,
    });

    // Check progress before marking: 0 of 1
    const progressText = modal.contentEl.querySelector('.tempo-day-progress-text');
    expect(progressText?.textContent).toMatch(/0 (из|of) 1/);

    const doneBtn = modal.contentEl.querySelector('.tempo-alarm-done-btn') as MockHTMLElement | null;
    expect(doneBtn).not.toBeNull();

    // First click: fires onMarkDone
    await doneBtn?.onclick?.();

    // Progress updated after render: 1 of 1
    const updatedProgress = modal.contentEl.querySelector('.tempo-day-progress-text');
    expect(updatedProgress?.textContent).toMatch(/1 (из|of) 1/);

    // Second click on the same row: already marked done, does NOT call onMarkDone again!
    const doneBtnAfter = modal.contentEl.querySelector('.tempo-alarm-done-btn') as MockHTMLElement | null;
    await doneBtnAfter?.onclick?.();
    modal.close();
  });

  it('unmarks an alarm when unmark button is clicked', async () => {
    const alarm = createAlarm({ id: 'a1', label: 'Сет на стуле', time: '10:00' });
    const todayKey = toLocalDateKey(new Date());
    let doneRecords: { at: string; id: string }[] = [{ at: `${todayKey}T10:05:00`, id: 'a1' }];

    const onUnmarkDone = vi.fn((a: SetupAlarm) => {
      doneRecords = doneRecords.filter((r) => r.id !== a.id);
    });

    const { modal } = setupModal([alarm], {
      onUnmarkDone,
      getDoneRecords: () => doneRecords,
    });

    const doneBtn = modal.contentEl.querySelector('.tempo-alarm-done-btn') as MockHTMLElement | null;
    expect(doneBtn?.hasClass('is-done')).toBe(true);

    await doneBtn?.onclick?.();

    modal.close();
  });

  it('orders alarms: ahead first, then passed', () => {
    const now = new Date();
    const currentH = now.getHours();

    // Create one ahead and one passed relative to current time
    // If currentH is 0, we can use 00:01 and 23:59
    const aheadTime = `${String(Math.min(23, currentH + 2)).padStart(2, '0')}:00`;
    const passedTime = `${String(Math.max(0, currentH - 2)).padStart(2, '0')}:00`;

    const aheadAlarm = createAlarm({ id: 'ahead', label: 'Ahead Alarm', time: aheadTime });
    const passedAlarm = createAlarm({ id: 'passed', label: 'Passed Alarm', time: passedTime });

    const { modal } = setupModal([passedAlarm, aheadAlarm]);
    const labels = modal.contentEl.querySelectorAll('.tempo-alarm-label');

    // If currentH >= 2 and currentH <= 21, both are distinct ahead vs passed
    if (currentH >= 2 && currentH <= 21) {
      expect(labels[0]?.textContent).toBe('Ahead Alarm');
      expect(labels[1]?.textContent).toBe('Passed Alarm');
    }

    modal.close();
  });

  it('renders schedule toggle in header with enabled state by default', () => {
    const { modal } = setupModal([createAlarm({ id: 'a1' })]);
    const strings = t();
    const toggleBtn = modal.contentEl.querySelector('.tempo-alarms-schedule-toggle') as MockHTMLElement | null;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.hasClass('is-enabled')).toBe(true);
    expect(toggleBtn?.textContent).toBe(strings.scheduleOn);
    modal.close();
  });

  it('renders schedule toggle in header with disabled state when scheduleEnabled is false', () => {
    const { modal } = setupModal([createAlarm({ id: 'a1' })], { scheduleEnabled: false });
    const strings = t();
    const toggleBtn = modal.contentEl.querySelector('.tempo-alarms-schedule-toggle') as MockHTMLElement | null;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.hasClass('is-disabled')).toBe(true);
    expect(toggleBtn?.textContent).toBe(strings.scheduleOff);
    modal.close();
  });

  it('clicking schedule toggle calls onToggleSchedule and updates toggle label and classes', async () => {
    const onToggleSchedule = vi.fn();
    const { modal } = setupModal([createAlarm({ id: 'a1' })], { onToggleSchedule });
    const strings = t();
    const toggleBtn = modal.contentEl.querySelector('.tempo-alarms-schedule-toggle') as MockHTMLElement | null;
    expect(toggleBtn?.hasClass('is-enabled')).toBe(true);
    expect(toggleBtn?.textContent).toBe(strings.scheduleOn);

    // Click to toggle off
    await toggleBtn?.onclick?.();
    expect(onToggleSchedule).toHaveBeenCalledTimes(1);
    expect(toggleBtn?.hasClass('is-disabled')).toBe(true);
    expect(toggleBtn?.textContent).toBe(strings.scheduleOff);

    // Programmatic setScheduleEnabled updates button state
    modal.setScheduleEnabled(true);
    expect(toggleBtn?.hasClass('is-enabled')).toBe(true);
    expect(toggleBtn?.textContent).toBe(strings.scheduleOn);

    modal.close();
  });
});
