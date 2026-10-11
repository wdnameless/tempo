import { describe, it, expect, vi } from 'vitest';
import { createCanvasForNote } from '../canvasEmbed';
import { readNoteFile } from '../vault';

const testVaultFiles = new Map<string, string>();
vi.mock('../vault', () => ({
  writeNoteFile: vi.fn(async (path: string, content: string) => {
    testVaultFiles.set(path, content);
  }),
  readNoteFile: vi.fn(async (path: string) => {
    return testVaultFiles.get(path);
  }),
}));
describe('T2: createCanvasForNote', () => {
  it('creates minimal Excalidraw JSON alongside note and returns valid canvasId', async () => {
    const notePath = 'Projects/Alpha/Note.md';
    const canvasId = await createCanvasForNote(notePath);

    // canvasId must match [a-z0-9-]{8,32}
    expect(canvasId).toMatch(/^[a-z0-9-]{8,32}$/);

    // Canvas file must exist in vault at Projects/Alpha/assets/<canvasId>.excalidraw.json
    const assetPath = `Projects/Alpha/assets/${canvasId}.excalidraw.json`;
    const content = await readNoteFile(assetPath);
    expect(content).toBeDefined();

    const parsed = JSON.parse(content);
    expect(parsed.type).toBe('excalidraw');
    expect(parsed.version).toBe(2);
    expect(parsed.elements).toEqual([]);
    expect(parsed.appState).toBeDefined();
  });

  it('handles note in root directory', async () => {
    const notePath = 'RootNote.md';
    const canvasId = await createCanvasForNote(notePath);

    const assetPath = `assets/${canvasId}.excalidraw.json`;
    const content = await readNoteFile(assetPath);
    expect(content).toBeDefined();
    expect(JSON.parse(content).type).toBe('excalidraw');
  });
});
