import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { InterviewView } from '../InterviewView';
import { SubtitleRow, clearSubtitleTranslationCache } from '../SubtitleRow';
import { resetStealthForTesting } from '../../../services/interview/stealth';
import {
  AUTO_TRANSLATE_STORAGE_KEY,
  detectUtteranceLang,
  setAutoTranslateEnabled,
} from '../../../services/interview/translatePref';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'interview_get_stealth') return false;
    if (cmd === 'interview_set_stealth') return Boolean(args?.enabled);
    if (cmd === 'interview_loopback_status') return false;
    return undefined;
  }),
  listen: vi.fn(async () => () => {}),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mocks.invoke,
  Channel: class {},
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}));
vi.mock('../../../services/platform', () => ({ isTauri: () => true }));
vi.mock('../../../services/sttEvents', () => ({ onSttEvent: () => () => {} }));

beforeEach(() => {
  mocks.invoke.mockClear();
  mocks.listen.mockClear();
  resetStealthForTesting();
  clearSubtitleTranslationCache();
  localStorage.removeItem(AUTO_TRANSLATE_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
});

describe('InterviewView redesigned controls, stealth & popout', () => {
  it('toggles system-wide Invisible mode and passes hideMain on popout when stealth is active', async () => {
    render(<InterviewView />);

    const stealthBtn = screen.getByTestId('interview-stealth-btn');
    expect(stealthBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('stealth-active-banner')).toBeNull();

    fireEvent.click(stealthBtn);
    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('interview_set_stealth', { enabled: true });
      expect(screen.getByTestId('stealth-active-banner')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('open-pill-btn'));
    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith('pill_popout', { hideMain: true });
    });
  });

  it('opens secondary options popover and toggles auto-translate preference', () => {
    render(<InterviewView />);
    expect(screen.queryByTestId('interview-options-popover')).toBeNull();

    fireEvent.click(screen.getByTestId('interview-options-btn'));
    const toggle = screen.getByTestId('interview-autotranslate-switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(localStorage.getItem(AUTO_TRANSLATE_STORAGE_KEY)).toBe('true');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('renders inline model picker and persists selected coach model', () => {
    render(<InterviewView />);
    const pickerBtn = screen.getByTestId('interview-model-picker-btn');
    expect(screen.queryByTestId('interview-model-picker-menu')).toBeNull();

    fireEvent.click(pickerBtn);
    expect(screen.getByTestId('interview-model-picker-menu')).toBeTruthy();

    fireEvent.click(screen.getByText('OpenRouter Free'));
    expect(localStorage.getItem('tempo_interview_coach_model')).toBe('openrouter/free');
  });
});

describe('SubtitleRow single-column default & opt-in translation', () => {
  it('detects utterance script reliably', () => {
    expect(detectUtteranceLang('Силы на нуле.')).toBe('ru');
    expect(detectUtteranceLang('How does garbage collection work?')).toBe('en');
    expect(detectUtteranceLang('12345 ???')).toBeNull();
  });

  it('renders single-column card with no translation call when auto-translate is off', () => {
    const completeFn = vi.fn(async () => 'Unused');
    render(
      <SubtitleRow
        text="How does garbage collection work?"
        stream="them"
        lang="ru"
        autoTranslate={false}
        completeFn={completeFn}
      />,
    );

    expect(screen.getByTestId('subtitle-original-text').textContent).toBe(
      'How does garbage collection work?',
    );
    expect(screen.queryByTestId('subtitle-translation-text')).toBeNull();
    expect(completeFn).not.toHaveBeenCalled();
  });

  it('skips translation when speaker already speaks the target language', () => {
    setAutoTranslateEnabled(true);
    const completeFn = vi.fn(async () => 'Should not run');
    render(
      <SubtitleRow
        text="Расскажите о вашем опыте с React."
        stream="them"
        lang="ru"
        completeFn={completeFn}
      />,
    );

    expect(screen.queryByTestId('subtitle-translation-text')).toBeNull();
    expect(completeFn).not.toHaveBeenCalled();
  });

  it('translates foreign speech when auto-translate is enabled', async () => {
    setAutoTranslateEnabled(true);
    const completeFn = vi.fn(async () => 'Как работает сборка мусора?');
    render(
      <SubtitleRow
        text="How does garbage collection work?"
        stream="them"
        lang="ru"
        completeFn={completeFn}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('subtitle-translation-text').textContent).toBe(
        'Как работает сборка мусора?',
      );
    });
    expect(completeFn).toHaveBeenCalledTimes(1);
  });
});
