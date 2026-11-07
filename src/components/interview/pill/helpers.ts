// src/components/interview/pill/helpers.ts
// Pure helper functions for the interview pill overlay and shortcut manager.

import { normalizeKey, areKeysEqual } from '../../../services/shortcuts';

/**
 * Clamps opacity value between 0.20 (20%) and 1.00 (100%).
 * Invalid/NaN inputs fall back to 1.00.
 * Result is rounded to 2 decimal places.
 */
export function clampOpacity(value: number): number {
  if (typeof value !== 'number' || isNaN(value) || !isFinite(value)) {
    return 1.0;
  }
  const clamped = Math.max(0.2, Math.min(1.0, value));
  return Math.round(clamped * 100) / 100;
}

/**
 * Formats an opacity decimal (0.2-1.0) as an integer percentage string (e.g. "80%").
 */
export function formatOpacityPercent(value: number): string {
  const clamped = clampOpacity(value);
  return `${Math.round(clamped * 100)}%`;
}

export { areKeysEqual };

export interface ShortcutEntry {
  id: string;
  keys: string[];
}

/**
 * Detects if a key combination conflicts with an existing registered shortcut list.
 * Returns the conflicting entry, or null if no conflict.
 */
export function detectShortcutConflict<T extends ShortcutEntry>(
  id: string,
  keys: string[],
  existingList: T[]
): T | null {
  if (!keys || keys.length === 0) return null;
  for (const item of existingList) {
    if (item.id !== id && areKeysEqual(item.keys, keys)) {
      return item;
    }
  }
  return null;
}

/**
 * Formats shortcut keys for presentation on UI buttons or labels.
 */
export function formatPillShortcut(keys?: string[], isMac: boolean = false): string {
  if (!keys || !Array.isArray(keys) || keys.length === 0) return '';

  const formatted = keys.map((k) => {
    const norm = normalizeKey(k);
    if (norm === 'escape') return 'Esc';
    if (norm === 'ctrl') return isMac ? '⌃' : 'Ctrl';
    if (norm === 'alt') return isMac ? '⌥' : 'Alt';
    if (norm === 'shift') return isMac ? '⇧' : 'Shift';
    if (norm === 'meta') return isMac ? '⌘' : 'Win';
    if (norm === 'space' || norm === ' ') return 'Space';
    return k.length === 1 ? k.toUpperCase() : k;
  });

  return isMac ? formatted.join('') : formatted.join(' + ');
}
