import { invoke } from '@tauri-apps/api/core';

/** Parsed VK audio reference: owner_id + audio_id (+ optional access hash). */
export interface VkAudioRef {
  ownerId: number;
  audioId: number;
  accessHash?: string;
}

export interface VkTrack {
  ref: VkAudioRef;
  artist: string;
  title: string;
  duration: number;
  /** Direct stream URL (short-lived, per-user). */
  url: string;
}

/**
 * Parses VK audio links:
 * - https://vk.com/audio-2000123456_123456789
 * - https://vk.com/audio-2000123456_123456789_abcdef
 * - audio-2000123456_123456789
 */
export function parseVkLink(raw: string): VkAudioRef | null {
  const m = raw.trim().match(/(?:audio)?(-?\d+)_(\d+)(?:_([a-f0-9]+))?/i);
  if (!m) return null;
  const ownerId = Number(m[1]);
  const audioId = Number(m[2]);
  if (!Number.isInteger(ownerId) || !Number.isInteger(audioId)) return null;
  return { ownerId, audioId, accessHash: m[3] };
}

/** Canonical audio id for queue items: `owner_audio[_hash]`. */
export function vkRefKey(ref: VkAudioRef): string {
  return `${ref.ownerId}_${ref.audioId}${ref.accessHash ? `_${ref.accessHash}` : ''}`;
}

const API_VERSION = '5.199';

/** Resolves one track via official audio.getById. Token stays on device. */
export async function resolveVkTrack(token: string, ref: VkAudioRef): Promise<VkTrack> {
  const ids = vkRefKey(ref);
  const url = `https://api.vk.com/method/audio.getById?audios=${encodeURIComponent(ids)}&access_token=${encodeURIComponent(token)}&v=${API_VERSION}`;
  const res = await fetch(url);
  if (res.status === 429) throw new VkError('RATE_LIMITED', 'VK rate limit, retry later');
  if (!res.ok) throw new VkError('VK_DENIED', `VK HTTP ${res.status}`);
  const body = (await res.json()) as {
    response?: { artist: string; title: string; duration: number; url?: string }[];
    error?: { error_code: number; error_msg: string };
  };
  if (body.error) {
    const code = body.error.error_code;
    if (code === 6 || code === 9) throw new VkError('RATE_LIMITED', body.error.error_msg);
    if (code === 5) throw new VkError('TOKEN_INVALID', body.error.error_msg);
    if (code === 15 || code === 201) throw new VkError('NO_ACCESS', body.error.error_msg);
    throw new VkError('VK_DENIED', body.error.error_msg);
  }
  const [t] = body.response ?? [];
  if (!t?.url) throw new VkError('NO_ACCESS', 'no stream url (scope not granted or private)');
  return { ref, artist: t.artist, title: t.title, duration: t.duration, url: t.url };
}

export class VkError extends Error {
  constructor(
    readonly code: 'RATE_LIMITED' | 'TOKEN_INVALID' | 'NO_ACCESS' | 'VK_DENIED',
    message: string,
  ) {
    super(message);
    this.name = 'VkError';
  }
}

/** Builds the VK ID OAuth URL. User pastes back the token (manual code exchange, v1). */
export function buildVkAuthUrl(appId: string): string {
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: 'https://oauth.vk.com/blank.html',
    scope: 'audio,offline',
    response_type: 'token',
    display: 'page',
  });
  return `https://oauth.vk.com/authorize?${params.toString()}`;
}

export async function hasVkToken(): Promise<boolean> {
  try {
    return await invoke<boolean>('vk_token_has');
  } catch {
    return false;
  }
}

export async function saveVkToken(token: string): Promise<void> {
  await invoke('vk_token_set', { token });
}

export async function loadVkToken(): Promise<string | null> {
  try {
    return await invoke<string | null>('vk_token_get');
  } catch {
    return null;
  }
}
