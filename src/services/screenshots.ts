import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { isTauri } from './platform';
import { I18nService } from './i18n';

export type SourceKind = 'region' | 'monitor' | 'window' | 'fullscreen';

export interface CaptureSource {
  kind: SourceKind;
  id: number;
  name: string;
}

export interface shotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CaptureOpenListener = () => void;
const openListeners = new Set<CaptureOpenListener>();

export function onOpenCapture(listener: CaptureOpenListener): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

/**
 * Single entry point for opening the screenshot capture overlay
 * (wired from global hotkey, in-app button, tray menu, command palette).
 */
export async function openCapture(): Promise<void> {
  if (isTauri()) {
    try {
      const opened = await invoke<boolean>('screenshot_open_overlay');
      if (opened === true) return;
    } catch (err) {
      console.warn('screenshot_open_overlay failed, falling back to in-window overlay:', err);
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tempo:open-screenshot'));
  }
  for (const listener of openListeners) {
    try {
      listener();
    } catch (err) {
      console.error('Error in capture open listener:', err);
    }
  }
  if (isTauri()) {
    try {
      await emit('tempo://screenshot/open');
    } catch {
      // ignore
    }
  }
}

/**
 * Returns available capture sources (monitors, windows, fullscreen).
 * Fallbacks to localized mock sources when running outside Tauri.
 */
export async function listSources(): Promise<CaptureSource[]> {
  const isRu = I18nService.getLang() === 'ru';
  const fallback: CaptureSource[] = [
    { id: 0, kind: 'fullscreen', name: isRu ? 'Полный экран (Все мониторы)' : 'Fullscreen (All monitors)' },
    { id: 1, kind: 'monitor', name: isRu ? 'Основной монитор' : 'Primary monitor' },
    { id: 2, kind: 'window', name: isRu ? 'Окно приложения Tempo' : 'Tempo window' },
  ];
  if (!isTauri()) {
    return fallback;
  }
  try {
    const res = await invoke<CaptureSource[]>('screenshot_list_sources');
    if (Array.isArray(res) && res.length > 0) return res;
    return fallback;
  } catch (err) {
    console.error('screenshot_list_sources failed:', err);
    return [{ id: 0, kind: 'fullscreen', name: isRu ? 'Экран' : 'Screen' }];
  }
}

/**
 * Captures image from specified source (or region) and returns PNG bytes.
 * Supports binary ArrayBuffer (tauri::ipc::Response), Uint8Array, and number[].
 * Enforces a hard timeout so the UI can never hang indefinitely.
 */
export async function captureSource(id: number, region?: shotRect): Promise<Uint8Array> {
  if (!isTauri()) {
    return createFallbackPng(region?.w ?? 800, region?.h ?? 600);
  }

  const payload: { source_id: number; sourceId: number; region?: shotRect } = {
    source_id: id,
    sourceId: id,
  };
  if (region) {
    payload.region = {
      x: Math.max(0, Math.round(region.x)),
      y: Math.max(0, Math.round(region.y)),
      w: Math.max(1, Math.round(region.w)),
      h: Math.max(1, Math.round(region.h)),
    };
  }

  const invokePromise = invoke<ArrayBuffer | Uint8Array | number[]>('screenshot_capture', payload);
  const timeoutPromise = new Promise<never>((_, reject) => {
    window.setTimeout(() => reject(new Error('Screen capture timed out')), 15000);
  });

  const res = await Promise.race([invokePromise, timeoutPromise]);
  if (res instanceof ArrayBuffer && res.byteLength > 0) {
    return new Uint8Array(res);
  }
  if (res instanceof Uint8Array && res.length > 0) {
    return res;
  }
  if (Array.isArray(res) && res.length > 0) {
    return new Uint8Array(res);
  }
  if (res === undefined || res === null) {
    return createFallbackPng(region?.w ?? 800, region?.h ?? 600);
  }
  throw new Error('Empty screenshot buffer returned');
}

/**
 * Ensures PNG bytes are backed by a standard ArrayBuffer for use as a BlobPart.
 */
export function toBlobPart(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/**
 * Copies PNG bytes to system clipboard.
 */
export async function copyPng(png: Uint8Array): Promise<void> {
  if (isTauri()) {
    await invoke<void>('screenshot_copy_png', { png: Array.from(png) });
    return;
  }
  if (typeof ClipboardItem !== 'undefined' && navigator?.clipboard?.write) {
    const blob = new Blob([toBlobPart(png)], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  }
}

/**
 * Saves PNG bytes via native save dialog (or download in web).
 * Returns saved path or null if canceled.
 */
export async function savePng(png: Uint8Array): Promise<string | null> {
  if (isTauri()) {
    try {
      const res = await invoke<string | null>('screenshot_save_png', { png: Array.from(png) });
      if (res !== undefined) return res;
    } catch {
      // fallback below
    }
  }
  if (typeof document !== 'undefined') {
    const blob = new Blob([toBlobPart(png)], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tempo-screenshot-${Date.now()}.png`;
    a.click();
    URL.revokeObjectURL(url);
    return a.download;
  }
  return null;
}

/**
 * Generates a minimal 1x1 or sized PNG byte array for non-Tauri / test environments.
 */
function createFallbackPng(width = 1, height = 1): Uint8Array {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#64748b';
      ctx.font = '16px sans-serif';
      ctx.fillText('Tempo Mock Screenshot', 20, 30);
    }
    const dataUrl = canvas.toDataURL?.('image/png');
    if (dataUrl && dataUrl.startsWith('data:image/png;base64,')) {
      const bin = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return bytes;
    }
  }
  // Minimal valid 1x1 transparent PNG fallback bytes
  return new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5,
    0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66,
    96, 130
  ]);
}
