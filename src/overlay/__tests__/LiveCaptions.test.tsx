import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveCaptions, type Caption } from '../LiveCaptions';

const handlers = new Map<string, (event: { payload?: Caption }) => void>();
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload?: Caption }) => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));

afterEach(() => {
  vi.useRealTimers();
  invoke.mockReset();
});

it('keeps new cumulative text when an old snapshot or delta arrives late and clears on interruption', async () => {
  const snapshot = Promise.withResolvers<Caption>();
  invoke.mockReturnValueOnce(snapshot.promise);
  render(<LiveCaptions />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('live_caption_snapshot'));
  const push = (seq: number, text: string) =>
    handlers.get('live://caption')!({ payload: { seq, text, finished: false } });
  await act(async () => {
    push(3, 'Откройте');
    push(4, 'Откройте меню');
    push(2, 'Потерянный фрагмент');
    snapshot.resolve({ seq: 1, text: 'Старый ответ', finished: true });
  });
  expect(screen.getByRole('status').textContent).toBe('Откройте меню');
  act(() => handlers.get('live://captions-clear')!({}));
  expect(screen.queryByRole('status')).toBeNull();
});

it('keeps a partial reply and expires the final without stealing focus', async () => {
  vi.useFakeTimers();
  render(
    <>
      <input aria-label="editor" />
      <LiveCaptions />
    </>
  );
  const input = screen.getByRole('textbox');
  input.focus();
  await act(async () =>
    handlers.get('live://caption')!({ payload: { seq: 1, text: 'Жду', finished: false } })
  );
  act(() => vi.advanceTimersByTime(25000));
  expect(screen.getByRole('status').textContent).toBe('Жду');
  act(() => handlers.get('live://caption')!({ payload: { seq: 2, text: 'Готово', finished: true } }));
  expect(document.activeElement).toBe(input);
  act(() => vi.advanceTimersByTime(4600));
  expect(screen.queryByRole('status')).toBeNull();
});
