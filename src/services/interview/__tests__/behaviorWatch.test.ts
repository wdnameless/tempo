// src/services/interview/__tests__/behaviorWatch.test.ts
import { describe, it, expect } from 'vitest';
import {
  BehaviorWatchSession,
  createBehaviorWatchState,
  recordBehaviorSignal,
  detectSignalFromText,
  getSuggestedRuleText,
} from '../behaviorWatch';

describe('behaviorWatch service', () => {
  describe('pure counter', () => {
    it('initializes with zero counts and configured threshold', () => {
      const state = createBehaviorWatchState(3);
      expect(state.shorten).toBe(0);
      expect(state.elaborate).toBe(0);
      expect(state.threshold).toBe(3);
      expect(state.prompted.shorten).toBe(false);
      expect(state.prompted.elaborate).toBe(false);
    });

    it('triggers signal only when reaching 3 same-direction signals', () => {
      let state = createBehaviorWatchState(3);

      const r1 = recordBehaviorSignal(state, 'shorten');
      state = r1.nextState;
      expect(r1.triggered).toBeNull();
      expect(state.shorten).toBe(1);

      const r2 = recordBehaviorSignal(state, 'shorten');
      state = r2.nextState;
      expect(r2.triggered).toBeNull();
      expect(state.shorten).toBe(2);

      const r3 = recordBehaviorSignal(state, 'shorten');
      state = r3.nextState;
      expect(r3.triggered).toBe('shorten');
      expect(state.shorten).toBe(3);

      // 4th signal should not re-trigger without dismiss/reset
      const r4 = recordBehaviorSignal(state, 'shorten');
      expect(r4.triggered).toBeNull();
      expect(r4.nextState.shorten).toBe(4);
    });

    it('tracks shorten and elaborate independently', () => {
      let state = createBehaviorWatchState(2);

      state = recordBehaviorSignal(state, 'shorten').nextState;
      expect(state.shorten).toBe(1);
      expect(state.elaborate).toBe(0);

      const rElab1 = recordBehaviorSignal(state, 'elaborate');
      state = rElab1.nextState;
      expect(rElab1.triggered).toBeNull();
      expect(state.elaborate).toBe(1);

      const rElab2 = recordBehaviorSignal(state, 'elaborate');
      state = rElab2.nextState;
      expect(rElab2.triggered).toBe('elaborate');
      expect(state.elaborate).toBe(2);
      expect(state.shorten).toBe(1);
    });
  });

  describe('detectSignalFromText', () => {
    it('detects shorten cues in Russian and English', () => {
      expect(detectSignalFromText('Ответь короче, пожалуйста')).toBe('shorten');
      expect(detectSignalFromText('Покороче')).toBe('shorten');
      expect(detectSignalFromText('Can you make it more concise?')).toBe('shorten');
      expect(detectSignalFromText('Please brief')).toBe('shorten');
    });

    it('detects elaborate cues in Russian and English', () => {
      expect(detectSignalFromText('Расскажи подробнее про этот метод')).toBe('elaborate');
      expect(detectSignalFromText('Разверни эту мысль')).toBe('elaborate');
      expect(detectSignalFromText('Please elaborate on the architecture')).toBe('elaborate');
      expect(detectSignalFromText('Explain in detail')).toBe('elaborate');
    });

    it('returns null when no cues are present', () => {
      expect(detectSignalFromText('Что такое замыкание?')).toBeNull();
      expect(detectSignalFromText('How does HashMap handle collisions?')).toBeNull();
      expect(detectSignalFromText('')).toBeNull();
    });
  });

  describe('BehaviorWatchSession class', () => {
    it('counts manual Answer clicks < 60 chars as shorten-signal', () => {
      const watcher = new BehaviorWatchSession(3);

      // > 60 chars is ignored
      const res0 = watcher.recordManualAnswer('A'.repeat(65));
      expect(res0).toBeNull();
      expect(watcher.getCounts().shorten).toBe(0);

      const res1 = watcher.recordManualAnswer('Too long answer, shorten it');
      expect(res1).toBeNull();
      expect(watcher.getCounts().shorten).toBe(1);

      const res2 = watcher.recordManualAnswer('Briefly');
      expect(res2).toBeNull();
      expect(watcher.getCounts().shorten).toBe(2);

      const res3 = watcher.recordManualAnswer('Less words');
      expect(res3).toBe('shorten');
      expect(watcher.getCounts().shorten).toBe(3);
    });

    it('resets and dismisses counters', () => {
      const watcher = new BehaviorWatchSession(2);
      watcher.recordSignal('shorten');
      watcher.recordSignal('shorten');
      expect(watcher.getCounts().shorten).toBe(2);

      watcher.dismiss('shorten');
      expect(watcher.getCounts().shorten).toBe(0);

      // After dismiss, can trigger again
      expect(watcher.recordSignal('shorten')).toBeNull();
      expect(watcher.recordSignal('shorten')).toBe('shorten');
    });
  });

  describe('getSuggestedRuleText', () => {
    it('returns correct localized rule texts', () => {
      expect(getSuggestedRuleText('shorten', 'ru')).toBe('Отвечать более кратко и лаконично');
      expect(getSuggestedRuleText('shorten', 'en')).toBe('Keep answers concise and brief');
      expect(getSuggestedRuleText('elaborate', 'ru')).toBe('Давать более подробные и развернутые ответы');
      expect(getSuggestedRuleText('elaborate', 'en')).toBe('Provide more detailed and comprehensive answers');
    });
  });
});
