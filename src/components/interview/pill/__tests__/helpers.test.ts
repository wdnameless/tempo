// src/components/interview/pill/__tests__/helpers.test.ts
import { describe, it, expect } from 'vitest';
import {
  clampOpacity,
  formatOpacityPercent,
  areKeysEqual,
  detectShortcutConflict,
  formatPillShortcut,
} from '../helpers';

describe('pill helpers', () => {
  describe('clampOpacity', () => {
    it('clamps below minimum 0.20 to 0.20', () => {
      expect(clampOpacity(0.0)).toBe(0.2);
      expect(clampOpacity(-1.0)).toBe(0.2);
      expect(clampOpacity(0.19)).toBe(0.2);
    });

    it('clamps above maximum 1.00 to 1.00', () => {
      expect(clampOpacity(1.5)).toBe(1.0);
      expect(clampOpacity(10.0)).toBe(1.0);
    });

    it('preserves valid in-range values rounded to 2 decimals', () => {
      expect(clampOpacity(0.5)).toBe(0.5);
      expect(clampOpacity(0.85)).toBe(0.85);
      expect(clampOpacity(0.354)).toBe(0.35);
      expect(clampOpacity(0.356)).toBe(0.36);
    });

    it('handles invalid numbers by falling back to 1.00', () => {
      expect(clampOpacity(NaN)).toBe(1.0);
      expect(clampOpacity(Infinity)).toBe(1.0);
      // @ts-expect-error test invalid type
      expect(clampOpacity(undefined)).toBe(1.0);
    });
  });

  describe('formatOpacityPercent', () => {
    it('formats decimal values as percentage string', () => {
      expect(formatOpacityPercent(0.5)).toBe('50%');
      expect(formatOpacityPercent(1.0)).toBe('100%');
      expect(formatOpacityPercent(0.2)).toBe('20%');
      expect(formatOpacityPercent(0.0)).toBe('20%');
      expect(formatOpacityPercent(0.75)).toBe('75%');
    });
  });

  describe('areKeysEqual', () => {
    it('returns true for identical keys', () => {
      expect(areKeysEqual(['Ctrl', 'Shift', 'D'], ['Ctrl', 'Shift', 'D'])).toBe(true);
    });

    it('returns true for keys in different order', () => {
      expect(areKeysEqual(['Ctrl', 'Shift', 'D'], ['Shift', 'Ctrl', 'D'])).toBe(true);
    });

    it('returns true for case-insensitive and synonym matches', () => {
      expect(areKeysEqual(['ctrl', 'shift', 'd'], ['Ctrl', 'Shift', 'D'])).toBe(true);
      expect(areKeysEqual(['Control', 'Shift', 'D'], ['Ctrl', 'Shift', 'D'])).toBe(true);
    });

    it('returns false for different combinations', () => {
      expect(areKeysEqual(['Ctrl', 'D'], ['Ctrl', 'Shift', 'D'])).toBe(false);
      expect(areKeysEqual(['Ctrl', 'Shift', 'D'], ['Ctrl', 'Shift', 'K'])).toBe(false);
    });

    it('handles empty lists', () => {
      expect(areKeysEqual([], [])).toBe(true);
      expect(areKeysEqual(['Ctrl'], [])).toBe(false);
    });
  });

  describe('detectShortcutConflict', () => {
    const list = [
      { id: 'spotlight', keys: ['⌘', 'K'] },
      { id: 'pill-toggle', keys: ['Ctrl', '\\'] },
      { id: 'pill-code', keys: ['Ctrl', 'Shift', 'K'] },
    ];

    it('returns the conflicting entry when another shortcut has the same combo', () => {
      const conflict = detectShortcutConflict('my-new-action', ['Ctrl', '\\'], list);
      expect(conflict).not.toBeNull();
      expect(conflict?.id).toBe('pill-toggle');
    });

    it('ignores conflict with self (same id)', () => {
      const conflict = detectShortcutConflict('pill-toggle', ['Ctrl', '\\'], list);
      expect(conflict).toBeNull();
    });

    it('returns null when there is no conflict', () => {
      const conflict = detectShortcutConflict('my-new-action', ['Ctrl', 'Shift', 'Z'], list);
      expect(conflict).toBeNull();
    });

    it('handles empty keys gracefully', () => {
      expect(detectShortcutConflict('any', [], list)).toBeNull();
    });
  });

  describe('formatPillShortcut', () => {
    it('formats Windows/Linux shortcuts with plus separators', () => {
      expect(formatPillShortcut(['Ctrl', '\\'], false)).toBe('Ctrl + \\');
      expect(formatPillShortcut(['Escape'], false)).toBe('Esc');
      expect(formatPillShortcut(['Ctrl', 'Shift', 'D'], false)).toBe('Ctrl + Shift + D');
    });

    it('formats Mac shortcuts with glyphs without plus separators', () => {
      expect(formatPillShortcut(['Ctrl', 'Shift', 'D'], true)).toBe('⌃⇧D');
      expect(formatPillShortcut(['Escape'], true)).toBe('Esc');
    });

    it('handles empty or undefined keys', () => {
      expect(formatPillShortcut([])).toBe('');
      expect(formatPillShortcut(undefined)).toBe('');
    });
  });
});
