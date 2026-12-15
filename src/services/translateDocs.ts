import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauri } from './platform';
import type { TranslatePair, TranslateProviderId } from './translate';

export const SUPPORTED_DOC_EXTENSIONS = ['txt', 'md', 'srt', 'vtt', 'docx'] as const;

export function getFileExtension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isSupportedDocFile(path: string): boolean {
  const ext = getFileExtension(path);
  return (SUPPORTED_DOC_EXTENSIONS as readonly string[]).includes(ext);
}

export interface DocProgressEvent {
  job_id: string;
  done: number;
  total: number;
}

export interface DocDoneEvent {
  job_id: string;
  path?: string;
  error?: string;
}

export interface DocJobState {
  jobId: string;
  filePath: string;
  source: string;
  target: string;
  done: number;
  total: number;
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
  resultPath?: string;
  error?: string;
}

export const initialDocJobState: DocJobState = {
  jobId: '',
  filePath: '',
  source: 'auto',
  target: 'ru',
  done: 0,
  total: 0,
  status: 'idle',
};

export type DocAction =
  | { type: 'START'; jobId: string; filePath: string; source: string; target: string }
  | { type: 'PROGRESS'; jobId: string; done: number; total: number }
  | { type: 'DONE'; jobId: string; path?: string; error?: string }
  | { type: 'CANCEL'; jobId: string }
  | { type: 'RESET' };

export function docProgressReducer(state: DocJobState, action: DocAction): DocJobState {
  switch (action.type) {
    case 'START':
      return {
        jobId: action.jobId,
        filePath: action.filePath,
        source: action.source,
        target: action.target,
        done: 0,
        total: 0,
        status: 'running',
        resultPath: undefined,
        error: undefined,
      };
    case 'PROGRESS':
      if (state.jobId !== action.jobId || state.status !== 'running') {
        return state;
      }
      return {
        ...state,
        done: action.done,
        total: action.total,
      };
    case 'DONE':
      if (state.jobId !== action.jobId) {
        return state;
      }
      if (action.error) {
        const isCancelled = action.error.startsWith('cancelled') || action.error.includes('cancelled');
        return {
          ...state,
          status: isCancelled ? 'cancelled' : 'error',
          error: action.error,
        };
      }
      return {
        ...state,
        status: 'completed',
        resultPath: action.path,
        error: undefined,
      };
    case 'CANCEL':
      if (state.jobId !== action.jobId) {
        return state;
      }
      return {
        ...state,
        status: 'cancelled',
      };
    case 'RESET':
      return initialDocJobState;
    default:
      return state;
  }
}

/**
 * Initiates document translation in the Rust backend.
 * Rejects outside Tauri environment.
 */
export async function translateDocument(
  filePath: string,
  pair: TranslatePair,
  provider?: TranslateProviderId,
): Promise<{ job_id: string }> {
  if (!isTauri()) {
    throw new Error('offline: tauri required for document translation');
  }
  const payload: Record<string, string> = {
    path: filePath,
    source: pair.source,
    target: pair.target,
  };
  if (provider) {
    payload.provider = provider;
  }
  return await invoke<{ job_id: string }>('translate_document', payload);
}

/**
 * Requests cancellation of a document translation job.
 */
export async function cancelDocumentTranslation(jobId: string): Promise<void> {
  if (!isTauri()) {
    throw new Error('offline: tauri required for document translation');
  }
  await invoke('translate_doc_cancel', { jobId });
}

/**
 * Opens the native file picker dialog for supported document formats.
 */
export async function pickDocumentFile(): Promise<string | null> {
  if (!isTauri()) {
    throw new Error('offline: tauri required for file dialog');
  }
  const chosen = await invoke<string | null>('pick_document_file');
  return chosen ?? null;
}

/**
 * Opens the resulting translated document in the default OS application.
 * Uses the backend command to avoid WebView opener ACL path restrictions.
 */
export async function openDocumentResult(path: string): Promise<void> {
  if (!isTauri()) {
    throw new Error('offline: tauri required to open document');
  }
  await invoke('open_local_path', { path });
}

/**
 * Reveals the resulting translated document in the OS file explorer.
 */
export async function revealDocumentResult(path: string): Promise<void> {
  if (!isTauri()) {
    throw new Error('offline: tauri required to reveal document');
  }
  await invoke('reveal_local_path', { path });
}

/**
 * Reads a bounded text preview of a translated plain-text document (TXT, MD, SRT, VTT).
 */
export async function readDocumentPreview(path: string, maxChars = 12000): Promise<string> {
  if (!isTauri()) return '';
  try {
    return await invoke<string>('read_document_preview', { path, maxChars });
  } catch {
    return '';
  }
}

/**
 * Subscribes to progress events for document translation jobs.
 */
export function onDocProgress(callback: (event: DocProgressEvent) => void): Promise<UnlistenFn> {
  return listen<DocProgressEvent>('translate-doc-progress', (e) => {
    callback(e.payload);
  });
}

/**
 * Subscribes to completion/termination events for document translation jobs.
 */
export function onDocDone(callback: (event: DocDoneEvent) => void): Promise<UnlistenFn> {
  return listen<DocDoneEvent>('translate-doc-done', (e) => {
    callback(e.payload);
  });
}
