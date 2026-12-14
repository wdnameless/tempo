import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LiveModelPicker } from '../LiveModelPicker';

const { mockListModels, mockIsLiveDesktop } = vi.hoisted(() => ({
  mockListModels: vi.fn(),
  mockIsLiveDesktop: vi.fn(() => true),
}));

vi.mock('../../services/liveVoice', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../services/liveVoice')>();
  return {
    ...orig,
    isLiveDesktop: mockIsLiveDesktop,
    LiveVoice: {
      listModels: mockListModels,
    },
  };
});

const optionValues = (testId: string) =>
  Array.from(screen.getByTestId(testId).querySelectorAll('option')).map((o) => o.value);

describe('LiveModelPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsLiveDesktop.mockReturnValue(true);
    // Rust contract: bare deduped ids + displayName. Picker must not re-normalize.
    mockListModels.mockResolvedValue([
      { id: 'gemini-3.1-flash-live-preview', displayName: 'Gemini 3.1 Flash Live' },
      { id: 'gemini-4-live', displayName: 'Gemini 4 Live' },
    ]);
  });

  it('shows displayName + full ID, and marks an absent saved model as saved-only', async () => {
    const onChange = vi.fn();
    render(<LiveModelPicker testId="m" value="gemini-saved-old" onChange={onChange} />);

    await waitFor(() => expect(optionValues('m')).toContain('gemini-4-live'));
    expect(optionValues('m')).toEqual([
      'gemini-saved-old',
      'gemini-3.1-flash-live-preview',
      'gemini-4-live',
    ]);
    const select = screen.getByTestId('m') as HTMLSelectElement;
    expect(select.value).toBe('gemini-saved-old');
    // Fetched options show displayName + full ID.
    expect(screen.getByRole('option', { name: 'Gemini 4 Live · gemini-4-live' })).toBeTruthy();
    expect(
      screen.getByRole('option', { name: 'Gemini 3.1 Flash Live · gemini-3.1-flash-live-preview' }),
    ).toBeTruthy();
    // Saved-but-absent: preserved, clearly marked, not a supported option.
    const saved = screen.getByRole('option', { name: /^gemini-saved-old \(.+\)$/ });
    expect(saved.getAttribute('data-saved-only')).toBe('true');

    fireEvent.change(select, { target: { value: 'gemini-4-live' } });
    expect(onChange).toHaveBeenCalledWith('gemini-4-live');
  });

  it('does not mark the saved model when the catalog contains it', async () => {
    render(<LiveModelPicker testId="m" value="gemini-4-live" onChange={vi.fn()} />);
    await waitFor(() => expect(optionValues('m')).toContain('gemini-4-live'));
    expect(optionValues('m')).toEqual(['gemini-3.1-flash-live-preview', 'gemini-4-live']);
    expect(screen.queryByRole('option', { name: /^gemini-4-live \(.+\)$/ })).toBeNull();
    expect(screen.getByRole('option', { name: 'Gemini 4 Live · gemini-4-live' }).getAttribute('data-saved-only')).toBeNull();
  });

  it('shows loading state with only the marked saved option (no hardcoded choices)', () => {
    const pending = Promise.withResolvers<unknown>();
    mockListModels.mockReturnValue(pending.promise);
    render(<LiveModelPicker testId="m" value="gemini-saved-old" onChange={vi.fn()} />);
    expect(screen.getByTestId('m-loading')).toBeTruthy();
    expect((screen.getByTestId('m') as HTMLSelectElement).disabled).toBe(true);
    expect(optionValues('m')).toEqual(['gemini-saved-old']);
    expect(optionValues('m')).not.toContain('gemini-3.8-live');
  });

  it('shows error with retry, and retry force-refetches', async () => {
    mockListModels
      .mockRejectedValueOnce(new Error('no_key'))
      .mockResolvedValue([{ id: 'gemini-4-live' }]);
    render(<LiveModelPicker testId="m" value="gemini-saved-old" onChange={vi.fn()} />);

    expect(await screen.findByTestId('m-error')).toBeTruthy();
    expect(screen.getByTestId('m-error').textContent).toContain('no_key');
    // Saved selection stays available (marked) while the catalog failed;
    // no hardcoded fallback choices are offered.
    expect(optionValues('m')).toEqual(['gemini-saved-old']);
    expect(optionValues('m')).not.toContain('gemini-3.8-live');
    expect(optionValues('m')).not.toContain('gemini-3.1-flash-live-preview');

    fireEvent.click(screen.getByTestId('m-retry'));
    await waitFor(() => expect(optionValues('m')).toContain('gemini-4-live'));
    expect(mockListModels).toHaveBeenLastCalledWith(true);
  });

  it('shows empty state on a successful empty catalog but keeps the saved model', async () => {
    mockListModels.mockResolvedValue([]);
    render(<LiveModelPicker testId="m" value="gemini-saved-old" onChange={vi.fn()} />);

    expect(await screen.findByTestId('m-empty')).toBeTruthy();
    expect(optionValues('m')).toEqual(['gemini-saved-old']);
    expect(screen.getByRole('option', { name: /^gemini-saved-old \(.+\)$/ })).toBeTruthy();
  });

  it('browser preview shows desktop-required hint, never a zero-models claim', async () => {
    mockIsLiveDesktop.mockReturnValue(false);
    mockListModels.mockResolvedValue([]);
    render(<LiveModelPicker testId="m" value="gemini-saved-old" onChange={vi.fn()} />);

    expect(await screen.findByTestId('m-desktop-required')).toBeTruthy();
    expect(screen.queryByTestId('m-empty')).toBeNull();
    expect(screen.getByTestId('m-desktop-required').textContent).not.toContain('Gemini');
    // Saved selection still preserved (marked); refresh is unavailable without IPC.
    expect(optionValues('m')).toEqual(['gemini-saved-old']);
    expect((screen.getByTestId('m-refresh') as HTMLButtonElement).disabled).toBe(true);
  });

  it('refresh button forces a refetch; remount by key (credential generation) refetches', async () => {
    const { rerender } = render(
      <LiveModelPicker key="gen-0" testId="m" value="gemini-saved-old" onChange={vi.fn()} />,
    );
    await waitFor(() => expect(mockListModels).toHaveBeenCalledTimes(1));
    expect(mockListModels).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByTestId('m-refresh'));
    await waitFor(() => expect(mockListModels).toHaveBeenCalledTimes(2));
    expect(mockListModels).toHaveBeenLastCalledWith(true);

    // Parent bumps the generation key after a credential change: remount
    // resets to initial loading and refetches (cache was invalidated there).
    rerender(<LiveModelPicker key="gen-1" testId="m" value="gemini-saved-old" onChange={vi.fn()} />);
    await waitFor(() => expect(mockListModels).toHaveBeenCalledTimes(3));
    expect(mockListModels).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(optionValues('m')).toContain('gemini-4-live'));
  });
});
