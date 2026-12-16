import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  ArrowUp,
  ArrowUpRight,
  Blocks,
  Bot,
  Brain,
  Check,
  Eye,
  GitBranch,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MousePointerClick,
  Pause,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { GeminiLiveOrb } from '../components/GeminiLiveOrb';
import { pushLiveSettingsToBackend } from '../services/liveSettings';

interface HudStatus {
  state: 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'reconnecting' | 'paused' | 'error';
  model?: string;
  osArmed?: boolean;
  sinceMs?: number | null;
  error?: { code?: string; message?: string } | null;
}

interface HudActionLog {
  id?: string;
  atMs?: number;
  kind?: string;
  label?: string;
  source: string;
  detail: string;
  ok: boolean;
  durationMs?: number;
  ms?: number;
}

interface HudToolCall {
  id: string;
  name: string;
  args?: Record<string, unknown>;
}

interface HudTaskRecord {
  id: string;
  kind: string;
  title: string;
  toolName?: string;
  detail?: string;
  status: string;
  updatedAtMs?: number;
}

interface HudTelemetry {
  framesSent: number;
  framesSkippedDedup: number;
  framesSkippedSpeechGate: number;
  uiaHits: number;
  ocrHits: number;
  fastCommandsHit: number;
  executorCalls: number;
  memoryRecalls: number;
  estimatedSavedUsd: number;
  estimatedSessionUsd: number;
}

type FeedIconKind =
  | 'thinking'
  | 'shell'
  | 'read'
  | 'tool'
  | 'git'
  | 'memory'
  | 'mcp'
  | 'agent'
  | 'gui'
  | 'fast'
  | 'plan'
  | 'user'
  | 'model'
  | 'error';

interface FeedEntry {
  id: string;
  atMs: number;
  icon: FeedIconKind;
  verb: string;
  detail: string;
  status?: 'running' | 'ok' | 'error';
  durationMs?: number;
  sourceKind?: 'task' | 'tool' | 'action' | 'transcript' | 'system';
}

const MAX_FEED_ENTRIES = 80;

async function startHudDrag(): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  } catch {
    // Ignore outside desktop runtime
  }
}

async function setHudAlwaysOnTop(pinned: boolean): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setAlwaysOnTop(pinned);
  } catch {
    // Ignore outside desktop runtime
  }
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s}s`;
}

function formatDuration(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function classifyTool(name: string): { icon: FeedIconKind; verb: string } {
  const lower = name.toLowerCase();
  if (lower.includes('shell') || lower.includes('exec') || lower.includes('terminal') || lower.includes('command')) {
    return { icon: 'shell', verb: 'Shell' };
  }
  if (lower.startsWith('fs_') || lower.includes('read') || lower.includes('file') || lower.includes('ocr') || lower.includes('screen')) {
    return { icon: 'read', verb: 'Read' };
  }
  if (lower.startsWith('git_')) {
    return { icon: 'git', verb: 'Git' };
  }
  if (lower.startsWith('mcp__') || lower.includes('mcp')) {
    return { icon: 'mcp', verb: 'MCP' };
  }
  if (lower.includes('hermes') || lower.includes('paseo') || lower.includes('subagent')) {
    return { icon: 'agent', verb: 'Agent' };
  }
  if (lower.includes('hindsight') || lower.includes('memory')) {
    return { icon: 'memory', verb: 'Memory' };
  }
  if (lower.includes('click') || lower.includes('type') || lower.includes('mouse') || lower.includes('key') || lower.includes('window') || lower.includes('uia')) {
    return { icon: 'gui', verb: 'UI' };
  }
  return { icon: 'tool', verb: name };
}

function summarizeToolArgs(args?: Record<string, unknown>): string {
  if (!args || typeof args !== 'object') return '';
  for (const key of ['command', 'cmd', 'path', 'file', 'query', 'text', 'title', 'url', 'app', 'prompt', 'target']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  const entries = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .slice(0, 2)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return entries.join(' ');
}

function classifyActionSource(source: string, label?: string): { icon: FeedIconKind; verb: string } {
  switch (source) {
    case 'fast':
      return { icon: 'fast', verb: label || 'Fast' };
    case 'uia':
      return { icon: 'gui', verb: label || 'UI' };
    case 'ocr':
    case 'context':
      return { icon: 'read', verb: label || 'Read' };
    case 'executor':
      return { icon: 'plan', verb: label || 'Plan' };
    case 'memory':
      return { icon: 'memory', verb: label || 'Memory' };
    case 'gui':
      return { icon: 'gui', verb: label || 'Action' };
    case 'local_stt':
      return { icon: 'user', verb: label || 'Voice' };
    default:
      return { icon: 'tool', verb: label || source.toUpperCase() };
  }
}

function classifyTaskKind(kind: string, toolName?: string): { icon: FeedIconKind; verb: string } {
  if (toolName) {
    const classified = classifyTool(toolName);
    if (classified.icon !== 'tool') return classified;
  }
  switch (kind) {
    case 'shell':
      return { icon: 'shell', verb: 'Shell' };
    case 'fs':
      return { icon: 'read', verb: 'Read' };
    case 'git':
      return { icon: 'git', verb: 'Git' };
    case 'mcp':
      return { icon: 'mcp', verb: 'MCP' };
    case 'hermes':
    case 'paseo':
    case 'subagent':
      return { icon: 'agent', verb: 'Agent' };
    case 'plan':
      return { icon: 'plan', verb: 'Plan' };
    default:
      return { icon: 'tool', verb: 'Step' };
  }
}

function FeedRowIcon({ icon, running, errored }: { icon: FeedIconKind; running?: boolean; errored?: boolean }) {
  const color = errored
    ? '#f87171'
    : running
      ? '#60a5fa'
      : icon === 'model'
        ? '#c4b5fd'
        : icon === 'user'
          ? '#7dd3fc'
          : icon === 'fast'
            ? '#34d399'
            : icon === 'memory'
              ? '#f472b6'
              : '#71717a';

  const props = { size: 13, strokeWidth: 1.8, style: { color, flexShrink: 0 } };
  switch (icon) {
    case 'thinking':
      return <Brain {...props} />;
    case 'shell':
      return <Terminal {...props} />;
    case 'read':
      return <Eye {...props} />;
    case 'git':
      return <GitBranch {...props} />;
    case 'memory':
      return <Brain {...props} />;
    case 'mcp':
      return <Blocks {...props} />;
    case 'agent':
      return <Bot {...props} />;
    case 'gui':
      return <MousePointerClick {...props} />;
    case 'fast':
      return <Zap {...props} />;
    case 'plan':
      return <Sparkles {...props} />;
    case 'user':
      return <Mic {...props} />;
    case 'model':
      return <MessageSquare {...props} />;
    case 'error':
      return <X {...props} />;
    default:
      return <Wrench {...props} />;
  }
}

function upsertFeed(prev: FeedEntry[], next: FeedEntry): FeedEntry[] {
  const idx = prev.findIndex((item) => item.id === next.id);
  if (idx !== -1) {
    const copy = prev.slice();
    copy[idx] = { ...copy[idx], ...next };
    return copy;
  }
  const appended = [...prev, next];
  return appended.length > MAX_FEED_ENTRIES ? appended.slice(-MAX_FEED_ENTRIES) : appended;
}

export const LiveHud: React.FC = () => {
  const [status, setStatus] = useState<HudStatus>({ state: 'idle' });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [telemetry, setTelemetry] = useState<HudTelemetry | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [agentLevel, setAgentLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const feedContainerRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);
  const sessionStartRef = useRef<number | null>(null);

  const isActive = status.state !== 'idle' && status.state !== 'error';

  // Dismiss context menu on outside click or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
    };
  }, [ctxMenu]);

  // Keep feed scrolled to the latest live entry unless the user scrolled up
  useEffect(() => {
    if (!collapsed && autoScrollRef.current && typeof feedEndRef.current?.scrollIntoView === 'function') {
      feedEndRef.current.scrollIntoView({ behavior: 'auto', block: 'end' });
    }
  }, [feed, collapsed, status.state]);

  // Live session timer (Paseo-style elapsed seconds counter in the footer)
  useEffect(() => {
    if (!isActive) {
      sessionStartRef.current = null;
      return;
    }
    const base = typeof status.sinceMs === 'number' && status.sinceMs > 0 ? status.sinceMs : Date.now();
    sessionStartRef.current = base;
    const tick = () => {
      if (sessionStartRef.current !== null) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - sessionStartRef.current) / 1000)));
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [isActive, status.sinceMs]);

  useEffect(() => {
    let mounted = true;
    const unsubs: Array<() => void> = [];

    void invoke<HudStatus>('live_status')
      .then((s) => {
        if (mounted && s && typeof s.state === 'string') setStatus(s);
      })
      .catch(() => {});

    void invoke<HudTelemetry>('live_telemetry_get')
      .then((t) => {
        if (mounted && t && typeof t.estimatedSavedUsd === 'number') setTelemetry(t);
      })
      .catch(() => {});

    void invoke<HudTaskRecord[]>('live_tasks_list')
      .then((tasks) => {
        if (!mounted || !Array.isArray(tasks) || tasks.length === 0) return;
        setFeed((prev) => {
          let next = prev;
          for (const task of [...tasks].reverse()) {
            const { icon, verb } = classifyTaskKind(task.kind, task.toolName);
            next = upsertFeed(next, {
              id: `task:${task.id}`,
              atMs: task.updatedAtMs ?? Date.now(),
              icon,
              verb,
              detail: task.title || task.detail || task.id,
              status:
                task.status === 'running' || task.status === 'pending_approval'
                  ? 'running'
                  : task.status === 'failed'
                    ? 'error'
                    : 'ok',
              sourceKind: 'task',
            });
          }
          return next;
        });
      })
      .catch(() => {});

    void listen<HudStatus>('live://state', (ev) => {
      if (!mounted || !ev.payload) return;
      setStatus((prev) => ({ ...prev, ...ev.payload }));
      if (ev.payload.state === 'reconnecting') {
        setFeed((prev) =>
          upsertFeed(prev, {
            id: `sys:reconnect:${Math.floor(Date.now() / 3000)}`,
            atMs: Date.now(),
            icon: 'thinking',
            verb: 'Reconnect',
            detail: 'Восстановление соединения…',
            status: 'running',
            sourceKind: 'system',
          }),
        );
      } else if (ev.payload.state === 'error' && ev.payload.error?.message) {
        setFeed((prev) =>
          upsertFeed(prev, {
            id: `sys:err:${Date.now()}`,
            atMs: Date.now(),
            icon: 'error',
            verb: 'Error',
            detail: ev.payload.error?.message ?? 'Ошибка Live-сессии',
            status: 'error',
            sourceKind: 'system',
          }),
        );
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ id?: string; role: string; text: string; final?: boolean; at?: number }>('live://transcript', (ev) => {
      if (!mounted || !ev.payload) return;
      const trimmed = ev.payload.text?.trim();
      if (!trimmed) return;
      const role = ev.payload.role === 'user' ? 'user' : 'model';
      const entryId = `turn:${ev.payload.id || `${role}-${ev.payload.at ?? Date.now()}`}`;
      setFeed((prev) =>
        upsertFeed(prev, {
          id: entryId,
          atMs: ev.payload.at ?? Date.now(),
          icon: role === 'user' ? 'user' : 'model',
          verb: role === 'user' ? 'You' : 'Tempo',
          detail: trimmed,
          status: ev.payload.final === false ? 'running' : 'ok',
          sourceKind: 'transcript',
        }),
      );
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudActionLog>('live://action-log', (ev) => {
      if (!mounted || !ev.payload) return;
      const { icon, verb } = classifyActionSource(ev.payload.source || 'tool', ev.payload.label);
      setFeed((prev) =>
        upsertFeed(prev, {
          id: `action:${ev.payload.id || Date.now()}`,
          atMs: ev.payload.atMs ?? Date.now(),
          icon,
          verb,
          detail: ev.payload.detail || ev.payload.label || ev.payload.source,
          status: ev.payload.ok === false ? 'error' : 'ok',
          durationMs: ev.payload.durationMs ?? ev.payload.ms,
          sourceKind: 'action',
        }),
      );
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudToolCall>('live://tool', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      const { icon, verb } = classifyTool(ev.payload.name || 'tool');
      const argSummary = summarizeToolArgs(ev.payload.args);
      setFeed((prev) =>
        upsertFeed(prev, {
          id: `tool:${ev.payload.id}`,
          atMs: Date.now(),
          icon,
          verb,
          detail: argSummary || ev.payload.name,
          status: 'running',
          sourceKind: 'tool',
        }),
      );
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ id?: string; ok?: boolean }>('live://tool-done', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      const targetId = `tool:${ev.payload.id}`;
      setFeed((prev) =>
        prev.map((item) =>
          item.id === targetId
            ? {
                ...item,
                status: ev.payload.ok === false ? 'error' : 'ok',
                durationMs: item.durationMs ?? Math.max(1, Date.now() - item.atMs),
              }
            : item,
        ),
      );
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudTaskRecord>('live://task-updated', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      const task = ev.payload;
      const { icon, verb } = classifyTaskKind(task.kind, task.toolName);
      setFeed((prev) =>
        upsertFeed(prev, {
          id: `task:${task.id}`,
          atMs: task.updatedAtMs ?? Date.now(),
          icon,
          verb,
          detail: task.title || task.detail || task.id,
          status:
            task.status === 'running' || task.status === 'pending_approval'
              ? 'running'
              : task.status === 'failed'
                ? 'error'
                : 'ok',
          sourceKind: 'task',
        }),
      );
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<unknown>('live://tasks-cleared', () => {
      if (!mounted) return;
      setFeed((prev) => prev.filter((item) => item.sourceKind !== 'task'));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudTelemetry>('live://telemetry', (ev) => {
      if (mounted && ev.payload) setTelemetry(ev.payload);
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ visible?: boolean }>('live://hud-visibility', (ev) => {
      if (mounted && ev.payload?.visible) {
        window.setTimeout(() => inputRef.current?.focus(), 40);
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    return () => {
      mounted = false;
      for (const u of unsubs) u();
    };
  }, []);

  // Poll mic & agent audio levels while active to drive the Gemini orb
  useEffect(() => {
    if (!isActive) return;
    let alive = true;
    const id = window.setInterval(() => {
      void invoke<number>('live_mic_level')
        .then((lvl) => {
          if (alive && typeof lvl === 'number') setMicLevel(Math.min(1, Math.max(0, lvl)));
        })
        .catch(() => {});
      void invoke<number>('live_agent_level')
        .then((lvl) => {
          if (alive && typeof lvl === 'number') setAgentLevel(Math.min(1, Math.max(0, lvl)));
        })
        .catch(() => {});
    }, 90);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [isActive]);

  const handleToggleCollapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    void invoke('live_hud_resize', { height: next ? 108 : 340 }).catch(() => {});
  };

  const handleTogglePin = async () => {
    const next = !pinned;
    setPinned(next);
    await setHudAlwaysOnTop(next);
  };

  const handleToggleLive = async () => {
    if (isActive) {
      await invoke('live_stop').catch((err) => {
        setFeed((prev) =>
          upsertFeed(prev, {
            id: `sys:stop-err:${Date.now()}`,
            atMs: Date.now(),
            icon: 'error',
            verb: 'Error',
            detail: String(err),
            status: 'error',
            sourceKind: 'system',
          }),
        );
      });
      return;
    }
    try {
      await pushLiveSettingsToBackend().catch(() => {});
      const s = await invoke<HudStatus>('live_start');
      if (s && typeof s.state === 'string') setStatus(s);
    } catch (err) {
      setFeed((prev) =>
        upsertFeed(prev, {
          id: `sys:start-err:${Date.now()}`,
          atMs: Date.now(),
          icon: 'error',
          verb: 'Error',
          detail: err instanceof Error ? err.message : String(err),
          status: 'error',
          sourceKind: 'system',
        }),
      );
    }
  };

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      await handleToggleLive();
      return;
    }
    setSending(true);
    setText('');
    try {
      await invoke('live_send_text', { text: trimmed });
    } catch (err) {
      setFeed((prev) =>
        upsertFeed(prev, {
          id: `sys:send-err:${Date.now()}`,
          atMs: Date.now(),
          icon: 'error',
          verb: 'Error',
          detail: err instanceof Error ? err.message : String(err),
          status: 'error',
          sourceKind: 'system',
        }),
      );
    } finally {
      setSending(false);
    }
  };

  const handleToggleMute = async () => {
    const next = !micMuted;
    setMicMuted(next);
    await invoke('live_set_mic_muted', { muted: next }).catch(() => {});
  };

  const handleFocusMainLive = async () => {
    await invoke('focus_main_window', { tab: 'live' }).catch(() => {});
  };

  const handleEscape = async () => {
    if (ctxMenu) {
      setCtxMenu(null);
      return;
    }
    if (status.state === 'thinking' || status.state === 'speaking' || sending) {
      await invoke('live_trigger_takeover').catch(() => {});
      return;
    }
    await invoke('live_toggle_hud', { open: false }).catch(() => {});
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const maxX = Math.max(8, window.innerWidth - 190);
    const maxY = Math.max(8, window.innerHeight - 175);
    setCtxMenu({
      x: Math.min(e.clientX, maxX),
      y: Math.min(e.clientY, maxY),
    });
  };

  const handleDragMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, [data-no-drag]')) return;
    void startHudDrag();
  };

  const dotColor =
    status.state === 'listening'
      ? '#38bdf8'
      : status.state === 'thinking'
        ? '#a855f7'
        : status.state === 'speaking'
          ? '#34d399'
          : status.state === 'reconnecting'
            ? '#f59e0b'
            : status.state === 'connecting'
              ? '#60a5fa'
              : status.state === 'paused'
                ? '#fbbf24'
                : status.state === 'error'
                  ? '#f87171'
                  : '#64748b';

  const statusLabel =
    status.state === 'listening'
      ? 'Слушаю'
      : status.state === 'thinking'
        ? 'Выполняю…'
        : status.state === 'speaking'
          ? 'Говорю'
          : status.state === 'reconnecting'
            ? 'Переподключение…'
            : status.state === 'paused'
              ? 'Пауза'
              : status.state === 'connecting'
                ? 'Подключение…'
                : status.state === 'error'
                  ? 'Ошибка'
                  : 'Готов';

  const hasText = text.trim().length > 0;
  const orbLevel = isActive
    ? status.state === 'speaking'
      ? agentLevel
      : Math.max(micLevel, agentLevel * 0.5)
    : 0;

  const iconBtnStyle: React.CSSProperties = {
    width: 24,
    height: 24,
    borderRadius: 7,
    border: '1px solid rgba(255, 255, 255, 0.08)',
    background: 'rgba(255, 255, 255, 0.04)',
    color: '#a1a1aa',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  };

  return (
    <div
      data-testid="live-hud-root"
      onContextMenu={handleContextMenu}
      style={{
        width: '100vw',
        height: '100vh',
        padding: 6,
        boxSizing: 'border-box',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        color: '#e4e4e7',
        userSelect: 'none',
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          void handleEscape();
        }
      }}
    >
      <div
        onMouseDown={handleDragMouseDown}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: 16,
          background: 'rgba(17, 18, 21, 0.95)',
          border: `1px solid ${isActive ? 'rgba(96, 165, 250, 0.28)' : 'rgba(255, 255, 255, 0.1)'}`,
          boxShadow: '0 20px 52px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.07)',
          backdropFilter: 'blur(22px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          cursor: 'grab',
        }}
      >
        {/* Top draggable header bar: Orb + clickable status + autonomous controls */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 10px',
            borderBottom: collapsed ? 'none' : '1px solid rgba(255, 255, 255, 0.07)',
            flexShrink: 0,
          }}
        >
          <div data-no-drag style={{ flexShrink: 0 }}>
            <GeminiLiveOrb
              level={orbLevel}
              state={status.state === 'reconnecting' ? 'connecting' : status.state}
              size={30}
              testId="live-hud-orb"
              ariaLabel={isActive ? 'Остановить Live' : 'Запустить Live'}
              onClick={() => void handleToggleLive()}
            />
          </div>

          <button
            type="button"
            data-no-drag
            data-testid="live-hud-status-btn"
            onClick={() => void handleFocusMainLive()}
            title="Нажмите, чтобы открыть Tempo Live"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '3px 8px',
              borderRadius: 9999,
              border: '1px solid rgba(255, 255, 255, 0.1)',
              background: 'rgba(255, 255, 255, 0.04)',
              color: '#f4f4f5',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            {status.state === 'reconnecting' ? (
              <RefreshCw size={11} style={{ color: dotColor }} />
            ) : (
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '9999px',
                  background: dotColor,
                  boxShadow: `0 0 8px ${dotColor}`,
                  flexShrink: 0,
                }}
              />
            )}
            <span>{statusLabel}</span>
          </button>

          {status.osArmed && (
            <span
              style={{
                padding: '2px 5px',
                borderRadius: 5,
                background: 'rgba(245, 158, 11, 0.14)',
                border: '1px solid rgba(245, 158, 11, 0.25)',
                color: '#fcd34d',
                fontSize: 9.5,
                fontWeight: 700,
                letterSpacing: '0.03em',
                flexShrink: 0,
              }}
            >
              OS
            </span>
          )}

          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
            {(status.state === 'thinking' || status.state === 'speaking' || sending) && (
              <button
                type="button"
                data-no-drag
                title="Остановить действие (Esc)"
                aria-label="Остановить действие"
                onClick={() => void invoke('live_trigger_takeover').catch(() => {})}
                style={{
                  ...iconBtnStyle,
                  width: 'auto',
                  padding: '0 7px',
                  gap: 4,
                  border: '1px solid rgba(248, 113, 113, 0.4)',
                  background: 'rgba(239, 68, 68, 0.18)',
                  color: '#fecaca',
                  fontSize: 10.5,
                  fontWeight: 600,
                }}
              >
                <Square size={9} fill="currentColor" />
                <span>Стоп</span>
              </button>
            )}

            {isActive && (
              <button
                type="button"
                data-no-drag
                data-testid="live-hud-mute-btn"
                aria-label={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
                title={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
                onClick={() => void handleToggleMute()}
                style={{
                  ...iconBtnStyle,
                  background: micMuted ? 'rgba(239, 68, 68, 0.2)' : iconBtnStyle.background,
                  color: micMuted ? '#fca5a5' : iconBtnStyle.color,
                }}
              >
                {micMuted ? <MicOff size={12} /> : <Mic size={12} />}
              </button>
            )}

            {isActive && (
              <button
                type="button"
                data-no-drag
                data-testid="live-hud-pause-btn"
                aria-label={status.state === 'paused' ? 'Продолжить' : 'Пауза'}
                title={status.state === 'paused' ? 'Продолжить' : 'Пауза'}
                onClick={() =>
                  void invoke(status.state === 'paused' ? 'live_resume' : 'live_pause').catch(() => {})
                }
                style={{
                  ...iconBtnStyle,
                  background: status.state === 'paused' ? 'rgba(59, 130, 246, 0.22)' : iconBtnStyle.background,
                  color: status.state === 'paused' ? '#93c5fd' : iconBtnStyle.color,
                }}
              >
                {status.state === 'paused' ? <Play size={11} /> : <Pause size={11} />}
              </button>
            )}

            <button
              type="button"
              data-no-drag
              data-testid="live-hud-pin-btn"
              aria-pressed={pinned}
              aria-label={pinned ? 'Открепить поверх окон' : 'Закрепить поверх окон'}
              title={pinned ? 'Поверх всех окон (вкл.)' : 'Поверх всех окон (выкл.)'}
              onClick={() => void handleTogglePin()}
              style={{
                ...iconBtnStyle,
                color: pinned ? '#60a5fa' : '#71717a',
                borderColor: pinned ? 'rgba(96, 165, 250, 0.32)' : 'rgba(255, 255, 255, 0.08)',
              }}
            >
              {pinned ? <Pin size={11} /> : <PinOff size={11} />}
            </button>

            <button
              type="button"
              data-no-drag
              data-testid="live-hud-collapse-btn"
              aria-label={collapsed ? 'Развернуть лог' : 'Свернуть лог'}
              title={collapsed ? 'Развернуть лог' : 'Свернуть лог'}
              onClick={handleToggleCollapse}
              style={iconBtnStyle}
            >
              {collapsed ? <Maximize2 size={11} /> : <Minimize2 size={11} />}
            </button>

            <button
              type="button"
              data-no-drag
              data-testid="live-hud-open-main-btn"
              aria-label="Открыть Tempo Live"
              title="Открыть окно Tempo Live"
              onClick={() => void handleFocusMainLive()}
              style={iconBtnStyle}
            >
              <ArrowUpRight size={13} />
            </button>

            <button
              type="button"
              data-no-drag
              data-testid="live-hud-close-btn"
              aria-label="Закрыть виджет"
              title="Закрыть виджет (Esc)"
              onClick={() => void invoke('live_toggle_hud', { open: false }).catch(() => {})}
              style={iconBtnStyle}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        {/* Paseo-style Real-Time Activity & Text Log */}
        {!collapsed && (
          <div
            ref={feedContainerRef}
            data-no-drag
            data-testid="live-hud-feed"
            onScroll={() => {
              const el = feedContainerRef.current;
              if (!el) return;
              autoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
            }}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              cursor: 'default',
            }}
          >
            {feed.length === 0 && status.state !== 'thinking' && status.state !== 'connecting' ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  color: '#71717a',
                  fontSize: 12,
                  textAlign: 'center',
                  padding: '12px 16px',
                }}
              >
                <Brain size={16} style={{ opacity: 0.55 }} />
                <span>Здесь в реальном времени появятся шаги, команды и ответы агента</span>
              </div>
            ) : (
              <>
                {feed.map((entry) => {
                  const isExpanded = expandedId === entry.id;
                  const durationLabel = formatDuration(entry.durationMs);
                  const isTranscript = entry.sourceKind === 'transcript';
                  return (
                    <div
                      key={entry.id}
                      data-testid={`live-hud-entry-${entry.id}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setExpandedId(isExpanded ? null : entry.id);
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: isExpanded || isTranscript ? 'flex-start' : 'center',
                        gap: 8,
                        padding: '4px 6px',
                        borderRadius: 7,
                        background: isExpanded ? 'rgba(255, 255, 255, 0.04)' : 'transparent',
                        cursor: 'pointer',
                        fontSize: 12,
                        lineHeight: 1.45,
                        userSelect: 'text',
                      }}
                    >
                      <span style={{ marginTop: isExpanded || isTranscript ? 2 : 0, display: 'flex' }}>
                        <FeedRowIcon
                          icon={entry.icon}
                          running={entry.status === 'running'}
                          errored={entry.status === 'error'}
                        />
                      </span>
                      <div
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: isExpanded || isTranscript ? 'block' : 'flex',
                          alignItems: 'baseline',
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            color: entry.status === 'error' ? '#fca5a5' : '#a1a1aa',
                            fontWeight: 500,
                            flexShrink: 0,
                            marginRight: isExpanded || isTranscript ? 6 : 0,
                          }}
                        >
                          {entry.verb}
                        </span>
                        <span
                          style={{
                            color: isTranscript ? '#e4e4e7' : '#71717a',
                            fontFamily:
                              entry.icon === 'shell' || entry.icon === 'read' || entry.icon === 'git'
                                ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
                                : 'inherit',
                            fontSize:
                              entry.icon === 'shell' || entry.icon === 'read' || entry.icon === 'git'
                                ? 11.2
                                : 12,
                            overflow: isExpanded || isTranscript ? 'visible' : 'hidden',
                            textOverflow: isExpanded || isTranscript ? 'clip' : 'ellipsis',
                            whiteSpace: isExpanded || isTranscript ? 'pre-wrap' : 'nowrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {entry.detail}
                        </span>
                      </div>
                      {durationLabel && (
                        <span
                          style={{
                            color: '#52525b',
                            fontSize: 10,
                            fontFamily: 'ui-monospace, monospace',
                            flexShrink: 0,
                          }}
                        >
                          {durationLabel}
                        </span>
                      )}
                      {entry.status === 'ok' && entry.sourceKind === 'task' && (
                        <Check size={11} style={{ color: '#34d399', flexShrink: 0 }} />
                      )}
                    </div>
                  );
                })}

                {(status.state === 'thinking' || status.state === 'connecting') && (
                  <div
                    data-testid="live-hud-thinking-row"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '4px 6px',
                      fontSize: 12,
                      color: '#a1a1aa',
                    }}
                  >
                    <Brain size={13} style={{ color: '#a78bfa', flexShrink: 0 }} />
                    <span>{status.state === 'connecting' ? 'Connecting…' : 'Thinking'}</span>
                  </div>
                )}
              </>
            )}
            <div ref={feedEndRef} />
          </div>
        )}

        {/* Compact Footer Strip (Paseo-style elapsed timer + actions) & Quick Command Bar */}
        <div
          style={{
            borderTop: '1px solid rgba(255, 255, 255, 0.07)',
            padding: collapsed ? '6px 10px 8px 10px' : '6px 10px 8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            flexShrink: 0,
            background: 'rgba(12, 13, 16, 0.7)',
          }}
        >
          {!collapsed && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 10.5,
                color: '#71717a',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                padding: '0 2px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{isActive ? formatElapsed(elapsedSec) : '0s'}</span>
                {feed.length > 0 && <span>· {feed.length}</span>}
                {telemetry && telemetry.estimatedSavedUsd > 0 && (
                  <span style={{ color: '#34d399' }}>−${telemetry.estimatedSavedUsd.toFixed(3)}</span>
                )}
              </div>
              {feed.length > 0 && (
                <button
                  type="button"
                  data-no-drag
                  data-testid="live-hud-clear-log-btn"
                  title="Очистить лог"
                  aria-label="Очистить лог"
                  onClick={() => setFeed([])}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    border: 'none',
                    background: 'transparent',
                    color: '#71717a',
                    cursor: 'pointer',
                    fontSize: 10.5,
                    padding: '1px 4px',
                  }}
                >
                  <Trash2 size={11} />
                  <span>Очистить</span>
                </button>
              )}
            </div>
          )}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 6px 4px 10px',
              borderRadius: 10,
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <input
              ref={inputRef}
              data-no-drag
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder="Команда агенту… (Enter)"
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                outline: 'none',
                color: '#f4f4f5',
                fontSize: 12.5,
                userSelect: 'text',
                cursor: 'text',
              }}
            />
            <button
              type="button"
              data-no-drag
              aria-label={hasText ? 'Отправить команду' : isActive ? 'Остановить Live' : 'Запустить Live'}
              onClick={() => void handleSubmit()}
              disabled={sending}
              style={{
                width: 24,
                height: 24,
                borderRadius: 7,
                border: 'none',
                background: hasText
                  ? '#3b82f6'
                  : isActive
                    ? 'rgba(239, 68, 68, 0.22)'
                    : 'rgba(255, 255, 255, 0.08)',
                color: hasText ? '#ffffff' : isActive ? '#fca5a5' : '#d4d4d8',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              {hasText ? (
                <ArrowUp size={13} />
              ) : isActive ? (
                <Square size={10} fill="currentColor" />
              ) : (
                <Mic size={12} />
              )}
            </button>
          </div>
        </div>

        {/* Right-click Context Menu for quick close / autonomous controls */}
        {ctxMenu && (
          <div
            data-no-drag
            data-testid="live-hud-context-menu"
            role="menu"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              left: ctxMenu.x,
              top: ctxMenu.y,
              zIndex: 100,
              minWidth: 176,
              padding: 4,
              borderRadius: 10,
              background: 'rgba(20, 21, 25, 0.98)',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              boxShadow: '0 12px 32px rgba(0, 0, 0, 0.72)',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              fontSize: 12,
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-testid="live-hud-ctx-pin"
              onClick={() => {
                setCtxMenu(null);
                void handleTogglePin();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: '#e4e4e7',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              {pinned ? <PinOff size={12} /> : <Pin size={12} />}
              <span>{pinned ? 'Открепить поверх окон' : 'Закрепить поверх окон'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="live-hud-ctx-collapse"
              onClick={() => {
                setCtxMenu(null);
                handleToggleCollapse();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: '#e4e4e7',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              {collapsed ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
              <span>{collapsed ? 'Развернуть лог' : 'Свернуть лог'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="live-hud-ctx-clear"
              onClick={() => {
                setCtxMenu(null);
                setFeed([]);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: '#e4e4e7',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <Trash2 size={12} />
              <span>Очистить лог</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="live-hud-ctx-open-main"
              onClick={() => {
                setCtxMenu(null);
                void handleFocusMainLive();
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: '#e4e4e7',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <ArrowUpRight size={12} />
              <span>Открыть Tempo Live</span>
            </button>
            <div style={{ height: 1, background: 'rgba(255,255,255,0.08)', margin: '2px 4px' }} />
            <button
              type="button"
              role="menuitem"
              data-testid="live-hud-ctx-close"
              onClick={() => {
                setCtxMenu(null);
                void invoke('live_toggle_hud', { open: false }).catch(() => {});
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: '#fca5a5',
                cursor: 'pointer',
                textAlign: 'left',
                fontWeight: 500,
              }}
            >
              <X size={12} />
              <span>Закрыть виджет</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default LiveHud;
