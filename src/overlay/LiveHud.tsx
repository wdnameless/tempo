import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  AlarmClock,
  ArrowUpRight,
  AudioWaveform,
  Blocks,
  Bot,
  Brain,
  CheckCircle2,
  CheckSquare,
  Eye,
  FileText,
  GitBranch,
  Globe,
  Loader2,
  Mic,
  MicOff,
  MousePointerClick,
  Pause,
  Pin,
  PinOff,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { pushLiveSettingsToBackend } from '../services/liveSettings';
import { useLiveModes } from '../services/liveModes';
import { I18nService } from '../services/i18n';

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
  createdAtMs?: number;
  updatedAtMs?: number;
  logs?: Array<{ atMs?: number; level?: string; message?: string }>;
}

type ToolIconKind =
  | 'alarm'
  | 'timer'
  | 'note'
  | 'task'
  | 'web'
  | 'thinking'
  | 'shell'
  | 'read'
  | 'tool'
  | 'git'
  | 'memory'
  | 'mcp'
  | 'agent'
  | 'gui'
  | 'fast';

interface TranscriptEntry {
  id: string;
  turnPrefix: string | null;
  role: 'user' | 'model';
  final: boolean;
  atMs: number;
  text: string;
}

interface ActiveToolState {
  id: string;
  icon: ToolIconKind;
  verb: string;
  detail: string;
}

/** Minimum duration (ms) an active tool icon remains visible in the orb so fast tools (e.g. alarms) never flash invisibly. */
export const TOOL_ICON_HOLD_MS = 1500;

/**
 * Drag the frameless Live HUD using screen-coordinate deltas + Win32 SetWindowPos
 * (`live_hud_move_by`) instead of Tauri's `startDragging()` (`WM_NCLBUTTONDOWN(HTCAPTION)`),
 * which causes Windows to paint a legacy pale-blue non-client titlebar over transparent overlays.
 */
function beginManualHudDrag(startEvent: React.MouseEvent): void {
  let lastX = startEvent.screenX;
  let lastY = startEvent.screenY;
  let pendingDx = 0;
  let pendingDy = 0;
  let rafId = 0;

  const flush = () => {
    rafId = 0;
    const dx = Math.round(pendingDx);
    const dy = Math.round(pendingDy);
    pendingDx -= dx;
    pendingDy -= dy;
    if (dx !== 0 || dy !== 0) {
      void invoke('live_hud_move_by', { dx, dy }).catch(() => {});
    }
  };

  const onMove = (ev: MouseEvent) => {
    const dx = ev.screenX - lastX;
    const dy = ev.screenY - lastY;
    lastX = ev.screenX;
    lastY = ev.screenY;
    pendingDx += dx;
    pendingDy += dy;
    if (!rafId) {
      rafId = window.requestAnimationFrame(flush);
    }
  };

  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('blur', onUp);
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    flush();
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('blur', onUp);
}

async function setHudAlwaysOnTop(pinned: boolean): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setAlwaysOnTop(pinned);
  } catch {
    // Ignore outside desktop runtime
  }
}

function extractTurnPrefix(rawId?: string): string | null {
  if (!rawId) return null;
  const idx = rawId.indexOf(':');
  return idx > 0 ? rawId.slice(0, idx) : null;
}

/**
 * Classifies any Live tool invocation (`name` + `args`) into a distinct semantic
 * icon category so the floating orb reflects what the agent is doing right now.
 */
function classifyTool(name: string, args?: Record<string, unknown>): { icon: ToolIconKind; verb: string } {
  const lowerName = name.toLowerCase();
  const argStrings = args
    ? ['command', 'cmd', 'action', 'query', 'target', 'path', 'file', 'title', 'url', 'app', 'prompt']
        .map((k) => args[k])
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .join(' ')
        .toLowerCase()
    : '';
  const combined = `${lowerName} ${argStrings}`;
  if (lowerName === 'os_server') {
    const verb = args?.action === 'status' ? 'Проверка сервера' : args?.action === 'stop_server' ? 'Остановка сервера' : 'Запуск сервера';
    return { icon: 'shell', verb };
  }
  if (lowerName === 'smart_agent_run') return { icon: 'agent', verb: 'Исполнитель' };

  if (/(будильн|alarm|разбуд)/i.test(combined)) {
    return { icon: 'alarm', verb: 'Будильник' };
  }
  if (/(таймер|помодоро|секундомер|timer|pomodoro)/i.test(combined)) {
    return { icon: 'timer', verb: 'Таймер' };
  }
  if (/(заметк|черновик|\bnote\b|\bnotes\b|notes_)/i.test(combined)) {
    return { icon: 'note', verb: 'Заметка' };
  }
  if (/(задач|список дел|\btodo\b|\btask\b)/i.test(combined) && !lowerName.includes('hermes_task') && !lowerName.includes('dev_start_task')) {
    return { icon: 'task', verb: 'Задача' };
  }
  if (lowerName === 'web_search' || lowerName === 'web_fetch' || /(поиск в интернете|открой сайт|браузер|search web|fetch url)/i.test(combined)) {
    return { icon: 'web', verb: 'Поиск' };
  }
  if (lowerName.startsWith('mcp__') || lowerName.includes('mcp')) {
    return { icon: 'mcp', verb: 'MCP' };
  }
  if (lowerName.startsWith('git_')) {
    return { icon: 'git', verb: 'Git' };
  }
  if (lowerName.startsWith('fs_') || lowerName === 'os_ui_tree' || lowerName === 'os_look_at_screen' || lowerName === 'os_find_element' || lowerName.includes('read')) {
    return { icon: 'read', verb: 'Чтение' };
  }
  if (
    lowerName.startsWith('os_click') ||
    lowerName.startsWith('os_fill') ||
    lowerName.startsWith('os_type') ||
    lowerName.startsWith('os_press') ||
    lowerName.startsWith('os_scroll') ||
    lowerName.startsWith('os_gui') ||
    lowerName.startsWith('os_delegate_gui') ||
    lowerName.startsWith('os_focus') ||
    lowerName.startsWith('os_launch') ||
    lowerName.startsWith('os_window')
  ) {
    return { icon: 'gui', verb: 'ПК' };
  }
  if (lowerName === 'os_shell' || lowerName.includes('terminal') || /(powershell|\bcmd\b|терминал)/i.test(argStrings)) {
    return { icon: 'shell', verb: 'Терминал' };
  }
  if (lowerName.includes('hermes') || lowerName.includes('paseo') || lowerName.startsWith('dev_') || lowerName.includes('subagent')) {
    return { icon: 'agent', verb: 'Агент' };
  }
  if (lowerName.includes('hindsight') || lowerName.startsWith('memory_')) {
    return { icon: 'memory', verb: 'Память' };
  }
  if (lowerName === 'tempo_context') {
    return { icon: 'read', verb: 'Контекст' };
  }
  if (lowerName === 'tempo_command') {
    return { icon: 'fast', verb: 'Команда' };
  }
  return { icon: 'tool', verb: name };
}

function summarizeToolArgs(args?: Record<string, unknown>): string {
  if (!args || typeof args !== 'object') return '';
  if (args.action === 'start_server' || args.action === 'stop_server' || args.action === 'status' && args.port) {
    return [args.project || args.cwd, args.port && `localhost:${args.port}`].filter(Boolean).join(' · ');
  }
  for (const key of ['command', 'cmd', 'target', 'path', 'file', 'query', 'text', 'title', 'url', 'app', 'prompt', 'goal', 'name']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  const entries = Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .slice(0, 2)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return entries.join(' ');
}

function classifyActionSource(source: string, label?: string): { icon: ToolIconKind; verb: string } {
  const probe = `${source} ${label ?? ''}`.toLowerCase();
  if (/(будильн|alarm)/i.test(probe)) return { icon: 'alarm', verb: label || 'Будильник' };
  if (/(таймер|timer)/i.test(probe)) return { icon: 'timer', verb: label || 'Таймер' };
  switch (source) {
    case 'fast':
      return { icon: 'fast', verb: label || 'Команда' };
    case 'uia':
    case 'gui':
      return { icon: 'gui', verb: label || 'ПК' };
    case 'ocr':
    case 'context':
      return { icon: 'read', verb: label || 'Чтение' };
    case 'executor':
      return { icon: 'agent', verb: label || 'Агент' };
    case 'memory':
      return { icon: 'memory', verb: label || 'Память' };
    default:
      return { icon: 'tool', verb: label || source.toUpperCase() };
  }
}

function classifyTaskKind(kind: string, toolName?: string, title?: string): { icon: ToolIconKind; verb: string } {
  if (toolName) {
    const classified = classifyTool(toolName, title ? { command: title } : undefined);
    if (classified.icon !== 'tool') return classified;
  }
  switch (kind) {
    case 'shell':
      return { icon: 'shell', verb: 'Терминал' };
    case 'fs':
      return { icon: 'read', verb: 'Чтение' };
    case 'git':
      return { icon: 'git', verb: 'Git' };
    case 'mcp':
      return { icon: 'mcp', verb: 'MCP' };
    case 'hermes':
    case 'paseo':
    case 'subagent':
      return { icon: 'agent', verb: 'Агент' };
    default:
      return { icon: 'tool', verb: 'Шаг' };
  }
}

/**
 * Deduplicating upsert for streaming `live://transcript` deltas:
 * matches by turn prefix (`<uuid>:0` .. `<uuid>:final`) AND merges consecutive
 * identical/extending deltas emitted within 4 seconds so no duplicate rows appear.
 */
function upsertTranscriptEntry(
  prev: TranscriptEntry[],
  payload: { id?: string; role: string; text: string; final?: boolean; at?: number },
): TranscriptEntry[] {
  const trimmed = payload.text?.trim();
  if (!trimmed) return prev;
  const role: 'user' | 'model' = payload.role === 'user' ? 'user' : 'model';
  const prefix = extractTurnPrefix(payload.id);
  const stableId = prefix ? `turn:${role}:${prefix}` : `turn:${payload.id || `${role}-${payload.at ?? Date.now()}`}`;
  const atMs = payload.at ?? Date.now();
  const isFinal = payload.final !== false;

  const entry: TranscriptEntry = {
    id: stableId,
    turnPrefix: prefix,
    role,
    final: isFinal,
    atMs,
    text: trimmed,
  };

  const byPrefix = prev.findIndex(
    (item) => item.id === stableId || (prefix !== null && item.role === role && item.turnPrefix === prefix),
  );
  if (byPrefix !== -1) {
    const copy = prev.slice();
    copy[byPrefix] = { ...copy[byPrefix], ...entry, id: stableId };
    return copy;
  }

  for (let i = prev.length - 1; i >= 0; i--) {
    const item = prev[i];
    if (item.role !== role) break;
    const prevText = item.text.trim();
    const nearInTime = Math.abs(atMs - item.atMs) < 4000;
    const extendsOrRepeats =
      prevText.length > 0 && (trimmed === prevText || trimmed.startsWith(prevText) || prevText.startsWith(trimmed));
    if (!item.final || (nearInTime && extendsOrRepeats)) {
      const copy = prev.slice();
      copy[i] = {
        ...item,
        ...entry,
        text: trimmed.length >= prevText.length || isFinal ? trimmed : prevText,
      };
      return copy;
    }
    break;
  }

  const next = [...prev, entry];
  return next.length > 24 ? next.slice(-24) : next;
}

/** Monochrome animated floating companion orb reflecting voice, thinking, or active tool icon. */
function CompanionCloudOrb({
  state,
  level,
  activeTool,
  micMuted,
  isActive,
  size = 56,
  onStartWhenIdle,
}: {
  state: HudStatus['state'];
  level: number;
  activeTool: ActiveToolState | null;
  micMuted: boolean;
  isActive: boolean;
  size?: number;
  onStartWhenIdle: () => void;
}) {
  const isSpeaking = state === 'speaking';
  const isThinking = state === 'thinking';
  const isRecording = state === 'listening';
  const isReconnecting = state === 'connecting' || state === 'reconnecting';
  const isError = state === 'error';
  const isPaused = state === 'paused';

  const voiceBoost = isRecording || isSpeaking ? Math.min(0.18, level * 0.28) : 0;
  const scale = activeTool ? 1.07 : isThinking ? 1.03 : 1 + voiceBoost;
  const showSpinner = Boolean(activeTool) || isThinking || isReconnecting;
  const showPulseRing = isActive && (isRecording || isSpeaking || Boolean(activeTool) || isThinking);
  const haloOpacity = Math.min(0.42, 0.16 + level * 0.45);
  const ringScale = 1.04 + Math.min(0.28, level * 0.42);

  const renderInnerIcon = () => {
    const iconProps = {
      size: Math.round(size * 0.37),
      strokeWidth: 2.1,
      style: {
        color: isError ? '#e4e4e7' : '#ffffff',
        filter: 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.85))',
      },
    };
    if (activeTool) {
      switch (activeTool.icon) {
        case 'alarm':
          return <AlarmClock {...iconProps} />;
        case 'timer':
          return <Timer {...iconProps} />;
        case 'note':
          return <FileText {...iconProps} />;
        case 'task':
          return <CheckSquare {...iconProps} />;
        case 'web':
          return <Globe {...iconProps} />;
        case 'shell':
          return <Terminal {...iconProps} />;
        case 'read':
          return <Eye {...iconProps} />;
        case 'mcp':
          return <Blocks {...iconProps} />;
        case 'gui':
          return <MousePointerClick {...iconProps} />;
        case 'git':
          return <GitBranch {...iconProps} />;
        case 'agent':
          return <Bot {...iconProps} />;
        case 'memory':
          return <Brain {...iconProps} />;
        case 'fast':
          return <Sparkles {...iconProps} />;
        default:
          return <Wrench {...iconProps} />;
      }
    }
    if (isThinking) return <Brain {...iconProps} />;
    if (isSpeaking) return <AudioWaveform {...iconProps} />;
    if (isReconnecting) return <RefreshCw {...iconProps} />;
    if (isPaused) return <Pause {...iconProps} />;
    if (isRecording) return micMuted ? <MicOff {...iconProps} /> : <Mic {...iconProps} />;
    return <Mic {...iconProps} />;
  };

  const iconKindTag = activeTool
    ? `tool:${activeTool.icon}`
    : isThinking
      ? 'thinking'
      : isSpeaking
        ? 'speaking'
        : isReconnecting
          ? 'connecting'
          : isPaused
            ? 'paused'
            : isRecording
              ? micMuted
                ? 'muted'
                : 'recording'
              : 'idle';

  return (
    <button
      type="button"
      data-no-drag={!isActive ? true : undefined}
      data-testid="live-hud-orb"
      data-state-icon={iconKindTag}
      aria-label={isActive ? 'Индикатор активности Live' : 'Запустить Live'}
      title={isActive ? 'Перетащите, чтобы переместить виджет' : 'Нажмите, чтобы запустить Live'}
      onMouseDown={(e) => {
        if (isActive && e.button === 0) {
          e.stopPropagation();
          beginManualHudDrag(e);
        }
      }}
      onClick={() => {
        // Clicking the microphone while Live is active NEVER stops the session.
        if (!isActive) {
          onStartWhenIdle();
        }
      }}
      style={{
        position: 'relative',
        width: size,
        height: size,
        padding: 0,
        border: 'none',
        background: 'transparent',
        cursor: isActive ? 'grab' : 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        transform: `scale(${scale.toFixed(3)})`,
        transition: 'transform 130ms cubic-bezier(0.22, 1, 0.36, 1)',
        flexShrink: 0,
      }}
    >
      {/* Dual staggered audio-reactive ripple rings */}
      {showPulseRing && (
        <>
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 2,
              borderRadius: 9999,
              background: activeTool
                ? `radial-gradient(circle, rgba(129, 140, 248, ${(haloOpacity + 0.14).toFixed(2)}) 0%, rgba(56, 189, 248, 0) 74%)`
                : `radial-gradient(circle, rgba(255, 255, 255, ${haloOpacity.toFixed(2)}) 0%, rgba(255, 255, 255, 0) 72%)`,
              transform: `scale(${ringScale.toFixed(3)})`,
              transition: 'transform 90ms ease-out',
              animation: isSpeaking
                ? 'tempo-orb-pulse 1.05s ease-in-out infinite'
                : 'tempo-orb-pulse 1.75s ease-in-out infinite',
              pointerEvents: 'none',
            }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 9999,
              border: activeTool
                ? '1px solid rgba(129, 140, 248, 0.42)'
                : '1px solid rgba(255, 255, 255, 0.22)',
              animation: isSpeaking
                ? 'tempo-orb-ripple 1.2s cubic-bezier(0.16, 1, 0.3, 1) infinite'
                : 'tempo-orb-ripple 2.0s cubic-bezier(0.16, 1, 0.3, 1) infinite',
              pointerEvents: 'none',
            }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 9999,
              border: '1px solid rgba(255, 255, 255, 0.14)',
              animation: isSpeaking
                ? 'tempo-orb-ripple 1.2s cubic-bezier(0.16, 1, 0.3, 1) 0.55s infinite'
                : 'tempo-orb-ripple 2.0s cubic-bezier(0.16, 1, 0.3, 1) 0.9s infinite',
              pointerEvents: 'none',
            }}
          />
        </>
      )}

      {/* Dual counter-rotating orbital arcs during thinking / tool execution */}
      {showSpinner && (
        <>
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 9999,
              border: '1.5px solid rgba(255, 255, 255, 0.08)',
              borderTopColor: activeTool ? 'rgba(129, 140, 248, 0.95)' : 'rgba(255, 255, 255, 0.92)',
              borderRightColor: activeTool ? 'rgba(56, 189, 248, 0.55)' : 'rgba(255, 255, 255, 0.45)',
              animation: 'tempo-orb-spin 0.85s linear infinite',
              pointerEvents: 'none',
            }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 4,
              borderRadius: 9999,
              border: '1px solid transparent',
              borderBottomColor: 'rgba(255, 255, 255, 0.55)',
              borderLeftColor: 'rgba(255, 255, 255, 0.25)',
              animation: 'tempo-orb-spin 1.35s linear infinite reverse',
              pointerEvents: 'none',
            }}
          />
        </>
      )}

      {/* Organic 6-petal monochrome obsidian orb with continuous fluid rotation & morph */}
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          filter: 'drop-shadow(0 8px 18px rgba(0, 0, 0, 0.78))',
          animation: isSpeaking
            ? 'tempo-orb-drift 5.5s linear infinite'
            : isActive
              ? 'tempo-orb-drift 11s linear infinite'
              : 'tempo-orb-breathe 3.6s ease-in-out infinite',
        }}
      >
        <defs>
          <radialGradient id="tempo-monochrome-orb" cx="34%" cy="26%" r="78%">
            <stop offset="0%" stopColor={isSpeaking ? '#52525b' : isActive ? '#3f3f46' : '#27272a'} stopOpacity="0.98" />
            <stop offset="56%" stopColor="#18181b" stopOpacity="0.97" />
            <stop offset="100%" stopColor="#09090b" stopOpacity="0.99" />
          </radialGradient>
        </defs>
        <path
          d="M32 6 C39 6, 44 10, 46 15 C52 16, 57 21, 56 28 C59 33, 57 41, 51 44 C50 51, 44 56, 37 55 C33 59, 25 59, 21 54 C14 54, 9 49, 10 42 C6 37, 6 29, 11 25 C11 18, 17 13, 23 14 C25 9, 28 6, 32 6 Z"
          fill="url(#tempo-monochrome-orb)"
          stroke="none"
        />
      </svg>

      <span
        key={iconKindTag}
        data-testid="live-hud-state-icon"
        style={{
          position: 'relative',
          zIndex: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          animation: 'tempo-icon-pop 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {renderInnerIcon()}
      </span>
    </button>
  );
}

interface HudJobEvent {
  id?: string;
  kind?: string;
  status?: string;
  label?: string;
  detail?: string;
  summary?: string;
  toolName?: string;
  message?: string;
}

type HudActivityStatus = 'running' | 'done' | 'error' | 'cancelled';

interface HudActivity {
  id: string;
  icon: ToolIconKind;
  verb: string;
  detail: string;
  status: HudActivityStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  progress?: string;
  steps: string[];
  output?: string;
  jobKind?: string;
}

const HUD_ACTIVITY_LIMIT = 24;

function formatElapsedClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatActivityDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function appendActivityStep(steps: string[] | undefined, raw?: string): string[] {
  const text = (raw ?? '').trim();
  const base = steps ?? [];
  if (!text || base[base.length - 1] === text) return base;
  const next = [...base, text];
  return next.length > 12 ? next.slice(-12) : next;
}

function tailSnippet(raw?: string, maxLines = 4, maxChars = 320): string | undefined {
  const text = (raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return undefined;
  const lines = text.split('\n');
  let tail = lines.slice(-maxLines).join('\n').trim();
  if (tail.length > maxChars) tail = `…${tail.slice(-maxChars)}`;
  return tail;
}

function mergeActivityStatus(prev: HudActivityStatus, next: HudActivityStatus): HudActivityStatus {
  if (next === 'running') return prev;
  if (next === 'error') return prev === 'cancelled' ? prev : 'error';
  if (next === 'cancelled') return prev === 'error' ? prev : 'cancelled';
  return prev === 'error' || prev === 'cancelled' ? prev : next;
}

function mapActivityStatus(status?: string): HudActivityStatus {
  switch ((status || '').toLowerCase()) {
    case 'completed':
      return 'done';
    case 'failed':
      return 'error';
    case 'cancelled':
    case 'rolled_back':
      return 'cancelled';
    default:
      return 'running';
  }
}

function clampLedger(next: HudActivity[]): HudActivity[] {
  return next.length > HUD_ACTIVITY_LIMIT ? next.slice(-HUD_ACTIVITY_LIMIT) : next;
}

function applyJobToLedger(prev: HudActivity[], job: HudJobEvent, now: number): HudActivity[] {
  const jobId = job.id;
  if (!jobId) return prev;
  const kind = String(job.kind || 'mcp');
  const status = mapActivityStatus(job.status);
  const terminal = status !== 'running';
  const message = typeof job.message === 'string' ? job.message.trim() : '';
  const idx = prev.findIndex((item) => item.id === jobId);
  if (idx >= 0) {
    const existing = prev[idx];
    const endedAt = terminal ? (existing.endedAt ?? now) : existing.endedAt;
    const copy = prev.slice();
    copy[idx] = {
      ...existing,
      status: terminal ? mergeActivityStatus(existing.status, status) : existing.status,
      jobKind: existing.jobKind ?? kind,
      progress: message || existing.progress,
      steps: terminal ? existing.steps : appendActivityStep(existing.steps, message),
      output: terminal ? (tailSnippet(message) ?? existing.output ?? existing.progress) : existing.output,
      endedAt,
      durationMs: terminal
        ? (existing.durationMs ?? Math.max(0, (endedAt ?? now) - existing.startedAt))
        : existing.durationMs,
    };
    return copy;
  }
  const label = job.label || job.summary || job.detail || 'Процесс';
  const classified = classifyTaskKind(kind, job.toolName, label);
  const entry: HudActivity = {
    id: jobId,
    icon: classified.icon,
    verb: classified.verb,
    detail: label,
    status,
    startedAt: now,
    endedAt: terminal ? now : undefined,
    progress: message || undefined,
    steps: terminal ? [] : appendActivityStep([], message),
    output: terminal ? tailSnippet(message) : undefined,
    jobKind: kind,
  };
  return clampLedger([...prev, entry]);
}

function applyTaskToLedger(prev: HudActivity[], task: HudTaskRecord, now: number): HudActivity[] {
  if (!task?.id) return prev;
  const status = mapActivityStatus(task.status);
  const terminal = status !== 'running';
  const latestLog = Array.isArray(task.logs)
    ? [...task.logs].reverse().find((entry) => typeof entry?.message === 'string' && entry.message.trim())?.message
    : undefined;
  const message = latestLog?.trim();
  const idx = prev.findIndex((item) => item.id === task.id);
  if (idx >= 0) {
    const existing = prev[idx];
    const endedAt = terminal ? (existing.endedAt ?? now) : existing.endedAt;
    const copy = prev.slice();
    copy[idx] = {
      ...existing,
      status: terminal ? mergeActivityStatus(existing.status, status) : existing.status === 'running' ? 'running' : existing.status,
      progress: message || existing.progress,
      steps: terminal ? existing.steps : appendActivityStep(existing.steps, message),
      output: terminal ? (tailSnippet(message) ?? existing.output ?? existing.progress) : existing.output,
      endedAt,
      durationMs: terminal
        ? (existing.durationMs ?? Math.max(0, (endedAt ?? now) - existing.startedAt))
        : existing.durationMs,
    };
    return copy;
  }
  if (terminal) return prev;
  const { icon, verb } = classifyTaskKind(task.kind || 'subagent', task.toolName, task.title);
  const entry: HudActivity = {
    id: task.id,
    icon,
    verb,
    detail: task.title || task.detail || verb,
    status: 'running',
    startedAt:
      typeof task.createdAtMs === 'number' && task.createdAtMs > 0
        ? Math.min(task.createdAtMs, now)
        : typeof task.updatedAtMs === 'number' && task.updatedAtMs > 0
          ? Math.min(task.updatedAtMs, now)
          : now,
    progress: message || undefined,
    steps: appendActivityStep([], message),
  };
  return clampLedger([...prev, entry]);
}

function applyToolToLedger(
  prev: HudActivity[],
  tool: { id: string; icon: ToolIconKind; verb: string; detail: string },
  now: number,
): HudActivity[] {
  const idx = prev.findIndex((item) => item.id === tool.id);
  if (idx >= 0) {
    const existing = prev[idx];
    const copy = prev.slice();
    copy[idx] = {
      ...existing,
      icon: tool.icon,
      verb: tool.verb,
      detail: tool.detail,
      status: existing.status === 'running' ? 'running' : existing.status,
    };
    return copy;
  }
  const entry: HudActivity = {
    id: tool.id,
    icon: tool.icon,
    verb: tool.verb,
    detail: tool.detail,
    status: 'running',
    startedAt: now,
    steps: [],
  };
  return clampLedger([...prev, entry]);
}

function finishLedgerEntry(prev: HudActivity[], id: string, nextStatus: HudActivityStatus): HudActivity[] {
  const idx = prev.findIndex((item) => item.id === id);
  if (idx < 0) return prev;
  const existing = prev[idx];
  const status = mergeActivityStatus(existing.status, nextStatus);
  if (status === existing.status && existing.endedAt !== undefined) return prev;
  const now = Date.now();
  const endedAt = existing.endedAt ?? now;
  const copy = prev.slice();
  copy[idx] = {
    ...existing,
    status,
    endedAt,
    durationMs: existing.durationMs ?? Math.max(0, endedAt - existing.startedAt),
  };
  return copy;
}

function applyActionLogToLedger(
  prev: HudActivity[],
  ev: HudActionLog,
  now: number,
): HudActivity[] {
  const at = typeof ev.atMs === 'number' && ev.atMs > 0 ? ev.atMs : now;
  const actionId = ev.id || `action-${at}`;
  const { icon, verb } = classifyActionSource(ev.source || 'tool', ev.label);
  const detail = ev.detail || ev.label || verb;
  const status: HudActivityStatus = ev.ok ? 'done' : 'error';
  const duration = typeof ev.durationMs === 'number' ? ev.durationMs : typeof ev.ms === 'number' ? ev.ms : undefined;
  const stepText = ev.label && detail && ev.label !== detail ? `${ev.label}: ${detail}` : ev.label || detail;

  const idIdx = prev.findIndex((item) => item.id === actionId);
  if (idIdx >= 0) {
    const existing = prev[idIdx];
    const copy = prev.slice();
    copy[idIdx] = {
      ...existing,
      icon,
      verb: ev.label || existing.verb,
      detail,
      status: mergeActivityStatus(existing.status, status),
      progress: detail || ev.label || existing.progress,
      steps: appendActivityStep(existing.steps, stepText),
      output: tailSnippet(detail) ?? existing.output,
      durationMs: duration ?? existing.durationMs,
      endedAt: existing.endedAt ?? at,
    };
    return copy;
  }

  const entry: HudActivity = {
    id: actionId,
    icon,
    verb: ev.label || verb,
    detail,
    status,
    startedAt: Math.max(0, at - (duration ?? 0)),
    endedAt: at,
    durationMs: duration ?? 0,
    progress: ev.label || undefined,
    steps: [],
    output: tailSnippet(detail),
  };
  return clampLedger([...prev, entry]);
}

interface HudConfirmRequest {
  id: string;
  kind?: string;
  command?: string;
  category?: string;
  reason?: string;
  describe?: string;
  alternatives?: string[];
}

function isTaskActiveStatus(status?: string): boolean {
  const s = (status || '').toLowerCase();
  return (
    s === 'running' ||
    s === 'pending_approval' ||
    s === 'blocked' ||
    s === 'queued' ||
    s === 'starting' ||
    s === 'started' ||
    s === 'in_progress'
  );
}

export const LiveHud: React.FC = () => {
  const [status, setStatus] = useState<HudStatus>({ state: 'idle' });
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [activeTool, setActiveTool] = useState<ActiveToolState | null>(null);
  const [runningTaskCount, setRunningTaskCount] = useState(0);
  const [ledger, setLedger] = useState<HudActivity[]>([]);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [pinned, setPinned] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [agentLevel, setAgentLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [narration, setNarration] = useState<{ active: boolean; topic: string; segment: number } | null>(null);
  const [confirmReq, setConfirmReq] = useState<HudConfirmRequest | null>(null);
  const { replyMode, inputMode, setReplyMode, busy: modesBusy, error: modesError } = useLiveModes();
  const [modeError, setModeError] = useState<string | null>(null);
  const keyboardOnly = inputMode === 'keyboard';
  const isRu = I18nService.getLang() === 'ru';
  const replyOnLabel = isRu ? 'Озвучка включена' : 'Voice replies on';
  const replyOffLabel = isRu ? 'Озвучка выключена · ответы на экране' : 'Voice off · replies on screen';
  const keyboardOnlyLabel = isRu ? 'Только клавиатура' : 'Keyboard only';
  const captionsSpeakingLabel = isRu ? 'Отвечаю текстом' : 'Replying in text';

  // Enforce strictly transparent document canvas so WebView2 never flashes a white frame
  // during resize or session stop transitions.
  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    const rootEl = document.getElementById('root');
    if (rootEl) rootEl.style.background = 'transparent';
  }, []);

  const toolHoldTimerRef = useRef<number | null>(null);
  const inFlightToolsRef = useRef<Map<string, { tool: ActiveToolState; startedAt: number }>>(new Map());
  const runningTasksRef = useRef<Map<string, ActiveToolState>>(new Map());
  const heldToolRef = useRef<{ id: string; tool: ActiveToolState } | null>(null);
  const lastRequestedHeightRef = useRef<number | null>(null);
  const compactRef = useRef<HTMLDivElement | null>(null);
  const captionScrollRef = useRef<HTMLDivElement | null>(null);

  const isActive = status.state !== 'idle' && status.state !== 'error';

  const clearToolTimer = () => {
    if (toolHoldTimerRef.current !== null) {
      window.clearTimeout(toolHoldTimerRef.current);
      toolHoldTimerRef.current = null;
    }
  };

  // Dismiss context menu on outside click or blur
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

  useEffect(() => {
    let mounted = true;
    const unsubs: Array<() => void> = [];

    const recomputeActiveDisplay = () => {
      if (!mounted) return;
      const inFlight = Array.from(inFlightToolsRef.current.values());
      const tasks = Array.from(runningTasksRef.current.values());
      setRunningTaskCount(new Set(tasks.map((task) => task.id.slice(task.id.indexOf(':') + 1))).size);
      if (inFlight.length > 0) {
        setActiveTool(inFlight[inFlight.length - 1].tool);
      } else if (tasks.length > 0) {
        setActiveTool(tasks[tasks.length - 1]);
      } else if (heldToolRef.current) {
        setActiveTool(heldToolRef.current.tool);
      } else {
        setActiveTool(null);
      }
    };

    const startInFlightTool = (nextTool: ActiveToolState) => {
      clearToolTimer();
      heldToolRef.current = null;
      inFlightToolsRef.current.set(nextTool.id, { tool: nextTool, startedAt: Date.now() });
      recomputeActiveDisplay();
    };

    const finishInFlightTool = (targetId: string) => {
      const existing = inFlightToolsRef.current.get(targetId);
      if (!existing) return;
      inFlightToolsRef.current.delete(targetId);
      const elapsed = Date.now() - existing.startedAt;
      const remaining = Math.max(0, TOOL_ICON_HOLD_MS - elapsed);

      // If another tool or background task is currently running, switch to it immediately.
      if (inFlightToolsRef.current.size > 0 || runningTasksRef.current.size > 0 || remaining === 0) {
        recomputeActiveDisplay();
        return;
      }

      clearToolTimer();
      heldToolRef.current = { id: targetId, tool: existing.tool };
      recomputeActiveDisplay();
      toolHoldTimerRef.current = window.setTimeout(() => {
        toolHoldTimerRef.current = null;
        if (mounted && heldToolRef.current?.id === targetId) {
          heldToolRef.current = null;
          recomputeActiveDisplay();
        }
      }, remaining);
    };

    const upsertRunningTask = (id: string, taskTool: ActiveToolState | null) => {
      if (taskTool) {
        runningTasksRef.current.set(id, taskTool);
      } else {
        runningTasksRef.current.delete(id);
      }
      recomputeActiveDisplay();
    };

    const markLedgerTasksCancelled = () => {
      setLedger((prev) => {
        let changed = false;
        const now = Date.now();
        const next = prev.map((item) => {
          if (item.status !== 'running') return item;
          changed = true;
          const endedAt = item.endedAt ?? now;
          return {
            ...item,
            status: 'cancelled' as const,
            endedAt,
            durationMs: item.durationMs ?? Math.max(0, endedAt - item.startedAt),
          };
        });
        return changed ? next : prev;
      });
    };

    const hydrateTranscripts = () => {
      void invoke<Array<{ id?: string; role: string; text: string; final?: boolean; at?: number }>>(
        'live_hud_transcripts',
      )
        .then((items) => {
          if (!mounted || !Array.isArray(items) || items.length === 0) return;
          setTranscripts((prev) => items.reduce((acc, item) => upsertTranscriptEntry(acc, item), prev));
        })
        .catch(() => {});
    };

    const hydrateTasks = () => {
      void invoke<HudTaskRecord[]>('live_tasks_list')
        .then((tasks) => {
          if (!mounted || !Array.isArray(tasks)) return;
          const nextMap = new Map<string, ActiveToolState>();
          for (const task of tasks) {
            if (!task?.id || !isTaskActiveStatus(task.status)) continue;
            const { icon, verb } = classifyTaskKind(task.kind, task.toolName, task.title);
            const id = `task:${task.id}`;
            nextMap.set(id, {
              id,
              icon,
              verb,
              detail: task.title || task.detail || verb,
            });
          }
          runningTasksRef.current = nextMap;
          recomputeActiveDisplay();
          const now = Date.now();
          setLedger((prev) =>
            tasks.reduce((acc, task) => (isTaskActiveStatus(task.status) ? applyTaskToLedger(acc, task, now) : acc), prev),
          );
        })
        .catch(() => {});
    };

    void invoke<HudStatus>('live_status')
      .then((s) => {
        if (mounted && s && typeof s.state === 'string') setStatus(s);
      })
      .catch(() => {});
    hydrateTranscripts();
    hydrateTasks();

    void listen<HudStatus>('live://state', (ev) => {
      if (!mounted || !ev.payload) return;
      setStatus((prev) => ({ ...prev, ...ev.payload }));
      if (ev.payload.state === 'connecting') {
        setTranscripts([]);
        setLedger([]);
      }
      if (ev.payload.state === 'listening' || ev.payload.state === 'speaking') {
        const now = Date.now();
        let changed = false;
        for (const [id, entry] of inFlightToolsRef.current.entries()) {
          if (now - entry.startedAt > 10_000 || entry.tool.detail.includes('voice')) {
            inFlightToolsRef.current.delete(id);
            changed = true;
          }
        }
        if (changed) recomputeActiveDisplay();
      }
      if (ev.payload.state === 'idle' || ev.payload.state === 'error') {
        clearToolTimer();
        inFlightToolsRef.current.clear();
        runningTasksRef.current.clear();
        heldToolRef.current = null;
        setNarration(null);
        recomputeActiveDisplay();
        markLedgerTasksCancelled();
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen('live://voice-switched', () => {
      if (!mounted) return;
      clearToolTimer();
      heldToolRef.current = null;
      const switchedIds: string[] = [];
      for (const [id, entry] of inFlightToolsRef.current.entries()) {
        if (entry.tool.verb.toLowerCase().includes('voice')) {
          inFlightToolsRef.current.delete(id);
          switchedIds.push(id);
        }
      }
      recomputeActiveDisplay();
      if (switchedIds.length === 0) return;
      const now = Date.now();
      setLedger((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          if (!switchedIds.includes(item.id) || item.status !== 'running') return item;
          changed = true;
          const endedAt = item.endedAt ?? now;
          return {
            ...item,
            status: 'done' as const,
            endedAt,
            durationMs: item.durationMs ?? Math.max(0, endedAt - item.startedAt),
          };
        });
        return changed ? next : prev;
      });
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ active?: boolean; topic?: string; segment?: number }>('live://narration', (ev) => {
      if (!mounted || !ev.payload) return;
      if (ev.payload.active) {
        setNarration({
          active: true,
          topic: ev.payload.topic || 'Повествование',
          segment: ev.payload.segment || 1,
        });
      } else {
        setNarration(null);
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ id?: string; role: string; text: string; final?: boolean; at?: number }>('live://transcript', (ev) => {
      if (!mounted || !ev.payload) return;
      setTranscripts((prev) => upsertTranscriptEntry(prev, ev.payload));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudToolCall>('live://tool', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      const { icon, verb } = classifyTool(ev.payload.name || 'tool', ev.payload.args);
      const argSummary = summarizeToolArgs(ev.payload.args);
      const detail = argSummary || verb;
      startInFlightTool({ id: ev.payload.id, icon, verb, detail });
      const now = Date.now();
      setLedger((prev) => applyToolToLedger(prev, { id: ev.payload!.id, icon, verb, detail }, now));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ id?: string; ok?: boolean }>('live://tool-done', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      const id = ev.payload.id;
      const ok = ev.payload.ok !== false;
      finishInFlightTool(id);
      setLedger((prev) => finishLedgerEntry(prev, id, ok ? 'done' : 'error'));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudActionLog>('live://action-log', (ev) => {
      if (!mounted || !ev.payload) return;
      const payload = ev.payload;
      const now = Date.now();
      setLedger((prev) => applyActionLogToLedger(prev, payload, now));
      if (inFlightToolsRef.current.size > 0 || runningTasksRef.current.size > 0) return;
      const { icon, verb } = classifyActionSource(payload.source || 'tool', payload.label);
      const id = `action:${payload.id || now}`;
      startInFlightTool({
        id,
        icon,
        verb,
        detail: payload.detail || payload.label || verb,
      });
      finishInFlightTool(id);
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudTaskRecord & { __cleared?: boolean }>('live://task-updated', (ev) => {
      if (!mounted || !ev.payload) return;
      if (ev.payload.__cleared) {
        runningTasksRef.current.clear();
        recomputeActiveDisplay();
        markLedgerTasksCancelled();
        return;
      }
      if (!ev.payload.id) return;
      const task = ev.payload;
      const id = `task:${task.id}`;
      if (isTaskActiveStatus(task.status)) {
        const { icon, verb } = classifyTaskKind(task.kind, task.toolName, task.title);
        upsertRunningTask(id, {
          id,
          icon,
          verb,
          detail: task.title || task.detail || verb,
        });
      } else {
        upsertRunningTask(id, null);
      }
      const now = Date.now();
      setLedger((prev) => applyTaskToLedger(prev, task, now));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen('live://tasks-cleared', () => {
      if (!mounted) return;
      runningTasksRef.current.clear();
      recomputeActiveDisplay();
      markLedgerTasksCancelled();
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudConfirmRequest>('live://confirm', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      setConfirmReq(ev.payload);
      lastRequestedHeightRef.current = null;
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudJobEvent>('live://job', (ev) => {
      if (!mounted || !ev.payload?.id) return;
      const job = ev.payload;
      const id = `job:${job.id}`;
      if (isTaskActiveStatus(job.status)) {
        const { icon, verb } = classifyTaskKind(job.kind || 'subagent', job.toolName, job.label || job.summary);
        upsertRunningTask(id, {
          id,
          icon,
          verb,
          detail: job.label || job.summary || job.detail || verb,
        });
      } else {
        upsertRunningTask(id, null);
      }
      const now = Date.now();
      setLedger((prev) => applyJobToLedger(prev, job, now));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ visible?: boolean }>('live://hud-visibility', (ev) => {
      if (!mounted || typeof ev.payload?.visible !== 'boolean') return;
      setHudVisible(ev.payload.visible);
      if (ev.payload.visible) {
        lastRequestedHeightRef.current = null;
        hydrateTranscripts();
        hydrateTasks();
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    return () => {
      mounted = false;
      clearToolTimer();
      for (const u of unsubs) u();
    };
  }, []);

  const hasRunningActivity = ledger.some((item) => item.status === 'running');

  useEffect(() => {
    if (!hasRunningActivity) return;
    const id = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasRunningActivity]);

  // Poll mic & agent audio levels while active and HUD is visible
  useEffect(() => {
    if (!isActive || !hudVisible) return;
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
  }, [isActive, hudVisible]);

  const handleTogglePin = async () => {
    const next = !pinned;
    setPinned(next);
    await setHudAlwaysOnTop(next);
  };

  const handleStartLive = async () => {
    try {
      await pushLiveSettingsToBackend().catch(() => {});
      const s = await invoke<HudStatus>('live_start');
      if (s && typeof s.state === 'string') setStatus(s);
    } catch {
      // Main panel surfaces full start errors
    }
  };

  const handleResumeSession = async () => {
    await invoke('live_resume').catch(() => {});
  };

  const handleStopSession = async () => {
    if (isActive) {
      await invoke('live_stop').catch(() => {});
      return;
    }
    await handleStartLive();
  };

  const handleToggleMute = async () => {
    const next = !micMuted;
    setMicMuted(next);
    await invoke('live_set_mic_muted', { muted: next }).catch(() => {});
  };

  const handleToggleReplyMode = async () => {
    setModeError(null);
    try {
      await setReplyMode(replyMode === 'voice' ? 'captions' : 'voice');
    } catch (err) {
      setModeError(err instanceof Error ? err.message : String(err));
    }
  };
  const modeErrorText = modeError ?? modesError;

  const handleFocusMainLive = async () => {
    await invoke('focus_main_window', { tab: 'live', maximize: true }).catch(() => {});
  };

  const resolveConfirm = async (approved: boolean, alternate?: string) => {
    const current = confirmReq;
    if (!current) return;
    setConfirmReq(null);
    lastRequestedHeightRef.current = null;
    await invoke('live_confirm', { id: current.id, approved }).catch(() => {});
    if (!approved && alternate) {
      const prompts: Record<string, string> = {
        reobserve:
          'Пользователь отклонил предложенное действие. Сохрани все прежние ограничения пользователя. Пересмотри актуальный экран в переданном кадре и предложи безопасный способ.',
        point:
          'Пользователь отклонил предложенное действие. Сохрани все прежние ограничения пользователя. Спроси, на какой элемент или точку нужно указать, и покажи вариант.',
        clarify:
          'Пользователь отклонил предложенное действие. Сохрани все прежние ограничения пользователя. Коротко уточни, что именно он хочет сделать.',
      };
      const prompt = prompts[alternate] ?? prompts.clarify;
      void invoke('live_send_text', { text: prompt }).catch(() => {});
    }
  };

  const handleEscape = async () => {
    if (confirmReq) {
      void resolveConfirm(false);
      return;
    }
    if (ctxMenu) {
      setCtxMenu(null);
      return;
    }
    if (activeTool || status.state === 'thinking' || status.state === 'speaking') {
      await invoke('live_trigger_takeover').catch(() => {});
      return;
    }
    await invoke('live_toggle_hud', { open: false }).catch(() => {});
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const maxX = Math.max(8, window.innerWidth - 196);
    const maxY = Math.max(8, window.innerHeight - 190);
    setCtxMenu({
      x: Math.min(e.clientX, maxX),
      y: Math.min(e.clientY, maxY),
    });
  };

  const handleDragMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag]')) return;
    beginManualHudDrag(e);
  };

  const statusLabel =
    status.state === 'listening'
      ? keyboardOnly
        ? keyboardOnlyLabel
        : micMuted
          ? isRu
            ? 'Микрофон выкл.'
            : 'Mic off'
          : isRu
            ? 'Слушаю…'
            : 'Listening…'
      : status.state === 'thinking'
        ? isRu
          ? 'Думаю…'
          : 'Thinking…'
        : status.state === 'speaking'
          ? replyMode === 'captions'
            ? captionsSpeakingLabel
            : isRu
              ? 'Говорю…'
              : 'Speaking…'
          : status.state === 'reconnecting'
            ? 'Переподключение…'
            : status.state === 'paused'
              ? 'Пауза'
              : status.state === 'connecting'
                ? 'Подключение…'
                : status.state === 'error'
                  ? 'Ошибка'
                  : 'Tempo Live';

  const pillHeadline = activeTool
    ? `${activeTool.verb}: ${activeTool.detail}${runningTaskCount > 1 ? ` (+${runningTaskCount - 1})` : ''}`
    : statusLabel;

  const runningActivities = ledger.filter((item) => item.status === 'running');
  const currentActivity =
    runningActivities.length > 0 ? runningActivities[runningActivities.length - 1] : ledger[ledger.length - 1] ?? null;
  const currentIsRunning = currentActivity?.status === 'running';
  const currentOutput = currentActivity
    ? currentIsRunning
      ? currentActivity.progress || currentActivity.steps[currentActivity.steps.length - 1] || currentActivity.output
      : currentActivity.output || currentActivity.progress
    : undefined;
  const activityHistory = ledger
    .filter((item) => item.status !== 'running' && item.id !== (currentActivity && !currentIsRunning ? currentActivity.id : null))
    .slice(-2);
  const currentElapsed = currentActivity
    ? currentIsRunning
      ? formatElapsedClock(Math.max(0, clockNow - currentActivity.startedAt))
      : formatActivityDuration(currentActivity.durationMs)
    : '';

  const captionEntries: Array<{ id: string; role: 'user' | 'model'; text: string }> =
    transcripts.length > 0
      ? transcripts.slice(-2).map((item) => ({ id: item.id, role: item.role, text: item.text }))
      : status.state === 'error' && status.error?.message
        ? [{ id: 'hud-error', role: 'model', text: status.error.message }]
        : [];
  const captionSignature = captionEntries.map((item) => `${item.id}:${item.text}`).join('\n');
  const approxCaptionLines = captionEntries.reduce(
    (sum, entry) => sum + Math.max(1, Math.ceil(entry.text.length / 44)),
    0,
  );
  const ledgerCardHeight = ledger.length > 0 ? 64 : 0;
  const fallbackHeight = ctxMenu
    ? 248
    : captionEntries.length > 0
      ? Math.min(420, Math.max(188, 128 + approxCaptionLines * 22) + ledgerCardHeight)
      : 112 + ledgerCardHeight;

  // Auto-scroll caption box to newest line while streaming.
  useEffect(() => {
    const el = captionScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [captionSignature]);

  // Keep the native transparent window tightly fitted to visible content so it
  // never clips multi-line Skydive captions and never blocks clicks when compact.
  useEffect(() => {
    const requestResize = () => {
      const measured = compactRef.current ? Math.ceil(compactRef.current.getBoundingClientRect().height) : 0;
      const targetHeight = ctxMenu
        ? Math.max(248, measured > 0 ? Math.min(440, measured + 20) : 248)
        : measured > 0
          ? Math.min(440, Math.max(112, measured + 20))
          : fallbackHeight;
      if (lastRequestedHeightRef.current === targetHeight) return;
      lastRequestedHeightRef.current = targetHeight;
      void invoke('live_hud_resize', { height: targetHeight }).catch(() => {});
    };

    requestResize();

    if (typeof ResizeObserver === 'undefined' || !compactRef.current) return;
    const observer = new ResizeObserver(() => {
      requestResize();
    });
    observer.observe(compactRef.current);
    return () => observer.disconnect();
  }, [ctxMenu, fallbackHeight, captionSignature, hudVisible, ledger.length]);

  const orbLevel = isActive
    ? status.state === 'speaking'
      ? agentLevel
      : Math.max(micLevel, agentLevel * 0.5)
    : 0;

  const outlinedTextStyle: React.CSSProperties = {
    color: '#fafafa',
    textShadow: '0 1px 2px rgba(0, 0, 0, 0.95), 0 0 1px rgba(0, 0, 0, 0.9)',
    WebkitTextStroke: '0.2px rgba(0, 0, 0, 0.6)',
  };

  const contextMenuEl = ctxMenu && (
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
        minWidth: 192,
        padding: 4,
        borderRadius: 12,
        background: 'rgba(12, 12, 15, 0.98)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.78)',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        fontSize: 12,
      }}
    >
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
          borderRadius: 7,
          border: 'none',
          background: 'transparent',
          color: '#f4f4f5',
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <ArrowUpRight size={12} />
        <span>Полный чат и скриншоты</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="live-hud-ctx-reply"
        disabled={modesBusy}
        onClick={() => {
          setCtxMenu(null);
          void handleToggleReplyMode();
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 8px',
          borderRadius: 7,
          border: 'none',
          background: 'transparent',
          color: '#f4f4f5',
          cursor: modesBusy ? 'default' : 'pointer',
          textAlign: 'left',
          opacity: modesBusy ? 0.6 : 1,
        }}
      >
        {replyMode === 'voice' ? <Volume2 size={12} /> : <VolumeX size={12} />}
        <span>{replyMode === 'voice' ? replyOnLabel : replyOffLabel}</span>
      </button>
      {isActive && (
        <button
          type="button"
          role="menuitem"
          data-testid="live-hud-ctx-mute"
          onClick={() => {
            setCtxMenu(null);
            void handleToggleMute();
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 8px',
            borderRadius: 7,
            border: 'none',
            background: 'transparent',
            color: '#f4f4f5',
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          {micMuted ? <Mic size={12} /> : <MicOff size={12} />}
          <span>{micMuted ? 'Включить микрофон' : 'Выключить микрофон'}</span>
        </button>
      )}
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
          borderRadius: 7,
          border: 'none',
          background: 'transparent',
          color: '#f4f4f5',
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        {pinned ? <PinOff size={12} /> : <Pin size={12} />}
        <span>{pinned ? 'Открепить поверх окон' : 'Закрепить поверх окон'}</span>
      </button>
      {transcripts.length > 0 && (
        <button
          type="button"
          role="menuitem"
          data-testid="live-hud-ctx-clear"
          onClick={() => {
            setCtxMenu(null);
            setTranscripts([]);
            void invoke('live_hud_clear_transcripts').catch(() => {});
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 8px',
            borderRadius: 7,
            border: 'none',
            background: 'transparent',
            color: '#d4d4d8',
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          <Trash2 size={12} />
          <span>Очистить субтитры</span>
        </button>
      )}
      <div style={{ height: 1, background: 'rgba(255, 255, 255, 0.1)', margin: '2px 4px' }} />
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
          borderRadius: 7,
          border: 'none',
          background: 'transparent',
          color: '#d4d4d8',
          cursor: 'pointer',
          textAlign: 'left',
          fontWeight: 500,
        }}
      >
        <X size={12} />
        <span>Закрыть виджет</span>
      </button>
    </div>
  );

  return (
    <div
      data-testid="live-hud-root"
      onContextMenu={handleContextMenu}
      style={{
        width: '100vw',
        minHeight: '100%',
        padding: '6px 12px 14px',
        boxSizing: 'border-box',
        background: 'transparent',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        color: '#f4f4f5',
        userSelect: 'none',
      }}
      onKeyDown={(e) => {
        if (confirmReq && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === 'y' || key === 'н') {
            e.preventDefault();
            void resolveConfirm(true);
            return;
          }
          if (key === 'n' || key === 'т') {
            e.preventDefault();
            void resolveConfirm(false);
            return;
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          void handleEscape();
        }
      }}
    >
      <style>{`
        html, body, #root {
          background: transparent !important;
          border: none !important;
          outline: none !important;
          margin: 0 !important;
          overflow: hidden !important;
        }
        @keyframes tempo-orb-spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes tempo-orb-drift {
          0% { transform: rotate(0deg) scale(1); }
          50% { transform: rotate(180deg) scale(1.03); }
          100% { transform: rotate(360deg) scale(1); }
        }
        @keyframes tempo-orb-breathe {
          0%, 100% { transform: scale(0.98); }
          50% { transform: scale(1.03); }
        }
        @keyframes tempo-orb-pulse {
          0%, 100% { opacity: 0.55; }
          50% { opacity: 0.16; }
        }
        @keyframes tempo-orb-ripple {
          0% { transform: scale(0.92); opacity: 0.55; }
          100% { transform: scale(1.36); opacity: 0; }
        }
        @keyframes tempo-icon-pop {
          0% { transform: scale(0.72); opacity: 0.3; }
          65% { transform: scale(1.08); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        @keyframes tempo-hud-eq {
          0%, 100% { transform: scaleY(0.28); opacity: 0.55; }
          50% { transform: scaleY(1); opacity: 1; }
        }
        @keyframes tempo-caption-enter {
          0% { opacity: 0; transform: translateY(6px) scale(0.985); }
          100% { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes tempo-pill-shimmer {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(220%); }
        }
      `}</style>

      {/* =================================================================== */}
      {/* MONOCHROME SKYDIVE COMPANION WIDGET + SOLID BLACK CAPTION BUBBLE    */}
      {/* =================================================================== */}
      <div
        ref={compactRef}
        data-testid="live-hud-compact"
        onMouseDown={handleDragMouseDown}
        style={{
          width: '100%',
          height: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'flex-start',
          cursor: 'grab',
        }}
      >
        {/* Dynamic monochrome orb overlapping the top edge of the pill */}
        <div style={{ marginBottom: -10, zIndex: 3 }}>
          <CompanionCloudOrb
            state={status.state}
            level={orbLevel}
            activeTool={activeTool}
            micMuted={micMuted}
            isActive={isActive}
            size={56}
            onStartWhenIdle={() => void handleStartLive()}
          />
        </div>

        {/* Borderless monochrome obsidian capsule pill (no backdropFilter blur halo on Win32 transparent WebView2) */}
        <div
          data-testid="live-hud-pill"
          style={{
            position: 'relative',
            overflow: 'hidden',
            zIndex: 2,
            maxWidth: '100%',
            minWidth: 256,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 8px 6px 14px',
            borderRadius: 9999,
            background: '#09090b',
            border: 'none',
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.36)',
            transition: 'box-shadow 200ms ease',
          }}
        >
          {(activeTool || status.state === 'thinking' || status.state === 'connecting') && (
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: 0,
                bottom: 0,
                width: '45%',
                height: 2,
                background: 'linear-gradient(90deg, transparent, rgba(129, 140, 248, 0.9), rgba(56, 189, 248, 0.9), transparent)',
                animation: 'tempo-pill-shimmer 1.35s ease-in-out infinite',
                pointerEvents: 'none',
              }}
            />
          )}
          <span
            data-testid="live-hud-status-btn"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12.5,
              fontWeight: 600,
              letterSpacing: '-0.01em',
              textAlign: 'left',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              paddingRight: 2,
              ...outlinedTextStyle,
            }}
          >
            {narration?.active && !activeTool
              ? `Читаю: ${narration.topic}`
              : pillHeadline}
          </span>

          {/* Dynamic mini voice equalizer bars inside the pill when active */}
          {isActive && !micMuted && (
            <span
              aria-hidden="true"
              data-testid="live-hud-eq"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2.5,
                height: 14,
                paddingRight: 2,
                flexShrink: 0,
              }}
            >
              {[0, 1, 2, 3].map((idx) => {
                const harmonic = [0.7, 1.0, 0.85, 0.6][idx];
                const boost = Math.min(1, 0.25 + orbLevel * 1.65 * harmonic);
                const duration = status.state === 'speaking' ? 0.52 + idx * 0.09 : 0.95 + idx * 0.12;
                return (
                  <span
                    key={idx}
                    style={{
                      width: 2.5,
                      height: Math.round(6 + boost * 8),
                      borderRadius: 9999,
                      background: status.state === 'speaking' ? '#ffffff' : 'rgba(244, 244, 245, 0.72)',
                      transformOrigin: 'center',
                      transition: 'height 85ms ease-out',
                      animation: `tempo-hud-eq ${duration.toFixed(2)}s ease-in-out ${(idx * 0.11).toFixed(2)}s infinite`,
                    }}
                  />
                );
              })}
            </span>
          )}

          {/* Speaker toggle (voice replies vs on-screen captions) — separate from microphone */}
          <button
            type="button"
            data-no-drag
            data-testid="live-hud-reply-mode-btn"
            aria-pressed={replyMode === 'voice'}
            aria-label={replyMode === 'voice' ? replyOnLabel : replyOffLabel}
            title={modeErrorText || (replyMode === 'voice' ? replyOnLabel : replyOffLabel)}
            disabled={modesBusy}
            onClick={() => void handleToggleReplyMode()}
            style={{
              width: 26,
              height: 26,
              borderRadius: 9999,
              border: replyMode === 'voice' ? '1px solid rgba(244, 244, 245, 0.32)' : '1px solid rgba(255, 255, 255, 0.1)',
              background: replyMode === 'voice' ? 'rgba(244, 244, 245, 0.14)' : 'transparent',
              color: replyMode === 'voice' ? '#fafafa' : '#a1a1aa',
              cursor: modesBusy ? 'default' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              opacity: modesBusy ? 0.6 : 1,
            }}
          >
            {replyMode === 'voice' ? <Volume2 size={12} /> : <VolumeX size={12} />}
          </button>

          {isActive && status.state !== 'paused' && (
            <button type="button" data-no-drag data-testid="live-hud-pause-btn"
              aria-label={isRu ? 'Пауза Live' : 'Pause Live'}
              title={isRu ? 'Пауза Live · прервать текущее действие' : 'Pause Live and interrupt current action'}
              onClick={() => void invoke('live_pause').catch(() => {})}
              style={{ width: 26, height: 26, borderRadius: '50%', color: '#fafafa', cursor: 'pointer', flexShrink: 0 }}>
              <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" style={{ margin: 'auto' }}>
                <path d="M3 2h3v10H3zM8 2h3v10H8z" />
              </svg>
            </button>
          )}
          {status.state === 'paused' && (
            <button
              type="button"
              data-no-drag
              data-testid="live-hud-resume-btn"
              aria-label={isRu ? 'Продолжить Live' : 'Resume Live'}
              title={isRu ? 'Продолжить Live' : 'Resume Live'}
              onClick={() => void handleResumeSession()}
              style={{
                height: 26,
                padding: '0 9px',
                borderRadius: 9999,
                border: '1px solid rgba(244, 244, 245, 0.32)',
                background: '#f4f4f5',
                color: '#09090b',
                cursor: 'pointer',
                fontSize: 11,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              {isRu ? 'Продолжить' : 'Resume'}
            </button>
          )}

          {/* Dedicated white monochrome Stop / Start button (matching screenshot) */}
          <button
            type="button"
            data-no-drag
            data-testid="live-hud-stop-btn"
            aria-label={isActive ? 'Остановить Live' : 'Запустить Live'}
            title={isActive ? 'Остановить Live' : 'Запустить Live'}
            onClick={() => void handleStopSession()}
            style={{
              width: 26,
              height: 26,
              borderRadius: 9999,
              border: 'none',
              background: isActive ? '#f4f4f5' : '#27272a',
              color: isActive ? '#09090b' : '#f4f4f5',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {isActive ? <Square size={9} fill="currentColor" /> : <Mic size={12} />}
          </button>

          <button
            type="button"
            data-no-drag
            data-testid="live-hud-close-btn"
            aria-label="Закрыть виджет"
            title="Закрыть виджет (Esc)"
            onClick={() => void invoke('live_toggle_hud', { open: false }).catch(() => {})}
            style={{
              width: 20,
              height: 20,
              borderRadius: 9999,
              border: 'none',
              background: 'transparent',
              color: '#a1a1aa',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <X size={12} />
          </button>
        </div>

        {ledger.length > 0 && currentActivity && (
          <div
            data-no-drag
            data-testid="live-hud-activity"
            data-status={currentActivity.status}
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              marginTop: 7,
              width: 'auto',
              maxWidth: 348,
              padding: '8px 12px',
              borderRadius: 16,
              background: '#000000',
              boxShadow: '0 4px 14px rgba(0, 0, 0, 0.42)',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              cursor: 'grab',
              animation: 'tempo-caption-enter 160ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <div
              data-testid="live-hud-activity-current"
              style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}
            >
              {currentIsRunning ? (
                <Loader2
                  size={13}
                  className="animate-spin"
                  style={{ color: '#fafafa', flexShrink: 0 }}
                  aria-hidden="true"
                />
              ) : currentActivity.status === 'done' ? (
                <CheckCircle2 size={13} style={{ color: '#4ade80', flexShrink: 0 }} aria-hidden="true" />
              ) : currentActivity.status === 'cancelled' ? (
                <Square size={9} fill="currentColor" style={{ color: '#a1a1aa', flexShrink: 0 }} aria-hidden="true" />
              ) : (
                <XCircle size={13} style={{ color: '#f87171', flexShrink: 0 }} aria-hidden="true" />
              )}
              <span
                data-testid="live-hud-activity-label"
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 12.5,
                  fontWeight: 600,
                  letterSpacing: '-0.01em',
                  color: '#fafafa',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {currentActivity.verb}: {currentActivity.detail}
                {currentIsRunning && runningActivities.length > 1 ? ` (+${runningActivities.length - 1})` : ''}
              </span>
              {currentIsRunning && currentActivity.steps.length > 1 && (
                <span
                  data-testid="live-hud-activity-steps"
                  style={{ fontSize: 10.5, color: '#a1a1aa', flexShrink: 0, whiteSpace: 'nowrap' }}
                >
                  {isRu ? 'Событий' : 'Events'}: {currentActivity.steps.length}
                </span>
              )}
              {currentElapsed && (
                <span
                  data-testid="live-hud-activity-elapsed"
                  style={{
                    fontSize: 11,
                    color: '#a1a1aa',
                    fontVariantNumeric: 'tabular-nums',
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {currentElapsed}
                </span>
              )}
            </div>
            {currentOutput && (
              <div
                data-testid="live-hud-activity-output"
                style={{
                  fontSize: 11,
                  lineHeight: 1.35,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  color: '#d4d4d8',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  maxHeight: 46,
                  overflow: 'hidden',
                  userSelect: 'text',
                }}
              >
                {currentOutput}
              </div>
            )}
            {activityHistory.length > 0 && (
              <div
                data-testid="live-hud-activity-history"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  paddingTop: 3,
                  borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                }}
              >
                {activityHistory.map((item) => (
                  <div
                    key={item.id}
                    data-testid="live-hud-activity-row"
                    data-status={item.status}
                    style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
                  >
                    {item.status === 'done' ? (
                      <CheckCircle2 size={11} style={{ color: '#4ade80', flexShrink: 0 }} aria-hidden="true" />
                    ) : item.status === 'cancelled' ? (
                      <Square size={8} fill="currentColor" style={{ color: '#a1a1aa', flexShrink: 0 }} aria-hidden="true" />
                    ) : (
                      <XCircle size={11} style={{ color: '#f87171', flexShrink: 0 }} aria-hidden="true" />
                    )}
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 11,
                        color: '#a1a1aa',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.verb}: {item.output ? item.output.split('\n')[0] : item.detail}
                    </span>
                    {formatActivityDuration(item.durationMs) && (
                      <span style={{ fontSize: 10, color: '#71717a', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                        {formatActivityDuration(item.durationMs)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Compact Skydive-style pure black borderless rounded live caption bubble */}
        {captionEntries.length > 0 && (
          <div
            ref={captionScrollRef}
            data-testid="live-hud-caption"
            style={{
              marginTop: 7,
              width: 'auto',
              maxWidth: 348,
              maxHeight: 112,
              overflowY: 'auto',
              padding: '8px 13px',
              borderRadius: 16,
              background: '#000000',
              border: 'none',
              boxShadow: '0 4px 14px rgba(0, 0, 0, 0.42)',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              cursor: 'grab',
              animation: 'tempo-caption-enter 160ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {captionEntries.map((entry) => (
              <div
                key={entry.id}
                data-role={entry.role}
                style={{
                  fontSize: 13,
                  lineHeight: 1.42,
                  fontWeight: 500,
                  letterSpacing: '-0.005em',
                  color: entry.role === 'user' ? '#a1a1aa' : '#ffffff',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  userSelect: 'text',
                }}
              >
                {entry.text}
              </div>
            ))}
          </div>
        )}

        {confirmReq && (
          <div
            data-testid="live-hud-confirm"
            data-no-drag
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              marginTop: 8,
              width: 'auto',
              maxWidth: 348,
              padding: '10px 12px',
              borderRadius: 14,
              background: '#000000',
              boxShadow: '0 6px 18px rgba(0, 0, 0, 0.55)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              cursor: 'default',
            }}
          >
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: '#fbbf24', textTransform: 'uppercase' }}>
              {confirmReq.category || confirmReq.kind || 'confirm'}
            </div>
            <div
              style={{
                fontSize: 12.5,
                lineHeight: 1.38,
                color: '#fafafa',
                wordBreak: 'break-word',
                whiteSpace: 'pre-wrap',
                maxHeight: 96,
                overflowY: 'auto',
              }}
            >
              {confirmReq.describe || confirmReq.command || confirmReq.kind || 'Требуется подтверждение'}
            </div>
            {confirmReq.reason && (
              <div style={{ fontSize: 11.5, lineHeight: 1.35, color: '#a1a1aa', wordBreak: 'break-word' }}>
                {confirmReq.reason}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="live-hud-confirm-yes"
                onClick={() => void resolveConfirm(true)}
                style={{ flex: 1, minWidth: 96, padding: '5px 8px', borderRadius: 8, border: 'none', background: '#fafafa', color: '#09090b', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
              >
                Подтвердить (Y)
              </button>
              <button
                type="button"
                data-testid="live-hud-confirm-no"
                onClick={() => void resolveConfirm(false)}
                style={{ flex: 1, minWidth: 96, padding: '5px 8px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.24)', background: 'transparent', color: '#fafafa', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}
              >
                Отклонить (N)
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['reobserve', 'point', 'clarify'] as const).map((alt) => (
                <button
                  key={alt}
                  type="button"
                  data-testid={`live-hud-confirm-${alt}`}
                  onClick={() => void resolveConfirm(false, alt)}
                  style={{ flex: 1, minWidth: 84, padding: '4px 6px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.16)', background: 'transparent', color: '#a1a1aa', fontSize: 11, cursor: 'pointer' }}
                >
                  {alt === 'reobserve' ? 'Пересмотреть' : alt === 'point' ? 'Указать' : 'Уточнить'}
                </button>
              ))}
            </div>
          </div>
        )}

        {contextMenuEl}
      </div>
    </div>
  );
};

export default LiveHud;
