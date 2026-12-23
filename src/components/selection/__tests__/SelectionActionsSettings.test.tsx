import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SelectionActionsSettings } from '../SelectionActionsSettings';
import { loadSelectionConfig } from '../../../services/selectionActions';
import { resetSettingsCacheForTesting } from '../../../services/settings';

vi.mock('../../../services/stt', () => ({
  validateHotkey: vi.fn().mockResolvedValue(undefined),
  suspendShortcuts: vi.fn().mockResolvedValue(undefined),
  resumeShortcuts: vi.fn().mockResolvedValue(undefined),
}));

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

describe('SelectionActionsSettings', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    resetSettingsCacheForTesting();
  });

  it('keeps incomplete prompts inactive and saves valid changes only on Apply', async () => {
    render(<SelectionActionsSettings />);
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByTestId('selection-add-prompt'));
    const save = screen.getByTestId('selection-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(document.querySelector('textarea')!, { target: { value: 'Fix grammar' } });
    expect(loadSelectionConfig().enabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(loadSelectionConfig().prompts[0]?.prompt).toBe('Fix grammar'));
    const id = loadSelectionConfig().prompts[0].id;
    fireEvent.click(screen.getByTestId(`selection-delete-prompt-${id}`));
    fireEvent.click(save);
    await waitFor(() => expect(loadSelectionConfig().prompts).toEqual([]));
  });
});
