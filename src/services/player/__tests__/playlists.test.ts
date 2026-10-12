import { describe, it, expect, beforeEach } from 'vitest';
import { resetSettingsCacheForTesting } from '../../settings';
import {
  loadPlaylists, savePlaylists, newPlaylist, loadQueue, saveQueue, loadLastPos, saveLastPos,
} from '../playlists';

beforeEach(() => resetSettingsCacheForTesting());

describe('playlists persistence', () => {
  it('roundtrips playlists CRUD', async () => {
    expect(loadPlaylists()).toEqual([]);
    const pl = newPlaylist('  Mix  ');
    expect(pl.name).toBe('Mix');
    await savePlaylists([{ ...pl, trackIds: ['a', 'b'] }]);
    const loaded = loadPlaylists();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].trackIds).toEqual(['a', 'b']);
    await savePlaylists([]);
    expect(loadPlaylists()).toEqual([]);
  });

  it('newPlaylist falls back on blank names', () => {
    expect(newPlaylist('   ').name).toBe('Untitled');
  });

  it('roundtrips queue and last positions', async () => {
    expect(loadQueue()).toBeNull();
    await saveQueue({ items: [{ id: 'a', name: 'a', src: 's', mime: 'm' }], currentIndex: 0 });
    expect(loadQueue()?.items).toHaveLength(1);
    expect(loadLastPos()).toEqual({});
    await saveLastPos('a', 42.5);
    expect(loadLastPos()).toEqual({ a: 42.5 });
  });
});
