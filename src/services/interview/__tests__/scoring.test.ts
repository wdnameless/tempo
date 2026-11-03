// src/services/interview/__tests__/scoring.test.ts
import { describe, it, expect, vi } from 'vitest';
import {
  buildScorePrompt,
  parseScoreReply,
  clampScore,
  requestScore,
} from '../scoring';
import type { Turn } from '../answers';

describe('interview scoring service', () => {
  describe('buildScorePrompt', () => {
    it('builds system prompt in Russian by default with scoring instructions', () => {
      const turns: Turn[] = [
        { role: 'question', text: 'Что такое React reconciler?' },
        { role: 'answer', text: 'Это механизм сравнения деревьев VDOM.' },
      ];

      const prompt = buildScorePrompt(turns, 'ru');
      expect(prompt.system).toContain('0 до 10');
      expect(prompt.system).toContain('сильные стороны');
      expect(prompt.system).toContain('зоны роста');
      expect(prompt.user).toContain('Q: Что такое React reconciler?');
      expect(prompt.user).toContain('A: Это механизм сравнения деревьев VDOM.');
    });

    it('builds system prompt in English when requested', () => {
      const turns: Turn[] = [
        { role: 'question', text: 'Explain event loops.' },
        { role: 'answer', text: 'It handles asynchronous callbacks in a single thread.' },
      ];

      const prompt = buildScorePrompt(turns, 'en');
      expect(prompt.system).toContain('0 to 10');
      expect(prompt.system).toContain('strengths');
      expect(prompt.system).toContain('weaknesses');
      expect(prompt.user).toContain('Q: Explain event loops.');
      expect(prompt.user).toContain('A: It handles asynchronous callbacks in a single thread.');
    });

    it('caps user transcript at 6000 characters', () => {
      const longTurn: Turn = {
        role: 'answer',
        text: 'A'.repeat(8000),
      };

      const prompt = buildScorePrompt([longTurn], 'en');
      expect(prompt.user.length).toBeLessThanOrEqual(6000);
    });

    it('handles empty turns gracefully', () => {
      const prompt = buildScorePrompt([], 'ru');
      expect(prompt.user).toBe('');
      expect(prompt.system).toBeTruthy();
    });
  });

  describe('parseScoreReply', () => {
    it('parses explicit labeled scores', () => {
      const replyRu = 'Оценка: 8/10\n\nСильные стороны:\n1. Хорошее знание Rust.\n2. Четкие ответы.';
      const resRu = parseScoreReply(replyRu);
      expect(resRu.score).toBe(8);
      expect(resRu.summary).toContain('Оценка: 8/10');

      const replyEn = 'Score: 10\nStrengths: Excellent knowledge across the stack.';
      const resEn = parseScoreReply(replyEn);
      expect(resEn.score).toBe(10);

      const replyRating = 'Rating: 7/10\nDecent performance overall.';
      const resRating = parseScoreReply(replyRating);
      expect(resRating.score).toBe(7);
    });

    it('parses ratio pattern like 9/10', () => {
      const reply = 'The candidate demonstrated strong seniority: 9/10 score.\nGood clarity.';
      const res = parseScoreReply(reply);
      expect(res.score).toBe(9);
    });

    it('parses plain first integer in range 0..10', () => {
      const reply = '8\n\nStrong technical background, good communication.';
      const res = parseScoreReply(reply);
      expect(res.score).toBe(8);
    });

    it('returns score: null when reply contains no numbers', () => {
      const reply = 'Candidate had a very good discussion. Well articulated points.';
      const res = parseScoreReply(reply);
      expect(res.score).toBeNull();
      expect(res.summary).toBe(reply);
    });

    it('returns score: null when reply contains only numbers outside 0..10', () => {
      const reply = 'In year 2024 candidate completed 150 project milestones.';
      const res = parseScoreReply(reply);
      expect(res.score).toBeNull();
    });

    it('handles empty or non-string input safely', () => {
      expect(parseScoreReply('')).toEqual({ score: null, summary: '' });
      expect(parseScoreReply(null as unknown as string)).toEqual({ score: null, summary: '' });
    });
    it('truncates summary exceeding 2000 characters', () => {
      const longText = `Score: 8\n${'Long critique. '.repeat(200)}`;
      const res = parseScoreReply(longText);
      expect(res.score).toBe(8);
      expect(res.summary.length).toBeLessThanOrEqual(2000);
    });
  });

  describe('clampScore', () => {
    it('clamps asymmetric inputs properly', () => {
      // Lower bound tests
      expect(clampScore(-5)).toBe(0);
      expect(clampScore(-1)).toBe(0);
      expect(clampScore(0)).toBe(0);

      // In range
      expect(clampScore(7)).toBe(7);
      expect(clampScore(7.6)).toBe(8);

      // Upper bound tests (asymmetric distances)
      expect(clampScore(10)).toBe(10);
      expect(clampScore(15)).toBe(10);
      expect(clampScore(100)).toBe(10);

      // NaN fallback
      expect(clampScore(NaN)).toBe(0);
    });
  });

  describe('requestScore', () => {
    it('executes completeFn with prompt and returns parsed result', async () => {
      const mockCompleteFn = vi.fn().mockResolvedValue('Score: 9/10\n1. Solid architecture.\n2. Good concurrency.');
      const turns: Turn[] = [
        { role: 'question', text: 'Explain mutex vs channel.' },
        { role: 'answer', text: 'Channels share memory by communicating.' },
      ];

      const res = await requestScore(mockCompleteFn, turns, 'en');
      expect(mockCompleteFn).toHaveBeenCalledTimes(1);
      expect(mockCompleteFn.mock.calls[0][0]).toContain('0 to 10');
      expect(mockCompleteFn.mock.calls[0][1]).toContain('Explain mutex vs channel.');
      expect(res.score).toBe(9);
      expect(res.summary).toContain('Solid architecture');
    });
  });
});
