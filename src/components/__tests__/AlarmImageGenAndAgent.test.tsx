import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AlarmEditorSheet } from '../AlarmEditorSheet';
import { extractFirstUrl, getAlarmMedia } from '../../services/alarmMedia';
import { executeDirectTempoTool } from '../../services/tempoTools';
import * as alarmsService from '../../services/alarms';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'generate_alarm_image') {
      return {
        name: 'gen-car-wash.png',
        path: 'C:\\tempo\\assets\\alarms\\gen-car-wash.png',
        mime: 'image/png',
      };
    }
    if (cmd === 'ai_complete') {
      return { content: '1. Помыть кузов\n2. Пропылесосить салон', error: null };
    }
    if (cmd === 'list_alarm_sound_profiles') {
      return [];
    }
    return args ? undefined : undefined;
  }),
  convertFileSrc: vi.fn((p: string) => `http://tempo-media.localhost/${encodeURIComponent(p)}`),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  convertFileSrc: mocks.convertFileSrc,
}));
vi.mock('../../services/platform', () => ({ isTauri: () => true }));
vi.mock('../../services/providers', () => ({
  getAIProvider: () => undefined,
}));
vi.mock('../../services/sound', () => ({
  soundService: {
    startAlarmRamp: vi.fn(),
    stopAlarmRamp: vi.fn(),
  },
}));

beforeEach(() => {
  mocks.invoke.mockClear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AlarmEditorSheet AI image & note generation', () => {
  it('generates an image from alarm label + note and saves it with the alarm', async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      <AlarmEditorSheet
        isOpen
        alarm={null}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    const labelInput = screen.getByLabelText(/Подпись|Название/i) as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'Сходить на автомойку' } });

    const noteInput = screen.getByLabelText(/Заметка|Описание/i) as HTMLTextAreaElement;
    fireEvent.change(noteInput, { target: { value: 'Полная мойка кузова и салона' } });

    fireEvent.click(screen.getByTestId('editor-generate-image-btn'));

    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith(
        'generate_alarm_image',
        expect.objectContaining({
          prompt: 'Сходить на автомойку. Полная мойка кузова и салона',
          title: 'Сходить на автомойку',
        }),
      );
      expect(screen.getByTestId('editor-media-preview')).toBeTruthy();
    });

    fireEvent.click(screen.getByTitle('Добавить будильник'));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
      const savedAlarm = onSave.mock.calls[0][0];
      expect(savedAlarm.label).toBe('Сходить на автомойку');
      expect(savedAlarm.note).toBe('Полная мойка кузова и салона');
      expect(getAlarmMedia(savedAlarm.id)?.src).toBe('C:\\tempo\\assets\\alarms\\gen-car-wash.png');
    });
  });

  it('drafts an alarm note with AI right inside the editor', async () => {
    render(
      <AlarmEditorSheet
        isOpen
        alarm={null}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    const labelInput = screen.getByLabelText(/Подпись|Название/i) as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: 'Автомойка' } });

    fireEvent.click(screen.getByTestId('editor-generate-note-btn'));

    await waitFor(() => {
      const noteInput = screen.getByLabelText(/Заметка|Описание/i) as HTMLTextAreaElement;
      expect(noteInput.value).toContain('Помыть кузов');
    });
  });
});

describe('Agent video URL extraction & batch alarm creation with images', () => {
  it('extracts YouTube links cleanly from natural language prompts', () => {
    expect(
      extractFirstUrl('Разбери это видео https://youtu.be/dQw4w9WgXcQ, составь программу тренировок!'),
    ).toBe('https://youtu.be/dQw4w9WgXcQ');
    expect(extractFirstUrl('Просто поставь будильник на 8 утра')).toBeNull();
  });

  it('creates a batch of workout alarms with notes and generated images in one tool call', async () => {
    const stored: alarmsService.Alarm[] = [];
    vi.spyOn(alarmsService, 'applyAlarms').mockImplementation(async (items) => {
      stored.push(...items);
      return items;
    });
    vi.spyOn(alarmsService, 'listAlarms').mockImplementation(async () => stored);

    const res = await executeDirectTempoTool(
      'tempo_alarms_manage',
      {
        action: 'create_batch',
        alarms: [
          {
            time: '08:00',
            label: 'Тренировка: грудь и спина',
            note: 'Отжимания 4x15, подтягивания 4x10',
            repeat: 'days',
            days: [1, 3, 5],
            imagePrompt: 'minimalist gym workout illustration',
          },
          {
            time: '18:30',
            label: 'Растяжка',
            note: '15 минут мобильности суставов',
            repeat: 'daily',
          },
        ],
      },
      {
        confirm: async () => true,
        getCurrentScreen: () => 'live',
        setCurrentScreen: vi.fn(),
      },
    );

    expect(res.ok).toBe(true);
    expect(stored).toHaveLength(2);
    expect(stored[0].note).toBe('Отжимания 4x15, подтягивания 4x10');
    expect(mocks.invoke).toHaveBeenCalledWith(
      'generate_alarm_image',
      expect.objectContaining({
        prompt: 'minimalist gym workout illustration',
        title: 'Тренировка: грудь и спина',
      }),
    );
    expect(getAlarmMedia(stored[0].id)?.src).toBe('C:\\tempo\\assets\\alarms\\gen-car-wash.png');
  });
});
