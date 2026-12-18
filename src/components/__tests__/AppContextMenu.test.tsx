import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AppContextMenu } from '../AppContextMenu';

describe('AppContextMenu', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async () => {}),
        readText: vi.fn(async () => 'pasted text'),
      },
    });
  });

  it('prevents the default WebView2 browser menu on non-editable app chrome', () => {
    render(
      <div>
        <div data-testid="chrome-area">Tempo header</div>
        <AppContextMenu />
      </div>,
    );

    const area = screen.getByTestId('chrome-area');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 });
    area.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(screen.queryByTestId('tempo-context-menu')).toBeNull();
  });

  it('opens Tempo custom context menu inside editable inputs and supports paste', async () => {
    render(
      <div>
        <input data-testid="text-input" defaultValue="hello" />
        <AppContextMenu />
      </div>,
    );

    const input = screen.getByTestId('text-input') as HTMLInputElement;
    input.setSelectionRange(0, 5);
    fireEvent.contextMenu(input, { clientX: 100, clientY: 80 });

    expect(screen.getByTestId('tempo-context-menu')).toBeTruthy();
    expect(screen.getByTestId('ctx-copy')).toBeTruthy();
    expect(screen.getByTestId('ctx-cut')).toBeTruthy();
    expect(screen.getByTestId('ctx-paste')).toBeTruthy();
    expect(screen.getByTestId('ctx-select-all')).toBeTruthy();

    fireEvent.click(screen.getByTestId('ctx-copy'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hello');
    expect(screen.queryByTestId('tempo-context-menu')).toBeNull();
  });
});
