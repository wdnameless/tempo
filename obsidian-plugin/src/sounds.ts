import { isBuiltinSound, MELODY_PREFIX } from './model';

export interface MelodyNote {
  freq: number; // freq 40..8000
  durationSecs: number; // duration 0.05..5
}

export interface Melody {
  id: string;
  name: string;
  notes: MelodyNote[];
  cadence: number;
}

export type SoundSource =
  | { kind: 'profile'; id: string }
  | { kind: 'melody'; melody: Melody }
  | { kind: 'file'; data: ArrayBuffer; ext: string };

/** Разбирает строку из alarm.sound в источник. Файл читает вызывающий (нужен vault). */
export function describeSound(
  sound: string,
  ctx: {
    melodies: Record<string, Melody>;
    defaultSound: string;
  },
): { kind: 'profile' | 'melody' | 'file'; ref: string } {
  let target = (sound || '').trim();
  if (!target || target === 'default') {
    target = (ctx.defaultSound || DEFAULT_SOUND_PROFILE).trim();
    if (!target || target === 'default') {
      target = DEFAULT_SOUND_PROFILE;
    }
  }

  if (target.startsWith(MELODY_PREFIX)) {
    return { kind: 'melody', ref: target.slice(MELODY_PREFIX.length) };
  }

  if (ctx.melodies && target in ctx.melodies) {
    return { kind: 'melody', ref: target };
  }

  if (isBuiltinSound(target) || target.toLowerCase() in SOUND_PROFILES) {
    return { kind: 'profile', ref: target.toLowerCase() };
  }

  if (target.includes('/') || target.includes('\\') || /\.[a-zA-Z0-9]+$/.test(target)) {
    return { kind: 'file', ref: target };
  }

  return { kind: 'profile', ref: target };
}

export interface Harmonic {
  ratio: number;
  weight: number;
  decayMult: number;
}

export interface NoteSpec {
  freq: number;
  startSecs: number;
  durationSecs: number;
  harmonics: Harmonic[];
}

export interface SoundProfile {
  id: string;
  label: string;
  cadence: number; // seconds between loop iterations
  notes: NoteSpec[];
}

export const WARM_CHIME_HARMONICS: Harmonic[] = [
  { ratio: 1.0, weight: 0.65, decayMult: 1.0 },
  { ratio: 2.0, weight: 0.25, decayMult: 1.6 },
  { ratio: 3.0, weight: 0.1, decayMult: 2.2 },
];

export const BELL_HARMONICS: Harmonic[] = [
  { ratio: 1.0, weight: 0.5, decayMult: 0.9 },
  { ratio: 1.5, weight: 0.22, decayMult: 1.4 },
  { ratio: 2.0, weight: 0.18, decayMult: 1.8 },
  { ratio: 2.76, weight: 0.1, decayMult: 2.5 },
];

export const GENTLE_HARMONICS: Harmonic[] = [
  { ratio: 1.0, weight: 0.75, decayMult: 1.0 },
  { ratio: 2.0, weight: 0.2, decayMult: 1.8 },
  { ratio: 3.0, weight: 0.05, decayMult: 2.5 },
];

export const PULSE_HARMONICS: Harmonic[] = [
  { ratio: 1.0, weight: 0.85, decayMult: 1.0 },
  { ratio: 2.0, weight: 0.15, decayMult: 2.0 },
];

export const SOUND_PROFILES: Record<string, SoundProfile> = {
  gentle: {
    id: 'gentle',
    label: 'Gentle Chime',
    cadence: 3.5,
    notes: [
      { freq: 587.33, startSecs: 0.0, durationSecs: 0.9, harmonics: WARM_CHIME_HARMONICS },
      { freq: 880.0, startSecs: 0.35, durationSecs: 1.1, harmonics: WARM_CHIME_HARMONICS },
    ],
  },
  chime: {
    id: 'chime',
    label: 'Soft Bell',
    cadence: 3.2,
    notes: [
      { freq: 659.25, startSecs: 0.0, durationSecs: 0.8, harmonics: BELL_HARMONICS },
      { freq: 830.61, startSecs: 0.22, durationSecs: 0.8, harmonics: BELL_HARMONICS },
      { freq: 987.77, startSecs: 0.44, durationSecs: 1.2, harmonics: BELL_HARMONICS },
    ],
  },
  arpeggio: {
    id: 'arpeggio',
    label: 'Rising Arpeggio',
    cadence: 3.0,
    notes: [
      { freq: 523.25, startSecs: 0.0, durationSecs: 0.6, harmonics: GENTLE_HARMONICS },
      { freq: 659.25, startSecs: 0.16, durationSecs: 0.6, harmonics: GENTLE_HARMONICS },
      { freq: 783.99, startSecs: 0.32, durationSecs: 0.6, harmonics: GENTLE_HARMONICS },
      { freq: 987.77, startSecs: 0.48, durationSecs: 0.7, harmonics: GENTLE_HARMONICS },
      { freq: 1046.5, startSecs: 0.64, durationSecs: 1.1, harmonics: GENTLE_HARMONICS },
    ],
  },
  bell: {
    id: 'bell',
    label: 'Singing Bell',
    cadence: 3.8,
    notes: [
      { freq: 523.25, startSecs: 0.0, durationSecs: 1.6, harmonics: BELL_HARMONICS },
      { freq: 783.99, startSecs: 0.4, durationSecs: 2.0, harmonics: BELL_HARMONICS },
    ],
  },
  radar: {
    id: 'radar',
    label: 'Radar',
    cadence: 2.5,
    notes: [
      { freq: 520.0, startSecs: 0.0, durationSecs: 0.35, harmonics: PULSE_HARMONICS },
      { freq: 700.0, startSecs: 0.18, durationSecs: 0.35, harmonics: PULSE_HARMONICS },
      { freq: 520.0, startSecs: 0.36, durationSecs: 0.5, harmonics: PULSE_HARMONICS },
    ],
  },
  energetic: {
    id: 'energetic',
    label: 'Energetic',
    cadence: 2.2,
    notes: [
      { freq: 880.0, startSecs: 0.0, durationSecs: 0.25, harmonics: WARM_CHIME_HARMONICS },
      { freq: 1100.0, startSecs: 0.15, durationSecs: 0.25, harmonics: WARM_CHIME_HARMONICS },
      { freq: 1320.0, startSecs: 0.3, durationSecs: 0.25, harmonics: WARM_CHIME_HARMONICS },
      { freq: 1760.0, startSecs: 0.45, durationSecs: 0.5, harmonics: WARM_CHIME_HARMONICS },
    ],
  },
  beep: {
    id: 'beep',
    label: 'Clean Beep',
    cadence: 3.0,
    notes: [
      { freq: 1000.0, startSecs: 0.0, durationSecs: 0.2, harmonics: PULSE_HARMONICS },
      { freq: 1000.0, startSecs: 0.28, durationSecs: 0.2, harmonics: PULSE_HARMONICS },
      { freq: 1000.0, startSecs: 0.56, durationSecs: 0.25, harmonics: PULSE_HARMONICS },
    ],
  },
};

export const DEFAULT_SOUND_PROFILE = 'beep';

export function resolveSoundProfile(
  profileId: string | null | undefined,
  fallbackId: string = DEFAULT_SOUND_PROFILE,
): { profile: SoundProfile; fallback: boolean; reason?: string } {
  const target = (profileId || '').trim().toLowerCase();
  if (target in SOUND_PROFILES) {
    return { profile: SOUND_PROFILES[target], fallback: false };
  }

  const safeFallback = fallbackId in SOUND_PROFILES ? fallbackId : DEFAULT_SOUND_PROFILE;
  return {
    profile: SOUND_PROFILES[safeFallback],
    fallback: true,
    reason: `Unknown sound profile "${String(profileId)}", falling back to "${safeFallback}"`,
  };
}

export type TimeoutHandle = ReturnType<typeof setTimeout>;

export class SoundPlayer {
  private audioCtx: AudioContext | null = null;
  private loopTimer: TimeoutHandle | null = null;
  private isPlaying = false;
  private currentGeneration = 0;
  private currentSourceNode: AudioBufferSourceNode | null = null;

  constructor(private contextFactory?: () => AudioContext) {}

  private getContext(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    if (this.contextFactory) {
      this.audioCtx = this.contextFactory();
      return this.audioCtx;
    }
    if (typeof window === 'undefined') return null;

    if ('AudioContext' in window && window.AudioContext) {
      this.audioCtx = new window.AudioContext();
      return this.audioCtx;
    }

    // SAFETY: Older webkit browsers expose webkitAudioContext on the global window.
    const winWithWebkit = window as unknown as { webkitAudioContext?: typeof AudioContext };
    if (winWithWebkit.webkitAudioContext) {
      this.audioCtx = new winWithWebkit.webkitAudioContext();
      return this.audioCtx;
    }
    return null;
  }

  private async preparePlayback(
    volume: number,
  ): Promise<{ ctx: AudioContext; gen: number; clampedVolume: number } | null> {
    this.stop();
    const ctx = this.getContext();
    if (!ctx) return null;

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // audio resume blocked by autoplay policy
      }
    }

    this.isPlaying = true;
    const gen = ++this.currentGeneration;
    const clampedVolume = Math.min(Math.max(volume, 0), 1);
    return { ctx, gen, clampedVolume };
  }

  async play(
    profileId: string,
    volume: number = 0.5,
    fallbackId: string = DEFAULT_SOUND_PROFILE,
  ): Promise<{ playedProfile: string; fallback: boolean; reason?: string }> {
    return this.playSource({ kind: 'profile', id: profileId }, volume, fallbackId);
  }

  async playSource(
    source: SoundSource,
    volume: number = 0.5,
    fallbackId: string = DEFAULT_SOUND_PROFILE,
  ): Promise<{ playedProfile: string; fallback: boolean; reason?: string }> {
    if (source.kind === 'profile') {
      const resolution = resolveSoundProfile(source.id, fallbackId);
      const profile = resolution.profile;
      const prep = await this.preparePlayback(volume);
      if (!prep) {
        return {
          playedProfile: profile.id,
          fallback: resolution.fallback,
          reason: resolution.reason || 'AudioContext unavailable in this environment',
        };
      }

      const { ctx, gen, clampedVolume } = prep;
      const playIteration = () => {
        if (!this.isPlaying || this.currentGeneration !== gen) return;
        const now = ctx.currentTime;
        for (const note of profile.notes) {
          const noteStart = now + note.startSecs;
          for (const h of note.harmonics) {
            try {
              const osc = ctx.createOscillator();
              const gain = ctx.createGain();
              osc.type = 'sine';
              osc.frequency.setValueAtTime(note.freq * h.ratio, noteStart);

              const peak = clampedVolume * h.weight;
              const decayDuration = Math.max(0.05, note.durationSecs / h.decayMult);

              gain.gain.setValueAtTime(0.0001, noteStart);
              gain.gain.linearRampToValueAtTime(peak, noteStart + 0.015);
              gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + decayDuration);

              osc.connect(gain);
              gain.connect(ctx.destination);

              osc.start(noteStart);
              osc.stop(noteStart + decayDuration + 0.05);
            } catch {
              // Context stopped or audio error
            }
          }
        }
        this.loopTimer = setTimeout(playIteration, profile.cadence * 1000);
      };

      playIteration();
      return {
        playedProfile: profile.id,
        fallback: resolution.fallback,
        reason: resolution.reason,
      };
    }

    if (source.kind === 'melody') {
      if (
        !source.melody ||
        !Array.isArray(source.melody.notes) ||
        source.melody.notes.length === 0
      ) {
        const fb = await this.play(fallbackId, volume, fallbackId);
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: 'Melody has no notes',
        };
      }

      const prep = await this.preparePlayback(volume);
      if (!prep) {
        return {
          playedProfile: source.melody.name || source.melody.id,
          fallback: false,
          reason: 'AudioContext unavailable in this environment',
        };
      }

      const { ctx, gen, clampedVolume } = prep;
      const melody = source.melody;
      const playIteration = () => {
        if (!this.isPlaying || this.currentGeneration !== gen) return;
        const now = ctx.currentTime;
        let offset = 0;
        for (const note of melody.notes) {
          const noteStart = now + offset;
          const dur = Math.max(0.05, Math.min(5, note.durationSecs));
          const freq = Math.max(40, Math.min(8000, note.freq));

          try {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, noteStart);

            gain.gain.setValueAtTime(0.0001, noteStart);
            gain.gain.linearRampToValueAtTime(clampedVolume, noteStart + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + dur);

            osc.connect(gain);
            gain.connect(ctx.destination);

            osc.start(noteStart);
            osc.stop(noteStart + dur + 0.05);
          } catch {
            // Audio error
          }
          offset += dur;
        }

        const loopCadence = Math.max(melody.cadence || 0, offset + 0.2);
        this.loopTimer = setTimeout(playIteration, loopCadence * 1000);
      };

      playIteration();
      return {
        playedProfile: melody.name || melody.id,
        fallback: false,
      };
    }

    if (source.kind === 'file') {
      if (!source.data || source.data.byteLength === 0) {
        const fb = await this.play(fallbackId, volume, fallbackId);
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: 'Empty audio file data',
        };
      }

      const prep = await this.preparePlayback(volume);
      if (!prep) {
        return {
          playedProfile: 'file',
          fallback: false,
          reason: 'AudioContext unavailable in this environment',
        };
      }

      const { ctx, gen, clampedVolume } = prep;
      try {
        const { promise, resolve, reject } = Promise.withResolvers<AudioBuffer>();
        const res = ctx.decodeAudioData(source.data.slice(0), resolve, reject);
        if (res && typeof (res as Promise<AudioBuffer>).then === 'function') {
          (res as Promise<AudioBuffer>).then(resolve, reject);
        }
        const buffer = await promise;

        if (!this.isPlaying || this.currentGeneration !== gen) {
          return { playedProfile: 'file', fallback: false };
        }

        const sourceNode = ctx.createBufferSource();
        sourceNode.buffer = buffer;
        sourceNode.loop = true;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(clampedVolume, ctx.currentTime);

        sourceNode.connect(gain);
        gain.connect(ctx.destination);

        sourceNode.start();
        this.currentSourceNode = sourceNode;

        return { playedProfile: 'file', fallback: false };
      } catch (err) {
        const fb = await this.play(fallbackId, volume, fallbackId);
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: `Failed to decode audio file: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return this.play(fallbackId, volume, fallbackId);
  }

  async playAlarm(
    sound: string,
    opts: {
      volume: number;
      defaultSound: string;
      melodies: Record<string, Melody>;
      readFile?: (path: string) => Promise<ArrayBuffer | null>;
    },
  ): Promise<{ playedProfile: string; fallback: boolean; reason?: string }> {
    const desc = describeSound(sound, {
      melodies: opts.melodies,
      defaultSound: opts.defaultSound,
    });

    if (desc.kind === 'profile') {
      return this.playSource({ kind: 'profile', id: desc.ref }, opts.volume, opts.defaultSound);
    }

    if (desc.kind === 'melody') {
      const melody = opts.melodies?.[desc.ref];
      if (!melody) {
        const fb = await this.playSource(
          { kind: 'profile', id: opts.defaultSound || DEFAULT_SOUND_PROFILE },
          opts.volume,
          opts.defaultSound,
        );
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: `Melody "${desc.ref}" not found in custom sounds`,
        };
      }
      return this.playSource({ kind: 'melody', melody }, opts.volume, opts.defaultSound);
    }

    if (desc.kind === 'file') {
      if (!opts.readFile) {
        const fb = await this.playSource(
          { kind: 'profile', id: opts.defaultSound || DEFAULT_SOUND_PROFILE },
          opts.volume,
          opts.defaultSound,
        );
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: `No file reader provided for "${desc.ref}"`,
        };
      }

      let data: ArrayBuffer | null = null;
      try {
        data = await opts.readFile(desc.ref);
      } catch (err) {
        const fb = await this.playSource(
          { kind: 'profile', id: opts.defaultSound || DEFAULT_SOUND_PROFILE },
          opts.volume,
          opts.defaultSound,
        );
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: `Error reading audio file "${desc.ref}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      if (!data || data.byteLength === 0) {
        const fb = await this.playSource(
          { kind: 'profile', id: opts.defaultSound || DEFAULT_SOUND_PROFILE },
          opts.volume,
          opts.defaultSound,
        );
        return {
          playedProfile: fb.playedProfile,
          fallback: true,
          reason: `Audio file not found or empty: "${desc.ref}"`,
        };
      }

      const ext = desc.ref.split('.').pop() || 'mp3';
      return this.playSource({ kind: 'file', data, ext }, opts.volume, opts.defaultSound);
    }

    return this.playSource(
      { kind: 'profile', id: opts.defaultSound || DEFAULT_SOUND_PROFILE },
      opts.volume,
      opts.defaultSound,
    );
  }

  stop(): void {
    this.isPlaying = false;
    this.currentGeneration++;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.currentSourceNode) {
      try {
        this.currentSourceNode.stop();
        this.currentSourceNode.disconnect();
      } catch {
        // already stopped
      }
      this.currentSourceNode = null;
    }
  }

  get playing(): boolean {
    return this.isPlaying;
  }
}

// Module-level convenience singleton matching interfaces.md §5:
// "src/sounds.ts: 7 профилей Tempo как данные + play(profileId, volume) / stop() через AudioContext"
const defaultPlayer = new SoundPlayer();

export async function play(
  profileId: string,
  volume: number = 0.5,
  fallbackId: string = DEFAULT_SOUND_PROFILE,
): Promise<{ playedProfile: string; fallback: boolean; reason?: string }> {
  return defaultPlayer.play(profileId, volume, fallbackId);
}

export function stop(): void {
  defaultPlayer.stop();
}
