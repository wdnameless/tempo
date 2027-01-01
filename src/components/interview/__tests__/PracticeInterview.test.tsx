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

function defaultInvokeMock(name: string): unknown {
  if (name === 'interview_coach_configured') return true;
  if (name === 'interview_list_prompts') return [];
  if (name === 'interview_list_docs') return [];
  if (name === 'interview_list_rules') return [];
  if (name === 'interview_jobprofile_list') return [];
  if (name === 'interview_create_session') return 'sess-mock-1';
  if (name === 'interview_append_turn') return 'turn-1';
  if (name === 'interview_stream_completion') return 'Короткий ответ';
  return undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(invoke).mockImplementation(async (name) => defaultInvokeMock(name));
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(coachPreference);
});

async function begin() {
  const view = render(<PracticeInterview lang="ru" />);
  await screen.findByText('Ключ OpenRouter сохранён');
  fireEvent.change(screen.getByLabelText('Должность и тема'), { target: { value: 'DevOps' } });
  fireEvent.click(screen.getByRole('button', { name: 'Начать интервью' }));
  await screen.findByText('Live слушает');
  return view;
}

function say(id: string, text: string, role: LiveTurn['role'] = 'model', final = true) {
  act(() => transcript({ role, text, id, final, at: 1 }));
}

it('separates the microphone from question finals, grounds answers in context, and never voices the copilot reply', async () => {
  const view = await begin();
  expect(LiveVoice.startInterview).toHaveBeenCalledWith(expect.stringContaining('DevOps'), expect.any(AbortSignal));
  say('a', 'Я работал с Kubernetes', 'user');
  say('b:0', 'Как', 'model', false);
  expect(vi.mocked(invoke).mock.calls.filter(([c]) => c === 'interview_stream_completion')).toHaveLength(0);
  say('b:final', 'Как настроить кластер?');
  say('b:final', 'Как настроить кластер?');
  await screen.findByText('Короткий ответ');
  const streamCalls = vi.mocked(invoke).mock.calls.filter(([c]) => c === 'interview_stream_completion');
  expect(streamCalls).toHaveLength(1);
  expect(streamCalls[0][1]).toMatchObject({
    model: freeRouter,
    user: expect.stringContaining('Как настроить кластер?'),
    onDelta: expect.anything(),
  });
  expect((streamCalls[0][1] as { user: string }).user).toContain('Я работал с Kubernetes');
  expect(LiveVoice.sendText).toHaveBeenCalledTimes(1);
  expect(LiveVoice.sendText).toHaveBeenCalledWith(expect.stringMatching(/Начни интервью/));
  expect(screen.getByTestId('rating-buttons')).toBeTruthy();
  view.unmount();
  expect(LiveVoice.stop).toHaveBeenCalledTimes(1);
});

it('respects an explicitly selected Gemma route when starting practice', async () => {
  localStorage.setItem(coachPreference, gemma);
  try {
    await begin();
    say('one', 'Что такое индекс?');
    await screen.findByText('Короткий ответ');
    expect(invoke).toHaveBeenCalledWith('interview_stream_completion', expect.objectContaining({ model: gemma }));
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
  let streamCount = 0;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === 'interview_stream_completion') {
      streamCount++;
      return streamCount === 1 ? response.promise : 'Короткий ответ';
    }
    return defaultInvokeMock(name);
  });
  say('one', 'Что такое процесс?');
  const firstStreamCall = vi.mocked(invoke).mock.calls.filter(([c]) => c === 'interview_stream_completion')[0];
  const args = firstStreamCall[1] as { onDelta: { onmessage: (s: string) => void } };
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
  const last = Promise.withResolvers<string>();
  let streamCount = 0;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === 'interview_stream_completion') {
      streamCount++;
      if (streamCount === 1) return first.promise;
      if (streamCount === 3) return last.promise;
      return 'Короткий ответ';
    }
    return defaultInvokeMock(name);
  });
  say('one', 'Первый?');
  say('two', 'Второй?');
  await screen.findByText('Короткий ответ');
  await act(async () => first.resolve('Поздний'));
  expect(screen.queryByText('Поздний')).toBeNull();
  say('three', 'Третий?');
  act(() => status({ state: 'idle' }));
  await act(async () => last.resolve('После остановки'));
  say('four', 'Чужой сеанс?');
  expect(screen.queryByText('После остановки')).toBeNull();
  expect(screen.queryByText('Чужой сеанс?')).toBeNull();
  expect(LiveVoice.stop).not.toHaveBeenCalled();
});

it('keeps the voice session going when hints hit the quota, supports retry, steering, and explicit stop', async () => {
  await begin();
  let failedOnce = false;
  vi.mocked(invoke).mockImplementation(async (name) => {
    if (name === 'interview_stream_completion' && !failedOnce) {
      failedOnce = true;
      throw 'coach_rate_limited';
    }
    return defaultInvokeMock(name);
  });
  say('one', 'Расскажите о себе');
  expect((await screen.findByRole('alert')).textContent).toContain('Лимит запросов');
  fireEvent.click(screen.getByText('Повторить'));
  await screen.findByText('Короткий ответ');
  fireEvent.click(screen.getByText('Углубиться'));
  expect(LiveVoice.sendText).toHaveBeenLastCalledWith(expect.stringMatching(/уточняющий/));
  fireEvent.click(screen.getByText('Завершить'));
  await screen.findByText('Завершено');
  expect(LiveVoice.stop).toHaveBeenCalledTimes(1);
});

it('sends a new key only to native credential storage and gates start on successful save', async () => {
  vi.mocked(invoke).mockImplementation(async (name) =>
    name === 'interview_coach_configured' ? false : defaultInvokeMock(name),
  );
  render(<PracticeInterview lang="ru" />);
  fireEvent.change(screen.getByLabelText('Должность и тема'), { target: { value: 'QA' } });
  const button = screen.getByRole('button', { name: 'Начать интервью' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  const input = screen.getByLabelText('OpenRouter API key') as HTMLInputElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value: ' test-credential ' } });
  fireEvent.click(screen.getByText('Сохранить'));
  await screen.findByText('Ключ OpenRouter сохранён');
  expect(invoke).toHaveBeenCalledWith('interview_coach_set_key', { key: 'test-credential' });
  expect(button.disabled).toBe(false);
  fireEvent.click(screen.getByText('Удалить ключ'));
  await screen.findByLabelText('OpenRouter API key');
  expect(invoke).toHaveBeenCalledWith('interview_coach_set_key', { key: '' });
  expect(button.disabled).toBe(true);
});

it('aborts a pending start when leaving the screen and never sends the kickoff', async () => {
  const opening = Promise.withResolvers<LiveStatus>();
  vi.mocked(LiveVoice.startInterview).mockReturnValueOnce(opening.promise);
  const view = render(<PracticeInterview lang="ru" />);
  await screen.findByText('Ключ OpenRouter сохранён');
  fireEvent.change(screen.getByLabelText('Должность и тема'), { target: { value: 'QA' } });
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
  fireEvent.change(screen.getByLabelText('Должность и тема'), { target: { value: 'QA' } });
  fireEvent.click(screen.getByText('Начать интервью'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Остановите другой сеанс'));
  expect(LiveVoice.stop).not.toHaveBeenCalled();
  expect(LiveVoice.sendText).not.toHaveBeenCalled();
});
