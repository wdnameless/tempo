import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { openPath } from '@tauri-apps/plugin-opener';
import { isTauri } from './platform';
import type { TranslatePair } from './translate';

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
export async function translateDocument(filePath: string, pair: TranslatePair): Promise<{ job_id: string }> {
  if (!isTauri()) {
    throw new Error('offline: tauri required for document translation');
  }
  return await invoke<{ job_id: string }>('translate_document', {
    path: filePath,
    source: pair.source,
    target: pair.target,
  });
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
 */
export async function openDocumentResult(path: string): Promise<void> {
  if (!isTauri()) {
    throw new Error('offline: tauri required to open document');
  }
  await openPath(path);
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
