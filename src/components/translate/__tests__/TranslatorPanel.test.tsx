import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TranslatorPanel } from '../TranslatorPanel';
import * as translateService from '../../../services/translate';
import * as historyService from '../../../services/translateHistory';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('../../../services/platform', () => ({
  isTauri: () => true,
}));

vi.mock('../../../services/edgeTts', () => ({
  EdgeTtsService: {
    speak: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
  },
}));

describe('TranslatorPanel component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    vi.spyOn(translateService, 'translateText').mockResolvedValue({
      translated_text: 'Привет мир',
      detected_language: 'en',
    });
    vi.spyOn(historyService, 'getHistory').mockResolvedValue([
      {
        id: 'hist-1',
        source: 'en',
        target: 'ru',
        src_text: 'Hello world',
        trans: 'Привет мир',
        translated_at: new Date().toISOString(),
      },
    ]);
  });

  it('renders panel elements and controls correctly', async () => {
    render(<TranslatorPanel />);

    expect(screen.getByRole('heading', { level: 1 })).toBeDefined();
    expect(screen.getByPlaceholderText(/Введите текст для перевода/i)).toBeDefined();
    expect(screen.getByRole('heading', { level: 2 })).toBeDefined();

    // Pinned languages should be rendered
    expect(screen.getByText('EN')).toBeDefined();
    expect(screen.getByText('RU')).toBeDefined();
  });

  it('triggers debounced translation on typing', async () => {
    vi.useFakeTimers();
    render(<TranslatorPanel />);

    const textarea = screen.getByPlaceholderText(/Введите текст для перевода/i);
    fireEvent.change(textarea, { target: { value: 'Good morning' } });

    // Should not call immediately
    expect(translateService.translateText).not.toHaveBeenCalled();

    // Advance timers by 500ms
    vi.advanceTimersByTime(500);

    expect(translateService.translateText).toHaveBeenCalledWith('Good morning', expect.objectContaining({
      target: expect.any(String),
    }));

    vi.useRealTimers();
  });

  it('unwraps newlines when clicking unwrap button', async () => {
    render(<TranslatorPanel />);

    const textarea = screen.getByPlaceholderText(/Введите текст для перевода/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Line 1\nLine 2\r\nLine 3' } });

    const unwrapBtn = screen.getByTitle(/Убрать переносы/i);
    fireEvent.click(unwrapBtn);

    expect(textarea.value).toBe('Line 1 Line 2 Line 3');
  });

  it('swaps languages when clicking swap button', async () => {
    render(<TranslatorPanel />);

    const swapBtn = screen.getByTitle(/Поменять языки/i);
    const sourceSelect = screen.getByLabelText(/Исходный язык/i) as HTMLSelectElement;
    const targetSelect = screen.getByLabelText(/Целевой язык/i) as HTMLSelectElement;

    // Set source to English, target to Russian
    fireEvent.change(sourceSelect, { target: { value: 'en' } });
    fireEvent.change(targetSelect, { target: { value: 'ru' } });

    expect(sourceSelect.value).toBe('en');
    expect(targetSelect.value).toBe('ru');

    fireEvent.click(swapBtn);

    expect(sourceSelect.value).toBe('ru');
    expect(targetSelect.value).toBe('en');
  });

  it('restores history item when clicked', async () => {
    render(<TranslatorPanel />);

    await waitFor(() => {
      expect(screen.getByText('Hello world')).toBeDefined();
    });

    const historyItemBtn = screen.getByText('Hello world').closest('button');
    expect(historyItemBtn).not.toBeNull();
    fireEvent.click(historyItemBtn!);

    const textarea = screen.getByPlaceholderText(/Введите текст для перевода/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('Hello world');
    expect(screen.getAllByText('Привет мир').length).toBeGreaterThanOrEqual(1);
  });
});
