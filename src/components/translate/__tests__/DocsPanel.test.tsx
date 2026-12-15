import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DocsPanel } from '../DocsPanel';

const invokeMock = vi.fn();
const listenMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn().mockResolvedValue(() => {}),
  }),
}));

vi.mock('../../../services/platform', () => ({
  isTauri: () => true,
}));

describe('DocsPanel (Google Translate UX + ACL-safe opener)', () => {
  const listeners: Record<string, (e: { payload: unknown }) => void> = {};

  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
    for (const k of Object.keys(listeners)) delete listeners[k];
    listenMock.mockImplementation(async (eventName: string, cb: (e: { payload: unknown }) => void) => {
      listeners[eventName] = cb;
      return () => {};
    });
  });

  it('auto-translates immediately after picking a supported file and opens result via open_local_path', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'pick_document_file') return 'C:\\Users\\Test\\Desktop\\notes.txt';
      if (cmd === 'translate_document') return { job_id: 'job-42' };
      if (cmd === 'read_document_preview') return 'Переведённый текст';
      if (cmd === 'open_local_path') return null;
      if (cmd === 'reveal_local_path') return null;
      return null;
    });

    render(<DocsPanel sourceLang="en" targetLang="ru" provider="bing" />);

    expect(screen.getByTestId('docs-dropzone')).toBeDefined();
    fireEvent.click(screen.getByTestId('docs-pick-btn'));

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('translate_document', {
        path: 'C:\\Users\\Test\\Desktop\\notes.txt',
        source: 'en',
        target: 'ru',
        provider: 'bing',
      });
    });

    // Simulate backend completion event
    listeners['translate-doc-done']?.({
      payload: {
        job_id: 'job-42',
        path: 'C:\\Users\\Test\\Desktop\\notes.ru.txt',
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId('docs-success-card')).toBeDefined();
    });

    fireEvent.click(screen.getByTestId('docs-open-btn'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('open_local_path', {
        path: 'C:\\Users\\Test\\Desktop\\notes.ru.txt',
      });
    });

    fireEvent.click(screen.getByTestId('docs-reveal-btn'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('reveal_local_path', {
        path: 'C:\\Users\\Test\\Desktop\\notes.ru.txt',
      });
    });
  });
});
