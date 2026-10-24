import React, { useEffect, useState, useRef } from 'react';
import { Square } from 'lucide-react';
import { EdgeTtsService, type TtsPlaybackEvent } from '../services/edgeTts';
import { usePrefersReducedMotion } from './DictationIndicator';

export interface TtsIndicatorProps {
  className?: string;
  onStop?: () => void;
}

const WAVE_BARS = 9;

// Persistent Web Audio context and source node to prevent duplicate connections to the same Audio element
let cachedAudioCtx: AudioContext | null = null;
let cachedAnalyser: AnalyserNode | null = null;
let connectedSourceNode: MediaElementAudioSourceNode | null = null;
let lastConnectedEl: HTMLAudioElement | null = null;

function getOrCreateAnalyser(audioEl: HTMLAudioElement | null): AnalyserNode | null {
  if (!audioEl) return null;
  const AudioContextClass =
    window.AudioContext ||
    ('webkitAudioContext' in window ? (window.webkitAudioContext as typeof AudioContext) : undefined);
  if (!AudioContextClass) return null;

  try {
    if (!cachedAudioCtx) {
      cachedAudioCtx = new AudioContextClass();
    }
    if (cachedAudioCtx.state === 'suspended') {
      void cachedAudioCtx.resume();
    }
    if (!cachedAnalyser) {
      cachedAnalyser = cachedAudioCtx.createAnalyser();
      cachedAnalyser.fftSize = 32;
      cachedAnalyser.smoothingTimeConstant = 0.7;
      cachedAnalyser.connect(cachedAudioCtx.destination);
    }
    if (lastConnectedEl !== audioEl) {
      connectedSourceNode = cachedAudioCtx.createMediaElementSource(audioEl);
      connectedSourceNode.connect(cachedAnalyser);
      lastConnectedEl = audioEl;
    }
    return cachedAnalyser;
  } catch {
    // If Web Audio setup fails (e.g. CORS or audio context policy), fall back to CSS bounce
    return null;
  }
}

export const TtsIndicator: React.FC<TtsIndicatorProps> = ({ className = '', onStop }) => {
  const [active, setActive] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [bars, setBars] = useState<number[]>(() => Array(WAVE_BARS).fill(6));
  const [hasAnalyser, setHasAnalyser] = useState(false);
  const startedAtRef = useRef<number>(0);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const unsub = EdgeTtsService.subscribe((event: TtsPlaybackEvent) => {
      if (event.type === 'play-start') {
        startedAtRef.current = Date.now();
        setElapsed(0);
        setActive(true);
        // Decide once per line whether real levels are available, so the bar
        // style does not flip mid-animation. Event handlers may setState.
        setHasAnalyser(getOrCreateAnalyser(EdgeTtsService.getAudioEl()) !== null);
      } else if (event.type === 'play-end' || event.type === 'stop') {
        setActive(false);
      }
    });

    return unsub;
  }, []);

  // Timer loop while active
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [active]);

  // Waveform animation loop. Bars reset when the pill unmounts (`!active`),
  // so the early-out branches must not setState — that is a render-during-effect.
  useEffect(() => {
    if (!active || reducedMotion) return;

    const audioEl = EdgeTtsService.getAudioEl();
    const analyser = getOrCreateAnalyser(audioEl);
    if (!analyser) return;

    let animId: number;
    const freqData = new Uint8Array(analyser.frequencyBinCount);

    const update = () => {
      analyser.getByteFrequencyData(freqData);
      const newBars = Array.from({ length: WAVE_BARS }, (_, i) => {
        const val = freqData[i] || 0;
        return Math.max(3, Math.min(18, 3 + Math.pow(val / 255, 0.7) * 15));
      });
      setBars(newBars);
      animId = requestAnimationFrame(update);
    };

    animId = requestAnimationFrame(update);
    return () => {
      cancelAnimationFrame(animId);
    };
  }, [active, reducedMotion]);

  if (!active) return null;

  const handleStop = () => {
    EdgeTtsService.stop();
    onStop?.();
  };

  const formattedTimer = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;

  return (
    <>
      <style>{`
        @keyframes tts-bounce {
          0%, 100% { height: 4px; }
          50% { height: 16px; }
        }
        .tts-bounce-bar {
          animation: tts-bounce 0.8s ease-in-out infinite;
        }
      `}</style>
      <div
        data-testid="tts-indicator"
        role="status"
        aria-label="Воспроизведение речи"
        className={`fixed bottom-6 right-6 z-50 flex items-center gap-3 px-3.5 py-2 rounded-full border shadow-xl backdrop-blur-md select-none transition-all duration-200 ${className}`}
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--border)',
          color: 'var(--text)',
        }}
      >
        {/* Pulsing dot */}
        <div className="flex items-center justify-center">
          <span className="relative flex h-2.5 w-2.5">
            {!reducedMotion && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 bg-[var(--accent)]" />
            )}
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--accent)]" />
          </span>
        </div>

        {/* Waveform bars (9 bars) */}
        <div className="flex items-center gap-[3px] h-5 px-1" aria-hidden="true">
          {bars.map((h, i) => (
            <span
              key={i}
              data-testid="tts-wave-bar"
              className={`w-[3px] rounded-full transition-[height] duration-75 ${
                !hasAnalyser && !reducedMotion ? 'tts-bounce-bar' : ''
              }`}
              style={{
                height: `${h}px`,
                backgroundColor: 'var(--accent)',
                animationDelay: !hasAnalyser && !reducedMotion ? `${i * 90}ms` : undefined,
              }}
            />
          ))}
        </div>

        {/* Elapsed timer & stop button */}
        <div className="flex items-center gap-2">
          <span
            data-testid="tts-timer"
            className="font-mono text-xs tabular-nums"
            style={{ color: 'var(--text)' }}
          >
            {formattedTimer}
          </span>
          <button
            type="button"
            data-testid="tts-stop-button"
            aria-label="Остановить озвучку"
            onClick={handleStop}
            className="p-1 rounded-full hover:bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--danger)] transition-colors cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>
        </div>
      </div>
    </>
  );
};

export default TtsIndicator;
