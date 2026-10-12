import { describe, it, expect } from 'vitest';
import { parseVkLink, vkRefKey, buildVkAuthUrl } from '../auth';

describe('parseVkLink', () => {
  it('parses full audio URLs', () => {
    expect(parseVkLink('https://vk.com/audio-2000123456_123456789')).toEqual({
      ownerId: -2000123456, audioId: 123456789, accessHash: undefined,
    });
  });

  it('parses URLs with access hash', () => {
    expect(parseVkLink('https://vk.com/audio123_456_abcdef01')).toEqual({
      ownerId: 123, audioId: 456, accessHash: 'abcdef01',
    });
  });

  it('parses bare ids and rejects garbage', () => {
    expect(parseVkLink('audio-1_2')).toEqual({ ownerId: -1, audioId: 2, accessHash: undefined });
    expect(parseVkLink('not a link')).toBeNull();
    expect(parseVkLink('')).toBeNull();
  });
});

describe('vkRefKey', () => {
  it('roundtrips refs', () => {
    expect(vkRefKey({ ownerId: -1, audioId: 2 })).toBe('-1_2');
    expect(vkRefKey({ ownerId: 1, audioId: 2, accessHash: 'ab' })).toBe('1_2_ab');
  });
});

describe('buildVkAuthUrl', () => {
  it('requests audio+offline scopes', () => {
    const url = new URL(buildVkAuthUrl('12345'));
    expect(url.hostname).toBe('oauth.vk.com');
    expect(url.searchParams.get('client_id')).toBe('12345');
    expect(url.searchParams.get('scope')).toBe('audio,offline');
    expect(url.searchParams.get('response_type')).toBe('token');
  });
});
