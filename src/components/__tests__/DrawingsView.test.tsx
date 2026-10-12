import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DrawingsView } from '../DrawingsView';
import * as drawingsService from '../../services/drawings';
import { I18nService } from '../../services/i18n';
import type { Scene } from '../../services/canvas';
import type { DrawingItem } from '../../services/drawings';
import { CanvasEmbed } from '../notes/canvas/CanvasEmbed';
import { writeNoteFile } from '../../services/vault';
import type * as TauriCore from '@tauri-apps/api/core';

// Mock Excalidraw component
vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: (props: { theme?: string; initialData?: unknown; onChange?: (elements: unknown[], appState: unknown) => void }) => (
    <div data-testid="mock-excalidraw" data-theme={props.theme}>
      <canvas width={800} height={600} />
      <button
        data-testid="simulate-draw"
        onClick={() => props.onChange?.([{ id: 'elem-1', type: 'rectangle' }], { viewBackgroundColor: '#121212' })}
      >
        Simulate Draw
      </button>
    </div>
  ),
}));

// Mock drawings service
vi.mock('../../services/drawings', () => ({
  listDrawings: vi.fn(),
  loadScene: vi.fn(),
  getDrawingRaw: vi.fn(),
  createDrawing: vi.fn(),
  updateDrawing: vi.fn(),
  deleteDrawing: vi.fn(),
}));

const mockConvertFileSrc = vi.fn((p: string, scheme?: string) => {
  if (scheme !== 'tempo-media') {
    throw new Error(`convertFileSrc expected scheme 'tempo-media', got '${scheme}'`);
  }
  return `asset://localhost/${p}`;
});

const mockVault = new Map<string, string>();

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriCore>();
  return {
    ...actual,
    invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'vault_write') {
        mockVault.set(args?.path as string, args?.content as string);
        return null;
      }
      if (cmd === 'vault_read') {
        const file = mockVault.get(args?.path as string);
        if (file === undefined) {
          throw new Error(`File not found: ${args?.path}`);
        }
        return file;
      }
      return actual.invoke(cmd, args);
    }),
    convertFileSrc: (p: string, scheme?: string) => mockConvertFileSrc(p, scheme),
  };
});

describe('DrawingsView', () => {
  const t = I18nService.t();

  beforeEach(() => {
    vi.clearAllMocks();
    mockVault.clear();
  });

  it('renders the empty state when there are no drawings', async () => {
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([]);

    render(<DrawingsView />);

    await waitFor(() => {
      expect(drawingsService.listDrawings).toHaveBeenCalled();
    });

    expect(screen.getByText(t.drawingsEmpty)).toBeDefined();
  });

  it('selecting a drawing loads its scene and renders Excalidraw with dark theme', async () => {
    const mockDrawing: DrawingItem = {
      id: 'draw-1',
      title: 'First Sketch',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
    };

    const mockScene: Scene = {
      version: 1,
      strokes: [],
    };

    vi.mocked(drawingsService.listDrawings).mockResolvedValue([mockDrawing]);
    vi.mocked(drawingsService.loadScene).mockResolvedValue(mockScene);
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-1',
      title: 'First Sketch',
      scene_json: JSON.stringify({ elements: [{ id: 'elem-1', type: 'rectangle' }], appState: { theme: 'dark' } }),
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByText('First Sketch')).toBeDefined();
    });

    await waitFor(() => {
      expect(drawingsService.loadScene).toHaveBeenCalledWith('draw-1');
      expect(drawingsService.getDrawingRaw).toHaveBeenCalledWith('draw-1');
    });

    const excalidraw = await screen.findByTestId('mock-excalidraw');
    expect(excalidraw.getAttribute('data-theme')).toBe('dark');
  });

  it('creates a new drawing when Plus button is clicked', async () => {
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([]);
    const createdDrawing: DrawingItem = {
      id: 'draw-new-1',
      title: `${t.navDrawings} 1`,
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
    };
    vi.mocked(drawingsService.createDrawing).mockResolvedValue(createdDrawing);
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-new-1',
      title: `${t.navDrawings} 1`,
      scene_json: '{}',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(drawingsService.listDrawings).toHaveBeenCalled();
    });

    const plusBtn = screen.getByLabelText(t.drawingsNew);
    fireEvent.click(plusBtn);

    await waitFor(() => {
      expect(drawingsService.createDrawing).toHaveBeenCalled();
    });
  });

  it('deletes a drawing when delete button is clicked and confirmed', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const mockDrawing: DrawingItem = {
      id: 'draw-to-del',
      title: 'To Delete',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
    };
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([mockDrawing]);
    vi.mocked(drawingsService.deleteDrawing).mockResolvedValue();
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-to-del',
      title: 'To Delete',
      scene_json: '{}',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByText('To Delete')).toBeDefined();
    });

    const delBtn = screen.getByLabelText(t.drawingsDelete);
    fireEvent.click(delBtn);

    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalled();
      expect(drawingsService.deleteDrawing).toHaveBeenCalledWith('draw-to-del');
    });
    confirmSpy.mockRestore();
  });

  it('does not delete drawing when confirmation is cancelled', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const mockDrawing: DrawingItem = {
      id: 'draw-cancel',
      title: 'Cancel Delete',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
    };
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([mockDrawing]);
    vi.mocked(drawingsService.deleteDrawing).mockResolvedValue();
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-cancel',
      title: 'Cancel Delete',
      scene_json: '{}',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByText('Cancel Delete')).toBeDefined();
    });

    const delBtn = screen.getByLabelText(t.drawingsDelete);
    fireEvent.click(delBtn);

    expect(confirmSpy).toHaveBeenCalled();
    expect(drawingsService.deleteDrawing).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('renders preview image using convertFileSrc with tempo-media scheme', async () => {
    const mockDrawing: DrawingItem = {
      id: 'draw-preview-1',
      title: 'Preview Drawing',
      preview_path: 'drawings/preview-1.svg',
      updated_at: '2026-09-20T00:00:00Z',
    };
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([mockDrawing]);
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-preview-1',
      title: 'Preview Drawing',
      scene_json: '{}',
      preview_path: 'drawings/preview-1.svg',
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByAltText('Preview Drawing')).toBeDefined();
    });
    expect(mockConvertFileSrc).toHaveBeenCalledWith('drawings/preview-1.svg', 'tempo-media');
  });

  it('auto-saves scene changes to updateDrawing', async () => {
    const mockDrawing: DrawingItem = {
      id: 'draw-autosave',
      title: 'Autosave Drawing',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
    };
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([mockDrawing]);
    vi.mocked(drawingsService.updateDrawing).mockResolvedValue(mockDrawing);
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-autosave',
      title: 'Autosave Drawing',
      scene_json: '{}',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByText('Autosave Drawing')).toBeDefined();
    });

    const drawBtn = await screen.findByTestId('simulate-draw');
    fireEvent.click(drawBtn);

    await waitFor(
      () => {
        expect(drawingsService.updateDrawing).toHaveBeenCalledWith(
          'draw-autosave',
          expect.objectContaining({
            scene_json: expect.stringContaining('elem-1'),
          })
        );
      },
      { timeout: 2000 }
    );
  });

  it('flushes pending debounced scene save on component unmount', async () => {
    const mockDrawing: DrawingItem = {
      id: 'draw-flush',
      title: 'Flush Drawing',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
    };
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([mockDrawing]);
    vi.mocked(drawingsService.getDrawingRaw).mockResolvedValue({
      id: 'draw-flush',
      title: 'Flush Drawing',
      scene_json: '{}',
      preview_path: null,
      updated_at: '2026-09-20T00:00:00Z',
      deleted_at: null,
    });
    vi.mocked(drawingsService.updateDrawing).mockResolvedValue({
      id: 'draw-flush',
      title: 'Flush Drawing',
      preview_path: null,
      updated_at: '2026-09-20T00:00:01Z',
    });

    const { unmount } = render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByText('Flush Drawing')).toBeDefined();
    });

    const drawBtn = await screen.findByTestId('simulate-draw');
    fireEvent.click(drawBtn);

    // Unmount immediately without waiting 800ms
    unmount();

    // updateDrawing must have been flushed synchronously on unmount
    expect(drawingsService.updateDrawing).toHaveBeenCalledWith(
      'draw-flush',
      expect.objectContaining({
        scene_json: expect.stringContaining('elem-1'),
      })
    );
  });

  it("responds to 'tempo:open-canvas' event: appends item and sets active canvas", async () => {
    vi.mocked(drawingsService.listDrawings).mockResolvedValue([]);
    vi.mocked(drawingsService.loadScene).mockResolvedValue({
      version: 1,
      strokes: [],
    });

    render(<DrawingsView />);

    await waitFor(() => {
      expect(screen.getByText(t.drawingsEmpty)).toBeDefined();
    });

    window.dispatchEvent(
      new CustomEvent('tempo:open-canvas', {
        detail: { canvasId: 'new-canvas-abc' },
      })
    );

    await waitFor(() => {
      expect(screen.getByText('Canvas new-canv')).toBeDefined();
      expect(screen.getByTestId('mock-excalidraw')).toBeDefined();
      expect(drawingsService.loadScene).toHaveBeenCalledWith('new-canvas-abc');
    });
  });
});

describe('CanvasEmbed component', () => {
  it('renders embed and clicking dispatches tempo:open-canvas event', async () => {
    const canvasId = 'canvas-test-12345';
    const relpath = './assets/canvas-test-12345.excalidraw.json';
    const notePath = 'Notes/MyNote.md';
    const vaultPath = 'Notes/assets/canvas-test-12345.excalidraw.json';

    await writeNoteFile(
      vaultPath,
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        source: 'tempo',
        elements: [{ id: 'elem1' }, { id: 'elem2' }],
        appState: {},
        files: {},
      })
    );

    const dispatchSpy = vi.fn();
    window.addEventListener('tempo:open-canvas', dispatchSpy);

    render(<CanvasEmbed canvasId={canvasId} relpath={relpath} notePath={notePath} />);

    const embed = await screen.findByTestId('canvas-embed');
    expect(embed).toBeDefined();
    expect(embed.getAttribute('data-canvas-id')).toBe(canvasId);
    expect(screen.getByText('2 elements')).toBeDefined();

    fireEvent.click(embed);
    expect(dispatchSpy).toHaveBeenCalled();
    const event = dispatchSpy.mock.calls[0][0] as CustomEvent;
    expect(event.detail).toEqual({ canvasId });

    window.removeEventListener('tempo:open-canvas', dispatchSpy);
  });

  it('renders honest placeholder when canvas file is missing', async () => {
    const canvasId = 'missing-canvas-999';
    const relpath = './assets/missing-canvas-999.excalidraw.json';

    render(<CanvasEmbed canvasId={canvasId} relpath={relpath} notePath="Notes/MyNote.md" />);

    const placeholder = await screen.findByTestId('canvas-embed-missing');
    expect(placeholder).toBeDefined();
    expect(placeholder.getAttribute('data-canvas-id')).toBe(canvasId);
  });
});
