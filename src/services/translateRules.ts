import { getPref, setPref } from './settings';

export interface TranslateRule {
  id: string;
  find: string;
  replace: string;
  enabled: boolean;
}

export const PREF_TRANSLATE_RULES = 'tempo_translate_rules';
export const DEFAULT_TRANSLATE_RULES: TranslateRule[] = [];

export function getTranslateRules(): TranslateRule[] {
  return getPref<TranslateRule[]>(PREF_TRANSLATE_RULES, DEFAULT_TRANSLATE_RULES);
}

export async function setTranslateRules(rules: TranslateRule[]): Promise<void> {
  await setPref(PREF_TRANSLATE_RULES, rules);
}

export async function addTranslateRule(rule: {
  find: string;
  replace: string;
  enabled?: boolean;
}): Promise<TranslateRule> {
  const current = getTranslateRules();
  const newRule: TranslateRule = {
    id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    find: rule.find,
    replace: rule.replace,
    enabled: rule.enabled ?? true,
  };
  const updated = [...current, newRule];
  await setTranslateRules(updated);
  return newRule;
}

export async function updateTranslateRule(
  id: string,
  patch: Partial<Omit<TranslateRule, 'id'>>,
): Promise<void> {
  const current = getTranslateRules();
  const updated = current.map((r) => (r.id === id ? { ...r, ...patch } : r));
  await setTranslateRules(updated);
}

export async function deleteTranslateRule(id: string): Promise<void> {
  const current = getTranslateRules();
  const updated = current.filter((r) => r.id !== id);
  await setTranslateRules(updated);
}

export async function toggleTranslateRule(id: string): Promise<void> {
  const current = getTranslateRules();
  const updated = current.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
  await setTranslateRules(updated);
}

export interface ApplyRulesResult {
  text: string;
  count: number;
}

/**
 * Applies find-and-replace rules sequentially in order.
 * Disabled rules are skipped.
 * Returns the transformed text and the count of rules that modified the text.
 */
export function applyRules(text: string, rules?: TranslateRule[]): ApplyRulesResult {
  if (!text) {
    return { text: text || '', count: 0 };
  }
  const activeRules = rules ?? getTranslateRules();
  let current = text;
  let count = 0;

  for (const rule of activeRules) {
    if (!rule.enabled || !rule.find) continue;
    if (current.includes(rule.find)) {
      const next = current.split(rule.find).join(rule.replace);
      if (next !== current) {
        current = next;
        count++;
      }
    }
  }

  return { text: current, count };
}
