import { writeNoteFile } from './vault';

/**
 * Minimal Excalidraw document payload.
 */
interface MinimalExcalidrawScene {
  type: string;
  version: number;
  source: string;
  elements: unknown[];
  appState: {
    gridSize: number | null;
    viewBackgroundColor: string;
    theme?: string;
  };
  files: Record<string, unknown>;
}

/**
 * Generates a valid canvasId conforming to [a-z0-9-]{8,32}
 */
export function generateCanvasId(): string {
  const rawId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'c' + Math.random().toString(36).substring(2, 12);
  return rawId.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
}

/**
 * Creates a minimal Excalidraw drawing file in the vault alongside the note
 * at `./assets/<canvasId>.excalidraw.json` and returns the generated canvasId.
 */
export async function createCanvasForNote(notePath: string): Promise<string> {
  const canvasId = generateCanvasId();

  const minimalDoc: MinimalExcalidrawScene = {
    type: 'excalidraw',
    version: 2,
    source: 'https://excalidraw.com',
    elements: [],
    appState: {
      gridSize: null,
      viewBackgroundColor: '#ffffff',
      theme: 'dark',
    },
    files: {},
  };

  const normalized = notePath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  const dir = lastSlash >= 0 ? normalized.substring(0, lastSlash) : '';
  const assetPath = dir
    ? `${dir}/assets/${canvasId}.excalidraw.json`
    : `assets/${canvasId}.excalidraw.json`;

  await writeNoteFile(assetPath, JSON.stringify(minimalDoc, null, 2));

  return canvasId;
}
