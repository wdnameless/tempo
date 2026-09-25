import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SOUND_PROFILE,
  describeSound,
  type Melody,
  resolveSoundProfile,
  SOUND_PROFILES,
  SoundPlayer,
} from '../src/sounds';

function createMockAudioContext() {
  const oscCalls: Array<{ freq: number; time: number }> = [];
  const bufferSourceCalls: Array<{ buffer: unknown; loop: boolean }> = [];
  let decodeShouldFail = false;

  const ctx = {
    state: 'running',
    currentTime: 10,
    destination: {},
    resume: async () => {},
    createGain: () => ({
      gain: {
        setValueAtTime: () => {},
        linearRampToValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      connect: () => {},
    }),
    createOscillator: () => {
      return {
        type: 'sine',
        frequency: {
          setValueAtTime: (val: number, time: number) => {
            oscCalls.push({ freq: val, time });
          },
        },
        connect: () => {},
        start: () => {},
        stop: () => {},
      };
    },
    createBufferSource: () => {
      const node = {
        buffer: null as unknown,
        loop: false,
        connect: () => {},
        start: () => {
          bufferSourceCalls.push({ buffer: node.buffer, loop: node.loop });
        },
        stop: () => {},
        disconnect: () => {},
      };
      return node;
    },
    decodeAudioData: (
      data: ArrayBuffer,
      success?: (b: unknown) => void,
      error?: (err: unknown) => void,
    ) => {
      if (decodeShouldFail) {
        const err = new Error('Corrupt audio data');
        if (error) error(err);
        return Promise.reject(err);
      }
      const fakeBuffer = { length: data.byteLength, sampleRate: 44100 };
      if (success) success(fakeBuffer);
      return Promise.resolve(fakeBuffer);
    },
    get oscCalls() {
      return oscCalls;
    },
    get bufferSourceCalls() {
      return bufferSourceCalls;
    },
    setFailDecode: (val: boolean) => {
      decodeShouldFail = val;
    },
  };

  return ctx as unknown as AudioContext & {
    oscCalls: Array<{ freq: number; time: number }>;
    bufferSourceCalls: Array<{ buffer: unknown; loop: boolean }>;
    setFailDecode: (val: boolean) => void;
  };
}

describe('sounds', () => {
  it('contains all seven Tempo sound profiles with exact cadence and notes', () => {
    const expected = ['gentle', 'chime', 'arpeggio', 'bell', 'radar', 'energetic', 'beep'];
    for (const id of expected) {
      expect(SOUND_PROFILES[id]).toBeDefined();
      expect(SOUND_PROFILES[id].id).toBe(id);
      expect(SOUND_PROFILES[id].cadence).toBeGreaterThan(0);
      expect(SOUND_PROFILES[id].notes.length).toBeGreaterThan(0);
    }

    expect(SOUND_PROFILES.gentle.cadence).toBe(3.5);
    expect(SOUND_PROFILES.gentle.notes[0].freq).toBe(587.33);
    expect(SOUND_PROFILES.gentle.notes[1].freq).toBe(880.0);

    expect(SOUND_PROFILES.beep.cadence).toBe(3.0);
    expect(SOUND_PROFILES.beep.notes[0].freq).toBe(1000.0);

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

  describe('describeSound', () => {
    const melodies: Record<string, Melody> = {
      morning: {
        id: 'morning',
        name: 'Morning Tune',
        notes: [{ freq: 440, durationSecs: 0.5 }],
        cadence: 2.0,
      },
    };

    it('resolves built-in profile strings', () => {
      const desc = describeSound('chime', { melodies, defaultSound: 'beep' });
      expect(desc).toEqual({ kind: 'profile', ref: 'chime' });
    });

    it('resolves default keyword to defaultSound profile', () => {
      const desc = describeSound('default', { melodies, defaultSound: 'bell' });
      expect(desc).toEqual({ kind: 'profile', ref: 'bell' });
    });

    it('resolves melody reference with melody: prefix or by id', () => {
      const desc1 = describeSound('melody:morning', { melodies, defaultSound: 'beep' });
      expect(desc1).toEqual({ kind: 'melody', ref: 'morning' });

      const desc2 = describeSound('morning', { melodies, defaultSound: 'beep' });
      expect(desc2).toEqual({ kind: 'melody', ref: 'morning' });
    });

    it('resolves audio files with slash or file extension', () => {
      const desc1 = describeSound('audio/alarm.mp3', { melodies, defaultSound: 'beep' });
      expect(desc1).toEqual({ kind: 'file', ref: 'audio/alarm.mp3' });

      const desc2 = describeSound('ring.wav', { melodies, defaultSound: 'beep' });
      expect(desc2).toEqual({ kind: 'file', ref: 'ring.wav' });
    });
  });

  describe('SoundPlayer custom sounds and fallback handling', () => {
    it('a melody plays the notes it was given', async () => {
      const mockCtx = createMockAudioContext();
      const player = new SoundPlayer(() => mockCtx);

      const testMelody: Melody = {
        id: 'tri-tone',
        name: 'Tri-Tone',
        notes: [
          { freq: 440, durationSecs: 0.2 },
          { freq: 554.37, durationSecs: 0.25 },
          { freq: 659.25, durationSecs: 0.3 },
        ],
        cadence: 2.5,
      };

      const result = await player.playSource({ kind: 'melody', melody: testMelody }, 0.8);
      expect(result.fallback).toBe(false);
      expect(result.playedProfile).toBe('Tri-Tone');

      // Assert oscillator was given the exact notes
      expect(mockCtx.oscCalls.length).toBe(3);
      expect(mockCtx.oscCalls[0].freq).toBe(440);
      expect(mockCtx.oscCalls[1].freq).toBe(554.37);
      expect(mockCtx.oscCalls[2].freq).toBe(659.25);

      player.stop();
      expect(player.playing).toBe(false);
    });

    it('a missing/undecodable file falls back with a reason', async () => {
      const mockCtx = createMockAudioContext();
      mockCtx.setFailDecode(true);
      const player = new SoundPlayer(() => mockCtx);

      // 1. Undecodable binary data
      const corruptData = new Uint8Array([1, 2, 3, 4]).buffer;
      const resUndecodable = await player.playSource(
        { kind: 'file', data: corruptData, ext: 'mp3' },
        0.5,
        'beep',
      );

      expect(resUndecodable.fallback).toBe(true);
      expect(resUndecodable.playedProfile).toBe('beep');
      expect(resUndecodable.reason).toContain('Failed to decode audio file');
      player.stop();

      // 2. Missing file via playAlarm (readFile returns null)
      const resMissing = await player.playAlarm('missing-sound.mp3', {
        volume: 0.5,
        defaultSound: 'beep',
        melodies: {},
        readFile: async () => null,
      });

      expect(resMissing.fallback).toBe(true);
      expect(resMissing.playedProfile).toBe('beep');
      expect(resMissing.reason).toContain('Audio file not found or empty');
      player.stop();

      // 3. Missing melody via playAlarm
      const resMissingMelody = await player.playAlarm('melody:unknown_melody', {
        volume: 0.5,
        defaultSound: 'beep',
        melodies: {},
      });

      expect(resMissingMelody.fallback).toBe(true);
      expect(resMissingMelody.playedProfile).toBe('beep');
      expect(resMissingMelody.reason).toContain('not found in custom sounds');
      player.stop();
    });

    it('R17: reading a vault audio file only reads data and leaves bytes/mtime unchanged', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tempo-sound-test-'));
      const testFilePath = path.join(tempDir, 'alarm.mp3');
      const initialBytes = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20]);
      fs.writeFileSync(testFilePath, initialBytes);

      const beforeStat = fs.statSync(testFilePath);
      const beforeBytes = fs.readFileSync(testFilePath);

      const mockCtx = createMockAudioContext();
      const player = new SoundPlayer(() => mockCtx);

      // Emulate vault binary reader
      const vaultFileReader = async (filePath: string) => {
        const full = path.join(tempDir, filePath);
        if (!fs.existsSync(full)) return null;
        const b = fs.readFileSync(full);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      };

      const result = await player.playAlarm('alarm.mp3', {
        volume: 0.5,
        defaultSound: 'beep',
        melodies: {},
        readFile: vaultFileReader,
      });

      expect(result.fallback).toBe(false);
      player.stop();

      const afterStat = fs.statSync(testFilePath);
      const afterBytes = fs.readFileSync(testFilePath);

      // Assert bytes and mtime are 100% untouched
      expect(afterBytes.equals(beforeBytes)).toBe(true);
      expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
      expect(afterStat.size).toBe(beforeStat.size);

      // Cleanup
      fs.unlinkSync(testFilePath);
      fs.rmdirSync(tempDir);
    });
  });
});
