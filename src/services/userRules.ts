/**
 * Persistent User Rules & Reasoning Model preferences for Tempo agents
 * (shared across Live Operator and AI Chat).
 */

export interface UserRulesConfig {
  /** Free-form Markdown instructions that shape agent tone, workflow, and constraints. */
  rules: string;
  /** When enabled, agents proactively suggest concrete next improvements after completing tasks. */
  proactiveImprovements: boolean;
  /** Selected reasoning model for complex analysis / planning / chat. */
  reasoningModel: string;
  updatedAt: number;
}

export const REASONING_MODEL_OPTIONS = [
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (Thinking)' },
  { id: 'claude-3.7-sonnet', label: 'Claude 3.7 Sonnet' },
  { id: 'o3-mini', label: 'OpenAI o3-mini' },
  { id: 'deepseek-r1', label: 'DeepSeek R1' },
  { id: 'gpt-4o', label: 'GPT-4o' },
] as const;

export const USER_RULES_STORAGE_KEY = 'tempo_user_rules_v1';

export const DEFAULT_PROACTIVE_RULE =
  'После выполнения задачи кратко и проактивно предлагай 1–2 конкретных улучшения (архитектура, UX, автоматизация или надёжность), если видишь реальную пользу для пользователя.';

export const DEFAULT_USER_RULES: UserRulesConfig = {
  rules: '',
  proactiveImprovements: true,
  reasoningModel: 'gemini-2.5-pro',
  updatedAt: 0,
};

type Listener = (cfg: UserRulesConfig) => void;
const listeners = new Set<Listener>();

function emit(cfg: UserRulesConfig): void {
  for (const l of listeners) {
    try {
      l(cfg);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function loadUserRules(): UserRulesConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_USER_RULES };
  }
  try {
    const raw = window.localStorage.getItem(USER_RULES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_USER_RULES };
    const parsed = JSON.parse(raw) as Partial<UserRulesConfig>;
    return {
      rules: typeof parsed.rules === 'string' ? parsed.rules : '',
      proactiveImprovements:
        typeof parsed.proactiveImprovements === 'boolean' ? parsed.proactiveImprovements : true,
      reasoningModel:
        typeof parsed.reasoningModel === 'string' && parsed.reasoningModel.trim()
          ? parsed.reasoningModel.trim()
          : DEFAULT_USER_RULES.reasoningModel,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return { ...DEFAULT_USER_RULES };
  }
}

export function saveUserRules(patch: Partial<UserRulesConfig>): UserRulesConfig {
  const current = loadUserRules();
  const next: UserRulesConfig = {
    rules: patch.rules !== undefined ? patch.rules : current.rules,
    proactiveImprovements:
      patch.proactiveImprovements !== undefined
        ? patch.proactiveImprovements
        : current.proactiveImprovements,
    reasoningModel:
      patch.reasoningModel !== undefined && patch.reasoningModel.trim()
        ? patch.reasoningModel.trim()
        : current.reasoningModel,
    updatedAt: Date.now(),
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(USER_RULES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  emit(next);
  return next;
}

export function subscribeUserRules(cb: Listener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * Formats active User Rules (and proactive-improvement directive when enabled)
 * for injection into Live Operator and AI Chat system instructions.
 */
export function buildUserRulesPromptBlock(maxChars = 1600): string | undefined {
  const cfg = loadUserRules();
  const sections: string[] = [];
  if (cfg.proactiveImprovements) {
    sections.push(`- ${DEFAULT_PROACTIVE_RULE}`);
  }
  if (cfg.rules.trim()) {
    sections.push(cfg.rules.trim());
  }
  if (sections.length === 0) return undefined;
  const body = `Пользовательские правила поведения (User Rules):\n${sections.join('\n')}`;
  return body.length > maxChars ? `${body.slice(0, maxChars - 1)}…` : body;
}
