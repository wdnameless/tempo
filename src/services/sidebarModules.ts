import { StoreService } from './store';

export type OptionalModuleId =
  | 'calendar'
  | 'notes'
  | 'recordings'
  | 'player'
  | 'stats'
  | 'translate'
  | 'interview';

export const OPTIONAL_MODULE_IDS: readonly OptionalModuleId[] = [
  'calendar',
  'notes',
  'recordings',
  'player',
  'stats',
  'translate',
  'interview',
];

export type SidebarModulesConfig = Record<OptionalModuleId, boolean>;

export const DEFAULT_SIDEBAR_MODULES: SidebarModulesConfig = {
  calendar: false,
  notes: false,
  recordings: false,
  player: false,
  stats: false,
  translate: false,
  interview: false,
};

const PREF_KEY = 'tempo_sidebar_modules_v1';
const listeners = new Set<(cfg: SidebarModulesConfig) => void>();

function normalize(raw: unknown): SidebarModulesConfig {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { ...DEFAULT_SIDEBAR_MODULES };
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_SIDEBAR_MODULES };
  }
  const record = value as Record<string, unknown>;
  const out = { ...DEFAULT_SIDEBAR_MODULES };
  for (const id of OPTIONAL_MODULE_IDS) {
    if (typeof record[id] === 'boolean') out[id] = record[id];
  }
  return out;
}

function notify(cfg: SidebarModulesConfig): void {
  for (const cb of listeners) {
    try {
      cb({ ...cfg });
    } catch {
      // One bad listener must not block the rest.
    }
  }
}

export function loadSidebarModules(): SidebarModulesConfig {
  return normalize(StoreService.getPreference<unknown>(PREF_KEY, null));
}

export function saveSidebarModules(next: SidebarModulesConfig): void {
  const cfg = normalize(next);
  void StoreService.setPreference(PREF_KEY, cfg);
  notify(cfg);
}

export function toggleSidebarModule(
  id: OptionalModuleId,
  enabled: boolean,
): SidebarModulesConfig {
  const cfg = { ...loadSidebarModules(), [id]: enabled };
  saveSidebarModules(cfg);
  return cfg;
}

export function resetSidebarModules(): SidebarModulesConfig {
  saveSidebarModules({ ...DEFAULT_SIDEBAR_MODULES });
  return { ...DEFAULT_SIDEBAR_MODULES };
}

export function subscribeSidebarModules(
  cb: (cfg: SidebarModulesConfig) => void,
): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
