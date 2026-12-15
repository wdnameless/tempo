import { describe, it, expect, beforeEach, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  detectMediaKind,
  getAlarmMedia,
  isLocalAlarmMediaPath,
  parseScheduleLocally,
  resolveAlarmMediaSrc,
  setAlarmMedia,
} from '../alarmMedia';
import * as platform from '../platform';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: vi.fn((p: string) => `tempo-media://localhost/${p}`),
  invoke: vi.fn(),
}));

describe('alarmMedia service', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.spyOn(platform, 'isTauri').mockReturnValue(false);
  });

  it('detects image, gif, and video extensions accurately', () => {
    expect(detectMediaKind('C:\\pics\\morning.png')).toBe('image');
    expect(detectMediaKind('https://example.com/party.gif?v=2')).toBe('gif');
    expect(detectMediaKind('D:\\clips\\stretch.mp4')).toBe('video');
    expect(detectMediaKind('workout.webm')).toBe('video');
    expect(isLocalAlarmMediaPath('D:\\data\\assets\\alarms\\wake.gif')).toBe(true);
    expect(isLocalAlarmMediaPath('https://example.com/party.gif')).toBe(false);
  });

  it('persists and clears per-alarm media attachments', () => {
    expect(getAlarmMedia('a1')).toBeNull();
    setAlarmMedia('a1', {
      src: 'https://example.com/demo.gif',
      kind: 'gif',
      name: 'demo.gif',
    });
    expect(getAlarmMedia('a1')).toEqual({
      src: 'https://example.com/demo.gif',
      kind: 'gif',
      name: 'demo.gif',
    });
    expect(resolveAlarmMediaSrc('https://example.com/demo.gif')).toBe('https://example.com/demo.gif');

    setAlarmMedia('a1', null);
    expect(getAlarmMedia('a1')).toBeNull();
  });

  it('deletes unreferenced local media files on Tauri when alarm is deleted or media replaced', async () => {
    vi.spyOn(platform, 'isTauri').mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue(true);

    setAlarmMedia('a1', {
      src: 'D:\\Tempo\\data\\assets\\alarms\\morning.gif',
      kind: 'gif',
      name: 'morning.gif',
    });
    // Replacing with a new file cleans up the previous unreferenced local file.
    setAlarmMedia('a1', {
      src: 'D:\\Tempo\\data\\assets\\alarms\\night.mp4',
      kind: 'video',
      name: 'night.mp4',
    });
    expect(invoke).toHaveBeenCalledWith('delete_alarm_media_file', {
      path: 'D:\\Tempo\\data\\assets\\alarms\\morning.gif',
    });

    vi.mocked(invoke).mockClear();
    const deleted = await setAlarmMedia('a1', null);
    expect(deleted).toBe(true);
    expect(getAlarmMedia('a1')).toBeNull();
    expect(invoke).toHaveBeenCalledWith('delete_alarm_media_file', {
      path: 'D:\\Tempo\\data\\assets\\alarms\\night.mp4',
    });
  });

  it('does not delete a local file still referenced by another alarm', async () => {
    vi.spyOn(platform, 'isTauri').mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue(true);

    const shared = {
      src: 'D:\\Tempo\\data\\assets\\alarms\\shared.png',
      kind: 'image' as const,
      name: 'shared.png',
    };
    await setAlarmMedia('a1', { ...shared, src: 'd:/tempo/data/assets/alarms/shared.png' });
    setAlarmMedia('a2', shared);

    const deleted = await setAlarmMedia('a1', null);
    expect(deleted).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(getAlarmMedia('a2')).toEqual(shared);
  });

  it('never sends URLs, relative paths or unreadable metadata to file cleanup', async () => {
    vi.spyOn(platform, 'isTauri').mockReturnValue(true);
    for (const src of ['https://example.com/pic.gif', 'pic.gif', 'data:image/gif;base64,abc', 'blob:abc']) {
      await setAlarmMedia('a1', { src, kind: 'gif' });
      await setAlarmMedia('a1', null);
      expect(getAlarmMedia('a1')).toBeNull();
    }
    window.localStorage.setItem('tempo_alarm_media_v1', '{');
    await setAlarmMedia('a1', null);
    expect(window.localStorage.getItem('tempo_alarm_media_v1')).toBe('{');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('keeps the previous file when persisting a replacement fails', async () => {
    vi.spyOn(platform, 'isTauri').mockReturnValue(true);
    const previous = { src: '/data/assets/alarms/keep.gif', kind: 'gif' as const };
    await setAlarmMedia('a1', previous);
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });
    try {
      await setAlarmMedia('a1', { src: '/data/assets/alarms/new.png', kind: 'image' });
      expect(getAlarmMedia('a1')).toEqual(previous);
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('parses natural-language task descriptions into structured alarm drafts', () => {
    const drafts = parseScheduleLocally(
      'в 08:30 утренняя зарядка каждый день; в 10:00 созвон с командой по будням; 18:45 подвести итоги дня',
    );
    expect(drafts).toHaveLength(3);
    expect(drafts[0]).toMatchObject({ time: '08:30', repeat: 'daily' });
    expect(drafts[0].label).toContain('утренняя зарядка');
    expect(drafts[1]).toMatchObject({ time: '10:00', repeat: 'days', days: [1, 2, 3, 4, 5] });
    expect(drafts[2]).toMatchObject({ time: '18:45', repeat: 'once' });
  });
});
