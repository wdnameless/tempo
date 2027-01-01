import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ExternalLink,
  Globe,
  MessageSquare,
  MessageSquarePlus,
  PanelLeft,
  RefreshCw,
  Shield,
  ShieldCheck,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import { applyAlarmDrafts } from '../services/alarmIntents';
import { extractFirstUrl, fetchWebOrVideoContext } from '../services/alarmMedia';
import { AIGateway } from '../services/aiGateway';
import { useAIProvider, useProviders, setAIProvider, saveProvider, listProviderModels } from '../services/providers';
import {
  loadChatAccessMode,
  saveChatAccessMode,
  shouldUseChatAgent,
  runChatAgent,
  listenChatAgentSteps,
  type ChatAccessMode,
  type ChatAgentLiveStepEvent,
  type PendingChatToolCall,
} from '../services/chatAgent';
import {
  loadWebAiServices,
  embedShowWebAi,
  embedUpdateWebAiBounds,
  embedHideAllWebAi,
  embedReloadWebAi,
  openWebAiPopout,
  discoverLocalGateways,
  type WebAiService,
  type DiscoveredLocalGateway,
} from '../services/webAi';
import { FlagshipModelPicker, type ModelPickerProvider } from './ui/FlagshipModelPicker';
import { recentConversation } from '../services/agentConversation';
import type { LiveSessionRecord } from '../services/liveSessions';
import type { AISettings, AlarmItem } from '../types';
import { subscribePrefs } from '../services/settings';
import { soundService } from '../services/sound';
import { ChatMessage, AICompilerService, AlarmDraft, AIActionPlan, ConfirmPreviewProps } from '../services/aiCompiler';
import { emitDataChanged } from '../services/appEvents';
import { StoreService } from '../services/store';
import { I18nService, type Language } from '../services/i18n';
import { estimateChatContextUsage } from '../services/contextMeter';
import { ContextMeter } from './ContextMeter';
import { isScrollNearBottom } from './scroll';

/** Message ids and timestamps are created outside render so components stay pure. */
let messageSeq = 0;
function createMessageId(prefix: string): string {
  messageSeq += 1;
  return `${prefix}-${Date.now()}-${messageSeq}`;
}

function createChatSessionId(): string {
  messageSeq += 1;
  return `session_${Date.now()}_${messageSeq}`;
}

function createAgentRunId(epoch: number): string {
  messageSeq += 1;
  return `run_${Date.now()}_${epoch}_${messageSeq}`;
}

const WEEKDAY_NAMES_RU = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const RU_MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatChatTimestamp(
  raw: string,
  lang: Language = 'ru',
  now: Date = new Date(),
): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (isNaN(d.getTime())) {
    return raw;
  }

  const hours = d.getHours().toString().padStart(2, '0');
  const minutes = d.getMinutes().toString().padStart(2, '0');
  const timeStr = `${hours}:${minutes}`;

  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  if (isSameDay) {
    return timeStr;
  }

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  if (isYesterday) {
    const yLabel = lang === 'ru' ? 'вчера' : 'yesterday';
    return `${yLabel} ${timeStr}`;
  }

  const isSameYear = d.getFullYear() === now.getFullYear();
  if (lang === 'ru') {
    const month = RU_MONTHS[d.getMonth()] || '';
    return isSameYear
      ? `${d.getDate()} ${month}, ${timeStr}`
      : `${d.getDate()} ${month} ${d.getFullYear()}, ${timeStr}`;
  } else {
    const month = EN_MONTHS[d.getMonth()] || '';
    return isSameYear
      ? `${month} ${d.getDate()}, ${timeStr}`
      : `${month} ${d.getDate()}, ${d.getFullYear()}, ${timeStr}`;
  }
}

function formatAlarmWhen(alarm: AlarmDraft): string {
  if (alarm.repeat === 'interval') {
    const mins = alarm.intervalMinutes || 60;
    const window =
      alarm.windowStart && alarm.windowEnd
        ? ` (${alarm.windowStart}–${alarm.windowEnd})`
        : '';
    return `Каждые ${mins} мин${window}`;
  }
  if (alarm.repeat === 'date') {
    return `${alarm.date || ''} ${alarm.time}`.trim();
  }
  if (alarm.repeat === 'days' && alarm.days && alarm.days.length > 0) {
    const daysStr = alarm.days.map((d) => WEEKDAY_NAMES_RU[d] || String(d)).join(', ');
    return `${daysStr} ${alarm.time}`;
  }
  if (alarm.repeat === 'daily') {
    return `Каждый день ${alarm.time}`;
  }
  return alarm.time;
}

function formatAlarmCountNoun(count: number): string {
  if (count === 1) return 'будильник';
  if (count >= 2 && count <= 4) return 'будильника';
  return 'будильников';
}
export const ConfirmPreview: React.FC<ConfirmPreviewProps> = ({
  title,
  description,
  impactDetails,
  isDestructive,
  onConfirm,
  onCancel,
}) => {
  const [isApplying, setIsApplying] = useState(false);

  const handleConfirmClick = async () => {
    if (isApplying) return;
    setIsApplying(true);
    try {
      await onConfirm();
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div
      data-testid="ai-confirm-preview-card"
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl p-3.5 space-y-3 shadow-xl animate-fadeIn"
    >
      <div className="flex items-center justify-between">
        <div
          className={`text-xs font-semibold tracking-wide uppercase ${
            isDestructive ? 'text-[var(--danger)]' : 'text-[var(--accent)]'
          }`}
        >
          {title}
        </div>
        {isDestructive && (
          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
            Опасно
          </span>
        )}
      </div>

      <div className="text-xs text-[var(--text)] leading-relaxed">{description}</div>

      {impactDetails && impactDetails.length > 0 && (
        <div className="space-y-1.5 divide-y divide-[var(--border)]/40 pt-1">
          {impactDetails.map((detail, idx) => (
            <div
              key={idx}
              data-testid="ai-confirm-preview-row"
              className="pt-1.5 first:pt-0 flex items-center justify-between text-xs"
            >
              <span className="text-[var(--text-muted)]">{detail.label}</span>
              <span className="font-medium text-[var(--text)] font-mono text-[11px] truncate max-w-[65%]">
                {detail.value}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center space-x-2 pt-1">
        <button
          type="button"
          data-testid="ai-confirm-btn"
          disabled={isApplying}
          onClick={handleConfirmClick}
          className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-medium transition-all disabled:opacity-50 cursor-pointer ${
            isDestructive
              ? 'bg-[var(--danger)] hover:opacity-90 text-[var(--text)]'
              : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
          }`}
        >
          {isApplying ? 'Выполняю...' : 'Подтвердить'}
        </button>
        <button
          type="button"
          data-testid="ai-cancel-btn"
          disabled={isApplying}
          onClick={onCancel}
          className="py-1.5 px-3 rounded-xl border border-[var(--border)] text-xs text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-all disabled:opacity-50 cursor-pointer"
        >
          Отмена
        </button>
      </div>
    </div>
  );
};

type DangerAction =
  | 'delete_task'
  | 'delete_list'
  | 'delete_note'
  | 'delete_alarms'
  | 'delete_event'
  | 'disconnect_gcal'
  | 'delete_recording'
  | 'delete_stt_model'
  | 'delete_translate_preset'
  | 'delete_project'
  | 'delete_time_entry'
  | 'delete_client'
  | 'delete_invoice'
  | 'restore_backup';

type ConfirmPlan<A extends DangerAction> = Extract<AIActionPlan, { action: A }>;

interface ConfirmMeta<A extends DangerAction = DangerAction> {
  title: string;
  describe: (plan: ConfirmPlan<A>) => string;
  impact: (plan: ConfirmPlan<A>) => Array<{ label: string; value: string }>;
}

const CONFIRM_ACTION_META: { [A in DangerAction]: ConfirmMeta<A> } = {
  delete_task: {
    title: 'Подтверждение удаления задачи',
    describe: (p) => `Задача «${p.taskId}» будет удалена безвозвратно.`,
    impact: (p) => [{ label: 'ID задачи', value: p.taskId }],
  },
  delete_list: {
    title: 'Подтверждение удаления списка',
    describe: (p) => `Список «${p.listId}» и все его задачи будут удалены безвозвратно.`,
    impact: (p) => [{ label: 'ID списка', value: p.listId }],
  },
  delete_note: {
    title: 'Подтверждение удаления заметки',
    describe: (p) => `Заметка «${p.noteId}» будет удалена безвозвратно.`,
    impact: (p) => [{ label: 'ID заметки', value: p.noteId }],
  },
  delete_alarms: {
    title: 'Подтверждение удаления будильников',
    describe: (p) => `Будет удалено будильников: ${p.alarmIds?.length || 0}.`,
    impact: (p) => (p.alarmIds || []).map((id) => ({ label: 'ID будильника', value: id })),
  },
  delete_event: {
    title: 'Подтверждение удаления события',
    describe: (p) => `Событие «${p.eventId}» будет удалено из календаря.`,
    impact: (p) => [{ label: 'ID события', value: p.eventId }],
  },
  disconnect_gcal: {
    title: 'Отключение Google Календаря',
    describe: () => 'Синхронизация с Google Календарем будет отключена.',
    impact: () => [{ label: 'Интеграция', value: 'Google Calendar' }],
  },
  delete_recording: {
    title: 'Подтверждение удаления записи',
    describe: (p) => `Медиафайл «${p.recordingId}» будет удален с диска.`,
    impact: (p) => [{ label: 'ID записи', value: p.recordingId }],
  },
  delete_stt_model: {
    title: 'Подтверждение удаления модели',
    describe: (p) => `Модель речи «${p.modelId}» будет удалена с устройства.`,
    impact: (p) => [{ label: 'ID модели', value: p.modelId }],
  },
  delete_translate_preset: {
    title: 'Подтверждение удаления пресета',
    describe: (p) => `Пресет перевода «${p.presetId}» будет удален.`,
    impact: (p) => [{ label: 'ID пресета', value: p.presetId }],
  },
  delete_project: {
    title: 'Подтверждение удаления проекта',
    describe: (p) => `Проект «${p.projectId}» будет удален.`,
    impact: (p) => [{ label: 'ID проекта', value: p.projectId }],
  },
  delete_time_entry: {
    title: 'Подтверждение удаления времени',
    describe: (p) => `Запись учета времени «${p.entryId}» будет удалена.`,
    impact: (p) => [{ label: 'ID записи', value: p.entryId }],
  },
  delete_client: {
    title: 'Подтверждение удаления клиента',
    describe: (p) => `Клиент «${p.clientId}» и его проекты будут удалены.`,
    impact: (p) => [{ label: 'ID клиента', value: p.clientId }],
  },
  delete_invoice: {
    title: 'Подтверждение удаления счета',
    describe: (p) => `Счет «${p.invoiceId}» будет удален.`,
    impact: (p) => [{ label: 'ID счета', value: p.invoiceId }],
  },
  restore_backup: {
    title: 'Подтверждение восстановления бэкапа',
    describe: (p) => `ВНИМАНИЕ! Текущие данные приложения будут полностью перезаписаны состоянием из бэкапа «${p.backupId}».`,
    impact: (p) => [{ label: 'ID бэкапа', value: p.backupId }],
  },
};

function getConfirmTitle(plan: AIActionPlan): string {
  const meta = CONFIRM_ACTION_META[plan.action as DangerAction];
  return meta?.title ?? 'Подтверждение опасного действия';
}

function getConfirmDescription(plan: AIActionPlan): string {
  const meta = CONFIRM_ACTION_META[plan.action as DangerAction];
  return meta ? (meta.describe as (p: AIActionPlan) => string)(plan) : 'Это действие необратимо и требует вашего подтверждения.';
}

function getConfirmImpactDetails(plan: AIActionPlan): Array<{ label: string; value: string }> {
  const meta = CONFIRM_ACTION_META[plan.action as DangerAction];
  return meta ? (meta.impact as (p: AIActionPlan) => Array<{ label: string; value: string }>)(plan) : [{ label: 'Действие', value: plan.action }];
}


interface ChatTurnState {
  inputText: string;
  isCompiling: boolean;
  pendingAlarms: AlarmDraft[] | null;
  pendingConfirm: ConfirmPreviewProps | null;
  applying: boolean;
}

const emptyTurn: ChatTurnState = {
  inputText: '',
  isCompiling: false,
  pendingAlarms: null,
  pendingConfirm: null,
  applying: false,
};

export interface ChatSessionMeta {
  id: string;
  title: string;
  lastTimestamp: string;
}

export interface AIChatProps {
  aiSettings: AISettings;
  onUpdateAISettings?: (settings: AISettings) => void;
  /** Receives newly created alarms after confirmation (R02). */
  onApplyAlarms?: (alarms: AlarmItem[]) => void;
  onSetTimerMinutes?: (minutes: number) => void;
  onNavigateToModule?: (module: 'timer' | 'alarms') => void;
  messages: ChatMessage[];
  onSendMessage: (msg: ChatMessage) => void;
  onResetChat?: (sessionId?: string) => void;
  initialSessionId?: string;
  conversation?: LiveSessionRecord;
  onSelectConversation?: (id: string) => void;
  sessionLocked?: boolean;
  includeHistory?: boolean;
  onOpenAISettings?: () => void;
}

export const AIChat: React.FC<AIChatProps> = ({
  aiSettings,
  onUpdateAISettings,
  onApplyAlarms,
  onSetTimerMinutes,
  onNavigateToModule,
  messages,
  onSendMessage,
  onResetChat,
  initialSessionId,
  conversation,
  onSelectConversation,
  sessionLocked = false,
  includeHistory = true,
  onOpenAISettings,
}) => {
  const [turns, setTurns] = useState(() => new Map<string, ChatTurnState>());
  const [hasRemoteKey, setHasRemoteKey] = useState<boolean>(Boolean(aiSettings.apiKey?.trim()));
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const followScrollRef = useRef(true);
  const [localSessionId, setLocalSessionId] = useState<string>(() =>
    initialSessionId || StoreService.getPreference<string>('tempo_current_chat_session', 'default'),
  );
  const currentSessionId = conversation?.id ?? localSessionId;
  const [showSessionsMenu, setShowSessionsMenu] = useState(false);
  const sendAssistantMsg = useCallback(
    (text: string, prefix = 'asst') => {
      const assistantMsg: ChatMessage = {
        id: createMessageId(prefix),
        sender: 'assistant',
        text,
        timestamp: new Date().toISOString(),
        sessionId: currentSessionId,
      };
      onSendMessage(assistantMsg);
    },
    [currentSessionId, onSendMessage],
  );
  const customProvider = useAIProvider();
  const { profiles: savedProviders } = useProviders();
  const customProviderId = customProvider?.id ?? '';
  const [modelPickerError, setModelPickerError] = useState<string | null>(null);
  const [loadingProviderId, setLoadingProviderId] = useState<string | null>(null);
  const [providerCatalogs, setProviderCatalogs] = useState<Record<string, string[]>>({});
  const [accessMode, setAccessMode] = useState<ChatAccessMode>(loadChatAccessMode);
  const [showAccessMenu, setShowAccessMenu] = useState(false);
  const [showSidebar, setShowSidebar] = useState(true);
  const [webAiServices] = useState<WebAiService[]>(loadWebAiServices);
  const [activeWebAi, setActiveWebAi] = useState<WebAiService | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const webAiHostRef = useRef<HTMLDivElement | null>(null);
  const [liveSteps, setLiveSteps] = useState<ChatAgentLiveStepEvent[]>([]);
  const [pendingAgentTool, setPendingAgentTool] = useState<{
    prompt: string;
    toolCall: PendingChatToolCall;
  } | null>(null);
  const accessMenuRef = useRef<HTMLDivElement | null>(null);
  const activeRunIdRef = useRef<string>('');
  const requestEpochRef = useRef(0);
  const [legacyModel, setLegacyModel] = useState<string>(() =>
    StoreService.getPreference<string>('tempo_ai_model', aiSettings.model || 'gpt-4o-mini'),
  );
  const [availableModels, setAvailableModels] = useState<string[]>(() => {
    const registry = StoreService.getPreference<string[]>('tempo_ai_models', []);
    const current = legacyModel;
    const set = new Set<string>();
    for (const m of registry) {
      if (typeof m === 'string' && m.trim()) set.add(m.trim());
    }
    if (current && current.trim()) set.add(current.trim());
    return Array.from(set);
  });
  const [customModelsState, setCustomModelsState] = useState<{ providerId: string; models: string[] }>({
    providerId: '',
    models: [],
  });
  const activeModel = customProvider ? customProvider.model : legacyModel;
  const { inputText, isCompiling, pendingAlarms, pendingConfirm, applying } = turns.get(currentSessionId) ?? emptyTurn;
  const updateTurn = (patch: Partial<ChatTurnState>) => {
    setTurns((prev) => {
      const turn = { ...(prev.get(currentSessionId) ?? emptyTurn), ...patch };
      const next = new Map(prev);
      if (turn.inputText || turn.isCompiling || turn.pendingAlarms || turn.pendingConfirm || turn.applying) {
        next.set(currentSessionId, turn);
      } else {
        next.delete(currentSessionId);
      }
      return next;
    });
  };
  const lang = I18nService.getLang();
  const composer = useRef<HTMLInputElement>(null);
  const t = I18nService.t();
  const handleOpenAISettings = () => {
    onOpenAISettings?.();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'settings' }));
    }
  };

  // Load available models from provider
  useEffect(() => {
    if (customProviderId) return;
    let active = true;
    void AIGateway.listModels(aiSettings.baseUrl).then((models) => {
      if (active && models && models.length > 0) {
        setAvailableModels((prev) => Array.from(new Set([...prev, ...models])));
      }
    });
    return () => {
      active = false;
    };
  }, [aiSettings.baseUrl, customProviderId]);

  // Eagerly fetch ALL saved custom providers' full model catalogs so every connected model is searchable immediately.
  useEffect(() => {
    if (savedProviders.length === 0) return;
    let active = true;
    for (const p of savedProviders) {
      void listProviderModels(p.id)
        .then((models) => {
          if (!active) return;
          const clean = Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m.trim()) : [];
          setProviderCatalogs((prev) => ({ ...prev, [p.id]: clean }));
          if (p.id === customProviderId) {
            setCustomModelsState({ providerId: p.id, models: clean });
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [savedProviders, customProviderId]);

  // Keep embedded Web AI child WebView synced to the Chat viewport rect,
  // and yield cleanly whenever any dropdown/popover opens above it.
  const anyOverlayOpen = pickerOpen || showAccessMenu || showSessionsMenu;
  useEffect(() => {
    if (!activeWebAi || anyOverlayOpen) {
      void embedHideAllWebAi();
      return;
    }
    const host = webAiHostRef.current;
    if (!host) return;

    const syncBounds = (initial: boolean) => {
      const rect = host.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      if (initial) {
        void embedShowWebAi(activeWebAi.id, activeWebAi.url, box).catch(() => {});
      } else {
        void embedUpdateWebAiBounds(activeWebAi.id, box).catch(() => {});
      }
    };

    const rafId = window.requestAnimationFrame(() => syncBounds(true));
    const onResize = () => syncBounds(false);
    window.addEventListener('resize', onResize);

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => syncBounds(false));
      observer.observe(host);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [activeWebAi, anyOverlayOpen, showSidebar]);

  useEffect(() => {
    return () => {
      void embedHideAllWebAi();
    };
  }, []);

  const handleAttachLocalGateway = useCallback(async (gw: DiscoveredLocalGateway) => {
    try {
      const firstModel = gw.models[0] || 'default';
      const saved = await saveProvider(
        {
          id: '',
          name: gw.name,
          baseUrl: gw.baseUrl,
          model: firstModel,
        },
        'local-gateway',
      );
      setProviderCatalogs((prev) => ({ ...prev, [saved.id]: gw.models }));
      setAIProvider(saved.id);
      setActiveWebAi(null);
    } catch (err) {
      setModelPickerError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    return listenChatAgentSteps((ev) => {
      if (ev.runId !== activeRunIdRef.current) return;
      setLiveSteps((prev) => {
        const idx = prev.findIndex((s) => s.tool === ev.tool && s.status === 'running');
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = ev;
          return next;
        }
        return [...prev, ev];
      });
    });
  }, []);

  useEffect(() => {
    if (!showAccessMenu) return;
    const onOutside = (e: MouseEvent) => {
      if (accessMenuRef.current && !accessMenuRef.current.contains(e.target as Node)) {
        setShowAccessMenu(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [showAccessMenu]);

  useEffect(() => subscribePrefs((key, value) => {
    if (key === 'tempo_ai_model' && typeof value === 'string' && value) {
      setLegacyModel(value);
      setAvailableModels((prev) => prev.includes(value) ? prev : [...prev, value]);
    }
  }), []);

  useEffect(() => {
    let active = true;
    void AIGateway.hasKey().then((has) => {
      if (active) {
        const legacyHas = !customProviderId && Boolean(aiSettings.apiKey && aiSettings.apiKey.trim().length > 0);
        setHasRemoteKey(legacyHas || has);
      }
    });
    return () => {
      active = false;
    };
  }, [aiSettings.apiKey, customProviderId]);

  const scrollToBottom = useCallback(() => {
    if (!followScrollRef.current) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const handleMessagesScroll = () => {
    const el = messagesContainerRef.current;
    if (el) followScrollRef.current = isScrollNearBottom(el);
  };

  useEffect(() => {
    followScrollRef.current = true;
  }, [currentSessionId]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, pendingAlarms, pendingConfirm, currentSessionId, scrollToBottom]);

  // Build sessions list
  const history = useMemo(() => {
    const sessionMap = new Map<string, ChatMessage[]>();
    for (const msg of messages) {
      const sid = msg.sessionId || 'default';
      const existing = sessionMap.get(sid) || [];
      existing.push(msg);
      sessionMap.set(sid, existing);
    }

    const result = new Map<string, ChatSessionMeta & { count: number }>();
    for (const [sid, msgs] of sessionMap.entries()) {
      const firstUser = msgs.find((m) => m.sender === 'user');
      let title = t.chatUntitled;
      if (firstUser && firstUser.text.trim()) {
        const text = firstUser.text.trim();
        title = text.length > 32 ? `${text.slice(0, 32)}…` : text;
      } else if (msgs.length > 0 && msgs[0]?.timestamp) {
        title = formatChatTimestamp(msgs[0].timestamp, lang);
      } else if (sid === 'default') {
        title = lang === 'ru' ? 'Основной чат' : 'Main chat';
      }

      const lastTimestamp = msgs.length > 0 ? msgs[msgs.length - 1]?.timestamp || '' : '';
      result.set(sid, { id: sid, title, lastTimestamp, count: msgs.length });
    }

    return result;
  }, [messages, lang, t.chatUntitled]);

  const sessions = [...history.values()];
  for (const id of new Set([currentSessionId, ...turns.keys()])) {
    if (history.has(id)) continue;
    const title = id === 'default' ? (lang === 'ru' ? 'Основной чат' : 'Main chat') : t.chatUntitled;
    sessions.push({ id, title, lastTimestamp: '', count: 0 });
  }

  // Current session messages
  const currentMessages = useMemo(() => {
    return messages.filter((m) => (m.sessionId || 'default') === currentSessionId);
  }, [messages, currentSessionId]);

  const chatContextUsage = estimateChatContextUsage({
    messages: currentMessages,
    draftText: inputText,
    model: activeModel,
  });

  const handleSelectSession = (sid: string) => {
    if (sessionLocked) return;
    if (onSelectConversation) onSelectConversation(sid);
    else {
      setLocalSessionId(sid);
      StoreService.setPreference('tempo_current_chat_session', sid);
    }
    setShowSessionsMenu(false);
  };

  const handleNewChat = () => handleSelectSession(createChatSessionId());

  const resetSession = (sid: string) => {
    setTurns((prev) => {
      if (!prev.has(sid)) return prev;
      const next = new Map(prev);
      next.delete(sid);
      return next;
    });
    onResetChat?.(sid);
  };

  const handleDeleteSession = (sid: string) => {
    resetSession(sid);
    if (sid === currentSessionId) handleNewChat();
    setShowSessionsMenu(false);
  };

  const refreshProviderCatalog = useCallback(async (providerId: string) => {
    setLoadingProviderId(providerId);
    setModelPickerError(null);
    try {
      if (providerId && providerId !== '__default__') {
        const models = await listProviderModels(providerId);
        const clean = Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m.trim()) : [];
        setProviderCatalogs((prev) => ({ ...prev, [providerId]: clean }));
        if (providerId === customProviderId) {
          setCustomModelsState({ providerId, models: clean });
        }
      } else {
        const models = await AIGateway.listModels(aiSettings.baseUrl);
        if (models && models.length > 0) {
          setAvailableModels((prev) => Array.from(new Set([...prev, ...models])));
        }
      }
    } catch {
      setModelPickerError(
        lang === 'ru'
          ? 'Не удалось загрузить каталог моделей — введите ID вручную ниже.'
          : 'Could not fetch model catalog — enter model ID below.',
      );
    } finally {
      setLoadingProviderId(null);
    }
  }, [aiSettings.baseUrl, customProviderId, lang]);

  const handleSelectModel = async (providerId: string, model: string) => {
    if (!model.trim()) return;
    const cleanModel = model.trim();
    setModelPickerError(null);
    const targetCustom =
      providerId && providerId !== '__default__'
        ? savedProviders.find((p) => p.id === providerId) ?? customProvider
        : undefined;

    if (targetCustom) {
      try {
        await saveProvider({ ...targetCustom, model: cleanModel }, '');
        setCustomModelsState((prev) =>
          prev.providerId === targetCustom.id
            ? { providerId: prev.providerId, models: Array.from(new Set([...prev.models, cleanModel])) }
            : prev,
        );
        setProviderCatalogs((prev) => ({
          ...prev,
          [targetCustom.id]: Array.from(new Set([...(prev[targetCustom.id] ?? []), cleanModel])),
        }));
      } catch (err) {
        setModelPickerError(
          err instanceof Error && err.message
            ? err.message
            : lang === 'ru'
              ? 'Не удалось переключить модель'
              : 'Failed to switch model',
        );
        return;
      }
      return;
    }

    setLegacyModel(cleanModel);
    StoreService.setPreference('tempo_ai_model', cleanModel);

    const currentRegistry = StoreService.getPreference<string[]>('tempo_ai_models', []);
    const updatedRegistry = Array.from(new Set([...currentRegistry, cleanModel]));
    StoreService.setPreference('tempo_ai_models', updatedRegistry);

    setAvailableModels((prev) => Array.from(new Set([...prev, cleanModel])));

    if (onUpdateAISettings) {
      onUpdateAISettings({ ...aiSettings, model: cleanModel });
    }
  };

  const pickerProviders: ModelPickerProvider[] = useMemo(() => {
    const list: ModelPickerProvider[] = savedProviders.map((p) => {
      const fromCatalog = providerCatalogs[p.id] ?? (customModelsState.providerId === p.id ? customModelsState.models : []);
      const models = Array.from(new Set([...(p.model ? [p.model] : []), ...fromCatalog]));
      return {
        id: p.id,
        name: p.name,
        models,
        allowCustom: true,
        loading: loadingProviderId === p.id,
        onRefresh: () => refreshProviderCatalog(p.id),
      };
    });
    list.push({
      id: '__default__',
      name: lang === 'ru' ? 'Базовый API' : 'Default',
      models: availableModels,
      allowCustom: true,
      loading: loadingProviderId === '__default__',
      onRefresh: () => refreshProviderCatalog('__default__'),
    });
    return list;
  }, [savedProviders, providerCatalogs, customModelsState, availableModels, loadingProviderId, lang, refreshProviderCatalog]);


  const handleConfirmAlarms = async () => {
    if (!pendingAlarms || pendingAlarms.length === 0 || applying) return;
    updateTurn({ applying: true });
    try {
      const created = await applyAlarmDrafts(pendingAlarms);
      emitDataChanged('alarms', created.map((a) => a.id));

      if (onApplyAlarms) {
        // SAFETY: Alarm with title mapping satisfies AlarmItem interface
        onApplyAlarms(created.map((a) => ({ ...a, title: a.label } as unknown as AlarmItem)));
      }

      const count = created.length;
      const confirmText = `Создано ${count} ${formatAlarmCountNoun(count)}.`;
      const assistantMsg: ChatMessage = {
        id: createMessageId('asst'),
        sender: 'assistant',
        text: confirmText,
        timestamp: new Date().toISOString(),
        sessionId: currentSessionId,
      };
      onSendMessage(assistantMsg);
      updateTurn({ pendingAlarms: null });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Неизвестная ошибка';
      const assistantMsg: ChatMessage = {
        id: createMessageId('err'),
        sender: 'assistant',
        text: `Ошибка при создании будильников: ${errorMsg}.`,
        timestamp: new Date().toISOString(),
        sessionId: currentSessionId,
      };
      onSendMessage(assistantMsg);
    } finally {
      updateTurn({ applying: false });
    }
  };

  const handleCancelAlarms = () => {
    updateTurn({ pendingAlarms: null });
    const cancelMsg: ChatMessage = {
      id: createMessageId('asst'),
      sender: 'assistant',
      text: 'Создание будильников отменено.',
      timestamp: new Date().toISOString(),
      sessionId: currentSessionId,
    };
    onSendMessage(cancelMsg);
  };


  const handleCancelCompiling = () => {
    requestEpochRef.current += 1;
    activeRunIdRef.current = '';
    setLiveSteps([]);
    updateTurn({ isCompiling: false });
  };

  const runAgentTurn = async (
    promptText: string,
    myEpoch: number,
    approvedTool: PendingChatToolCall | null = null,
  ) => {
    const runId = createAgentRunId(myEpoch);
    activeRunIdRef.current = runId;
    setLiveSteps([]);
    const chatHistory = currentMessages
      .slice(-10)
      .filter((m) => m.sender === 'user' || m.sender === 'assistant')
      .map((m) => ({
        role: m.sender === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: m.text,
      }));
    const res = await runChatAgent({
      runId,
      prompt: promptText,
      history: chatHistory,
      accessLevel: accessMode,
      providerId: customProvider?.id,
      baseUrl: customProvider ? customProvider.baseUrl : aiSettings.baseUrl,
      model: activeModel,
      approvedTool,
    });
    if (myEpoch !== requestEpochRef.current) return;
    setLiveSteps([]);

    if (res.error) {
      sendAssistantMsg(`Ошибка агента: ${res.error}`, 'err');
      return;
    }
    if (res.pendingAction) {
      setPendingAgentTool({ prompt: promptText, toolCall: res.pendingAction });
      sendAssistantMsg(res.reply || `Подтвердите выполнение: ${res.pendingAction.tool}`);
      return;
    }
    const stepBlock =
      res.steps.length > 0
        ? res.steps
            .map((s) => `${s.ok ? '✓' : '✕'} ${s.tool}: ${s.summary}`)
            .join('\n') + '\n\n'
        : '';
    sendAssistantMsg(`${stepBlock}${res.reply || 'Готово.'}`);
  };

  const handleApproveAgentTool = async () => {
    if (!pendingAgentTool || isCompiling) return;
    const pending = pendingAgentTool;
    setPendingAgentTool(null);
    const myEpoch = ++requestEpochRef.current;
    updateTurn({ isCompiling: true });
    try {
      await runAgentTurn(pending.prompt, myEpoch, pending.toolCall);
    } catch (err: unknown) {
      if (myEpoch === requestEpochRef.current) {
        const msg = err instanceof Error ? err.message : String(err);
        sendAssistantMsg(`Ошибка выполнения инструмента: ${msg}`, 'err');
      }
    } finally {
      if (myEpoch === requestEpochRef.current) {
        updateTurn({ isCompiling: false });
      }
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputText.trim() || isCompiling || applying) return;

    const myEpoch = ++requestEpochRef.current;
    const textToSend = inputText.trim();
    setPendingAgentTool(null);
    updateTurn({ inputText: '', isCompiling: true });

    soundService.playCountdownTick();
    const userMsg: ChatMessage = {
      id: createMessageId('user'),
      sender: 'user',
      text: textToSend,
      timestamp: new Date().toISOString(),
      sessionId: currentSessionId,
    };
    onSendMessage(userMsg);


    try {
      // 1. Check for timer intent if user asked
      const lower = textToSend.toLowerCase();
      const timerMatch = lower.match(/(?:таймер|помодоро)\s+(?:на\s+)?(\d+)\s*(?:мин|минут)/);
      if (timerMatch && onSetTimerMinutes) {
        const mins = parseInt(timerMatch[1], 10);
        if (mins > 0) {
          onSetTimerMinutes(mins);
          const assistantMsg: ChatMessage = {
            id: createMessageId('asst'),
            sender: 'assistant',
            text: `Установил таймер на ${mins} мин. Запустить?`,
            timestamp: new Date().toISOString(),
            sessionId: currentSessionId,
          };
          onSendMessage(assistantMsg);
            return;
        }
      }
      if ((lower.includes('открой будильник') || lower.includes('покажи будильник')) && onNavigateToModule) {
        onNavigateToModule('alarms');
      }

      // 1.5 Route YouTube, web, PC, file, and Full-access tasks to the universal Rust Chat Agent
      if (shouldUseChatAgent(textToSend, accessMode)) {
        await runAgentTurn(textToSend, myEpoch);
        return;
      }

      // 2. Enrich message with fetched YouTube/web content (20s bound for captions)
      let compilerInput = textToSend;
      const sharedUrl = extractFirstUrl(textToSend);
      if (sharedUrl) {
        const fetched = await Promise.race([
          fetchWebOrVideoContext(sharedUrl),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000)),
        ]);
        if (myEpoch !== requestEpochRef.current) return;
        if (fetched?.text) {
          compilerInput = `${textToSend}\n\n[Содержимое по ссылке]\n${fetched.text}`;
        }
      }

      // 3. Query compiler with active model
      const settings = customProvider
        ? { ...aiSettings, apiKey: '', baseUrl: customProvider.baseUrl, model: customProvider.model }
        : { ...aiSettings, model: legacyModel };
      const history = includeHistory && conversation && recentConversation(conversation.turns).map((turn) => ({
        role: turn.role === 'model' ? 'assistant' as const : 'user' as const,
        content: turn.text,
      }));
      const actionPlan = history && history.length
        ? await AICompilerService.compileIntent(compilerInput, settings, new Date(), history)
        : await AICompilerService.compileIntent(compilerInput, settings);
      if (myEpoch !== requestEpochRef.current) return;

      // 3. Alarms intent: proposal renders as preview card, nothing written before confirm
      if (actionPlan.action === 'create_alarms' && actionPlan.alarms && actionPlan.alarms.length > 0) {
        updateTurn({ pendingAlarms: actionPlan.alarms });
        const explanationText =
          actionPlan.explanation || actionPlan.reply || 'Предлагаю настроить следующие будильники:';
        sendAssistantMsg(explanationText);
        return;
      }

      // 4. Danger action confirmation card (R04)
      if (actionPlan.confirmClass === 'danger') {
        const confirmProps: ConfirmPreviewProps = {
          actionPlan,
          title: getConfirmTitle(actionPlan),
          description: getConfirmDescription(actionPlan),
          impactDetails: getConfirmImpactDetails(actionPlan),
          isDestructive: true,
          onConfirm: async () => {
            updateTurn({ applying: true });
            try {
              const outcome = await AICompilerService.executeAction(actionPlan);
              updateTurn({ pendingConfirm: null });
              sendAssistantMsg(outcome.explanation || 'Действие успешно выполнено.');
            } catch (err: unknown) {
              const errorMsg = err instanceof Error ? err.message : 'Неизвестная ошибка';
              sendAssistantMsg(`Ошибка выполнения: ${errorMsg}.`, 'err');
            } finally {
              updateTurn({ applying: false });
            }
          },
          onCancel: () => {
            updateTurn({ pendingConfirm: null });
            sendAssistantMsg(`Действие «${actionPlan.action}» отменено.`);
          },
        };

        updateTurn({ pendingConfirm: confirmProps });
        const explanationText =
          actionPlan.explanation || `Требуется подтверждение для опасного действия (${actionPlan.action}).`;
        sendAssistantMsg(explanationText);
        return;
      }

      if (myEpoch !== requestEpochRef.current) return;
      // 5. Execute against app services for other actions
      const outcome = await AICompilerService.executeAction(actionPlan);
      if (myEpoch !== requestEpochRef.current) return;

      sendAssistantMsg(outcome.explanation);
    } catch (err: unknown) {
      if (myEpoch !== requestEpochRef.current) return;
      const errorMsg = err instanceof Error ? err.message : 'Неизвестная ошибка';
      sendAssistantMsg(`Произошла ошибка при обработке запроса: ${errorMsg}. Чат остаётся доступен.`, 'err');
    } finally {
      if (myEpoch === requestEpochRef.current) {
        updateTurn({ isCompiling: false });
      }
    }
  };

  const currentSessionMeta = sessions.find((s) => s.id === currentSessionId);
  const sessionDisplayName = currentSessionMeta ? currentSessionMeta.title : t.chatNew;

  return (
    <div
      data-testid="ai-chat"
      className="flex h-full min-h-0 bg-[var(--bg)] text-[var(--text)] overflow-hidden"
    >
      {showSidebar && (
      <aside
        data-testid="chat-sidebar"
        className="w-52 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--surface)]/35 hidden lg:flex flex-col overflow-hidden"
      >
        <div className="px-3 py-2.5 border-b border-[var(--border)]/60 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)] truncate">
            {t.chatRecentSessions}
          </span>
          <button
            type="button"
            data-testid="new-chat-button"
            onClick={handleNewChat}
            title={t.chatNew}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--elevated)] transition-colors cursor-pointer shrink-0"
          >
            <MessageSquarePlus size={12} />
            <span>{t.chatNew}</span>
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5 scrollbar-thin">
          {sessions.length === 0 ? (
            <div className="px-2.5 py-8 text-[11px] text-[var(--text-muted)] text-center">
              {t.chatNew}
            </div>
          ) : (
            sessions.map((s) => {
              const selected = s.id === currentSessionId;
              const { count } = s;
              return (
                <div
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`chat-sidebar-item-${s.id}`}
                  onClick={() => handleSelectSession(s.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelectSession(s.id);
                    }
                  }}
                  className={`group flex items-start justify-between gap-1.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--elevated)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--elevated)]/50 hover:text-[var(--text)]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{s.title}</div>
                    <div className="text-[10px] text-[var(--text-muted)]/80 mt-0.5 flex items-center gap-1.5">
                      <span>{s.lastTimestamp ? formatChatTimestamp(s.lastTimestamp, lang) : ''}</span>
                      {count > 0 && <span>· {count}</span>}
                    </div>
                  </div>
                  {onResetChat && (
                    <button
                      type="button"
                      data-testid={`chat-sidebar-delete-${s.id}`}
                      disabled={sessionLocked || turns.get(s.id)?.isCompiling || turns.get(s.id)?.applying}
                      aria-label={t.chatClearTitle}
                      title={t.chatClearTitle}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSession(s.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] transition-opacity cursor-pointer shrink-0"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
        {onResetChat && (
          <div className="p-2 border-t border-[var(--border)]/60 shrink-0">
            <button
              type="button"
              data-testid="clear-chat-button"
              disabled={sessionLocked || isCompiling || applying}
              onClick={() => resetSession(currentSessionId)}
              title={t.chatClearTitle}
              className="w-full px-2 py-1.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/50 transition-all text-center"
            >
              {t.chatClear}
            </button>
          </div>
        )}
      </aside>
      )}
      <div className="flex flex-col flex-1 min-w-0 min-h-0">
      {/* Minimalist whisper-quiet session strip (model & access live in the composer below) */}
      <div className="flex items-center gap-2 px-4 h-9 text-xs border-b border-[var(--border-subtle)]/60 shrink-0">
            <button
              type="button"
              onClick={() => setShowSidebar((v) => !v)}
              title={lang === 'ru' ? 'История чатов' : 'Chat history'}
              className="hidden lg:inline-flex items-center justify-center w-6 h-6 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
            >
              <PanelLeft size={14} />
            </button>

            <div className="flex items-center space-x-1 lg:hidden">
              <button
                type="button"
                data-testid="new-chat-button-mobile"
                onClick={handleNewChat}
                className="px-2 py-1 rounded-md text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-all flex items-center space-x-1 cursor-pointer"
                title={t.chatNew}
              >
                <MessageSquarePlus size={13} />
                <span>{t.chatNew}</span>
              </button>
            </div>

            {/* Session switcher */}
            <div className="relative">
              <button
                type="button"
                data-testid="chat-session-select"
                onClick={() => setShowSessionsMenu((v) => !v)}
                className="flex items-center space-x-1.5 max-w-[220px] truncate text-[var(--text-muted)] hover:text-[var(--text)] font-medium text-left transition-colors cursor-pointer"
                title={lang === 'ru' ? 'Переключить разговор' : 'Switch conversation'}
              >
                <span className="truncate">{sessionDisplayName}</span>
                <ChevronDown size={12} className="shrink-0 opacity-60" />
              </button>

              {showSessionsMenu && (
                <div
                  data-testid="chat-sessions-dropdown"
                  style={{ backgroundColor: '#121318' }}
                  className="absolute left-0 top-full mt-1 w-64 border border-[var(--border-strong)] rounded-xl shadow-2xl py-1 z-[120] text-xs max-h-60 overflow-y-auto"
                >
                  <div className="px-3 py-1 text-[10px] uppercase font-semibold text-[var(--text-muted)] tracking-wider">
                    {t.chatRecentSessions}
                  </div>
                  {sessions.map((s) => {
                    const isActive = s.id === currentSessionId;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        data-testid={`chat-session-item-${s.id}`}
                        onClick={() => handleSelectSession(s.id)}
                        className={`w-full text-left px-3 py-1.5 flex items-center justify-between hover:bg-[var(--surface-hover)] transition-colors cursor-pointer ${
                          isActive ? 'text-[var(--text)] font-semibold bg-[var(--surface-active)]' : 'text-[var(--text-muted)]'
                        }`}
                      >
                        <span className="truncate pr-2">{s.title}</span>
                        {isActive && <span className="text-xs">✓</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {activeWebAi && (
              <div className="ml-auto flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  data-testid="web-ai-back-to-chat-btn"
                  onClick={() => setActiveWebAi(null)}
                  className="inline-flex items-center gap-1 h-6 px-2 rounded-md text-[11px] font-medium bg-white/[0.08] text-[var(--text)] hover:bg-white/[0.14] transition-colors cursor-pointer shrink-0"
                >
                  <ArrowLeft size={11} />
                  <span>{lang === 'ru' ? 'В чат Tempo' : 'Native chat'}</span>
                </button>
                <div className="hidden md:flex items-center gap-0.5">
                  {webAiServices.slice(0, 5).map((svc) => (
                    <button
                      key={svc.id}
                      type="button"
                      onClick={() => setActiveWebAi(svc)}
                      className={`h-6 px-2 rounded-md text-[11px] transition-colors cursor-pointer ${
                        activeWebAi.id === svc.id
                          ? 'bg-[var(--text)] text-[var(--bg)] font-medium'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06]'
                      }`}
                    >
                      {svc.name}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void embedReloadWebAi(activeWebAi.id)}
                  title={lang === 'ru' ? 'Обновить страницу' : 'Reload'}
                  className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06] cursor-pointer"
                >
                  <RefreshCw size={11} />
                </button>
                <button
                  type="button"
                  onClick={() => void openWebAiPopout(activeWebAi)}
                  title={lang === 'ru' ? 'Открыть в отдельном окне' : 'Pop out to window'}
                  className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06] cursor-pointer"
                >
                  <ExternalLink size={11} />
                </button>
              </div>
            )}
      </div>

      {/* Hybrid Embedded Web AI Viewport (renders live child WebView directly inside Chat) */}
      {activeWebAi ? (
        <div
          ref={webAiHostRef}
          data-testid="chat-embedded-web-ai-host"
          className="flex-1 min-h-0 w-full bg-[var(--bg)] flex flex-col items-center justify-center text-xs text-[var(--text-muted)]"
        >
          <Globe size={18} className="mb-2 opacity-60" />
          <span>
            {anyOverlayOpen
              ? (lang === 'ru' ? 'Выберите модель или веб-сервис ниже…' : 'Choose a model or Web AI service below…')
              : `${activeWebAi.name} · ${activeWebAi.url.replace(/^https?:\/\//, '')}`}
          </span>
        </div>
      ) : (
      /* Messages */
      <div
        ref={messagesContainerRef}
        onScroll={handleMessagesScroll}
        className="flex-1 min-h-0 overflow-y-auto px-5 py-6 scrollbar-thin select-text"
      >
        <div className="relative mx-auto w-full max-w-3xl min-h-full space-y-5 text-sm">
        {currentMessages.length === 0 && !isCompiling && !pendingAlarms && !pendingConfirm && (
          <div className="mx-auto flex min-h-[min(42vh,340px)] max-w-lg flex-col justify-center py-4 text-[var(--text-muted)] select-none">
            <MessageSquare size={24} strokeWidth={1.6} className="mb-4 text-[var(--text-secondary)]" />
            <h2 className="text-page font-semibold tracking-tight text-[var(--text)]">{t.liveEmptyGreeting}</h2>
            <p className="mt-2 text-copy">
              {hasRemoteKey
                ? (lang === 'ru' ? 'Напишите запрос или начните с примера.' : 'Ask a question or start with an example.')
                : (lang === 'ru' ? 'Без ключа доступны локальные команды. Для свободного диалога подключите ИИ.' : 'Local commands work offline. Connect AI for open-ended chat.')}
            </p>
            {hasRemoteKey && !inputText && (
              <div className="mt-5 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
                {(lang === 'ru'
                  ? ['Поставь будильник на завтра в 8:00', 'Помоги распланировать рабочий день', 'Составь повестку встречи на 30 минут']
                  : ['Set an alarm for 8:00 tomorrow', 'Help me plan my workday', 'Draft a 30-minute meeting agenda']
                ).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="flex w-full items-center justify-between gap-3 py-3 text-left text-body text-[var(--text-secondary)] hover:text-[var(--text)]"
                    onClick={() => {
                      updateTurn({ inputText: prompt });
                      composer.current?.focus();
                    }}
                  >
                    {prompt}
                    <ArrowUpRight size={15} />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {currentMessages.map((msg) => {
          const isUser = msg.sender === 'user';
          const formattedTime = formatChatTimestamp(msg.timestamp, lang);
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} space-y-1.5 animate-fadeIn`}
            >
              <div
                className={`max-w-[88%] px-3.5 py-2.5 rounded-2xl ${
                  isUser
                    ? 'bg-[var(--elevated)] border border-[var(--accent)]/35 text-[var(--text)] font-medium rounded-tr-none shadow-sm'
                    : 'bg-[var(--elevated)] text-[var(--text)] rounded-tl-none border border-[var(--border)] shadow-sm'
                }`}
              >
                <div className="whitespace-pre-wrap leading-relaxed">{msg.text}</div>
              </div>
              <time
                dateTime={msg.timestamp}
                title={msg.timestamp}
                className="text-[10px] text-[var(--text-muted)] px-1"
              >
                {formattedTime}
              </time>
            </div>
          );
        })}

        {/* Preview card for pending alarm proposal (R04) */}
        {pendingAlarms && pendingAlarms.length > 0 && (
          <div
            data-testid="ai-plan-preview"
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl p-3.5 space-y-3 shadow-xl animate-fadeIn"
          >
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold tracking-wide uppercase text-[var(--accent)]">
                Предпросмотр будильников
              </div>
              <span className="text-[11px] font-mono text-[var(--text-muted)] px-1.5 py-0.5 rounded bg-[var(--surface-hover)] border border-[var(--border)]">
                {pendingAlarms.length}
              </span>
            </div>

            <div className="space-y-1.5 divide-y divide-[var(--border)]/40">
              {pendingAlarms.map((alarm, idx) => (
                <div
                  key={idx}
                  data-testid="ai-alarm-preview-row"
                  className="pt-1.5 first:pt-0 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-medium text-[var(--text)]">
                      {formatAlarmWhen(alarm)}
                    </span>
                    <span className="text-[var(--text-muted)] truncate ml-3 max-w-[60%] text-right font-medium">
                      {alarm.label}
                    </span>
                  </div>
                  {alarm.note ? (
                    <div
                      data-testid="ai-alarm-preview-note"
                      className="text-[11px] text-[var(--text-muted)] mt-0.5 text-left whitespace-pre-wrap break-words"
                    >
                      {alarm.note}
                    </div>
                  ) : null}
                  {(alarm.imagePrompt || alarm.mediaUrl) ? (
                    <div className="text-[10px] text-[var(--accent)] mt-1">
                      {alarm.imagePrompt ? 'Картинка будет сгенерирована автоматически' : 'Изображение будет прикреплено'}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>

            <div className="flex items-center space-x-2 pt-1">
              <button
                type="button"
                data-testid="ai-plan-confirm"
                disabled={applying}
                onClick={handleConfirmAlarms}
                className="flex-1 py-1.5 px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-medium hover:opacity-90 active:scale-95 transition-all disabled:opacity-50 cursor-pointer"
              >
                {applying
                  ? 'Создаю...'
                  : `Создать ${pendingAlarms.length} ${formatAlarmCountNoun(pendingAlarms.length)}`}
              </button>
              <button
                type="button"
                data-testid="ai-plan-cancel"
                disabled={applying}
                onClick={handleCancelAlarms}
                className="py-1.5 px-3 rounded-xl border border-[var(--border)] text-xs text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-all cursor-pointer"
              >
                Отмена
              </button>
            </div>
          </div>
        )}
        {/* Universal ConfirmPreview card for danger actions (R04) */}
        {pendingConfirm && (
          <fieldset disabled={applying} key={currentSessionId}>
            <ConfirmPreview {...pendingConfirm} />
          </fieldset>
        )}

        {/* Pending PC / Tool Confirmation Card (Ask PC mode) */}
        {pendingAgentTool && (
          <div
            data-testid="chat-agent-confirm-card"
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5 text-xs"
          >
            <div className="flex items-center gap-2 font-medium text-[var(--text)]">
              <Wrench size={13} className="text-[var(--text-muted)]" />
              <span>
                {lang === 'ru' ? 'Подтверждение действия на ПК' : 'Confirm PC action'}:{' '}
                <code className="font-mono">{pendingAgentTool.toolCall.tool}</code>
              </span>
            </div>
            <pre className="p-2 rounded-lg bg-[var(--bg)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] overflow-x-auto">
              {JSON.stringify(pendingAgentTool.toolCall.arguments, null, 2)}
            </pre>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleApproveAgentTool()}
                className="px-3 py-1.5 rounded-lg bg-[var(--text)] text-[var(--bg)] font-medium hover:opacity-90 cursor-pointer"
              >
                {lang === 'ru' ? 'Выполнить' : 'Run'}
              </button>
              <button
                type="button"
                onClick={() => setPendingAgentTool(null)}
                className="px-3 py-1.5 rounded-lg border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
              >
                {lang === 'ru' ? 'Отмена' : 'Cancel'}
              </button>
            </div>
          </div>
        )}

        {isCompiling && (
          <div className="space-y-1.5 px-3 py-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/60 text-xs">
            <div className="flex items-center justify-between gap-3 text-[var(--text-muted)]">
              <div className="flex items-center space-x-2">
                <div className="w-1.5 h-1.5 rounded-full bg-[var(--text)] animate-pulse" />
                <span>{t.chatCompiling}</span>
              </div>
              <button
                type="button"
                data-testid="chat-cancel-btn"
                onClick={handleCancelCompiling}
                className="px-2 py-0.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] border border-[var(--border)] transition-colors cursor-pointer"
              >
                {lang === 'ru' ? 'Стоп' : 'Stop'}
              </button>
            </div>
            {liveSteps.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-[var(--border-subtle)]">
                {liveSteps.map((st, idx) => (
                  <div key={`${st.tool}-${idx}`} className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="font-mono text-[var(--text)]">{st.tool}</span>
                    <span className="truncate opacity-80">{st.summary}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <div ref={messagesEndRef} />
        </div>
      </div>
      )}

      {/* Flagship Codex / Paseo-style Unified Composer Card */}
      <form
        onSubmit={handleSend}
        className="mx-auto w-full max-w-[50.5rem] px-5 pb-4 pt-1 shrink-0"
      >
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] focus-within:border-[var(--border-strong)] transition-colors">
          <div className="px-4 pt-3 pb-2">
            <input
              type="text"
              ref={composer}
              aria-label={t.chatInputPlaceholder}
              value={inputText}
              onChange={(e) => updateTurn({ inputText: e.target.value })}
              placeholder={t.chatInputPlaceholder}
              disabled={isCompiling}
              className="w-full bg-transparent text-[var(--text)] placeholder-[var(--text-muted)] text-sm focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
            {/* Left controls: Two-Pane Model Picker + Access Mode (exact Paseo/Codex layout) */}
            <div className="flex items-center gap-1 min-w-0">
              <FlagshipModelPicker
                providers={pickerProviders}
                selectedProviderId={customProviderId || '__default__'}
                selectedModel={activeModel || t.chatModel}
                onSelectProvider={(pid) => {
                  setModelPickerError(null);
                  setActiveWebAi(null);
                  setAIProvider(pid === '__default__' ? '' : pid);
                }}
                onSelectModel={async (pid, m) => {
                  setActiveWebAi(null);
                  await handleSelectModel(pid, m);
                }}
                onManageProviders={handleOpenAISettings}
                webAiServices={webAiServices}
                activeWebAiId={activeWebAi?.id ?? null}
                onSelectWebAi={(svc) => setActiveWebAi(svc)}
                onDiscoverLocalGateways={discoverLocalGateways}
                onAttachDiscoveredGateway={handleAttachLocalGateway}
                onOpenChange={setPickerOpen}
                ru={lang === 'ru'}
                align="up"
                side="left"
                error={modelPickerError}
                buttonTestId="chat-model-picker-button"
                menuTestId="chat-model-dropdown"
                customInputTestId="chat-custom-model-input"
                customApplyTestId="chat-custom-model-apply"
              />

              {/* Access / PC Control Mode */}
              <div className="relative" ref={accessMenuRef}>
                <button
                  type="button"
                  data-testid="chat-access-mode-btn"
                  onClick={() => setShowAccessMenu((v) => !v)}
                  title={lang === 'ru' ? 'Уровень доступа инструментов на ПК' : 'PC & tool access level'}
                  className="inline-flex items-center gap-1.5 h-7 px-2 rounded-lg text-xs text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  {accessMode === 'full' ? (
                    <Terminal size={12} className="text-[var(--text)]" />
                  ) : accessMode === 'ask' ? (
                    <ShieldCheck size={12} />
                  ) : (
                    <Shield size={12} />
                  )}
                  <span className="hidden sm:inline">
                    {accessMode === 'full'
                      ? (lang === 'ru' ? 'Полный доступ' : 'Full access')
                      : accessMode === 'ask'
                        ? (lang === 'ru' ? 'С подтверждением' : 'Ask PC')
                        : (lang === 'ru' ? 'Только чтение' : 'Read only')}
                  </span>
                  <ChevronDown size={11} className="opacity-70" />
                </button>

                {showAccessMenu && (
                  <div
                    style={{ backgroundColor: '#121318' }}
                    className="absolute left-0 bottom-full mb-2 w-56 p-1.5 rounded-xl border border-[var(--border-strong)] shadow-2xl z-[120] text-xs space-y-0.5"
                  >
                    {(
                      [
                        {
                          id: 'read' as const,
                          titleRu: 'Только чтение',
                          titleEn: 'Read only',
                          descRu: 'YouTube, веб-поиск, чтение файлов',
                          descEn: 'YouTube, web search, file reads',
                        },
                        {
                          id: 'ask' as const,
                          titleRu: 'С подтверждением',
                          titleEn: 'Ask before PC actions',
                          descRu: 'Спрашивает перед запуском команд и программ',
                          descEn: 'Confirms before shell, apps & file writes',
                        },
                        {
                          id: 'full' as const,
                          titleRu: 'Полный доступ',
                          titleEn: 'Full access',
                          descRu: 'Автономные инструменты ПК, файлы, YouTube',
                          descEn: 'Autonomous PC, files, shell & YouTube',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = accessMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setAccessMode(opt.id);
                            saveChatAccessMode(opt.id);
                            setShowAccessMenu(false);
                          }}
                          className={`w-full text-left px-2.5 py-2 rounded-lg transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--surface-active)] text-[var(--text)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="font-medium text-xs text-[var(--text)]">
                            {lang === 'ru' ? opt.titleRu : opt.titleEn}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                            {lang === 'ru' ? opt.descRu : opt.descEn}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Right controls: Subtle Context Meter + Send */}
            <div className="flex items-center gap-2 shrink-0">
              <ContextMeter usage={chatContextUsage} testId="chat-context-meter" />
              <button
                type="submit"
                disabled={!inputText.trim() || isCompiling || applying}
                className="w-7 h-7 rounded-lg flex items-center justify-center bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-30 hover:opacity-90 transition-opacity cursor-pointer disabled:cursor-not-allowed"
                aria-label={t.chatSend}
              >
                <ArrowUp size={14} strokeWidth={2.2} />
              </button>
            </div>
          </div>
        </div>
        {!hasRemoteKey && (
          <div className="flex items-center gap-1.5 px-1 pt-2 text-xs text-[var(--text-muted)]" data-testid="chat-need-key">
            <button
              type="button"
              onClick={handleOpenAISettings}
              className="text-xs text-[var(--text)] hover:underline flex items-center gap-1 text-left cursor-pointer"
              data-testid="chat-settings-link"
            >
              <span>{t.chatNeedKey}</span>
            </button>
          </div>
        )}
      </form>
      </div>
    </div>
  );
};
