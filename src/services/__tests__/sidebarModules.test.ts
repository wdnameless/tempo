import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StoreService } from '../store';
import {
  DEFAULT_SIDEBAR_MODULES,
  OPTIONAL_MODULE_IDS,
  loadSidebarModules,
  resetSidebarModules,
  saveSidebarModules,
  subscribeSidebarModules,
  toggleSidebarModule,
} from '../sidebarModules';

describe('sidebarModules', () => {
  beforeEach(() => {
    StoreService.resetCache();
    resetSidebarModules();
  });

  it('defaults to a clean core: every optional module off', () => {
    expect(loadSidebarModules()).toEqual(DEFAULT_SIDEBAR_MODULES);
    expect(Object.values(DEFAULT_SIDEBAR_MODULES).every((v) => v === false)).toBe(true);
    expect(OPTIONAL_MODULE_IDS).toEqual([
      'calendar',
      'notes',
      'recordings',
      'player',
      'stats',
      'translate',
      'interview',
    ]);
  });

  it('save/load round-trips through the tempo_sidebar_modules_v1 preference', () => {
    saveSidebarModules({ ...DEFAULT_SIDEBAR_MODULES, notes: true, player: true });
    expect(StoreService.getPreference('tempo_sidebar_modules_v1', null)).toMatchObject({
      notes: true,
      player: true,
    });
    expect(loadSidebarModules().notes).toBe(true);
    expect(loadSidebarModules().calendar).toBe(false);
  });

  it('toggle flips one module and returns the new config', () => {
    const next = toggleSidebarModule('stats', true);
    expect(next.stats).toBe(true);
    expect(loadSidebarModules().stats).toBe(true);
    expect(toggleSidebarModule('stats', false).stats).toBe(false);
  });

  it('reset restores all defaults', () => {
    toggleSidebarModule('calendar', true);
    expect(resetSidebarModules()).toEqual(DEFAULT_SIDEBAR_MODULES);
    expect(loadSidebarModules()).toEqual(DEFAULT_SIDEBAR_MODULES);
  });

  it('notifies subscribers on save/toggle/reset and stops after unsubscribe', () => {
    const cb = vi.fn();
    const unsub = subscribeSidebarModules(cb);
    toggleSidebarModule('translate', true);
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ translate: true }));
    resetSidebarModules();
    expect(cb).toHaveBeenLastCalledWith(DEFAULT_SIDEBAR_MODULES);
    unsub();
    toggleSidebarModule('interview', true);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('ignores malformed persisted values', () => {
    StoreService.setPreference('tempo_sidebar_modules_v1', 'not-json{');
    expect(loadSidebarModules()).toEqual(DEFAULT_SIDEBAR_MODULES);
    StoreService.setPreference('tempo_sidebar_modules_v1', 42);
    expect(loadSidebarModules()).toEqual(DEFAULT_SIDEBAR_MODULES);
    StoreService.setPreference('tempo_sidebar_modules_v1', { notes: 'yes', stats: true, bogus: true });
    const loaded = loadSidebarModules();
    expect(loaded.notes).toBe(false);
    expect(loaded.stats).toBe(true);
    expect('bogus' in loaded).toBe(false);
  });

  it('accepts a JSON-string persisted value', () => {
    StoreService.setPreference('tempo_sidebar_modules_v1', '{"notes":true}');
    expect(loadSidebarModules().notes).toBe(true);
  });
});
