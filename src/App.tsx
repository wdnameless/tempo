import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Clock,
  CalendarDays,
  Calendar,
  FileText,
  BarChart2,
  Settings,
  Bot,
  PanelLeftClose,
  PanelLeftOpen,
  Mic,
  Power,
  AudioLines,
  Languages,
  Clapperboard,
  Briefcase,
  AudioWaveform,
} from 'lucide-react';
import { SpeechPanel } from './components/speech/SpeechPanel';
import { TranslatorPanel } from './components/translate/TranslatorPanel';
import { PlayerView } from './components/player/PlayerView';
import { InterviewView } from './components/interview/InterviewView';

import { TitleBar } from './components/TitleBar';
import { MiniOverlay } from './components/MiniOverlay';
import { ResizeHandles } from './components/ResizeHandles';
import { AIChatDrawer } from './components/AIChatDrawer';
import { DashboardView } from './components/DashboardView';
import { SettingsView } from './components/SettingsView';
import { Alarms } from './components/Alarms';
import { TasksView } from './components/TasksView';
import { DayView } from './components/DayView';
import { CalendarView } from './components/CalendarView';
import { ListsView } from './components/ListsView';
import { NotesView } from './components/NotesView';
import { DrawingsView } from './components/DrawingsView';
import { StatsView } from './components/StatsView';
import { RecordingsView } from './components/RecordingsView';
import { AlarmCenter, type MissedAlarm } from './components/AlarmCenter';
import { loadNotificationSettings } from './services/notificationSettings';
import { listen } from '@tauri-apps/api/event';
import { CommandPalette } from './components/CommandPalette';
import { SectionTabs } from './components/SectionTabs';

import { DictationIndicator } from './components/DictationIndicator';
import { SttNotices } from './components/SttNotices';
import { CaptureOverlay } from './components/screenshot/CaptureOverlay';
import { ConfirmOsCard } from './components/ConfirmOsCard';
import { LiveVoice, type LiveConfirmRequest } from './services/liveVoice';
import { LiveHubView } from './components/LiveHubView';
import {
  OPTIONAL_MODULE_IDS,
  loadSidebarModules,
  subscribeSidebarModules,
  type OptionalModuleId,
  type SidebarModulesConfig,
} from './services/sidebarModules';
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
import { StoreService } from './services/store';
import { windowService } from './services/window';
import {
  detectPortable,
  checkForUpdate,
  type UpdateInfo,
} from './services/update';
import { isTauri } from './services/platform';
import { installShortcutLayer } from './services/shortcuts';
import { onDataChanged } from './services/appEvents';
import { listAlarms, toggleAlarm } from './services/alarms';
import { listTasks } from './services/tasks';
import { listNotes } from './services/notes';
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

function welcomeMessage(): ChatMessage {
  return {
    id: 'welcome',
    sender: 'assistant',
    text: 'Привет! Я ассистент Tempo. Могу помочь распланировать задачи или настроить интерфейс под твои задачи.',
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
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

export type ScreenId = 'live' | 'dashboard' | 'day' | 'calendar' | 'alarms' | 'tasks' | 'lists' | 'notes' | 'drawings' | 'recordings' | 'player' | 'stats' | 'stt' | 'translate' | 'interview' | 'settings';
type SectionId = 'live' | 'dashboard' | 'day' | 'calendar' | 'notes' | 'recordings' | 'player' | 'stats' | 'stt' | 'translate' | 'interview' | 'settings';

interface NavSection {
  id: SectionId;
  label: string;
  icon: React.ReactNode;
  tabs: ScreenId[];
}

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
  const [activeTab, setActiveTab] = useState<ScreenId>('live');
  const [sidebarModules, setSidebarModules] = useState<SidebarModulesConfig>(() =>
    loadSidebarModules(),
  );
  useEffect(() => subscribeSidebarModules(setSidebarModules), []);
  const [liveActive, setLiveActive] = useState<boolean>(() => {
    try {
      const s = typeof LiveVoice.status === 'function' ? LiveVoice.status() : null;
      return Boolean(s && s.state !== 'idle' && s.state !== 'error');
    } catch {
      return false;
    }
  });
  const [isAiOpen, setIsAiOpen] = useState(false);
  // OS confirms live at App level (not in the drawer): a voice session can
  // run with the drawer closed, and a card nobody sees is a 120 s hang.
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

  const [aiSettings, setAiSettings] = useState<AISettings>({
    apiKey: '',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
  });

  const [dynamicUi, setDynamicUi] = useState<DynamicUIConfig>(DEFAULT_DYNAMIC_UI);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([welcomeMessage()]);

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

  // OS confirm subscription lives here (not in the drawer): the voice
  // session outlives the drawer, and a card nobody sees is a 120 s hang.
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
        setLiveActive(Boolean(s?.state && s.state !== 'idle' && s.state !== 'error'));
        if (s.state === 'idle' || s.state === 'error') {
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
      if (
        target &&
        ['live', 'dashboard', 'day', 'calendar', 'alarms', 'tasks', 'lists', 'notes', 'drawings', 'recordings', 'player', 'stats', 'stt', 'translate', 'interview', 'settings'].includes(target)
      ) {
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

  // Startup assets pruning, and carrying preferences over from the previous name.
  useEffect(() => {
    void pruneOnStartup().catch((err) => {
      console.warn('Startup assets pruning failed:', err);
    });
    // Not only on the settings screen: a user who never opens it would otherwise
    // keep two copies of the same setting, one of them under a name we no longer read.
    void migrateLegacyPreferences().catch((err) => {
      console.warn('Preference migration failed:', err);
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

  // Every section exists for navigation/rendering; the sidebar only shows the
  // clean core plus modules the user enabled (settings lives in the footer).
  const navSections: NavSection[] = [
    { id: 'live', label: t.navLive, icon: <AudioWaveform size={18} />, tabs: ['live'] },
    { id: 'stt', label: t.navStt, icon: <AudioLines size={18} />, tabs: ['stt'] },
    { id: 'dashboard', label: t.sidebarAlarms, icon: <Clock size={18} />, tabs: ['dashboard', 'alarms'] },
    { id: 'day', label: t.sidebarTasks, icon: <CalendarDays size={18} />, tabs: ['day', 'tasks', 'lists'] },
    { id: 'calendar', label: t.navCalendar, icon: <Calendar size={18} />, tabs: ['calendar'] },
    { id: 'notes', label: t.navNotes, icon: <FileText size={18} />, tabs: ['notes', 'drawings'] },
    { id: 'recordings', label: t.navRecordings, icon: <Mic size={18} />, tabs: ['recordings'] },
    { id: 'player', label: t.navPlayer, icon: <Clapperboard size={18} />, tabs: ['player'] },
    { id: 'stats', label: t.navStats, icon: <BarChart2 size={18} />, tabs: ['stats'] },
    { id: 'translate', label: t.tempo_translate_panel_title || 'Переводчик', icon: <Languages size={18} />, tabs: ['translate'] },
    { id: 'interview', label: t.navInterview, icon: <Briefcase size={18} />, tabs: ['interview'] },
    { id: 'settings', label: t.navSettings, icon: <Settings size={18} />, tabs: ['settings'] },
  ];

  const settingsSection = navSections.find((s) => s.id === 'settings') ?? navSections[navSections.length - 1];
  const visibleSections = navSections.filter((s) => {
    if (s.id === 'settings') return false;
    if (s.id === 'live' || s.id === 'stt' || s.id === 'dashboard' || s.id === 'day') return true;
    return sidebarModules[s.id as OptionalModuleId];
  });
  // Keep optional modules in OPTIONAL_MODULE_IDS order after the core four.
  visibleSections.sort((a, b) => {
    const rank = (id: string) =>
      id === 'live' ? 0 : id === 'stt' ? 1 : id === 'dashboard' ? 2 : id === 'day' ? 3 : 10 + OPTIONAL_MODULE_IDS.indexOf(id as OptionalModuleId);
    return rank(a.id) - rank(b.id);
  });

  const currentSection = navSections.find((s) => s.tabs.includes(activeTab)) ?? navSections[0];

  const handleSectionClick = (section: NavSection) => {
    setActiveTab(section.tabs[0]);
  };

  const getTabLabel = (id: ScreenId): string => {
    switch (id) {
      case 'live': return t.navLive;
      case 'dashboard': return t.navDashboard;
      case 'alarms': return t.navAlarms;
      case 'day': return t.navDay;
      case 'tasks': return t.navTasks;
      case 'lists': return t.navLists;
      case 'calendar': return t.navCalendar;
      case 'notes': return t.navNotes;
      case 'drawings': return t.navDrawings;
      case 'recordings': return t.navRecordings;
      case 'player': return t.navPlayer;
      case 'stats': return t.navStats;
      case 'stt': return t.navStt;
      case 'translate': return t.tempo_translate_panel_title || 'Переводчик';
      case 'interview': return t.navInterview;
      case 'settings': return t.navSettings;
    }
  };

  const renderNavButton = (section: NavSection) => {
    const isActive = currentSection.id === section.id;
    return (
      <button
        key={section.id}
        onClick={() => handleSectionClick(section)}
        title={sidebarCollapsed ? section.label : undefined}
        aria-label={section.label}
        aria-current={isActive ? 'page' : undefined}
        className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors relative ${
          isActive
            ? 'bg-[var(--elevated)] text-[var(--text)] font-semibold'
            : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60'
        } ${sidebarCollapsed ? 'justify-center px-0' : ''}`}
      >
        {isActive && (
          <span className="absolute left-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-[var(--accent)]" />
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
            className={`border-r border-[var(--border)] bg-[var(--surface)]/80 flex flex-col justify-between transition-[width] duration-200 shrink-0 select-none z-30 ${
              sidebarCollapsed ? 'w-12' : 'w-44'
            }`}
          >
            <div className="flex flex-col p-2 gap-1">{visibleSections.map(renderNavButton)}</div>

            <div className="p-2 border-t border-[var(--border)] flex flex-col gap-1">
              {renderNavButton(settingsSection)}
              <button
                data-testid="sidebar-collapse-button"
                onClick={handleToggleSidebar}
                title={sidebarCollapsed ? `${t.sidebarCollapse} (Cmd+S)` : `${t.sidebarCollapse} (Cmd+S)`}
                aria-label={t.sidebarCollapse}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors ${
                  sidebarCollapsed ? 'justify-center px-0' : ''
                }`}
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen size={18} className="shrink-0" />
                ) : (
                  <>
                    <PanelLeftClose size={18} className="shrink-0" />
                    <span className="truncate">{t.sidebarCollapse}</span>
                  </>
                )}
              </button>
              <button
                onClick={async () => {
                  await windowService.close();
                }}
                title={sidebarCollapsed ? t.sidebarExit : undefined}
                aria-label={t.sidebarExit}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-[var(--text-muted)] hover:text-red-400 hover:bg-[var(--elevated)]/60 transition-colors ${
                  sidebarCollapsed ? 'justify-center px-0' : ''
                }`}
              >
                <Power size={18} className="shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{t.sidebarExit}</span>}
              </button>
            </div>
          </aside>

          {/* Main content area */}
          <main className="flex-1 flex flex-col overflow-hidden bg-[var(--bg)] relative">
            <SectionTabs
              activeTab={activeTab}
              tabs={currentSection.tabs.map((tabId) => ({
                id: tabId,
                label: getTabLabel(tabId),
              }))}
              onChange={handleNavigate}
            />
            <div className={`flex-1 overflow-y-auto overflow-x-hidden ${['live', 'dashboard', 'drawings', 'stats', 'stt', 'translate', 'interview', 'alarms', 'player'].includes(activeTab) ? 'p-0' : 'p-6'}`}>
              {activeTab === 'live' && (
                <LiveHubView onOpenSettings={() => setActiveTab('settings')} />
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
                    setActiveTab('settings');
                  }}
                  tasks={tasks}
                  onUpdateTasks={(newTasks) => {
                    setTasks(newTasks);
                    void StoreService.persist({ tasks: newTasks });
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
              {activeTab === 'day' && <DayView />}
              {activeTab === 'calendar' && <CalendarView />}


              {activeTab === 'tasks' && <TasksView />}

              {activeTab === 'lists' && <ListsView />}

              {activeTab === 'notes' && <NotesView />}

              {activeTab === 'drawings' && <DrawingsView />}

              {activeTab === 'recordings' && <RecordingsView />}

              {activeTab === 'player' && <PlayerView />}

              {activeTab === 'stats' && <StatsView tasks={tasks} />}

              {activeTab === 'stt' && <SpeechPanel />}
              {activeTab === 'translate' && <TranslatorPanel />}
              {activeTab === 'interview' && <InterviewView />}

              {activeTab === 'settings' && (
                <SettingsView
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

          {/* AI Drawer */}
          {isAiOpen && (
            <AIChatDrawer
              isOpen={isAiOpen}
              onClose={() => setIsAiOpen(false)}
              theme={theme}
              currentUi={dynamicUi}
              aiSettings={aiSettings}
              onUpdateAISettings={(settings) => {
                setAiSettings(settings);
                void StoreService.persist({ aiSettings: settings });
              }}
              onApplyUI={(cfg: DynamicUIConfig) => {
                setDynamicUi(cfg);
              }}
              onApplyAlarms={async () => {
                const fresh = await listAlarms();
                // SAFETY: Alarm with label mapped to title satisfies AlarmItem
                setAlarms(fresh.map((a) => ({ ...a, title: a.label } as unknown as AlarmItem)));
              }}
              messages={chatMessages}
              onSendMessage={(msg: ChatMessage) =>
                setChatMessages((prev) => {
                  const next = [...prev, msg];
                  void StoreService.persist({ chatMessages: next as never });
                  return next;
                })
              }
              onResetChat={(sessionId?: string) => {
                const targetSid = sessionId || 'default';
                setChatMessages((prev) => {
                  const filtered = prev.filter((m) => (m.sessionId || 'default') !== targetSid);
                  void StoreService.persist({ chatMessages: filtered as never });
                  return filtered;
                });
              }}
              onSetTimerMinutes={(minutes: number) => {
                setTimerMinutes(minutes);
                void TimerService.setDuration(minutes);
                setActiveTab('dashboard');
              }}
              onNavigateToModule={(mod) => {
                if (mod === 'alarms') setActiveTab('alarms');
                else setActiveTab('dashboard');
              }}
            />
          )}

          {/* Sleek Upright Side Toggle Button on Right Edge for AI */}
          {!isAiOpen && (
            <button
              onClick={() => setIsAiOpen(true)}
              className="absolute right-0 top-1/2 -translate-y-1/2 z-40 flex items-center space-x-1.5 py-3 px-2 rounded-l-xl border border-r-0 shadow-2xl backdrop-blur-md transition-all active:scale-95 group hover:px-2.5 bg-[var(--surface)] border-[var(--border)]"
              title="Раскрыть AI Co-Pilot"
              aria-label="Раскрыть AI Co-Pilot"
            >
              <div className="flex flex-col items-center space-y-1.5 opacity-55 group-hover:opacity-100 transition-opacity">
                <Bot size={16} className="text-[var(--text)]" />
                <span className="text-[10px] font-medium [writing-mode:vertical-lr] tracking-wider uppercase text-[var(--text-muted)]">
                  AI
                </span>
              </div>
            </button>
          )}
          {/* Dictation pill indicator: visible only while recording and drawer is closed */}
          {!isAiOpen && <DictationIndicator />}
          {/* OS confirm overlay: App-level so it shows even with the drawer closed */}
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
    </ErrorBoundary>
  );
}
