import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './platform';

export interface LiveModes {
  replyMode: 'voice' | 'captions';
  inputMode: 'micAndText' | 'keyboard';
  controlMode?: 'drive' | 'guide';
  revision: number;
}

const initial: LiveModes = { replyMode: 'voice', inputMode: 'micAndText', controlMode: 'drive', revision: 0 };

export function useLiveModes() {
  const [modes, setModes] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accept = useCallback((next: LiveModes) => {
    if (next) setModes((prev) => (next.revision >= prev.revision ? next : prev));
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let off: (() => void) | undefined;
    void listen<LiveModes>('live://modes', (event) => accept(event.payload))
      .then(async (unlisten) => {
        if (disposed) return unlisten();
        off = unlisten;
        const current = await invoke<LiveModes>('live_modes_get');
        if (!disposed) accept(current);
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason));
      });
    return () => {
      disposed = true;
      off?.();
    };
  }, [accept]);

  const change = async (patch: Partial<Pick<LiveModes, 'replyMode' | 'inputMode' | 'controlMode'>>) => {
    setError(null);
    setBusy(true);
    try {
      if (!isTauri()) {
        setModes((prev) => ({ ...prev, ...patch, revision: prev.revision + 1 }));
      } else {
        accept(await invoke<LiveModes>('live_modes_set', patch));
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  return {
    ...modes,
    busy,
    error,
    setReplyMode: (replyMode: LiveModes['replyMode']) => change({ replyMode }),
    setInputMode: (inputMode: LiveModes['inputMode']) => change({ inputMode }),
    setControlMode: (controlMode: NonNullable<LiveModes['controlMode']>) => change({ controlMode }),
  };
}
