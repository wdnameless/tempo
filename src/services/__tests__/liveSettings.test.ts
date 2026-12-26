import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as coreApi from '@tauri-apps/api/core';
import { resetSettingsCacheForTesting, setPref } from '../settings';
import {
  loadLiveSettings,
  saveLiveSettings,
  parseMcpServers,
  applyBackendLiveSettingsSnapshot,
  DEFAULT_LIVE_SETTINGS,
  AI_PROVIDER_PRESETS,
  ESCALATION_PRESETS,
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
    vi.mocked(coreApi.invoke).mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd === 'live_settings_set') {
        const patch = ((args as { patch?: Record<string, unknown> } | undefined)?.patch) ?? {};
        return { ...patch, volume: 0.5 };
      }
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
    expect(s.overlayInvisibleToCapture).toBe(false);
    expect(s.speechRate).toBe(1);
  });

  it('persists speechRate and accepts backend self-config snapshots', async () => {
    const saved = await saveLiveSettings({ speechRate: 1.35 });
    expect(saved.speechRate).toBe(1.35);
    expect(coreApi.invoke).toHaveBeenCalledWith('live_settings_set', {
      patch: { speechRate: 1.35 },
    });
    expect(loadLiveSettings().speechRate).toBe(1.35);

    const synced = await applyBackendLiveSettingsSnapshot({ speechRate: 0.85 });
    expect(synced.speechRate).toBe(0.85);
    expect(loadLiveSettings().speechRate).toBe(0.85);

    const clamped = await saveLiveSettings({ speechRate: 9 });
    expect(clamped.speechRate).toBe(1.5);
  });

  it('persists the overlay screenshot-invisibility toggle', async () => {
    const saved = await saveLiveSettings({ overlayInvisibleToCapture: true });
    expect(saved.overlayInvisibleToCapture).toBe(true);
    expect(coreApi.invoke).toHaveBeenCalledWith('live_settings_set', {
      patch: { overlayInvisibleToCapture: true },
    });
    expect(loadLiveSettings().overlayInvisibleToCapture).toBe(true);
  });

  it('persists Turbo Mode (autoApprove) and syncs backend snapshots', async () => {
    expect(loadLiveSettings().autoApprove).toBe(false);
    const saved = await saveLiveSettings({ autoApprove: true });
    expect(saved.autoApprove).toBe(true);
    expect(coreApi.invoke).toHaveBeenCalledWith('live_settings_set', {
      patch: { autoApprove: true, accessLevel: 'full' },
    });
    expect(loadLiveSettings().autoApprove).toBe(true);

    const synced = await applyBackendLiveSettingsSnapshot({ autoApprove: false });
    expect(synced.autoApprove).toBe(false);
    expect(loadLiveSettings().autoApprove).toBe(false);
  });

  it('keeps PC access and auto approval together and fails closed on IPC errors', async () => {
    await saveLiveSettings({ accessLevel: 'full' });
    expect(loadLiveSettings().autoApprove).toBe(true);
    await saveLiveSettings({ accessLevel: 'ask' });
    expect(loadLiveSettings().autoApprove).toBe(false);
    vi.mocked(coreApi.invoke).mockRejectedValueOnce(new Error('ipc unavailable'));
    await expect(saveLiveSettings({ accessLevel: 'full' })).rejects.toThrow('ipc unavailable');
    expect(loadLiveSettings().accessLevel).toBe('ask');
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

  it('persists executor model routing and computer control optimization settings', async () => {
    const saved = await saveLiveSettings({
      executorMode: 'external',
      executorProvider: 'openai_compatible',
      executorBaseUrl: 'http://127.0.0.1:11434/v1',
      executorModel: 'qwen3-vl:2b-instruct',
      vadSilenceMs: 1100,
      frameDedup: true,
      postActionScreenshot: true,
      takeoverGuard: true,
      smoothMouse: true,
      parkWindowOnClick: false,
      ocrGrounding: true,
      fastLocalCommands: true,
    });
    expect(saved.executorMode).toBe('external');
    expect(saved.executorProvider).toBe('openai_compatible');
    expect(saved.executorBaseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(saved.executorModel).toBe('qwen3-vl:2b-instruct');
    expect(saved.vadSilenceMs).toBe(1100);
    expect(saved.smoothMouse).toBe(true);
    expect(saved.parkWindowOnClick).toBe(false);

    const reloaded = loadLiveSettings();
    expect(reloaded.executorMode).toBe('external');
    expect(reloaded.executorModel).toBe('qwen3-vl:2b-instruct');
    expect(reloaded.vadSilenceMs).toBe(1100);
    expect(reloaded.smoothMouse).toBe(true);
    expect(reloaded.parkWindowOnClick).toBe(false);
  });

  it('clamps vadSilenceMs and syncs executor fields from backend snapshots', async () => {
    const clampedLow = await saveLiveSettings({ vadSilenceMs: 20 });
    expect(clampedLow.vadSilenceMs).toBe(300);

    const synced = await applyBackendLiveSettingsSnapshot({
      executorMode: 'external',
      executorProvider: 'gemini',
      executorModel: 'gemini-2.5-flash',
      vadSilenceMs: 400,
      frameDedup: false,
      ocrGrounding: false,
    });
    expect(synced.executorMode).toBe('external');
    expect(synced.executorModel).toBe('gemini-2.5-flash');
    expect(synced.vadSilenceMs).toBe(400);
    expect(synced.frameDedup).toBe(false);
    expect(synced.ocrGrounding).toBe(false);
  });

  it('persists voiceTransport, coder role, speechGatedVision, globalEscapeStop, and Hindsight config', async () => {
    const saved = await saveLiveSettings({
      voiceTransport: 'local_stt',
      coderProvider: 'claude',
      coderModel: 'claude-sonnet-4-6',
      speechGatedVision: false,
      globalEscapeStop: false,
      customInstructions: 'Always run cargo clippy',
      hindsightEnabled: true,
      hindsightBaseUrl: 'http://127.0.0.1:8888',
      hindsightBankId: 'work-bank',
      hindsightAutoRecall: true,
      hindsightAutoRetain: false,
    });
    expect(saved.voiceTransport).toBe('local_stt');
    expect(saved.coderProvider).toBe('claude');
    expect(saved.coderModel).toBe('claude-sonnet-4-6');
    expect(saved.speechGatedVision).toBe(false);
    expect(saved.globalEscapeStop).toBe(false);
    expect(saved.customInstructions).toBe('Always run cargo clippy');
    expect(saved.hindsightEnabled).toBe(true);
    expect(saved.hindsightBankId).toBe('work-bank');
    expect(saved.hindsightAutoRetain).toBe(false);

    const reloaded = loadLiveSettings();
    expect(reloaded.voiceTransport).toBe('local_stt');
    expect(reloaded.hindsightEnabled).toBe(true);
    expect(reloaded.hindsightBankId).toBe('work-bank');
  });

  it('persists thinVoiceRouting and Tier 2 escalation model and exposes OpenCode Go presets', async () => {
    expect(AI_PROVIDER_PRESETS.some((p) => p.id === 'opencode-go' && p.baseUrl.includes('opencode.ai'))).toBe(true);
    expect(ESCALATION_PRESETS.some((p) => p.provider === 'gemini')).toBe(true);

    const saved = await saveLiveSettings({
      executorMode: 'external',
      executorProvider: 'openai_compatible',
      executorBaseUrl: 'https://opencode.ai/zen/go/v1',
      executorModel: 'deepseek-v4.1-flash',
      thinVoiceRouting: true,
      escalationProvider: 'openai_compatible',
      escalationBaseUrl: 'http://127.0.0.1:11434/v1',
      escalationModel: 'qwen3-vl:4b-instruct',
    });
    expect(saved.thinVoiceRouting).toBe(true);
    expect(saved.escalationProvider).toBe('openai_compatible');
    expect(saved.escalationModel).toBe('qwen3-vl:4b-instruct');

    const reloaded = loadLiveSettings();
    expect(reloaded.thinVoiceRouting).toBe(true);
    expect(reloaded.escalationBaseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(reloaded.escalationModel).toBe('qwen3-vl:4b-instruct');

    const synced = await applyBackendLiveSettingsSnapshot({
      thinVoiceRouting: false,
      escalationProvider: 'gemini',
      escalationModel: 'gemini-2.5-flash',
    });
    expect(synced.thinVoiceRouting).toBe(false);
    expect(synced.escalationProvider).toBe('gemini');
    expect(synced.escalationModel).toBe('gemini-2.5-flash');
  });
});
