import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PracticeInterview } from '../PracticeInterview';
import { LiveVoice, type LiveTurn, type LiveStatus } from '../../../services/liveVoice';
import { invoke } from '@tauri-apps/api/core';
import { coachPreference, freeRouter, gemma } from '../../../services/interview/coach';

let transcript: (turn: LiveTurn) => void;
let status: (state: Partial<LiveStatus>) => void;
vi.mock('../../../services/platform', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock('../../../services/liveVoice', () => ({ LiveVoice: {
  subscribeTranscript: (callback: typeof transcript) => { transcript = callback; return () => {}; },
  subscribe: (callback: typeof status) => { status = callback; return () => {}; },
  startInterview: vi.fn(async () => ({ state: 'listening' })),
  stop: vi.fn(async () => ({ state: 'idle' })),
  sendText: vi.fn(),
} }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(invoke).mockImplementation(async (name) => name === 'interview_coach_configured' ? true : 'Короткий ответ');
});
 afterEach(() => {
   cleanup();
   localStorage.removeItem(coachPreference);
 });

async function begin() {
  const view = render(<PracticeInterview lang="ru" />);
  await screen.findByText('Ключ OpenRouter сохранён');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'DevOps' } });
  fireEvent.click(screen.getByRole('button', { name: 'Начать интервью' }));
  await screen.findByText('Live слушает');
  return view;
}

function say(id: string, text: string, role: LiveTurn['role'] = 'model', final = true) {
  act(() => transcript({ role, text, id, final, at: 1 }));
}

it('separates the microphone from question finals and never voices the coach reply', async () => {
  const view = await begin();
  expect(LiveVoice.startInterview).toHaveBeenCalledWith(expect.stringContaining('DevOps'), expect.any(AbortSignal));
  say('a', 'Я работал с Kubernetes', 'user');
  say('b:0', 'Как', 'model', false);
  expect(invoke).toHaveBeenCalledTimes(1);
  say('b:final', 'Как настроить кластер?');
  say('b:final', 'Как настроить кластер?');
  await screen.findByText('Короткий ответ');
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith('interview_coach_hint', {
    question: 'Как настроить кластер?', topic: 'DevOps', previous: 'Я работал с Kubernetes', language: 'ru', model: freeRouter,
    onDelta: expect.anything(),
  });
  expect(LiveVoice.sendText).toHaveBeenCalledTimes(1);
  expect(LiveVoice.sendText).toHaveBeenCalledWith(expect.stringMatching(/Начни интервью/));
  view.unmount();
  expect(LiveVoice.stop).toHaveBeenCalledTimes(1);
});

it('respects an explicitly selected Gemma route when starting practice', async () => {
  localStorage.setItem(coachPreference, gemma);
  try {
    await begin();
    say('one', 'Что такое индекс?');
    await screen.findByText('Короткий ответ');
    expect(invoke).toHaveBeenLastCalledWith('interview_coach_hint', expect.objectContaining({ model: gemma }));
  } finally {
    localStorage.removeItem(coachPreference);
  }
});

it('persists the selected interview model when practice is reopened', async () => {
  const first = render(<PracticeInterview lang="ru" />);
  const select = await screen.findByRole('combobox', { name: 'Модель подсказок' }) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: gemma } });
  expect(localStorage.getItem(coachPreference)).toBe(gemma);
  first.unmount();
  render(<PracticeInterview lang="ru" />);
  expect((await screen.findByRole('combobox', { name: 'Модель подсказок' }) as HTMLSelectElement).value).toBe(gemma);
});

it('shows incremental speech hints before completion and ignores stale deltas', async () => {
  await begin();
  const response = Promise.withResolvers<string>();
  vi.mocked(invoke).mockReturnValueOnce(response.promise);
  say('one', 'Что такое процесс?');
  const args = vi.mocked(invoke).mock.calls.at(-1)?.[1] as { onDelta: { onmessage: (s: string) => void } };
  act(() => args.onDelta.onmessage('Процесс'));
  expect(screen.getByText('Процесс')).toBeDefined();
  act(() => args.onDelta.onmessage(' изолирован'));
  expect(screen.getByText('Процесс изолирован')).toBeDefined();
  say('two', 'Что такое поток?');
  await screen.findByText('Короткий ответ');
  act(() => args.onDelta.onmessage(' — старый вопрос'));
  expect(screen.queryByText(/старый вопрос/)).toBeNull();
  await act(async () => response.resolve('Предыдущая подсказка'));
  expect(screen.getByText('Короткий ответ')).toBeDefined();
});

it('drops out-of-order results and late completions after external stop', async () => {
  await begin();
  const first = Promise.withResolvers<string>();
  vi.mocked(invoke).mockReturnValueOnce(first.promise);
  say('one', 'Первый?');
  say('two', 'Второй?');
  await screen.findByText('Короткий ответ');
  await act(async () => first.resolve('Поздний'));
  expect(screen.queryByText('Поздний')).toBeNull();
  const last = Promise.withResolvers<string>();
  vi.mocked(invoke).mockReturnValueOnce(last.promise);
  say('three', 'Третий?');
  act(() => status({ state: 'idle' }));
  await act(async () => last.resolve('После остановки'));
  say('four', 'Чужой сеанс?');
  expect(screen.queryByText('После остановки')).toBeNull();
  expect(screen.queryByText('Чужой сеанс?')).toBeNull();
  expect(LiveVoice.stop).not.toHaveBeenCalled();
});

it('keeps the voice session going when hints hit the quota, supports retry and explicit stop', async () => {
  await begin();
  vi.mocked(invoke).mockRejectedValueOnce('coach_rate_limited');
  say('one', 'Расскажите о себе');
  expect((await screen.findByRole('alert')).textContent).toContain('Лимит запросов');
  fireEvent.click(screen.getByText('Повторить'));
  await screen.findByText('Короткий ответ');
  fireEvent.click(screen.getByText('Завершить'));
  await screen.findByText('Завершено');
  expect(LiveVoice.stop).toHaveBeenCalledTimes(1);
});

it('sends a new key only to native credential storage and gates start on successful save', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(false);
  render(<PracticeInterview lang="ru" />);
  fireEvent.change(screen.getByLabelText('Должность и тема'), { target: { value: 'QA' } });
  const button = screen.getByRole('button', { name: 'Начать интервью' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  const input = screen.getByLabelText('OpenRouter API key') as HTMLInputElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value: ' test-credential ' } });
  fireEvent.click(screen.getByText('Сохранить'));
  await screen.findByText('Ключ OpenRouter сохранён');
  expect(invoke).toHaveBeenLastCalledWith('interview_coach_set_key', { key: 'test-credential' });
  expect(button.disabled).toBe(false);
  fireEvent.click(screen.getByText('Удалить ключ'));
  await screen.findByLabelText('OpenRouter API key');
  expect(invoke).toHaveBeenLastCalledWith('interview_coach_set_key', { key: '' });
  expect(button.disabled).toBe(true);
});

it('aborts a pending start when leaving the screen and never sends the kickoff', async () => {
  const opening = Promise.withResolvers<LiveStatus>();
  vi.mocked(LiveVoice.startInterview).mockReturnValueOnce(opening.promise);
  const view = render(<PracticeInterview lang="ru" />);
  await screen.findByText('Ключ OpenRouter сохранён');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'QA' } });
  fireEvent.click(screen.getByText('Начать интервью'));
  const signal = vi.mocked(LiveVoice.startInterview).mock.calls[0][1];
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => opening.reject('cancelled_by_stop'));
  expect(LiveVoice.sendText).not.toHaveBeenCalled();
});

it('does not stop an unrelated session or start the interview after a busy rejection', async () => {
  vi.mocked(LiveVoice.startInterview).mockRejectedValueOnce('live_busy');
  render(<PracticeInterview lang="ru" />);
  await screen.findByText('Ключ OpenRouter сохранён');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'QA' } });
  fireEvent.click(screen.getByText('Начать интервью'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Остановите другой сеанс'));
  expect(LiveVoice.stop).not.toHaveBeenCalled();
  expect(LiveVoice.sendText).not.toHaveBeenCalled();
});
