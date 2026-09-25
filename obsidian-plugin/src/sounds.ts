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

  async play(
    profileId: string,
    volume: number = 0.5,
    fallbackId: string = DEFAULT_SOUND_PROFILE,
  ): Promise<{ playedProfile: string; fallback: boolean; reason?: string }> {
    this.stop();

    const resolution = resolveSoundProfile(profileId, fallbackId);
    const profile = resolution.profile;
    const ctx = this.getContext();
    if (!ctx) {
      return {
        playedProfile: profile.id,
        fallback: resolution.fallback,
        reason: resolution.reason || 'AudioContext unavailable in this environment',
      };
    }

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

  stop(): void {
    this.isPlaying = false;
    this.currentGeneration++;
    if (this.loopTimer) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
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
