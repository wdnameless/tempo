// src/components/interview/pill/PillRoot.tsx
// Standalone root component for the Echo-style floating interview window.
// Renders the 620x56 bar and docked resizable panel without App shell.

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

const PILL_WIDTH = 620;
const BAR_HEIGHT = 52;
const DEFAULT_PANEL_HEIGHT = 400;
const GAP = 6;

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
  const [panelHeight, setPanelHeight] = useState(DEFAULT_PANEL_HEIGHT);

  // Subscribe to pill mode changes (single source of truth with loopback)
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

  // Stream event listener to trigger active wave indicators for me and them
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

  // Sync window size with expanded / collapsed state
  const syncWindowDimensions = useCallback(async (expanded: boolean, pHeight: number) => {
    if (!isTauri()) return;
    try {
      const targetHeight = expanded ? BAR_HEIGHT + pHeight + GAP : BAR_HEIGHT;
      const win = getCurrentWindow();
      await win.setSize(new LogicalSize(PILL_WIDTH, targetHeight));
    } catch {
      // Ignored outside Tauri
    }
  }, []);

  const handleToggleExpand = useCallback(() => {
    setIsExpanded((prev) => {
      const next = !prev;
      void syncWindowDimensions(next, panelHeight);
      return next;
    });
  }, [panelHeight, syncWindowDimensions]);

  const handlePanelHeightChange = useCallback(
    (newHeight: number) => {
      setPanelHeight(newHeight);
      if (isExpanded) {
        void syncWindowDimensions(true, newHeight);
      }
    },
    [isExpanded, syncWindowDimensions],
  );

  // Sync window size on initial mount and expand automatically on popout
  useEffect(() => {
    void syncWindowDimensions(isExpanded, panelHeight);
  }, [isExpanded, panelHeight, syncWindowDimensions]);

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

  // STT event listener for live speech updates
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
      className="w-[620px] select-none flex flex-col items-center justify-start p-0 m-0 overflow-visible bg-transparent"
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

      <div style={{ display: isExpanded ? 'block' : 'none' }}>
        <PillPanel
          opacity={opacity}
          height={panelHeight}
          onHeightChange={handlePanelHeightChange}
          onClose={handleToggleExpand}
          onStatusChange={setStatus}
        />
      </div>
    </div>
  );
};
