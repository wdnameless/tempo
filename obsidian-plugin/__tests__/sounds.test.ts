import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOUND_PROFILE,
  resolveSoundProfile,
  SOUND_PROFILES,
} from '../src/sounds';

describe('sounds', () => {
  it('contains all seven Tempo sound profiles with exact cadence and notes', () => {
    const expected = ['gentle', 'chime', 'arpeggio', 'bell', 'radar', 'energetic', 'beep'];
    for (const id of expected) {
      expect(SOUND_PROFILES[id]).toBeDefined();
      expect(SOUND_PROFILES[id].id).toBe(id);
      expect(SOUND_PROFILES[id].cadence).toBeGreaterThan(0);
      expect(SOUND_PROFILES[id].notes.length).toBeGreaterThan(0);
    }

    // Specific note checks matching src-tauri/src/alarm_sound.rs
    // gentle: 587.33Hz and 880Hz, cadence 3.5s
    expect(SOUND_PROFILES.gentle.cadence).toBe(3.5);
    expect(SOUND_PROFILES.gentle.notes[0].freq).toBe(587.33);
    expect(SOUND_PROFILES.gentle.notes[1].freq).toBe(880.0);

    // beep: 1000Hz pulses, cadence 3.0s
    expect(SOUND_PROFILES.beep.cadence).toBe(3.0);
    expect(SOUND_PROFILES.beep.notes[0].freq).toBe(1000.0);

    // radar: 520Hz and 700Hz, cadence 2.5s
    expect(SOUND_PROFILES.radar.cadence).toBe(2.5);
    expect(SOUND_PROFILES.radar.notes[0].freq).toBe(520.0);
    expect(SOUND_PROFILES.radar.notes[1].freq).toBe(700.0);
  });

  it('resolves known profiles without fallback', () => {
    const res = resolveSoundProfile('chime');
    expect(res.fallback).toBe(false);
    expect(res.profile.id).toBe('chime');
  });

  it('falls back to default profile when given an unknown profile or path and reports reason', () => {
    const unknownPath = '/Users/tempo/custom-sounds/foghorn.mp3';
    const res = resolveSoundProfile(unknownPath);

    expect(res.fallback).toBe(true);
    expect(res.profile.id).toBe(DEFAULT_SOUND_PROFILE);
    expect(res.reason).toContain('Unknown sound profile');
    expect(res.reason).toContain(unknownPath);
  });
});
