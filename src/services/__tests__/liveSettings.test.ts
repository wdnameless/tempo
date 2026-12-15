import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as coreApi from '@tauri-apps/api/core';
import { resetSettingsCacheForTesting, setPref } from '../settings';
import {
  loadLiveSettings,
  saveLiveSettings,
  parseMcpServers,
  applyBackendLiveSettingsSnapshot,
  DEFAULT_LIVE_SETTINGS,
} from '../liveSettings';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => undefined),
}));

vi.mock('../platform', () => ({
  isTauri: vi.fn(() => true),
}));

describe('parseMcpServers', () => {
  it('keeps valid entries, drops incomplete/duplicate/non-string args', () => {
    const out = parseMcpServers(
      [
        { name: ' fs ', program: ' node ', args: ['a.js', 42, 'b'] },
        { name: 'fs', program: 'other', args: [] },
        { name: '', program: 'x', args: [] },
        { name: 'y', program: ' ', args: [] },
        null,
        'nope',
      ],
      [],
    );
    expect(out).toEqual([{ name: 'fs', program: 'node', args: ['a.js', 'b'] }]);
  });

  it('falls back for non-array input', () => {
    const fb = [{ name: 'a', program: 'p', args: [] }];
    expect(parseMcpServers(undefined, fb)).toBe(fb);
    expect(parseMcpServers({}, fb)).toBe(fb);
  });

  it('preserves optional cwd, env, and readOnlyTools when present', () => {
    const out = parseMcpServers(
      [
        {
          name: 'git',
          program: 'uvx',
          args: ['mcp-server-git'],
          cwd: ' D:/WORK/TEMPO ',
          env: { PYTHONUTF8: '1', bad: 123 },
          readOnlyTools: ['git_status', ' ', 99, 'git_diff'],
        },
      ],
      [],
    );
    expect(out).toEqual([
      {
        name: 'git',
        program: 'uvx',
        args: ['mcp-server-git'],
        cwd: 'D:/WORK/TEMPO',
        env: { PYTHONUTF8: '1' },
        readOnlyTools: ['git_status', 'git_diff'],
      },
    ]);
  });
});

describe('liveSettings mcpServers persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSettingsCacheForTesting();
    vi.mocked(coreApi.invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'live_settings_set') return { volume: 0.5 };
      return undefined;
    });
  });

  it('defaults to an empty fleet and no stale hotkey field', () => {
    const s = loadLiveSettings();
    expect(s.mcpServers).toEqual([]);
    expect('hotkey' in s).toBe(false);
    expect('hotkey' in DEFAULT_LIVE_SETTINGS).toBe(false);
    // No settings-level vision default: screen grants are per-session only.
    expect('visionDefault' in s).toBe(false);
    expect('visionDefault' in DEFAULT_LIVE_SETTINGS).toBe(false);
  });

  it('forwards the normalized fleet and persists it on success', async () => {
    const saved = await saveLiveSettings({
      mcpServers: [{ name: ' fs ', program: 'node', args: ['kill.js'] }],
    });
    expect(saved.mcpServers).toEqual([{ name: 'fs', program: 'node', args: ['kill.js'] }]);
    // Backend returns `volume`, not `agentVolume`: gain follows it when the patch did not set it.
    expect(saved.agentVolume).toBe(0.5);
    expect(coreApi.invoke).toHaveBeenCalledWith('live_settings_set', {
      patch: { mcpServers: [{ name: 'fs', program: 'node', args: ['kill.js'] }] },
    });
    expect(loadLiveSettings().mcpServers).toEqual([{ name: 'fs', program: 'node', args: ['kill.js'] }]);
  });

  it('does not persist and surfaces the error when the backend rejects the fleet', async () => {
    vi.mocked(coreApi.invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'live_settings_set') throw 'mcp_fleet_locked_while_active';
      return undefined;
    });
    await expect(
      saveLiveSettings({ mcpServers: [{ name: 'fs', program: 'node', args: [] }] }),
    ).rejects.toBe('mcp_fleet_locked_while_active');
    expect(loadLiveSettings().mcpServers).toEqual([]);
  });

  it('loads a persisted fleet from prefs', async () => {
    await setPref('tempo_live_mcp_servers', [{ name: 'gh', program: 'gh-mcp', args: [] }]);
    expect(loadLiveSettings().mcpServers).toEqual([{ name: 'gh', program: 'gh-mcp', args: [] }]);
  });

  it('persists backend self-config snapshots without bouncing live_settings_set', async () => {
    const synced = await applyBackendLiveSettingsSnapshot({
      voice: 'Kore',
      accessLevel: 'full',
      volume: 1.2,
      mcpServers: [{ name: 'git', program: 'uvx', args: ['mcp-server-git'], readOnlyTools: ['git_status'] }],
    });
    expect(synced.voice).toBe('Kore');
    expect(synced.accessLevel).toBe('full');
    expect(synced.agentVolume).toBe(1.2);
    expect(synced.mcpServers).toEqual([
      { name: 'git', program: 'uvx', args: ['mcp-server-git'], readOnlyTools: ['git_status'] },
    ]);
    expect(coreApi.invoke).not.toHaveBeenCalledWith('live_settings_set', expect.anything());
    expect(loadLiveSettings().voice).toBe('Kore');
    expect(loadLiveSettings().mcpServers[0].name).toBe('git');
  });
});
