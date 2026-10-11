import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeRect, ocrTranslateRegion } from '../translate';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let mockTauri = true;
vi.mock('../platform', () => ({
  isTauri: () => mockTauri,
}));

describe('translate OCR logic', () => {
  beforeEach(() => {
    mockTauri = true;
    invokeMock.mockReset();
  });

  describe('normalizeRect', () => {
    it('normalizes standard top-left to bottom-right coordinates', () => {
      const rect = normalizeRect({ x: 10, y: 20 }, { x: 110, y: 120 });
      expect(rect).toEqual({ x: 10, y: 20, w: 100, h: 100 });
    });

    it('normalizes inverted coordinates (bottom-right to top-left)', () => {
      const rect = normalizeRect({ x: 110, y: 120 }, { x: 10, y: 20 });
      expect(rect).toEqual({ x: 10, y: 20, w: 100, h: 100 });
    });

    it('normalizes mixed inverted coordinates (top-right to bottom-left)', () => {
      const rect = normalizeRect({ x: 200, y: 50 }, { x: 50, y: 150 });
      expect(rect).toEqual({ x: 50, y: 50, w: 150, h: 100 });
    });

    it('handles zero size when start and end points are identical', () => {
      const rect = normalizeRect({ x: 42, y: 84 }, { x: 42, y: 84 });
      expect(rect).toEqual({ x: 42, y: 84, w: 0, h: 0 });
    });

    it('handles negative coordinates correctly', () => {
      const rect = normalizeRect({ x: -50, y: -20 }, { x: -10, y: 40 });
      expect(rect).toEqual({ x: -50, y: -20, w: 40, h: 60 });

      const invertedNegative = normalizeRect({ x: -10, y: 40 }, { x: -50, y: -20 });
      expect(invertedNegative).toEqual({ x: -50, y: -20, w: 40, h: 60 });
    });
  });

  describe('ocrTranslateRegion', () => {
    it('throws when outside Tauri environment', async () => {
      mockTauri = false;
      await expect(ocrTranslateRegion({ x: 0, y: 0, w: 100, h: 50 })).rejects.toThrow(
        'offline: tauri environment not available',
      );
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('rejects non-positive dimensions before invoking backend', async () => {
      await expect(ocrTranslateRegion({ x: 10, y: 10, w: 0, h: 50 })).rejects.toThrow(
        'ocr_empty: region dimensions must be positive',
      );
      await expect(ocrTranslateRegion({ x: 10, y: 10, w: 50, h: -5 })).rejects.toThrow(
        'ocr_empty: region dimensions must be positive',
      );
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('invokes ocr_translate_region and returns success response', async () => {
      invokeMock.mockResolvedValueOnce({
        text: 'Hello world',
        translated_text: 'Привет мир',
      });

      const res = await ocrTranslateRegion({ x: 100, y: 200, w: 300, h: 150 });

      expect(invokeMock).toHaveBeenCalledWith('ocr_translate_region', {
        x: 100,
        y: 200,
        w: 300,
        h: 150,
      });
      expect(res).toEqual({
        text: 'Hello world',
        translated_text: 'Привет мир',
      });
    });

    it('passes through ocr_empty error from backend', async () => {
      invokeMock.mockRejectedValueOnce(new Error('ocr_empty: no text detected in region'));

      await expect(ocrTranslateRegion({ x: 50, y: 50, w: 200, h: 200 })).rejects.toThrow(
        'ocr_empty: no text detected in region',
      );
      expect(invokeMock).toHaveBeenCalledWith('ocr_translate_region', {
        x: 50,
        y: 50,
        w: 200,
        h: 200,
      });
    });
  });
});
