import { describe, it, expect } from 'vitest';
import {
  resolveModelContextLimit,
  estimateTextTokens,
  estimateChatContextUsage,
  estimateLiveContextUsage,
  formatTokenCount,
} from '../contextMeter';

describe('contextMeter', () => {
  it('resolves accurate context limits for chat and live models', () => {
    expect(resolveModelContextLimit('gemini-3.1-flash-live-preview', 'live')).toBe(128_000);
    expect(resolveModelContextLimit('models/gemini-2.5-flash-native-audio-preview', 'live')).toBe(128_000);
    expect(resolveModelContextLimit('gemini-4-live', 'live')).toBe(131_072);
    expect(resolveModelContextLimit('models/gemini-live-1', 'live')).toBe(131_072);
    expect(resolveModelContextLimit('gemini-4-live', 'live', 262_144)).toBe(262_144);
    expect(resolveModelContextLimit('gemini-2.5-pro', 'chat')).toBe(1_048_576);
    expect(resolveModelContextLimit('anthropic/claude-sonnet-4', 'chat')).toBe(200_000);
    expect(resolveModelContextLimit('gpt-4o-mini', 'chat')).toBe(128_000);
    expect(resolveModelContextLimit('gpt-4.1', 'chat')).toBe(1_000_000);
    expect(resolveModelContextLimit('gpt-3.5-turbo', 'chat')).toBe(16_385);
    expect(resolveModelContextLimit('gemma2:9b', 'chat')).toBe(32_768);
  });

  it('estimates Cyrillic text denser than Latin text', () => {
    const en = estimateTextTokens('hello world this is a test sentence');
    const ru = estimateTextTokens('привет мир это тестовое предложение');
    expect(en).toBeGreaterThan(5);
    expect(ru).toBeGreaterThan(en);
    expect(estimateTextTokens('')).toBe(0);
  });

  it('estimates chat usage and escalates levels at 70% and 90%', () => {
    const empty = estimateChatContextUsage({ messages: [], model: 'gpt-4o-mini' });
    expect(empty.usedTokens).toBe(0);
    expect(empty.percent).toBe(0);
    expect(empty.level).toBe('normal');

    // Fill ~75% of 16,385 window (~12,300 tokens -> ~44,000 Latin chars)
    const warn = estimateChatContextUsage({
      messages: [{ text: 'a'.repeat(44_000) }],
      model: 'gpt-3.5-turbo',
    });
    expect(warn.level).toBe('warning');
    expect(warn.percent).toBeGreaterThanOrEqual(70);
    expect(warn.percent).toBeLessThan(90);

    // Fill >92% of 16,385 window
    const crit = estimateChatContextUsage({
      messages: [{ text: 'a'.repeat(60_000) }],
      model: 'gpt-3.5-turbo',
    });
    expect(crit.level).toBe('critical');
    expect(crit.percent).toBeGreaterThanOrEqual(90);
  });

  it('prefers exact server telemetry tokens in Live mode and falls back to estimate', () => {
    const exact = estimateLiveContextUsage({
      model: 'gemini-3.1-flash-live-preview',
      voiceTransport: 'gemini_live',
      telemetry: {
        framesSent: 4,
        framesSkippedDedup: 0,
        framesSkippedSpeechGate: 0,
        fastCommandsHit: 0,
        uiaHits: 0,
        ocrHits: 0,
        executorCalls: 0,
        memoryRecalls: 0,
        memoryRetains: 0,
        promptTokens: 92_000,
        responseTokens: 4_000,
        contextTokens: 96_000,
        estimatedSessionUsd: 0.01,
        estimatedSavedUsd: 0.02,
      },
      transcripts: [],
      isLive: true,
    });
    expect(exact.source).toBe('exact');
    expect(exact.usedTokens).toBe(92_000);
    expect(exact.percent).toBe(71.9);
    expect(exact.level).toBe('warning');

    const est = estimateLiveContextUsage({
      model: 'gemini-3.1-flash-live-preview',
      voiceTransport: 'gemini_live',
      telemetry: null,
      transcripts: [{ id: '1', role: 'user', text: 'Привет, как дела?', final: true, at: 1 }],
      isLive: true,
    });
    expect(est.source).toBe('estimated');
    expect(est.usedTokens).toBeGreaterThan(3_200);
    expect(est.level).toBe('normal');
  });

  it('does not count the lifetime video traffic as the active context window', () => {
    const usage = estimateLiveContextUsage({
      model: 'gemini-4-live', isLive: true, transcripts: [],
      telemetry: {
        framesSent: 5000, framesSkippedDedup: 0, framesSkippedSpeechGate: 0,
        fastCommandsHit: 0, uiaHits: 0, ocrHits: 0, executorCalls: 0,
        memoryRecalls: 0, memoryRetains: 0, estimatedSessionUsd: 0, estimatedSavedUsd: 0,
      },
    });
    expect(usage.source).toBe('estimated');
    expect(usage.overflow).toBe(false);
  });

  it('formats token counts cleanly', () => {
    expect(formatTokenCount(840)).toBe('840');
    expect(formatTokenCount(12_400)).toBe('12.4k');
    expect(formatTokenCount(128_000)).toBe('128k');
    expect(formatTokenCount(1_048_576)).toBe('1.0M');
  });
});
