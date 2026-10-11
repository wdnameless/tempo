import { readNoteFile, writeNoteFile, renameNoteFile } from './vault';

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
 * Typed error thrown when a canvas path attempts directory traversal above vault root
 * or is malformed.
 */
export class CanvasPathTraversalError extends Error {
  readonly code = 'CANVAS_PATH_TRAVERSAL';
  constructor(message: string) {
    super(message);
    this.name = 'CanvasPathTraversalError';
  }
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
 * Resolves a vault-relative path for a canvas embed referenced in `notePath` via `relpath`.
 *
 * Invariant: Rejects any attempt to escape above the vault root with a typed CanvasPathTraversalError.
 *
 * @param notePath Vault-relative path of the note, e.g. "Projects/Note.md" or "Note.md"
 * @param relpath Relative path from note to canvas, e.g. "./assets/<id>.excalidraw.json"
 * @returns Resolved vault-relative path with normalized slashes and no leading slash
 */
export function resolveCanvas(notePath: string, relpath: string): string {
  const normalizedNote = notePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lastSlash = normalizedNote.lastIndexOf('/');
  const noteDir = lastSlash >= 0 ? normalizedNote.substring(0, lastSlash) : '';

  const trimmedRel = relpath.trim().replace(/\\/g, '/');
  if (!trimmedRel) {
    throw new CanvasPathTraversalError('Canvas relpath cannot be empty');
  }

  // Reject windows drive letters (e.g. C:/) or URI schemes (http://, file://)
  if (/^[a-zA-Z]:/.test(trimmedRel) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmedRel)) {
    throw new CanvasPathTraversalError(`Canvas relpath "${relpath}" cannot be an absolute URL or drive path`);
  }

  const isVaultRootRel = trimmedRel.startsWith('/');
  const baseSegments = isVaultRootRel ? [] : (noteDir ? noteDir.split('/').filter(Boolean) : []);
  const relSegments = trimmedRel.split('/').filter(Boolean);

  const stack: string[] = [...baseSegments];
  for (const seg of relSegments) {
    if (seg === '.') {
      continue;
    }
    if (seg === '..') {
      if (stack.length === 0) {
        throw new CanvasPathTraversalError(`Canvas path "${relpath}" escapes vault root`);
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }

  const resolved = stack.join('/');
  if (!resolved) {
    throw new CanvasPathTraversalError(`Canvas path "${relpath}" resolves to empty path`);
  }
  return resolved;
}

/**
 * Computes a relative path from directory `fromDir` to `toPath` within vault.
 */
export function computeRelativePath(fromDir: string, toPath: string): string {
  const fromParts = fromDir ? fromDir.split('/').filter(Boolean) : [];
  const toParts = toPath.split('/').filter(Boolean);

  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common++;
  }

  const ups = fromParts.length - common;
  const remaining = toParts.slice(common);

  if (ups === 0) {
    return `./${remaining.join('/')}`;
  }
  const upSegments = Array(ups).fill('..');
  return `${upSegments.join('/')}/${remaining.join('/')}`;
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

/**
 * INVARIANT (R07 contract):
 * Deleting the markdown line `![canvas:<id>](<relpath>)` from note text NEVER deletes the
 * underlying canvas file (.excalidraw.json). The file remains safely in the vault assets
 * directory until explicitly purged by user action.
 */

/**
 * Scans note markdown for canvas embeds, moves canvas files to new directory alongside
 * the moved note, and rewrites the relpaths in the markdown.
 *
 * @param oldPath Original vault path of the note
 * @param newPath New vault path of the note
 */
export async function moveCanvasesWithNote(oldPath: string, newPath: string): Promise<void> {
  const normalizedOld = oldPath.replace(/\\/g, '/');
  const normalizedNew = newPath.replace(/\\/g, '/');
  if (normalizedOld === normalizedNew) return;

  let noteContent: string | null = null;
  let activeNotePath: string = normalizedNew;

  try {
    noteContent = await readNoteFile(normalizedNew);
    activeNotePath = normalizedNew;
  } catch {
    try {
      noteContent = await readNoteFile(normalizedOld);
      activeNotePath = normalizedOld;
    } catch {
      // Neither exists; nothing to move
      return;
    }
  }

  const CANVAS_EMBED_REGEX = /!\[canvas:([a-z0-9-]{8,32})\]\(([^)]+)\)/g;
  if (!CANVAS_EMBED_REGEX.test(noteContent)) {
    return;
  }
  CANVAS_EMBED_REGEX.lastIndex = 0;

  const oldLastSlash = normalizedOld.lastIndexOf('/');
  const oldDir = oldLastSlash >= 0 ? normalizedOld.substring(0, oldLastSlash) : '';

  const newLastSlash = normalizedNew.lastIndexOf('/');
  const newDir = newLastSlash >= 0 ? normalizedNew.substring(0, newLastSlash) : '';

  let updatedContent = noteContent;
  const matches = [...noteContent.matchAll(CANVAS_EMBED_REGEX)];

  for (const match of matches) {
    const [fullMatch, canvasId, relpath] = match;
    try {
      const oldVaultPath = resolveCanvas(normalizedOld, relpath);

      let newVaultPath: string;
      const isUnderOldDir = oldDir
        ? oldVaultPath === oldDir || oldVaultPath.startsWith(`${oldDir}/`)
        : true;

      if (isUnderOldDir) {
        const subpath = oldDir
          ? oldVaultPath.slice(oldDir.length + 1)
          : oldVaultPath;
        newVaultPath = newDir ? `${newDir}/${subpath}` : subpath;
      } else {
        newVaultPath = oldVaultPath;
      }

      if (oldVaultPath !== newVaultPath) {
        try {
          await renameNoteFile(oldVaultPath, newVaultPath);
        } catch {
          // File might not exist on disk or already moved
        }
      }

      const newRelPath = computeRelativePath(newDir, newVaultPath);
      const newEmbedLine = `![canvas:${canvasId}](${newRelPath})`;

      updatedContent = updatedContent.replace(fullMatch, newEmbedLine);
    } catch {
      // Skip invalid canvas embeds
    }
  }

  if (updatedContent !== noteContent) {
    await writeNoteFile(activeNotePath, updatedContent);
  }
}
