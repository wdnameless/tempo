import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { PillBar, type PillBarProps } from '../PillBar';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  setPosition: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('../../../../services/platform', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/window', () => ({
  LogicalPosition: class { constructor(public x: number, public y: number) {} },
  getCurrentWindow: () => ({
    outerPosition: async () => ({ x: 200, y: 100 }),
    scaleFactor: async () => 2,
    setPosition: mocks.setPosition,
  }),
}));
const props: PillBarProps = {
  mode: 'dictation', status: 'idle', isPinned: false, isStealth: false,
  codeMode: false, opacity: 1, isExpanded: false,
  onModeChange: vi.fn(), onTogglePin: vi.fn(), onToggleStealth: vi.fn(),
  onToggleCodeMode: vi.fn(), onOpacityChange: vi.fn(), onToggleExpand: vi.fn(),
};
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('focused pill keyboard', () => {
  it('dismisses on local Escape and stops handling it after unmount', () => {
    const { unmount } = render(<PillBar {...props} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mocks.invoke).toHaveBeenCalledWith('pill_hide');
    mocks.invoke.mockClear();
    unmount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
  it('moves in logical coordinates on Ctrl+Arrow', async () => {
    render(<PillBar {...props} />);
    fireEvent.keyDown(window, { key: 'ArrowLeft', ctrlKey: true });
    await waitFor(() => expect(mocks.setPosition).toHaveBeenCalledWith(expect.objectContaining({ x: 80, y: 50 })));
  });
  it('preserves Ctrl+Arrow word navigation inside input fields', () => {
    const { container } = render(<div><PillBar {...props} /><input /></div>);
    const event = new KeyboardEvent('keydown', { key: 'ArrowLeft', ctrlKey: true, bubbles: true, cancelable: true });
    container.querySelector('input')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(mocks.setPosition).not.toHaveBeenCalled();
  });
});
