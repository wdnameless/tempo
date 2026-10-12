import { describe, expect, it, beforeEach, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { AlarmItem } from '../../types';
import { Alarms } from '../Alarms';
import { AlarmEditorSheet } from '../AlarmEditorSheet';
import * as alarmsService from '../../services/alarms';
import { I18nService } from '../../services/i18n';

vi.mock('../../services/sound', () => ({
  soundService: {
    playCountdownTick: vi.fn(),
    speak: vi.fn(),
    playBeep: vi.fn(),
    startAlarmRamp: vi.fn(),
    stopAlarmRamp: vi.fn(),
  },
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => Promise.resolve(undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));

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

function Harness({ initial = [] as AlarmItem[] }) {
  const [alarms, setAlarms] = useState(initial);
  return (
    <Alarms
      theme={theme}
      alarms={alarms}
      onUpdateAlarms={setAlarms}
      dynamicUi={undefined as never}
    />
  );
}

describe('Alarms Component Behavior', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders the empty state when there are no alarms', () => {
    render(<Harness initial={[]} />);
    expect(screen.getByText('Нет будильников')).toBeDefined();
  });
  it('renders next firing from mocked previewAlarms', async () => {
    const sampleAlarm: AlarmItem = {
      id: 'alarm_1',
      title: 'Утренний подъем',
      label: 'Утренний подъем',
      time: '07:30',
      repeat: 'daily',
      days: [],
      enabled: true,
      sound: 'gentle',
    };

    vi.spyOn(alarmsService, 'previewAlarms').mockResolvedValue([
      {
        id: 'alarm_1',
        next: ['2026-09-22T07:30:00'],
        disabled: false,
      },
    ]);

    render(<Harness initial={[sampleAlarm]} />);

    await waitFor(() => {
      expect(screen.getAllByText(/07:30/).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/Сегодня в 07:30|Завтра в 07:30|22\.09 в 07:30/)).toBeDefined();
    });
  });

  it('is list-first: no creation sheet visible by default until + New alarm is clicked', () => {
    render(<Harness initial={[]} />);
    expect(screen.queryByTestId('alarm-editor-sheet')).toBeNull();
    fireEvent.click(screen.getByTestId('new-alarm-btn'));
    expect(screen.getByTestId('alarm-editor-sheet')).toBeDefined();
    expect(screen.getByLabelText(/Время/i)).toBeDefined();
  });

  describe('creating each of the five repeat modes', () => {
    it('creates "once" repeat mode alarm and calls saveAlarm', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      // Open creation sheet
      fireEvent.click(screen.getByTestId('new-alarm-btn'));

      // Change time
      const timeInput = screen.getByLabelText(/Время/i) as HTMLInputElement;
      fireEvent.change(timeInput, { target: { value: '09:15' } });

      // Change label
      const labelInput = screen.getByPlaceholderText(/Например: Тренировка|Название будильника/i) as HTMLInputElement;
      fireEvent.change(labelInput, { target: { value: 'Встреча' } });

      // Select 'once' repeat
      const repeatSelect = screen.getByTitle('Как часто звонить') as HTMLSelectElement;
      fireEvent.change(repeatSelect, { target: { value: 'once' } });

      // Submit
      const submitBtn = screen.getByTitle('Добавить будильник');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.time).toBe('09:15');
      expect(saved.label).toBe('Встреча');
      expect(saved.repeat).toBe('once');
    });

    it('creates "daily" repeat mode alarm and calls saveAlarm', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      fireEvent.click(screen.getByTestId('new-alarm-btn'));

      const timeInput = screen.getByLabelText(/Время/i) as HTMLInputElement;
      fireEvent.change(timeInput, { target: { value: '06:45' } });

      const labelInput = screen.getByPlaceholderText(/Например: Тренировка|Название будильника/i) as HTMLInputElement;
      fireEvent.change(labelInput, { target: { value: 'Ежедневный подъем' } });

      const repeatSelect = screen.getByTitle('Как часто звонить') as HTMLSelectElement;
      fireEvent.change(repeatSelect, { target: { value: 'daily' } });

      const submitBtn = screen.getByTitle('Добавить будильник');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.time).toBe('06:45');
      expect(saved.label).toBe('Ежедневный подъем');
      expect(saved.repeat).toBe('daily');
    });

    it('creates "days" repeat mode alarm with picked weekdays', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      fireEvent.click(screen.getByTestId('new-alarm-btn'));

      const timeInput = screen.getByLabelText(/Время/i) as HTMLInputElement;
      fireEvent.change(timeInput, { target: { value: '08:00' } });

      const labelInput = screen.getByPlaceholderText(/Например: Тренировка|Название будильника/i) as HTMLInputElement;
      fireEvent.change(labelInput, { target: { value: 'Спорт' } });

      const repeatSelect = screen.getByTitle('Как часто звонить') as HTMLSelectElement;
      fireEvent.change(repeatSelect, { target: { value: 'days' } });

      // Pick Monday, Wednesday, Friday: toggle Tuesday and Thursday off
      fireEvent.click(screen.getByTitle('Звонить в Вт'));
      fireEvent.click(screen.getByTitle('Звонить в Чт'));

      const submitBtn = screen.getByTitle('Добавить будильник');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.time).toBe('08:00');
      expect(saved.label).toBe('Спорт');
      expect(saved.repeat).toBe('days');
      expect(saved.days).toEqual([1, 3, 5]);
    });

    it('creates "date" repeat mode alarm with specific date', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      fireEvent.click(screen.getByTestId('new-alarm-btn'));

      const timeInput = screen.getByLabelText(/Время/i) as HTMLInputElement;
      fireEvent.change(timeInput, { target: { value: '14:30' } });

      const labelInput = screen.getByPlaceholderText(/Например: Тренировка|Название будильника/i) as HTMLInputElement;
      fireEvent.change(labelInput, { target: { value: 'Прием врача' } });

      const repeatSelect = screen.getByTitle('Как часто звонить') as HTMLSelectElement;
      fireEvent.change(repeatSelect, { target: { value: 'date' } });

      const dateInput = screen.getByLabelText(/Дата/i) as HTMLInputElement;
      fireEvent.change(dateInput, { target: { value: '2026-10-15' } });

      const submitBtn = screen.getByTitle('Добавить будильник');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.time).toBe('14:30');
      expect(saved.label).toBe('Прием врача');
      expect(saved.repeat).toBe('date');
      expect(saved.date).toBe('2026-10-15');
    });

    it('creates "interval" repeat mode alarm with step and window', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      fireEvent.click(screen.getByTestId('new-alarm-btn'));

      const timeInput = screen.getByLabelText(/Время/i) as HTMLInputElement;
      fireEvent.change(timeInput, { target: { value: '10:00' } });

      const labelInput = screen.getByPlaceholderText(/Например: Тренировка|Название будильника/i) as HTMLInputElement;
      fireEvent.change(labelInput, { target: { value: 'Пить воду' } });

      const repeatSelect = screen.getByTitle('Как часто звонить') as HTMLSelectElement;
      fireEvent.change(repeatSelect, { target: { value: 'interval' } });

      const stepInput = screen.getByLabelText(/Каждые/i) as HTMLInputElement;
      fireEvent.change(stepInput, { target: { value: '45' } });

      const fromInput = screen.getByLabelText(/^С$/) as HTMLInputElement;
      fireEvent.change(fromInput, { target: { value: '09:00' } });

      const toInput = screen.getByLabelText(/^До$/) as HTMLInputElement;
      fireEvent.change(toInput, { target: { value: '18:00' } });

      const submitBtn = screen.getByTitle('Добавить будильник');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.label).toBe('Пить воду');
      expect(saved.repeat).toBe('interval');
      expect(saved.intervalMinutes).toBe(45);
      expect(saved.windowStart).toBe('09:00');
      expect(saved.windowEnd).toBe('18:00');
    });

    it('configures sound per alarm in the editor sheet', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      fireEvent.click(screen.getByTestId('new-alarm-btn'));
      fireEvent.click(screen.getByTestId('editor-sound-mode-custom'));
      const chimeBtn = screen.getByTestId('editor-profile-chime');
      fireEvent.click(chimeBtn);

      const submitBtn = screen.getByTitle('Добавить будильник');
      await act(async () => {
        fireEvent.click(submitBtn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][0].sound).toBe('chime');
    });
  });

  describe('toggling and deleting alarms', () => {
    const existingAlarm: AlarmItem = {
      id: 'a1',
      title: 'Работа',
      label: 'Работа',
      time: '09:00',
      repeat: 'days',
      days: [1, 2, 3, 4, 5],
      enabled: true,
      sound: 'gentle',
    };

    it('calls toggleAlarm when switch is pressed', async () => {
      const toggleSpy = vi.spyOn(alarmsService, 'toggleAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[existingAlarm]} />);

      const toggleBtn = screen.getByTitle('Выключить будильник').querySelector('[role="switch"]');
      expect(toggleBtn).not.toBeNull();
      await act(async () => {
        fireEvent.click(toggleBtn!);
      });

      expect(toggleSpy).toHaveBeenCalledWith('a1', false);
    });

    it('calls deleteAlarm when delete button is pressed', async () => {
      const deleteSpy = vi.spyOn(alarmsService, 'deleteAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[existingAlarm]} />);

      const deleteBtn = screen.getByTitle('Удалить');
      await act(async () => {
        fireEvent.click(deleteBtn);
      });

      expect(deleteSpy).toHaveBeenCalledWith('a1');
    });
  });

  describe('quick action alarms creation', () => {
    it('creates "in 30 minutes" alarm on click', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      const btn = screen.getByTestId('quick-alarm-in-30');
      await act(async () => {
        fireEvent.click(btn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.repeat).toBe('once');
    });

    it('creates "tomorrow at 8:00" alarm on click', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      const btn = screen.getByTestId('quick-alarm-tomorrow-8');
      await act(async () => {
        fireEvent.click(btn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.time).toBe('08:00');
      expect(saved.repeat).toBe('once');
    });

    it('creates "daily at 7:30" alarm on click', async () => {
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue(undefined);

      render(<Harness initial={[]} />);

      const btn = screen.getByTestId('quick-alarm-daily-730');
      await act(async () => {
        fireEvent.click(btn);
      });

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const saved = saveSpy.mock.calls[0][0];
      expect(saved.time).toBe('07:30');
      expect(saved.repeat).toBe('daily');
    });
  });

  describe('Pomodoro canvas surface and layout contracts (R01, R02, R03, R04, R06)', () => {
    it('renders on full-bleed ambient canvas with WinterCanvas background', () => {
      const { container } = render(<Harness initial={[]} />);
      const root = screen.getByTestId('alarms-view-root');
      expect(root).toBeDefined();
      expect(root.className).toContain('relative');
      expect(root.className).toContain('overflow-hidden');

      const canvas = container.querySelector('canvas');
      expect(canvas).toBeDefined();
      expect(canvas?.className).toContain('absolute');
      expect(canvas?.className).toContain('inset-0');
    });

    it('renders hero list container with independent scroll area', () => {
      render(<Harness initial={[]} />);
      const heroList = screen.getByTestId('alarms-hero-list');
      expect(heroList).toBeDefined();
      expect(heroList.className).toContain('overflow-y-auto');
    });

    it('primary create button uses readable contrast pair (text-[var(--bg)]) without white-on-white', () => {
      render(<Harness initial={[]} />);
      const createBtn = screen.getByTestId('new-alarm-btn');
      expect(createBtn).toBeDefined();
      expect(createBtn.className).toContain('text-[var(--bg)]');
      expect(createBtn.className).not.toContain('text-white');
    });

    it('leaves no AI schedule intake on the screen — schedules are driven from the AI sidebar', () => {
      render(<Harness initial={[]} />);
      expect(screen.queryByTestId('ai-schedule-intake')).toBeNull();
      expect(screen.queryByTestId('toggle-ai-intake')).toBeNull();
    });

    it('renders note in full on the alarm row without truncation (R03)', () => {
      const fullExercise = '20 подтягиваний коленей к груди + фиксации уголка 15 сек';
      const alarmWithNote: AlarmItem = {
        id: 'workout_1',
        title: 'Пресс',
        label: 'Пресс',
        time: '11:00',
        repeat: 'daily',
        days: [],
        enabled: true,
        sound: 'default',
        note: fullExercise,
      };

      render(<Harness initial={[alarmWithNote]} />);
      const noteEl = screen.getByTestId('alarm-note-workout_1');
      expect(noteEl).toBeDefined();
      expect(noteEl.textContent).toBe(fullExercise);
      expect(noteEl.className).toContain('break-words');
      expect(noteEl.className).not.toContain('truncate');
    });

    it('shows next ring as hero time with countdown (R01)', async () => {
      // A daily alarm, not an interval one: an interval alarm whose window has
      // already closed legitimately shows no next ring, which would make this
      // test pass only in the morning.
      const alarm: AlarmItem = {
        id: 'daily_1',
        title: 'Разминка',
        label: 'Разминка',
        time: '09:00',
        repeat: 'daily',
        days: [],
        enabled: true,
        sound: 'gentle',
      };

      // Relative to now, not a hardcoded clock time: the hero shows the NEXT
      // ring, so a fixed 14:00 makes this test pass before 14:00 and fail after.
      const nextRing = new Date(Date.now() + 90 * 60 * 1000);
      nextRing.setSeconds(0, 0);
      const hh = String(nextRing.getHours()).padStart(2, '0');
      const mm = String(nextRing.getMinutes()).padStart(2, '0');
      // Local wall clock on purpose: a zone-less ISO string is parsed as local.
      const nextLocal = `${nextRing.getFullYear()}-${String(nextRing.getMonth() + 1).padStart(2, '0')}-${String(nextRing.getDate()).padStart(2, '0')}T${hh}:${mm}:00`;

      vi.spyOn(alarmsService, 'previewAlarms').mockResolvedValue([
        {
          id: 'daily_1',
          next: [nextLocal],
          disabled: false,
        },
      ]);

      render(<Harness initial={[alarm]} />);

      await waitFor(() => {
        // Hero time reflects the next firing, not the configured 09:00 start
        expect(screen.getByText(`${hh}:${mm}`)).toBeDefined();
        // Configured start time 09:00 is secondary detail
        expect(screen.getByText(/старт 09:00/)).toBeDefined();
        // Countdown element exists
        expect(screen.getByTestId('alarm-countdown-daily_1')).toBeDefined();
      });
    });

    it('groups nearest alarms first and places excess in a collapsed group showing the count (R02)', () => {
      // Create 7 enabled alarms
      const sevenAlarms: AlarmItem[] = Array.from({ length: 7 }, (_, i) => ({
        id: `alarm_${i + 1}`,
        title: `Будильник ${i + 1}`,
        label: `Будильник ${i + 1}`,
        time: `${String(i + 7).padStart(2, '0')}:00`,
        repeat: 'daily',
        days: [],
        enabled: true,
        sound: 'default',
      }));

      render(<Harness initial={sevenAlarms} />);

      // Upcoming section has 5 alarms
      const upcomingSection = screen.getByTestId('alarms-upcoming-section');
      expect(upcomingSection).toBeDefined();

      // Remaining collapsed group toggle exists and shows count (2)
      const toggleBtn = screen.getByTestId('toggle-remaining-alarms');
      expect(toggleBtn).toBeDefined();
      expect(toggleBtn.textContent).toContain('(2)');

      // Alarms beyond the first 5 are initially collapsed
      expect(screen.queryByTestId('alarm-row-alarm_6')).toBeNull();
      expect(screen.queryByTestId('alarm-row-alarm_7')).toBeNull();

      // Clicking expands the remaining alarms
      fireEvent.click(toggleBtn);
      expect(screen.getByTestId('alarm-row-alarm_6')).toBeDefined();
      expect(screen.getByTestId('alarm-row-alarm_7')).toBeDefined();
    });
  });

  describe('Alarm card and editor refinements (label clamp/title, textarea, repeat label, sound grid visibility, save btn)', () => {
    it('applies line-clamp-2 and title attribute on alarm label in card, and does not render empty note', () => {
      const alarmWithNote: AlarmItem = {
        id: 'a1',
        title: 'Утренняя пробежка в парке',
        label: 'Утренняя пробежка в парке',
        time: '07:00',
        days: [],
        repeat: 'once',
        enabled: true,
        sound: 'default',
        note: 'Взять бутылку с водой и наушники',
      };
      const alarmEmptyNote: AlarmItem = {
        id: 'a2',
        title: 'Вечерняя растяжка',
        label: 'Вечерняя растяжка',
        time: '21:00',
        days: [],
        repeat: 'once',
        enabled: true,
        sound: 'default',
        note: '   ',
      };
      render(<Harness initial={[alarmWithNote, alarmEmptyNote]} />);

      const label1 = screen.getByTitle('Утренняя пробежка в парке');
      expect(label1).toBeDefined();
      expect(label1.className).toContain('line-clamp-2');
      expect(label1.className).not.toContain('truncate');

      const label2 = screen.getByTitle('Вечерняя растяжка');
      expect(label2).toBeDefined();
      expect(label2.className).toContain('line-clamp-2');

      // Note is rendered for alarmWithNote
      expect(screen.getByTestId('alarm-note-a1').textContent).toContain('Взять бутылку с водой и наушники');

      // Empty note for alarmEmptyNote takes no space (is not rendered in DOM)
      expect(screen.queryByTestId('alarm-note-a2')).toBeNull();
    });

    it('renders note input as a textarea with 3 rows and resize-y in AlarmEditorSheet', () => {
      const t = I18nService.t();
      render(
        <AlarmEditorSheet
          isOpen={true}
          alarm={null}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      );

      const noteField = screen.getByLabelText(t.alarmsNote);
      expect(noteField.tagName).toBe('TEXTAREA');
      expect(noteField.getAttribute('rows')).toBe('3');
      expect(noteField.className).toContain('resize-y');
    });

    it('shows Repeat/Повтор label for repeat mode select via t.alarmsNext', () => {
      const t = I18nService.t();
      expect(t.alarmsNext).toBe('Повтор');

      render(
        <AlarmEditorSheet
          isOpen={true}
          alarm={null}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      );

      const repeatSelect = screen.getByLabelText('Повтор');
      expect(repeatSelect).toBeDefined();
      expect(repeatSelect.tagName).toBe('SELECT');
    });

    it('toggles sound grid visibility: hidden in default mode, visible in custom mode', () => {
      render(
        <AlarmEditorSheet
          isOpen={true}
          alarm={null}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      );

      // Initially in default sound mode ("Как по умолчанию")
      expect(screen.queryByTestId('editor-sound-profiles-grid')).toBeNull();

      // Click "Свой звук"
      fireEvent.click(screen.getByTestId('editor-sound-mode-custom'));
      expect(screen.getByTestId('editor-sound-profiles-grid')).toBeDefined();

      // Click back to "Как по умолчанию"
      fireEvent.click(screen.getByTestId('editor-sound-mode-default'));
      expect(screen.queryByTestId('editor-sound-profiles-grid')).toBeNull();
    });

    it('configures Save button: title Save without Plus icon on edit, title Добавить будильник with Plus icon on create', () => {
      const existing: alarmsService.Alarm = {
        id: 'a1',
        label: 'Утренняя пробежка',
        time: '07:00',
        days: [],
        repeat: 'once',
        enabled: true,
        sound: 'default',
      };

      // 1. Edit mode
      const { unmount } = render(
        <AlarmEditorSheet
          isOpen={true}
          alarm={existing}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      );

      const saveBtn = screen.getByTitle('Save');
      expect(saveBtn).toBeDefined();
      expect(saveBtn.querySelector('svg.lucide-plus')).toBeNull();

      unmount();

      // 2. Create mode
      render(
        <AlarmEditorSheet
          isOpen={true}
          alarm={null}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      );

      const createBtn = screen.getByTitle('Добавить будильник');
      expect(createBtn).toBeDefined();
      expect(createBtn.querySelector('svg.lucide-plus')).not.toBeNull();
    });
  });
});
