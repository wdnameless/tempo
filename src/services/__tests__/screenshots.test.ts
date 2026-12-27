import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as platform from '../platform';
import {
  listSources,
  captureSource,
  copyPng,
  savePng,
  openCapture,
  onOpenCapture,
} from '../screenshots';
import {
  getScreenshotHotkeyPref,
  setScreenshotHotkeyPref,
  getScreenshotsDirPref,
  setScreenshotsDirPref,
  PREF_SCREENSHOT_HOTKEY,
  PREF_SCREENSHOTS_DIR,
} from '../settings';

interface TauriInternals {
  invoke: (...args: unknown[]) => Promise<unknown>;
}

function getTauriInternals(): TauriInternals {
  const internals: unknown = Reflect.get(window, '__TAURI_INTERNALS__');
  if (
    internals === null ||
    typeof internals !== 'object' ||
    !('invoke' in internals) ||
    typeof internals.invoke !== 'function'
  ) {
    throw new Error('__TAURI_INTERNALS__.invoke is unavailable');
  }
  return internals as TauriInternals;
}

describe('screenshots service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('listSources', () => {
    it('returns fallback sources when running outside tauri or on mock', async () => {
      const sources = await listSources();
      expect(Array.isArray(sources)).toBe(true);
      expect(sources.length).toBeGreaterThan(0);
      expect(sources[0]).toHaveProperty('kind');
      expect(sources[0]).toHaveProperty('id');
      expect(sources[0]).toHaveProperty('name');
    });
  });

  describe('captureSource', () => {
    it('returns a PNG in the web preview', async () => {
      vi.spyOn(platform, 'isTauri').mockReturnValueOnce(false);
      const png = await captureSource(0, { x: 10, y: 10, w: 100, h: 100 });
      expect(png).toBeInstanceOf(Uint8Array);
      expect(png.length).toBeGreaterThan(8);
      // PNG magic numbers: 137, 80, 78, 71, 13, 10, 26, 10
      expect(png[0]).toBe(137);
      expect(png[1]).toBe(80);
      expect(png[2]).toBe(78);
      expect(png[3]).toBe(71);
    });

    it('does not replace a failed native capture with a synthetic screenshot', async () => {
      await expect(captureSource(0)).rejects.toThrow('Пустой снимок экрана');
    });
  });

  describe('copyPng and savePng', () => {
    it('copies PNG without throwing', async () => {
      const sample = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      await expect(copyPng(sample)).resolves.not.toThrow();
    });

    it('saves PNG and returns string or null', async () => {
      const sample = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const res = await savePng(sample);
      expect(res === null || typeof res === 'string').toBe(true);
    });

    it('returns the native saved path', async () => {
      const sample = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const invokeSpy = vi.spyOn(getTauriInternals(), 'invoke').mockResolvedValue('C:/shots/shot.png');

      await expect(savePng(sample)).resolves.toBe('C:/shots/shot.png');
      expect(invokeSpy.mock.calls[0][0]).toBe('screenshot_save_png');
    });

    it('returns null when the native dialog is canceled without downloading', async () => {
      const sample = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      vi.spyOn(getTauriInternals(), 'invoke').mockResolvedValue(null);
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      await expect(savePng(sample)).resolves.toBeNull();
      expect(clickSpy).not.toHaveBeenCalled();
    });

    it('propagates native save failure instead of silently downloading', async () => {
      const sample = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      vi.spyOn(getTauriInternals(), 'invoke').mockRejectedValue(new Error('disk full'));
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      await expect(savePng(sample)).rejects.toThrow('disk full');
      expect(clickSpy).not.toHaveBeenCalled();
    });
  });

  describe('openCapture and onOpenCapture', () => {
    it('notifies registered listeners and dispatches tempo:open-screenshot', async () => {
      let listenerCalled = false;
      const unsub = onOpenCapture(() => {
        listenerCalled = true;
      });

      let domEventFired = false;
      const handler = () => {
        domEventFired = true;
      };
      window.addEventListener('tempo:open-screenshot', handler);

      await openCapture();

      expect(listenerCalled).toBe(true);
      expect(domEventFired).toBe(true);

      window.removeEventListener('tempo:open-screenshot', handler);
      unsub();
    });
  });

  describe('screenshot preferences in settings', () => {
    it('reads default hotkey and allows updating it', async () => {
      expect(getScreenshotHotkeyPref()).toBe('PrintScreen');
      await setScreenshotHotkeyPref('F10');
      expect(getScreenshotHotkeyPref()).toBe('F10');
    });

    it('reads default directory and allows updating it', async () => {
      expect(getScreenshotsDirPref()).toBe('');
      await setScreenshotsDirPref('/path/to/screenshots');
      expect(getScreenshotsDirPref()).toBe('/path/to/screenshots');
    });

    it('exports preference keys', () => {
      expect(PREF_SCREENSHOT_HOTKEY).toBe('screenshot.hotkey');
      expect(PREF_SCREENSHOTS_DIR).toBe('screenshots.dir');
    });
  });
});
