import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_PROACTIVE_RULE,
  DEFAULT_USER_RULES,
  REASONING_MODEL_OPTIONS,
  appendUserRule,
  buildUserRulesPromptBlock,
  loadUserRules,
  saveUserRules,
  subscribeUserRules,
} from '../userRules';

describe('userRules service', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('returns default config with proactive improvements enabled', () => {
    const cfg = loadUserRules();
    expect(cfg).toEqual(DEFAULT_USER_RULES);
    expect(cfg.proactiveImprovements).toBe(true);
    expect(REASONING_MODEL_OPTIONS.length).toBeGreaterThanOrEqual(3);
  });

  it('persists custom rules, reasoning model, and notifies subscribers', () => {
    let notified = 0;
    const unsub = subscribeUserRules(() => {
      notified += 1;
    });

    const saved = saveUserRules({
      rules: '- Отвечай кратко и структурно.',
      proactiveImprovements: true,
      reasoningModel: 'gemini-3-pro-preview',
    });

    expect(saved.rules).toBe('- Отвечай кратко и структурно.');
    expect(saved.reasoningModel).toBe('gemini-3-pro-preview');
    expect(loadUserRules()).toEqual(saved);
    expect(notified).toBe(1);
    unsub();
  });

  it('builds prompt block including proactive improvement instruction when enabled', () => {
    saveUserRules({
      rules: 'Используй TypeScript strict.',
      proactiveImprovements: true,
    });
    const block = buildUserRulesPromptBlock();
    expect(block).toContain('User Rules');
    expect(block).toContain('Используй TypeScript strict.');
    expect(block).toContain(DEFAULT_PROACTIVE_RULE);
  });

  it('returns undefined when rules are empty and proactive improvements disabled', () => {
    saveUserRules({
      rules: '   ',
      proactiveImprovements: false,
    });
    expect(buildUserRulesPromptBlock()).toBeUndefined();
  });

  it('appends permanent rules with case-insensitive deduplication and notifies subscribers', () => {
    let seen = '';
    const unsub = subscribeUserRules((next) => {
      seen = next.rules;
    });
    appendUserRule('Пишем строго после черты ---', false);
    expect(loadUserRules().rules).toBe('- Пишем строго после черты ---');
    expect(seen).toBe('- Пишем строго после черты ---');

    // Duplicate in different case or with leading bullet is ignored
    appendUserRule('- пишем строго после черты ---', false);
    expect(loadUserRules().rules).toBe('- Пишем строго после черты ---');

    appendUserRule('Не ломать шаблон заметок', false);
    expect(loadUserRules().rules).toBe(
      '- Пишем строго после черты ---\n- Не ломать шаблон заметок',
    );
    unsub();
  });
});
