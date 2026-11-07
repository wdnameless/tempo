// src/services/interview/__tests__/feedback.test.ts
import { describe, it, expect, vi } from 'vitest';
import {
  DISLIKE_REASONS,
  REASON_DIRECTIVES,
  composeFeedbackRule,
  recordFeedback,
} from '../feedback';
import type { Invoker } from '../history';

describe('interview feedback service', () => {
  it('exposes exactly 12 dislike reasons with matching keys', () => {
    expect(DISLIKE_REASONS).toHaveLength(12);
    const ids = DISLIKE_REASONS.map((r) => r.id);
    expect(ids).toEqual([
      'verbosity',
      'academic-tone',
      'cliches',
      'too-long',
      'too-short',
      'off-topic',
      'wrong-lang',
      'no-example',
      'too-formal',
      'repeats-question',
      'misses-context',
      'other',
    ]);
    for (const r of DISLIKE_REASONS) {
      expect(r.labelKey).toBe(`feedback_reason_${r.id.replace(/-/g, '_')}`);
    }
  });

  describe('composeFeedbackRule', () => {
    it('returns empty string if neither note nor reasons are provided', () => {
      expect(composeFeedbackRule()).toBe('');
      expect(composeFeedbackRule('', [])).toBe('');
      expect(composeFeedbackRule([], '')).toBe('');
      expect(composeFeedbackRule(null, [])).toBe('');
    });

    it('formats single and multiple reason directives', () => {
      const single = composeFeedbackRule(null, ['too-long']);
      expect(single).toBe(REASON_DIRECTIVES['too-long']);

      const multi = composeFeedbackRule(null, ['too-long', 'cliches']);
      expect(multi).toBe(
        `${REASON_DIRECTIVES['too-long']}; ${REASON_DIRECTIVES['cliches']}`,
      );
    });

    it('tolerates reasons first or ruleText first', () => {
      const formA = composeFeedbackRule('Only use bullet points', ['verbosity']);
      const formB = composeFeedbackRule(['verbosity'], 'Only use bullet points');

      expect(formA).toBe(`${REASON_DIRECTIVES['verbosity']}. Note: Only use bullet points`);
      expect(formB).toBe(formA);
    });

    it('returns only note when reasons are empty', () => {
      const noteOnly = composeFeedbackRule('Keep answers strictly under 3 sentences');
      expect(noteOnly).toBe('Keep answers strictly under 3 sentences');
    });

    it('ignores unknown reason ids', () => {
      const res = composeFeedbackRule(null, ['unknown-id', 'too-short']);
      expect(res).toBe(REASON_DIRECTIVES['too-short']);
    });
  });

  describe('recordFeedback', () => {
    it('persists via saveRule with source="feedback"', async () => {
      const invoker: Invoker = vi.fn().mockResolvedValue('rule_feedback_123');

      const ruleId = await recordFeedback(invoker, 'Custom style note', ['too-long']);

      expect(invoker).toHaveBeenCalledTimes(1);
      expect(invoker).toHaveBeenCalledWith('interview_save_rule', {
        text: `${REASON_DIRECTIVES['too-long']}. Note: Custom style note`,
        source: 'feedback',
        id: null,
      });
      expect(ruleId).toBe('rule_feedback_123');
    });

    it('returns null without calling saveRule when input is empty', async () => {
      const invoker: Invoker = vi.fn();
      const res = await recordFeedback(invoker, '', []);

      expect(invoker).not.toHaveBeenCalled();
      expect(res).toBeNull();
    });
  });
});
