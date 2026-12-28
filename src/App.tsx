import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Clock,
  Bell,
  FileText,
  BarChart2,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Mic,
  Power,
  Square,
  AudioLines,
  Languages,
  Briefcase,
  AudioWaveform,
  PenLine,
} from 'lucide-react';
import { SpeechPanel } from './components/speech/SpeechPanel';
import { TranslatorPanel } from './components/translate/TranslatorPanel';
import { InterviewView } from './components/interview/InterviewView';

import { TitleBar } from './components/TitleBar';
import { MiniOverlay } from './components/MiniOverlay';
import { ResizeHandles } from './components/ResizeHandles';
import { AIChat } from './components/AIChat';
import { LiveConfirmCard } from './components/LiveConfirmCard';
import { installLiveToolHost } from './services/liveTools';
import type { AIActionPlan } from './services/aiCompiler';
import { DashboardView } from './components/DashboardView';
import { SettingsView } from './components/SettingsView';
import { Alarms } from './components/Alarms';
import { NotesView } from './components/NotesView';
import { DrawingsView } from './components/DrawingsView';
import { StatsView } from './components/StatsView';
import { RecordingsView } from './components/RecordingsView';
import { AlarmCenter, type MissedAlarm } from './components/AlarmCenter';
import { loadNotificationSettings } from './services/notificationSettings';
import { listen } from '@tauri-apps/api/event';
import { CommandPalette } from './components/CommandPalette';

import { DictationIndicator } from './components/DictationIndicator';
import { SttNotices } from './components/SttNotices';
import { AppContextMenu } from './components/AppContextMenu';
import { CaptureOverlay } from './components/screenshot/CaptureOverlay';
import { ConfirmOsCard } from './components/ConfirmOsCard';
import { LiveVoice, type LiveConfirmRequest } from './services/liveVoice';
import { startLiveTasks } from './services/liveTasks';
import { LIVE_TASK_CONFIRM_SETTLED_EVENT } from './components/LiveTasksDrawer';
import { LiveHubView } from './components/LiveHubView';
import { onOpenCapture } from './services/screenshots';
import { DynamicBackground } from './components/DynamicBackground';
import { I18nService } from './services/i18n';
import { loadAccent, migrateLegacyPreferences } from './services/generalSettings';
import { pruneOnStartup } from './services/assets';
import { themeFromTokens } from './constants/themes';
import { ACCENTS, AccentId, applyAccent } from './constants/design';
import {
  ThemeColors,
  AlarmItem,
  AISettings,
  TaskItem,
  NoteItem,
  DynamicUIConfig,
  DEFAULT_DYNAMIC_UI,
  ChatMessage,
  BlockSettings,
} from './types';
import { BLOCK_PRESETS } from './types/focus';
import { DEFAULT_AI_SETTINGS, StoreService } from './services/store';
import { windowService } from './services/window';
import {
  detectPortable,
  checkForUpdate,
  type UpdateInfo,
} from './services/update';
import { isTauri } from './services/platform';
import { installShortcutLayer } from './services/shortcuts';
import { registerDefaultCommands } from './services/commands';
import { onDataChanged } from './services/appEvents';
import { listAlarms, toggleAlarm } from './services/alarms';
import { listTasks } from './services/tasks';
import { listNotes } from './services/notes';
import { startBackgroundSyncLoop } from './services/sync';
import { TimerService } from './services/timer';

interface StoredChatShape {
  id: string;
  role?: 'user' | 'assistant' | 'system';
  content?: string;
  sender?: 'user' | 'assistant' | 'system';
  text?: string;
  timestamp?: string;
}

function mapStoredToChatMessage(msg: ChatMessage | StoredChatShape): ChatMessage {
  const sender: 'user' | 'assistant' | 'system' =
    'sender' in msg && msg.sender
      ? msg.sender
      : 'role' in msg && msg.role === 'assistant'
        ? 'assistant'
        : 'role' in msg && msg.role === 'system'
          ? 'system'
          : 'user';
  const text = 'text' in msg && msg.text ? msg.text : 'content' in msg && msg.content ? msg.content : '';
  return {
    id: msg.id,
    sender,
    text,
    timestamp: msg.timestamp || new Date().toISOString(),
    sessionId:
      ('sessionId' in msg && msg.sessionId) ||
      ('session_id' in msg && typeof (msg as Record<string, unknown>).session_id === 'string'
        ? ((msg as Record<string, unknown>).session_id as string)
        : 'default'),
  };
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null; componentStack: string | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null, componentStack: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('App Uncaught Crash:', error, errorInfo);
    // Minified JS stacks name nothing; the component stack names the tree.
    this.setState({ componentStack: errorInfo.componentStack ?? null });
  }

  render() {
    if (this.state.hasError) {
      const stack = this.state.error?.stack ?? '';
      const tree = this.state.componentStack ?? '';
      return (
        <div className="w-full h-full p-6 flex flex-col items-center justify-center bg-[var(--bg)] text-[var(--text)] select-none">
          <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400 mb-4 font-bold text-xl">
            !
          </div>
          <h2 className="text-base font-semibold mb-1" data-testid="app-crash-message">
            {this.state.error?.message || 'Что-то пошло не так'}
          </h2>
          <p className="text-xs text-[var(--text-muted)] max-w-[280px] text-center mb-5 leading-relaxed">
            Интерфейс столкнулся с непредвиденной ошибкой при рендере.
          </p>
          {(stack || tree) && (
            <details className="max-w-[520px] w-full mb-5 rounded-xl border border-[var(--border)] bg-[var(--surface)]/60 p-3 text-left">
              <summary className="text-xs text-[var(--text-muted)] cursor-pointer select-text">
                Технические детали (для разработчика)
              </summary>
              {tree && (
                <pre
                  data-testid="app-crash-tree"
                  className="mt-2 text-[10px] font-mono text-[var(--accent)] whitespace-pre-wrap break-all max-h-32 overflow-y-auto select-text"
                >
                  {tree.split('\n').slice(0, 10).join('\n')}
                </pre>
              )}
              <pre
                data-testid="app-crash-stack"
                className="mt-2 text-[10px] font-mono text-[var(--text-muted)] whitespace-pre-wrap break-all max-h-48 overflow-y-auto select-text"
              >
                {stack.split('\n').slice(0, 12).join('\n')}
              </pre>
            </details>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => this.setState({ hasError: false, error: null, componentStack: null })}
            >
              Попробовать снова
            </button>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-[var(--accent)] hover:opacity-90 text-[var(--bg)] font-semibold rounded-xl text-xs transition-opacity"
            >
              Перезагрузить
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export type ScreenId = 'live' | 'dashboard' | 'alarms' | 'notes' | 'drawings' | 'recordings' | 'stats' | 'stt' | 'translate' | 'interview' | 'settings';
type SectionId = ScreenId;

interface NavSection {
  id: SectionId;
  label: string;
  icon: React.ReactNode;
  group: string;
}

/** Screens the shell will navigate to. Removed screens (day/calendar/tasks/lists) are ignored, never rendered; their stored data is untouched. */
const NAVIGABLE_SCREENS: readonly ScreenId[] = [
  'live', 'dashboard', 'alarms', 'notes', 'drawings', 'recordings', 'stats', 'stt', 'translate', 'interview', 'settings',
];

/**
 * True when this webview is the mini overlay window rather than the main app.
 *
 * Read once per mount, not per render: the query string cannot change without a
 * reload, and reading it during render keeps the branch out of the hook order.
 */
function isMiniOverlayWindow(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('window') === 'mini-overlay';
}

/**
 * The main window's shell.
 *
 * Split from the default export so the mini overlay branch never has to return
 * before this component's hooks run: an early return above a `useState` breaks
 * the hook order the moment the window mode changes.
 */
function MainShell() {
  const [hydrated, setHydrated] = useState(false);
  /** Repaints the chrome when the interface language changes. */
  const [, setLangTick] = useState(0);
  useEffect(() => I18nService.subscribe(() => setLangTick((n) => n + 1)), []);
  const t = I18nService.t();
  const [accentKey, setAccentKey] = useState<AccentId>(() => {
    return loadAccent();
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    return StoreService.getPreference<boolean>('tempo_sidebar_collapsed', false);
  });
  const [screen, setActiveTab] = useState<ScreenId | 'practice'>('live');
  const activeTab = screen === 'practice' ? 'interview' : screen;
  const [initialSettingsSection, setInitialSettingsSection] = useState<'general' | 'ai' | 'voice' | 'integrations' | 'shortcuts' | 'notifications' | 'about'>('general');
  const openSettingsSection = (section: 'general' | 'ai' | 'voice' | 'integrations' | 'shortcuts' | 'notifications' | 'about' = 'general') => {
    setInitialSettingsSection(section);
    setActiveTab('settings');
  };

  // Allow the floating Live HUD to focus Tempo directly on the requested tab,
  // and keep the native system tray menu language synced with the UI language.
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('set_tray_language', { lang: I18nService.getLang() }))
      .catch(() => {});
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ tab?: ScreenId }>('tempo://focus-tab', (ev) => {
          if (!cancelled && ev.payload?.tab) {
            setActiveTab(ev.payload.tab);
          }
        }),
      )
      .then((u) => {
        if (cancelled) u();
        else unlisten = u;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
  const [liveState, setLiveState] = useState(() => LiveVoice.status()?.state ?? 'idle');
  const liveActive = liveState !== 'idle' && liveState !== 'error';
  const [stopFailed, setStopFailed] = useState(false);
  const stopSession = async () => {
    setStopFailed(false);
    try {
      await LiveVoice.stop();
    } catch {
      setStopFailed(true);
    }
  };
  const [voicePlan, setVoicePlan] = useState<{
    plan: AIActionPlan;
    resolve: (approved: boolean) => void;
  } | null>(null);
  // A Live session can continue when the user navigates away from AI.
  // FIFO queue: simultaneous requests are shown one at a time in arrival
  // order — a later request never overwrites an earlier pending one.
  const [osConfirmQueue, setOsConfirmQueue] = useState<Array<{ req: LiveConfirmRequest; at: number }>>([]);
  const osConfirmReq = osConfirmQueue[0]?.req ?? null;
  // Arrival stamps + decided ids live in refs so decisions stay correct
  // regardless of which render captured the callback.
  const confirmAtRef = useRef(new Map<string, number>());
  const decidedRef = useRef(new Set<string>());
  const decideOsConfirm = useCallback((req: LiveConfirmRequest, approved: boolean) => {
    if (decidedRef.current.has(req.id)) return;
    decidedRef.current.add(req.id);
    const at = confirmAtRef.current.get(req.id);
    confirmAtRef.current.delete(req.id);
    // An approval landing after the 120 s window is stale: decline instead.
    const effectiveApproved = approved && at !== undefined && Date.now() - at <= 120_000;
    setOsConfirmQueue((prev) => prev.filter((e) => e.req.id !== req.id));
    void LiveVoice.confirm(req.id, effectiveApproved);
  }, []);
  const osConfirmHeadId = osConfirmQueue[0]?.req.id;
  const osConfirmHeadAt = osConfirmQueue[0]?.at;
  const osConfirmHeadReq = osConfirmQueue[0]?.req;
  const [isPinned, setIsPinned] = useState(false);
  const [isCompact, setIsCompact] = useState(false);

  // Entities state
  const [alarms, setAlarms] = useState<AlarmItem[]>([]);
  const [missedAlarms, setMissedAlarms] = useState<MissedAlarm[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [timerMinutes, setTimerMinutes] = useState<number | undefined>(undefined);

  // The initial AI screen requests the catalog before entity hydration finishes.
  // Never send a configured provider's key to a hard-coded startup endpoint.
  const [aiSettings, setAiSettings] = useState<AISettings>(() => ({
    ...DEFAULT_AI_SETTINGS,
    baseUrl: StoreService.getPreference('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl),
    model: StoreService.getPreference('tempo_ai_model', DEFAULT_AI_SETTINGS.model),
  }));

  const [dynamicUi, setDynamicUi] = useState<DynamicUIConfig>(DEFAULT_DYNAMIC_UI);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const chatDirty = useRef(false);
  const chatWrites = useRef(Promise.resolve());
  useEffect(() => {
    if (!chatDirty.current) return;
    chatDirty.current = false;
    chatWrites.current = chatWrites.current
      .then(() => StoreService.persist({ chatMessages }))
      .catch((error) => console.error('Failed to save chat history:', error));
  }, [chatMessages]);

  const [alarmVolume, setAlarmVolume] = useState<number>(() =>
    StoreService.getPreference<number>('tempo_alarm_volume', 0.8),
  );
  const [alarmEnabled, setAlarmEnabled] = useState<boolean>(() =>
    StoreService.getPreference<boolean>('tempo_alarm_enabled', true),
  );

  const [blockSettings, setBlockSettings] = useState<BlockSettings>(BLOCK_PRESETS[0]);

  // Update state found by background check
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);

  const [isCaptureOpen, setIsCaptureOpen] = useState(false);

  useEffect(() => {
    const unsub = onOpenCapture(() => {
      setIsCaptureOpen(true);
    });
    const handleCustom = () => {
      setIsCaptureOpen(true);
    };
    window.addEventListener('tempo:open-screenshot', handleCustom);
    return () => {
      unsub();
      window.removeEventListener('tempo:open-screenshot', handleCustom);
    };
  }, []);
  const handleDisableAlarm = useCallback(
    (id: string) => {
      setAlarms((prev) => {
        const updated = prev.map((a) => (a.id === id ? { ...a, enabled: false } : a));
        void StoreService.persist({ alarms: updated });
        return updated;
      });
      void toggleAlarm(id, false);
    },
    [setAlarms],
  );

  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    listen<MissedAlarm>('alarm://missed', (event) => {
      const item = event.payload;
      if (!item || !item.id) return;
      setMissedAlarms((prev) => {
        if (prev.some((m) => m.id === item.id)) return prev;
        return [...prev, item];
      });
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);
  useEffect(registerDefaultCommands, []);
  // Initialize theme accent and shortcut layer
  useEffect(() => {
    applyAccent(accentKey);
  }, [accentKey]);

  useEffect(() => {
    if (typeof installShortcutLayer === 'function') {
      try {
        const cleanup = installShortcutLayer();
        return () => {
          if (typeof cleanup === 'function') cleanup();
        };
      } catch (err) {
        console.warn('Shortcut layer installation failed:', err);
      }
    }
  }, []);

  useEffect(() => {
    let pending: ((approved: boolean) => void) | null = null;
    const unsubscribe = installLiveToolHost({
      confirm: (plan) => {
        if (pending) return Promise.resolve(false);
        const { promise, resolve } = Promise.withResolvers<boolean>();
        pending = resolve;
        setVoicePlan({ plan, resolve: (approved) => {
          pending = null;
          setVoicePlan(null);
          resolve(approved);
        } });
        return promise;
      },
    });
    return () => {
      unsubscribe();
      pending?.(false);
    };
  }, []);

  useEffect(
    () =>
      LiveVoice.subscribeConfirm((req) => {
        if (confirmAtRef.current.has(req.id) || decidedRef.current.has(req.id)) return;
        const at = Date.now();
        confirmAtRef.current.set(req.id, at);
        setOsConfirmQueue((prev) => [...prev, { req, at }]);
      }),
    [],
  );

  useEffect(() => {
    startLiveTasks();
    const settle = (event: Event) => {
      const { confirmId } = (event as CustomEvent<{ confirmId: string }>).detail;
      if (!confirmAtRef.current.delete(confirmId)) return;
      decidedRef.current.add(confirmId);
      setOsConfirmQueue((queue) => queue.filter(({ req }) => req.id !== confirmId));
    };
    window.addEventListener(LIVE_TASK_CONFIRM_SETTLED_EVENT, settle);
    return () => window.removeEventListener(LIVE_TASK_CONFIRM_SETTLED_EVENT, settle);
  }, []);

  // Global Live Agent invoke hotkey (`tempo://live-invoke`): starts or toggles
  // Live cleanly through the shared LiveVoice service when pressed from any app.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void listen('tempo://live-invoke', () => {
      const st = LiveVoice.status()?.state ?? 'idle';
      if (st === 'idle' || st === 'error') {
        void LiveVoice.start().catch(() => {});
      } else if (st === 'paused') {
        void LiveVoice.resume().catch(() => {});
      } else {
        void LiveVoice.stop().catch(() => {});
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  // Real expiry timer for the queue head, armed from its original arrival:
  // a request that waited in line expires unapproved 120 s after arrival
  // (matching ConfirmOsCard), not 120 s after reaching the head.
  useEffect(() => {
    if (!osConfirmHeadReq || osConfirmHeadAt === undefined) return;
    const remaining = 120_000 - (Date.now() - osConfirmHeadAt);
    const timer = window.setTimeout(
      () => decideOsConfirm(osConfirmHeadReq, false),
      Math.max(remaining, 0),
    );
    return () => window.clearTimeout(timer);
  }, [osConfirmHeadId, osConfirmHeadAt, osConfirmHeadReq, decideOsConfirm]);

  // Session over: pending confirms are dropped, never silently approved.
  useEffect(
    () =>
      LiveVoice.subscribe((s) => {
        setLiveState(s.state);
        if (s.state === 'idle' || s.state === 'error') {
          setStopFailed(false);
          confirmAtRef.current.clear();
          decidedRef.current.clear();
          setOsConfirmQueue([]);
        }
      }),
    [],
  );

  // Listen to window shortcut events
  useEffect(() => {
    const handleToggleSidebar = () => {
      setSidebarCollapsed((prev) => {
        const next = !prev;
        StoreService.setPreference('tempo_sidebar_collapsed', next);
        return next;
      });
    };

    const handleNavigate = (e: Event) => {
      const custom = e as CustomEvent<string>;
      const target = custom.detail?.toLowerCase();
      if (target && (NAVIGABLE_SCREENS as readonly string[]).includes(target)) {
        setActiveTab(target as ScreenId);
      }
    };

    window.addEventListener('tempo:toggle-sidebar', handleToggleSidebar);
    window.addEventListener('tempo:navigate', handleNavigate);

    return () => {
      window.removeEventListener('tempo:toggle-sidebar', handleToggleSidebar);
      window.removeEventListener('tempo:navigate', handleNavigate);
    };
  }, []);

  // Hydration from store
  useEffect(() => {
    const loadState = async () => {
      try {
        const data = await StoreService.hydrate();
        if (data.alarms) setAlarms(data.alarms);
        if (data.tasks) setTasks(data.tasks);
        if (data.notes) setNotes(data.notes);
        if (data.aiSettings) setAiSettings(data.aiSettings);
        if (data.dynamicUi) setDynamicUi(data.dynamicUi);
        if (data.chatMessages && data.chatMessages.length > 0) {
          setChatMessages(data.chatMessages.map(mapStoredToChatMessage));
        }

        const savedAccent = loadAccent();
        if (savedAccent in ACCENTS) {
          setAccentKey(savedAccent);
          applyAccent(savedAccent);
        }

        const savedCollapsed = StoreService.getPreference<boolean>('tempo_sidebar_collapsed', false);
        setSidebarCollapsed(savedCollapsed);

        const savedFocus = StoreService.getPreference<number>('alarmer_block_focus_min', 50);
        const savedRest = StoreService.getPreference<number>('alarmer_block_rest_min', 10);
        setBlockSettings({ focusMin: savedFocus, restMin: savedRest });
      } catch (err) {
        console.error('Store hydrate error:', err);
      } finally {
        setHydrated(true);
      }
    };

    void loadState();
  }, []);
  // Re-read affected entities when assistant writes data (R01)
  useEffect(() => {
    return onDataChanged(async (table) => {
      try {
        if (table === 'alarms') {
          const fresh = await listAlarms();
          // SAFETY: Alarm with label mapped to title satisfies AlarmItem
          setAlarms(fresh.map((a) => ({ ...a, title: a.label } as unknown as AlarmItem)));
        } else if (table === 'tasks') {
          const fresh = await listTasks();
          setTasks(fresh);
        } else if (table === 'notes') {
          const fresh = await listNotes();
          setNotes(fresh);
        }
      } catch (err) {
        console.error('Failed to reload entity on data-changed signal:', err);
      }
    });
  }, []);

  // Startup assets pruning, preference migration, and opt-in background folder sync.
  useEffect(() => {
    void pruneOnStartup().catch((err) => {
      console.warn('Startup assets pruning failed:', err);
    });
    // Not only on the settings screen: a user who never opens it would otherwise
    // keep two copies of the same setting, one of them under a name we no longer read.
    void migrateLegacyPreferences().catch((err) => {
      console.warn('Preference migration failed:', err);
    });
    if (!isTauri()) return;
    return startBackgroundSyncLoop({
      onError: (err) => {
        console.warn('Background sync skipped/failed:', err.kind, err.message);
      },
    });
  }, []);


  // Update check
  useEffect(() => {
    if (!isTauri()) return;
    if (!loadNotificationSettings().updateAutoCheck) return;
    void detectPortable();
    void windowService.restoreSavedSize();
    void windowService.watchResize();
    const timer = window.setTimeout(() => {
      void checkForUpdate().then((res) => {
        if (res && res.status === 'update') {
          setUpdateInfo(res.info);
        }
      });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, []);


  const handleSelectAccent = (accent: AccentId) => {
    if (!(accent in ACCENTS)) return;
    setAccentKey(accent);
    applyAccent(accent);
    StoreService.setPreference('tempo_accent', accent);
  };

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      StoreService.setPreference('tempo_sidebar_collapsed', next);
      return next;
    });
  };

  const handleNavigate = (tab: ScreenId) => {
    setActiveTab(tab);
  };

  // The legacy theme bridge for components still requiring ThemeColors prop
  const theme: ThemeColors = {
    ...themeFromTokens(accentKey),
    ...dynamicUi.colors,
  };

  // All retained features are always visible, grouped, one screen per entry; settings lives in the footer.
  const navSections: NavSection[] = [
    { id: 'live', label: t.navLive, icon: <AudioWaveform size={16} />, group: t.navGroupMain },
    { id: 'stt', label: t.navStt, icon: <AudioLines size={16} />, group: t.navGroupMain },
    { id: 'interview', label: t.navInterview, icon: <Briefcase size={16} />, group: t.navGroupMain },
    { id: 'translate', label: t.tempo_translate_panel_title, icon: <Languages size={16} />, group: t.navGroupMain },
    { id: 'dashboard', label: t.navDashboard, icon: <Clock size={16} />, group: t.navGroupTime },
    { id: 'alarms', label: t.navAlarms, icon: <Bell size={16} />, group: t.navGroupTime },
    { id: 'notes', label: t.navNotes, icon: <FileText size={16} />, group: t.navGroupCreate },
    { id: 'drawings', label: t.navDrawings, icon: <PenLine size={16} />, group: t.navGroupCreate },
    { id: 'recordings', label: t.navRecordings, icon: <Mic size={16} />, group: t.navGroupCreate },
    { id: 'stats', label: t.navStats, icon: <BarChart2 size={16} />, group: t.navGroupTime },
    { id: 'settings', label: t.navSettings, icon: <Settings size={16} />, group: t.navGroupMain },
  ];

  const settingsSection = navSections.find((s) => s.id === 'settings') ?? navSections[navSections.length - 1];
  const visibleSections = navSections.filter((s) => s.id !== 'settings');
  const navGroups: Array<{ label: string; sections: NavSection[] }> = [];
  for (const section of visibleSections) {
    const group = navGroups.find((g) => g.label === section.group);
    if (group) group.sections.push(section);
    else navGroups.push({ label: section.group, sections: [section] });
  }

  const isActiveSection = (section: NavSection) => section.id === activeTab;

  const renderNavButton = (section: NavSection) => {
    const isActive = isActiveSection(section);
    return (
      <button
        key={section.id}
        onClick={() => setActiveTab(section.id)}
        title={sidebarCollapsed ? section.label : undefined}
        aria-label={section.label}
        aria-current={isActive ? 'page' : undefined}
        className={`flex items-center gap-3 px-3 h-9 shrink-0 rounded-control text-body font-medium transition-colors relative ${
          isActive
            ? 'bg-[var(--surface-active)] text-[var(--text)] font-semibold'
            : 'text-[var(--text-secondary)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
        } ${sidebarCollapsed ? 'justify-center px-0' : ''}`}
      >
        {isActive && (
          <span className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-[var(--accent)]" />
        )}
        <span className="shrink-0">{section.icon}</span>
        {!sidebarCollapsed && <span className="truncate">{section.label}</span>}
        {section.id === 'live' && liveActive && (
          <span
            data-testid="live-sidebar-active-dot"
            className={`h-2 w-2 shrink-0 rounded-full bg-emerald-500 animate-pulse ${
              sidebarCollapsed ? 'absolute right-1 top-1' : 'ml-auto'
            }`}
          />
        )}
      </button>
    );
  };

  return (
    <ErrorBoundary>
      <div
        className="flex flex-col h-screen w-screen overflow-hidden select-none bg-[var(--bg)] text-[var(--text)] transition-colors duration-150 relative"
      >
        <DynamicBackground />
        <ResizeHandles />
        <CommandPalette />
        {isCaptureOpen && <CaptureOverlay onClose={() => setIsCaptureOpen(false)} />}

        <AlarmCenter
          theme={theme}
          firings={alarms}
          alarmVolume={alarmVolume}
          alarmEnabled={alarmEnabled}
          onDisableAlarm={handleDisableAlarm}
          missed={missedAlarms}
          onDismissMissed={() => setMissedAlarms([])}
          hydrated={hydrated}
        >
          {null}
        </AlarmCenter>

        <TitleBar
          theme={theme}
          isPinned={isPinned}
          onTogglePin={() => {
            const next = !isPinned;
            setIsPinned(next);
            void windowService.setAlwaysOnTop(next);
          }}
          isCompact={isCompact}
          onToggleCompact={() => {
            const next = !isCompact;
            setIsCompact(next);
            void windowService.toggleCompactMode(next);
          }}
          initialUpdateInfo={updateInfo}
        />

        <div className="flex flex-1 overflow-hidden relative">
          <aside
            data-testid="sidebar"
            className={`border-r border-[var(--border)]/60 bg-[var(--surface)]/50 flex flex-col justify-between transition-[width] duration-200 shrink-0 select-none z-30 ${
              sidebarCollapsed ? 'w-14' : 'w-[176px] xl:w-[204px]'
            }`}
          >
            <nav aria-label={t.navSidebarLabel} className="workspace-nav flex flex-col px-2 py-4 flex-1 min-h-0 overflow-y-auto">
              {navGroups.map((group, gi) => (
                <div key={group.label} className={gi > 0 ? 'mt-5' : undefined}>
                  {sidebarCollapsed ? (
                    gi > 0 && <div aria-hidden="true" className="mx-2 mb-2 border-t border-[var(--border)]/60" />
                  ) : (
                    <div aria-hidden="true" className="px-3 pb-1.5 text-micro font-medium tracking-wide text-[var(--text-muted)]">
                      {group.label}
                    </div>
                  )}
                  <div className="flex flex-col gap-0.5">{group.sections.map(renderNavButton)}</div>
                </div>
              ))}
            </nav>

            <div className="px-2 py-2 border-t border-[var(--border)]/60 flex flex-col gap-0.5">
              {liveActive && (
                <button
                  type="button"
                  onClick={() => void stopSession()}
                  aria-label={`${t.liveStop} Live`}
                  title={`${t.liveStop} Live`}
                  className="mb-1 flex min-h-9 items-center justify-center gap-2 rounded-control border border-[var(--danger-border)] bg-[var(--danger-soft)] px-2 text-meta font-semibold text-[var(--danger-text)] hover:border-[var(--danger)]"
                >
                  <Square size={12} fill="currentColor" />
                  {!sidebarCollapsed && `${t.liveStop} Live`}
                </button>
              )}
              {liveActive && stopFailed && (
                <div role="alert" className="text-meta text-[var(--danger-text)]">
                  {I18nService.getLang() === 'ru' ? 'Не удалось остановить Live' : 'Could not stop Live'}
                </div>
              )}
              {renderNavButton(settingsSection)}
              <button
                data-testid="sidebar-collapse-button"
                onClick={handleToggleSidebar}
                title={sidebarCollapsed ? t.sidebarExpand : t.sidebarCollapse}
                aria-label={sidebarCollapsed ? t.sidebarExpand : t.sidebarCollapse}
                aria-expanded={!sidebarCollapsed}
                className={`flex items-center gap-2.5 px-2.5 h-[34px] shrink-0 rounded-lg text-[13px] leading-none font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors ${
                  sidebarCollapsed ? 'justify-center px-0' : ''
                }`}
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen size={16} className="shrink-0" />
                ) : (
                  <>
                    <PanelLeftClose size={16} className="shrink-0" />
                    <span className="truncate">{t.sidebarCollapse}</span>
                  </>
                )}
              </button>
              <button
                onClick={async () => {
                  await windowService.quit();
                }}
                title={sidebarCollapsed ? t.sidebarExit : undefined}
                aria-label={t.sidebarExit}
                className={`flex items-center gap-2.5 px-2.5 h-[34px] shrink-0 rounded-lg text-[13px] leading-none font-medium text-[var(--text-muted)] hover:text-red-400 hover:bg-[var(--elevated)]/60 transition-colors ${
                  sidebarCollapsed ? 'justify-center px-0' : ''
                }`}
              >
                <Power size={16} className="shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{t.sidebarExit}</span>}
              </button>
            </div>
          </aside>

          {/* Main content area */}
          <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[var(--bg)] relative">
            <div
              className={`flex-1 min-h-0 flex flex-col overflow-y-auto overflow-x-hidden ${
                ['live', 'dashboard', 'drawings', 'stats', 'stt', 'translate', 'interview', 'alarms', 'settings'].includes(
                  activeTab,
                )
                  ? 'p-0'
                  : 'p-6'
              }`}
            >
              {activeTab === 'live' && (
                <LiveHubView
                  onOpenSettings={(section) => openSettingsSection(section ?? 'voice')}
                  onPractice={() => setActiveTab('practice')}
                >
                  <AIChat
                    aiSettings={aiSettings}
                    onUpdateAISettings={(settings) => {
                      setAiSettings(settings);
                      void StoreService.persist({ aiSettings: settings });
                    }}
                    onApplyAlarms={async () => {
                      const fresh = await listAlarms();
                      setAlarms(fresh.map((a) => ({
                        ...a, title: a.label, note: a.note ?? undefined, voicePrompt: a.voicePrompt ?? undefined,
                      })));
                    }}
                    messages={chatMessages}
                    onSendMessage={(msg) => {
                      chatDirty.current = true;
                      setChatMessages((prev) => [...prev, msg]);
                    }}
                    onResetChat={(sessionId = 'default') => {
                      chatDirty.current = true;
                      setChatMessages((prev) => prev.filter((m) => (m.sessionId || 'default') !== sessionId));
                    }}
                    onSetTimerMinutes={(minutes) => {
                      setTimerMinutes(minutes);
                      void TimerService.setDuration(minutes);
                      setActiveTab('dashboard');
                    }}
                    onNavigateToModule={(mod) => setActiveTab(mod === 'alarms' ? 'alarms' : 'dashboard')}
                  />
                </LiveHubView>
              )}

              {activeTab === 'dashboard' && (
                <DashboardView
                  theme={theme}
                  dynamicUi={dynamicUi}
                  alarms={alarms}
                  aiSettings={aiSettings}
                  onUpdateAlarms={(newAlarms) => {
                    setAlarms(newAlarms);
                    void StoreService.persist({ alarms: newAlarms });
                  }}
                  onOpenAISettings={() => {
                    openSettingsSection('ai');
                  }}
                  notes={notes}
                  timerMinutes={timerMinutes}
                />
              )}

              {activeTab === 'alarms' && (
                <Alarms
                  alarms={alarms}
                  onUpdateAlarms={(newAlarms) => {
                    setAlarms(newAlarms);
                    void StoreService.persist({ alarms: newAlarms });
                  }}
                  theme={theme}
                />
              )}
              {activeTab === 'notes' && <NotesView />}

              {activeTab === 'drawings' && <DrawingsView />}

              {activeTab === 'recordings' && <RecordingsView />}

              {activeTab === 'stats' && <StatsView tasks={tasks} />}

              {activeTab === 'stt' && <SpeechPanel />}
              {activeTab === 'translate' && <TranslatorPanel />}
              {activeTab === 'interview' && <InterviewView practiceEntry={screen === 'practice'} />}

              {activeTab === 'settings' && (
                <SettingsView
                  initialSection={initialSettingsSection}
                  onNavigate={handleNavigate}
                  theme={theme}
                  accentKey={accentKey}
                  onSelectAccent={handleSelectAccent}
                  alarmVolume={alarmVolume}
                  alarmEnabled={alarmEnabled}
                  onAlarmAudioChange={(vol, en) => {
                    setAlarmVolume(vol);
                    setAlarmEnabled(en);
                    StoreService.setPreference('tempo_alarm_volume', vol);
                    StoreService.setPreference('tempo_alarm_enabled', en);
                  }}
                  aiSettings={aiSettings}
                  onUpdateAISettings={(settings) => {
                    setAiSettings(settings);
                    void StoreService.persist({ aiSettings: settings });
                  }}
                  onUpdateUI={(cfg: DynamicUIConfig) => {
                    setDynamicUi(cfg);
                  }}
                  blockSettings={blockSettings}
                  onBlockSettingsChange={(next) => {
                    setBlockSettings(next);
                    StoreService.setPreference('alarmer_block_focus_min', next.focusMin);
                    StoreService.setPreference('alarmer_block_rest_min', next.restMin);
                  }}
                />
              )}
            </div>
          </main>

          <DictationIndicator />
          {voicePlan && !osConfirmReq && (
            <div className="absolute inset-x-0 bottom-4 z-50 mx-auto w-full max-w-md">
              <LiveConfirmCard
                actionPlan={voicePlan.plan}
                onApprove={() => voicePlan.resolve(true)}
                onDecline={() => voicePlan.resolve(false)}
              />
            </div>
          )}
          {osConfirmReq && (
            <div
              data-testid="os-confirm-overlay"
              className="absolute inset-x-0 bottom-0 z-50 flex justify-center pb-4 pointer-events-none"
            >
              <div className="pointer-events-auto w-full max-w-md">
                <ConfirmOsCard
                  key={osConfirmReq.id}
                  request={osConfirmReq}
                  onApprove={() => decideOsConfirm(osConfirmReq, true)}
                  onDecline={() => decideOsConfirm(osConfirmReq, false)}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </ErrorBoundary>
  );
}

/** Routes the webview to the window it was opened as. */
export default function App() {
  return (
    <ErrorBoundary>
      {isMiniOverlayWindow() ? (
        <div className="relative w-full h-full">
          <MiniOverlay />
          <DictationIndicator variant="overlay" />
        </div>
      ) : (
        <MainShell />
      )}
      <SttNotices />
      <AppContextMenu />
    </ErrorBoundary>
  );
}
