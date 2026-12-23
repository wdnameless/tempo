import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DEFAULT_SPEECH_CONFIG, type SpeechConfig } from '../../services/speechSettings';
import { TextProcessingSettings } from '../speech/TextProcessingSettings';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe('TextProcessingSettings P2', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'interview_vocab_list') {
        return Promise.resolve([{ id: 'v1', wrong: 'бд', right: 'БД', updated_at: 0 }]);
      }
      if (cmd === 'interview_vocab_save') return Promise.resolve('v2');
      return Promise.resolve(undefined);
    });
  });

  it('toggles sentence shaping options through onChange', () => {
    const onChange = vi.fn();
    render(<TextProcessingSettings config={DEFAULT_SPEECH_CONFIG} onChange={onChange} />);
    const switches = screen.getAllByRole('switch');
    expect(switches.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(switches[0]);
    expect(onChange).toHaveBeenCalledWith({ capitalizeSentences: true });
    fireEvent.click(switches[1]);
    expect(onChange).toHaveBeenCalledWith({ fixDoubleInitialCapitals: true });
    fireEvent.click(switches[2]);
    expect(onChange).toHaveBeenCalledWith({ applyInterviewVocabCorrections: true });
  });

  it('adds and removes phrase expansions', () => {
    const onChange = vi.fn();
    const config: SpeechConfig = {
      ...DEFAULT_SPEECH_CONFIG,
      phraseExpansions: [{ trigger: 'omw', replacement: 'on my way' }],
    };
    render(<TextProcessingSettings config={config} onChange={onChange} />);

    fireEvent.change(screen.getByTestId('phrase-expansion-trigger-input'), {
      target: { value: 'new york' },
    });
    fireEvent.change(screen.getByTestId('phrase-expansion-replacement-input'), {
      target: { value: 'NYC' },
    });
    fireEvent.click(screen.getByTestId('phrase-expansion-add'));
    expect(onChange).toHaveBeenCalledWith({
      phraseExpansions: [
        { trigger: 'omw', replacement: 'on my way' },
        { trigger: 'new york', replacement: 'NYC' },
      ],
    });

    fireEvent.click(screen.getByTestId('phrase-expansion-remove-omw'));
    expect(onChange).toHaveBeenCalledWith({ phraseExpansions: [] });
  });

  it('loads, adds and deletes shared interview vocab entries', async () => {
    const onChange = vi.fn();
    render(<TextProcessingSettings config={DEFAULT_SPEECH_CONFIG} onChange={onChange} />);

    expect(await screen.findByTestId('shared-vocab-row-v1')).toBeDefined();

    fireEvent.change(screen.getByTestId('shared-vocab-wrong-input'), {
      target: { value: 'кьюбернетис' },
    });
    fireEvent.change(screen.getByTestId('shared-vocab-right-input'), {
      target: { value: 'Kubernetes' },
    });
    fireEvent.click(screen.getByTestId('shared-vocab-add'));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('interview_vocab_save', {
        wrong: 'кьюбернетис',
        right: 'Kubernetes',
        id: null,
      });
    });

    fireEvent.click(screen.getByTestId('shared-vocab-remove-v1'));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('interview_vocab_delete', { id: 'v1' });
    });
  });
});
