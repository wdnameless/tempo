import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { resetSettingsCacheForTesting, setPref } from '../../services/settings';
import {
  ReasoningModelPicker,
  resetReasoningModelCacheForTesting,
} from '../ReasoningModelPicker';
import { AIGateway } from '../../services/aiGateway';

vi.mock('../../services/aiGateway', () => ({
  AIGateway: {
    listModels: vi.fn(),
  },
}));

describe('ReasoningModelPicker', () => {
  beforeEach(() => {
    resetReasoningModelCacheForTesting();
    resetSettingsCacheForTesting();
    vi.clearAllMocks();
  });

  it('fetches dynamic models from AIGateway.listModels and preserves saved-only model', async () => {
    vi.mocked(AIGateway.listModels).mockResolvedValueOnce([
      'openai/o3',
      'anthropic/claude-sonnet-4',
    ]);
    const onChange = vi.fn();

    render(<ReasoningModelPicker value="gemini-2.5-pro" onChange={onChange} />);

    await waitFor(() => {
      expect(screen.getByTestId('live-reasoning-model-select-wrap').getAttribute('data-source')).toBe('provider');
    });

    const select = screen.getByTestId('live-reasoning-model-select') as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toEqual(['gemini-2.5-pro', 'openai/o3', 'anthropic/claude-sonnet-4']);
    expect(select.options[0].textContent).toContain('сохранена');

    fireEvent.change(select, { target: { value: 'openai/o3' } });
    expect(onChange).toHaveBeenCalledWith('openai/o3');
  });

  it('refreshes the provider list when clicking the refresh button', async () => {
    vi.mocked(AIGateway.listModels)
      .mockResolvedValueOnce(['model-v1'])
      .mockResolvedValueOnce(['model-v1', 'model-v2']);

    render(<ReasoningModelPicker value="model-v1" onChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('live-reasoning-model-select-wrap').getAttribute('data-source')).toBe('provider');
    });

    fireEvent.click(screen.getByTestId('live-reasoning-model-select-refresh'));

    await waitFor(() => {
      const select = screen.getByTestId('live-reasoning-model-select') as HTMLSelectElement;
      const values = Array.from(select.options).map((o) => o.value);
      expect(values).toContain('model-v2');
    });
    expect(AIGateway.listModels).toHaveBeenCalledTimes(2);
  });

  it('falls back after an empty refresh without immediately requesting the same list again', async () => {
    vi.mocked(AIGateway.listModels).mockResolvedValueOnce(['remote']).mockResolvedValueOnce([]);
    render(<ReasoningModelPicker value="saved" onChange={vi.fn()} />);
    await screen.findByRole('option', { name: 'remote' });
    fireEvent.click(screen.getByTestId('live-reasoning-model-select-refresh'));
    await screen.findByRole('option', { name: 'DeepSeek R1' });
    expect(screen.queryByRole('option', { name: 'remote' })).toBeNull();
    expect(AIGateway.listModels).toHaveBeenCalledTimes(2);
  });

  it('ignores late responses after returning to a cached provider', async () => {
    const slow = Promise.withResolvers<string[]>();
    vi.mocked(AIGateway.listModels)
      .mockResolvedValueOnce(['first-model'])
      .mockReturnValueOnce(slow.promise);
    await setPref('tempo_ai_base_url', 'https://first.example/v1');
    render(<ReasoningModelPicker value="saved" onChange={vi.fn()} />);
    await screen.findByRole('option', { name: 'first-model' });

    await act(() => setPref('tempo_ai_base_url', 'https://second.example/v1'));
    expect(AIGateway.listModels).toHaveBeenLastCalledWith('https://second.example/v1');
    expect(screen.queryByRole('option', { name: 'first-model' })).toBeNull();
    await act(() => setPref('tempo_ai_base_url', 'https://first.example/v1'));
    await act(async () => slow.resolve(['late-model']));
    expect(screen.getByRole('option', { name: 'first-model' })).toBeDefined();
    expect(screen.queryByRole('option', { name: 'late-model' })).toBeNull();
    expect(AIGateway.listModels).toHaveBeenCalledTimes(2);
  });

  it('falls back cleanly to presets when provider returns empty list', async () => {
    vi.mocked(AIGateway.listModels).mockResolvedValueOnce([]);
    render(<ReasoningModelPicker value="gemini-2.5-pro" onChange={vi.fn()} />);

    await waitFor(() => {
      expect(AIGateway.listModels).toHaveBeenCalledTimes(1);
    });

    const select = screen.getByTestId('live-reasoning-model-select') as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toContain('gemini-2.5-pro');
    expect(values).toContain('claude-3.7-sonnet');
  });
});
