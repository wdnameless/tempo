// src/components/interview/pill/PillRoot.tsx
// Freely resizable Pluely-style floating interview window (width + height + corner grip).

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../../../services/platform';
import { onSttEvent } from '../../../services/sttEvents';
import {
  getPillMode,
  subscribePillMode,
  switchMode,
  type PillMode,
} from '../../../services/interview/pillMode';
import { setAnswerMode } from '../../../services/interview/answerMode';
import { useStealthMode } from '../../../services/interview/stealth';
import { useAnswerMode } from '../useInterviewLive';
import { PillBar, type PillStatus } from './PillBar';
import { PillPanel } from './PillPanel';

const MIN_WIDTH = 480;
const MAX_WIDTH = 1160;
const DEFAULT_WIDTH = 680;
const BAR_HEIGHT = 52;
const MIN_PANEL_HEIGHT = 240;
const MAX_PANEL_HEIGHT = 860;
const DEFAULT_PANEL_HEIGHT = 460;
const GAP = 6;
const SIZE_STORAGE_KEY = 'tempo_pill_size_v1';

function loadSavedSize(): { width: number; panelHeight: number } {
  if (typeof localStorage === 'undefined') {
    return { width: DEFAULT_WIDTH, panelHeight: DEFAULT_PANEL_HEIGHT };
  }
  try {
    const raw = localStorage.getItem(SIZE_STORAGE_KEY);
    if (!raw) return { width: DEFAULT_WIDTH, panelHeight: DEFAULT_PANEL_HEIGHT };
    const parsed = JSON.parse(raw) as { width?: number; panelHeight?: number };
    return {
      width: Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Number(parsed.width) || DEFAULT_WIDTH)),
      panelHeight: Math.max(
        MIN_PANEL_HEIGHT,
        Math.min(MAX_PANEL_HEIGHT, Number(parsed.panelHeight) || DEFAULT_PANEL_HEIGHT),
      ),
    };
  } catch {
    return { width: DEFAULT_WIDTH, panelHeight: DEFAULT_PANEL_HEIGHT };
  }
}

export const PillRoot: React.FC = () => {
  const [mode, setMode] = useState<PillMode>(() => getPillMode());
  const [status, setStatus] = useState<PillStatus>('idle');
  const [isMeActive, setIsMeActive] = useState(false);
  const [isThemActive, setIsThemActive] = useState(false);
  const meTimerRef = useRef<number | undefined>(undefined);
  const themTimerRef = useRef<number | undefined>(undefined);

  const [isPinned, setIsPinned] = useState(true);
  const [isStealth, setStealth] = useStealthMode();
  const activeAnswerMode = useAnswerMode();
  const codeMode = activeAnswerMode === 'livecode';
  const [opacity, setOpacity] = useState(0.95);
  const [isExpanded, setIsExpanded] = useState(true);
  const [pillWidth, setPillWidth] = useState(() => loadSavedSize().width);
  const [panelHeight, setPanelHeight] = useState(() => loadSavedSize().panelHeight);

  useEffect(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SIZE_STORAGE_KEY, JSON.stringify({ width: pillWidth, panelHeight }));
    }
  }, [pillWidth, panelHeight]);

  useEffect(() => {
    return subscribePillMode((m) => {
      setMode(m);
    });
  }, []);

  const triggerMeActive = useCallback(() => {
    setIsMeActive(true);
    clearTimeout(meTimerRef.current);
    meTimerRef.current = window.setTimeout(() => setIsMeActive(false), 1500);
  }, []);

  const triggerThemActive = useCallback(() => {
    setIsThemActive(true);
    clearTimeout(themTimerRef.current);
    themTimerRef.current = window.setTimeout(() => setIsThemActive(false), 1500);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(meTimerRef.current);
      clearTimeout(themTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let unsub: (() => void) | undefined;
    listen<{ stream?: string }>('interview://stream', (event) => {
      if (event.payload?.stream === 'me') {
        triggerMeActive();
      } else if (event.payload?.stream === 'them') {
        triggerThemActive();
      }
    }).then((u) => {
      unsub = u;
    }).catch(() => {});

    return () => {
      if (unsub) unsub();
    };
  }, [triggerMeActive, triggerThemActive]);

  const syncWindowDimensions = useCallback(
    async (expanded: boolean, width: number, pHeight: number) => {
      if (!isTauri()) return;
      try {
        const targetHeight = expanded ? BAR_HEIGHT + pHeight + GAP : BAR_HEIGHT;
        const win = getCurrentWindow();
        await win.setSize(new LogicalSize(width, targetHeight));
      } catch {
        // Ignored outside Tauri
      }
    },
    [],
  );

  // Enable native OS window resizing as well so edge dragging works smoothly
  useEffect(() => {
    if (!isTauri()) return;
    try {
      void getCurrentWindow().setResizable(true).catch(() => {});
    } catch {
      // ignore
    }
  }, []);

  const handleToggleExpand = useCallback(() => {
    setIsExpanded((prev) => {
      const next = !prev;
      void syncWindowDimensions(next, pillWidth, panelHeight);
      return next;
    });
  }, [pillWidth, panelHeight, syncWindowDimensions]);

  const handlePanelSizeChange = useCallback(
    (nextWidth: number, nextHeight: number) => {
      const clampedW = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(nextWidth)));
      const clampedH = Math.max(MIN_PANEL_HEIGHT, Math.min(MAX_PANEL_HEIGHT, Math.round(nextHeight)));
      setPillWidth(clampedW);
      setPanelHeight(clampedH);
      if (isExpanded) {
        void syncWindowDimensions(true, clampedW, clampedH);
      }
    },
    [isExpanded, syncWindowDimensions],
  );

  useEffect(() => {
    void syncWindowDimensions(isExpanded, pillWidth, panelHeight);
  }, [isExpanded, pillWidth, panelHeight, syncWindowDimensions]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unsub: (() => void) | undefined;
    void listen('pill://popout', () => {
      if (cancelled) return;
      setIsExpanded(true);
    }).then((off) => {
      if (cancelled) off();
      else unsub = off;
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, []);

  useEffect(() => {
    const unsub = onSttEvent((e) => {
      if (e.type === 'dictation-started') {
        setStatus('listening');
        triggerMeActive();
      } else if (e.type === 'dictation-stopped' || e.type === 'dictation-cancelled') {
        setStatus('idle');
      }
    });
    return () => unsub();
  }, [triggerMeActive]);

  const handleToggleCodeMode = useCallback(() => {
    setAnswerMode(codeMode ? 'interview' : 'livecode');
  }, [codeMode]);

  const handleTogglePin = useCallback(() => setIsPinned((prev) => !prev), []);
  const handleToggleStealth = useCallback(() => {
    void setStealth(!isStealth);
  }, [isStealth, setStealth]);
  const handleOpacityChange = useCallback((val: number) => setOpacity(val), []);

  const handleModeChange = useCallback(async (next: PillMode) => {
    const switched = await switchMode(next, () => setStatus('error'), 'pill');
    if (switched) {
      setStatus(next === 'meeting' ? 'listening' : 'idle');
      if (next === 'meeting') setIsExpanded(true);
    }
  }, []);

  const handleDockBack = useCallback(() => {
    if (isTauri()) {
      void invoke('pill_dock_back').catch(console.error);
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen('interview://capture-ended', () => {
      if (!cancelled) setStatus('error');
    }).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    }).catch(console.error);
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <div
      data-testid="pill-root"
      className="w-full h-screen select-none flex flex-col items-stretch justify-start p-0 m-0 overflow-visible bg-transparent"
    >
      <PillBar
        mode={mode}
        onModeChange={handleModeChange}
        status={status}
        isPinned={isPinned}
        onTogglePin={handleTogglePin}
        isStealth={isStealth}
        onToggleStealth={handleToggleStealth}
        codeMode={codeMode}
        onToggleCodeMode={handleToggleCodeMode}
        opacity={opacity}
        onOpacityChange={handleOpacityChange}
        isExpanded={isExpanded}
        onToggleExpand={handleToggleExpand}
        onDockBack={handleDockBack}
        isMicActive={status === 'listening' || isMeActive || mode === 'meeting'}
        isMeActive={isMeActive}
        isThemActive={isThemActive}
      />

      <div className="w-full flex-1 min-h-0" style={{ display: isExpanded ? 'flex' : 'none' }}>
        <PillPanel
          opacity={opacity}
          width={pillWidth}
          height={panelHeight}
          onHeightChange={(h) => handlePanelSizeChange(pillWidth, h)}
          onSizeChange={handlePanelSizeChange}
          onClose={handleToggleExpand}
          onStatusChange={setStatus}
        />
      </div>
    </div>
  );
};
