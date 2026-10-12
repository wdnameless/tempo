import { getPref, setPref } from '../settings';
import type { Track } from './queue';

export interface Playlist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
}

export interface PersistedQueue {
  items: Track[];
  currentIndex: number;
}

const K_PLAYLISTS = 'player.playlists';
const K_QUEUE = 'player.queue';
const K_LASTPOS = 'player.lastPos';
const K_LIBRARY = 'player.library';

export function loadPlaylists(): Playlist[] {
  return getPref<Playlist[]>(K_PLAYLISTS, []);
}

export async function savePlaylists(lists: Playlist[]): Promise<void> {
  await setPref(K_PLAYLISTS, lists);
}

export function newPlaylist(name: string): Playlist {
  const clean = name.trim() || 'Untitled';
  return { id: `pl-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: clean, trackIds: [], createdAt: Date.now() };
}

export function loadQueue(): PersistedQueue | null {
  return getPref<PersistedQueue | null>(K_QUEUE, null);
}

export async function saveQueue(q: PersistedQueue): Promise<void> {
  await setPref(K_QUEUE, q);
}

export function loadLastPos(): Record<string, number> {
  return getPref<Record<string, number>>(K_LASTPOS, {});
}

export async function saveLastPos(trackId: string, seconds: number): Promise<void> {
  const all = loadLastPos();
  all[trackId] = seconds;
  await setPref(K_LASTPOS, all);
}

/** All tracks ever imported; playlists reference these by id. */
export function loadLibrary(): Track[] {
  return getPref<Track[]>(K_LIBRARY, []);
}

export async function saveLibrary(tracks: Track[]): Promise<void> {
  await setPref(K_LIBRARY, tracks);
}
