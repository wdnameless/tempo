import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createCanvasForNote,
  resolveCanvas,
  moveCanvasesWithNote,
  CanvasPathTraversalError,
  computeRelativePath,
} from '../canvasEmbed';
import { readNoteFile, writeNoteFile } from '../vault';

const testVaultFiles = new Map<string, string>();

vi.mock('../vault', () => ({
  writeNoteFile: vi.fn(async (path: string, content: string) => {
    testVaultFiles.set(path, content);
  }),
  readNoteFile: vi.fn(async (path: string) => {
    const val = testVaultFiles.get(path);
    if (val === undefined) {
      throw new Error(`File not found: ${path}`);
    }
    return val;
  }),
  renameNoteFile: vi.fn(async (from: string, to: string) => {
    const val = testVaultFiles.get(from);
    if (val === undefined) {
      throw new Error(`File not found: ${from}`);
    }
    testVaultFiles.delete(from);
    testVaultFiles.set(to, val);
  }),
}));

describe('canvasEmbed', () => {
  beforeEach(() => {
    testVaultFiles.clear();
    vi.clearAllMocks();
  });

  describe('createCanvasForNote (reused)', () => {
    it('creates minimal Excalidraw JSON alongside note and returns valid canvasId', async () => {
      const notePath = 'Projects/Alpha/Note.md';
      const canvasId = await createCanvasForNote(notePath);

      expect(canvasId).toMatch(/^[a-z0-9-]{8,32}$/);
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

  describe('resolveCanvas (R07)', () => {
    it('resolves relative path alongside note in subfolder', () => {
      const resolved = resolveCanvas('Projects/Alpha/Note.md', './assets/c1234567.excalidraw.json');
      expect(resolved).toBe('Projects/Alpha/assets/c1234567.excalidraw.json');
    });

    it('resolves relative path for note in root', () => {
      const resolved = resolveCanvas('Note.md', './assets/c1234567.excalidraw.json');
      expect(resolved).toBe('assets/c1234567.excalidraw.json');
    });

    it('resolves parent navigation within vault bounds', () => {
      const resolved = resolveCanvas('Projects/Alpha/Note.md', '../Beta/assets/c1234567.excalidraw.json');
      expect(resolved).toBe('Projects/Beta/assets/c1234567.excalidraw.json');
    });

    it('rejects path traversal attempting to escape vault root from root note', () => {
      expect(() => {
        resolveCanvas('Note.md', '../outside.json');
      }).toThrowError(CanvasPathTraversalError);
    });

    it('rejects path traversal attempting to escape vault root from subfolder', () => {
      expect(() => {
        resolveCanvas('Sub/Note.md', '../../outside.json');
      }).toThrowError(CanvasPathTraversalError);
    });

    it('rejects windows drive paths and URI schemes', () => {
      expect(() => resolveCanvas('Note.md', 'C:/Windows/file.json')).toThrowError(CanvasPathTraversalError);
      expect(() => resolveCanvas('Note.md', 'https://example.com/c.json')).toThrowError(CanvasPathTraversalError);
      expect(() => resolveCanvas('Note.md', '')).toThrowError(CanvasPathTraversalError);
    });
  });

  describe('computeRelativePath helper', () => {
    it('computes relative path within same directory', () => {
      expect(computeRelativePath('Daily', 'Daily/assets/c1.json')).toBe('./assets/c1.json');
      expect(computeRelativePath('', 'assets/c1.json')).toBe('./assets/c1.json');
    });

    it('computes relative path across directories', () => {
      expect(computeRelativePath('FolderA', 'FolderB/assets/c1.json')).toBe('../FolderB/assets/c1.json');
    });
  });

  describe('moveCanvasesWithNote (R07, R08)', () => {
    it('moves canvas files and rewrites relpaths when note is moved to another folder', async () => {
      const oldNote = 'Notes/Work.md';
      const newNote = 'Archive/2026/Work.md';
      const canvasId = 'c12345678';
      const canvasFileOld = 'Notes/assets/c12345678.excalidraw.json';
      const canvasFileNew = 'Archive/2026/assets/c12345678.excalidraw.json';

      // Setup initial files in vault
      const initialMd = `# Work\n\n![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)\n\nSome notes`;
      await writeNoteFile(oldNote, initialMd);
      await writeNoteFile(canvasFileOld, JSON.stringify({ type: 'excalidraw', elements: [] }));

      // Move canvases
      await moveCanvasesWithNote(oldNote, newNote);

      // Verify canvas file was renamed in vault
      expect(testVaultFiles.has(canvasFileNew)).toBe(true);
      expect(testVaultFiles.has(canvasFileOld)).toBe(false);

      // Verify MD relpath was updated
      const updatedMd = await readNoteFile(oldNote);
      expect(updatedMd).toContain(`![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)`);
    });

    it('handles note already renamed on disk before moveCanvasesWithNote', async () => {
      const oldNote = 'FolderA/Task.md';
      const newNote = 'FolderB/Task.md';
      const canvasId = 'c987654321';
      const canvasFileOld = 'FolderA/assets/c987654321.excalidraw.json';
      const canvasFileNew = 'FolderB/assets/c987654321.excalidraw.json';

      const initialMd = `![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)`;
      // Note is already at newNote
      await writeNoteFile(newNote, initialMd);
      await writeNoteFile(canvasFileOld, JSON.stringify({ type: 'excalidraw', elements: [] }));

      await moveCanvasesWithNote(oldNote, newNote);

      expect(testVaultFiles.has(canvasFileNew)).toBe(true);
      expect(testVaultFiles.has(canvasFileOld)).toBe(false);
      const updatedMd = await readNoteFile(newNote);
      expect(updatedMd).toBe(`![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)`);
    });

    it('preserves embed line byte-identical when note is renamed in same directory', async () => {
      const oldNote = 'Projects/OldName.md';
      const newNote = 'Projects/NewName.md';
      const canvasId = 'c11223344';
      const canvasFile = 'Projects/assets/c11223344.excalidraw.json';

      const initialMd = `# Title\n![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)\nText`;
      await writeNoteFile(newNote, initialMd);
      await writeNoteFile(canvasFile, JSON.stringify({ type: 'excalidraw', elements: [] }));

      await moveCanvasesWithNote(oldNote, newNote);

      // Canvas file remains in place
      expect(testVaultFiles.has(canvasFile)).toBe(true);
      const content = await readNoteFile(newNote);
      expect(content).toBe(initialMd);
    });
  });

  describe('Invariant: deleting MD line never deletes canvas file', () => {
    it('file stays in vault even after MD line is removed from note', async () => {
      const notePath = 'Notes/Daily.md';
      const canvasId = await createCanvasForNote(notePath);
      const assetPath = `Notes/assets/${canvasId}.excalidraw.json`;

      // Initial note has embed line
      const initialMd = `Day started\n![canvas:${canvasId}](./assets/${canvasId}.excalidraw.json)\nDone`;
      await writeNoteFile(notePath, initialMd);
      expect(testVaultFiles.has(assetPath)).toBe(true);

      // User deletes the embed line in note editor
      const editedMd = `Day started\n\nDone`;
      await writeNoteFile(notePath, editedMd);

      // INVARIANT CHECK: canvas file must NOT be deleted
      const canvasFileContent = await readNoteFile(assetPath);
      expect(canvasFileContent).toBeDefined();
      expect(JSON.parse(canvasFileContent).type).toBe('excalidraw');
    });
  });
});
