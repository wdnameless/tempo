// src/services/interview/__tests__/turnGate.test.ts
import { describe, it, expect } from 'vitest';
import {
  shouldHold,
  HOLD_MARKERS_RU,
  HOLD_MARKERS_EN,
} from '../turnGate';

describe('turnGate', () => {
  describe('RU matrix - hold', () => {
    it.each(HOLD_MARKERS_RU)('holds on single marker "%s"', (marker) => {
      expect(shouldHold(marker)).toBe(true);
    });

    it.each(HOLD_MARKERS_RU)('holds on marker "%s" with trailing ellipsis', (marker) => {
      expect(shouldHold(`${marker}...`)).toBe(true);
    });

    it.each(HOLD_MARKERS_RU)('holds on marker "%s" with varied punctuation', (marker) => {
      expect(shouldHold(`Мы думали, ${marker}?!`)).toBe(true);
    });

    it('holds on uppercase RU markers', () => {
      expect(shouldHold('НО')).toBe(true);
      expect(shouldHold('ЕСЛИ...')).toBe(true);
      expect(shouldHold('ПОТОМУ ЧТО')).toBe(true);
      expect(shouldHold('ТАК ЧТО...')).toBe(true);
    });
  });

  describe('RU matrix - flush', () => {
    it('returns false for complete sentences ending in regular words', () => {
      expect(shouldHold('Задача полностью выполнена.')).toBe(false);
      expect(shouldHold('Мы закончили обсуждение архитектуры.')).toBe(false);
      expect(shouldHold('Это отличный результат!')).toBe(false);
    });

    it('returns false when marker is at the beginning or middle, not trailing', () => {
      expect(shouldHold('Покажи мне код')).toBe(false);
      expect(shouldHold('Нужный файл найден')).toBe(false);
      expect(shouldHold('Если мы начнем сейчас, успеем вовремя')).toBe(false);
      expect(shouldHold('Когда я пришел, все уже работало')).toBe(false);
    });
  });

  describe('EN matrix - hold', () => {
    it.each(HOLD_MARKERS_EN)('holds on single marker "%s"', (marker) => {
      expect(shouldHold(marker)).toBe(true);
    });

    it.each(HOLD_MARKERS_EN)('holds on marker "%s" with trailing ellipsis', (marker) => {
      expect(shouldHold(`${marker}...`)).toBe(true);
    });

    it.each(HOLD_MARKERS_EN)('holds on marker "%s" with punctuation in sentence', (marker) => {
      expect(shouldHold(`I wanted to verify, ${marker}—`)).toBe(true);
    });

    it('holds on uppercase EN markers', () => {
      expect(shouldHold('AND')).toBe(true);
      expect(shouldHold('BECAUSE...')).toBe(true);
      expect(shouldHold('WELL!')).toBe(true);
    });
  });

  describe('EN matrix - flush', () => {
    it('returns false for complete sentences ending in regular words', () => {
      expect(shouldHold('The deployment finished successfully.')).toBe(false);
      expect(shouldHold('I understand the question clearly.')).toBe(false);
      expect(shouldHold('Here is the solution.')).toBe(false);
    });

    it('returns false when marker is at the beginning or middle, not trailing', () => {
      expect(shouldHold('Well done!')).toBe(false);
      expect(shouldHold('So far so good')).toBe(false);
      expect(shouldHold('And then we started the server')).toBe(false);
      expect(shouldHold('Because of this bug, tests failed')).toBe(false);
    });
  });

  describe('empty and punctuation edges', () => {
    it('returns false for empty or whitespace-only strings', () => {
      expect(shouldHold('')).toBe(false);
      expect(shouldHold('   ')).toBe(false);
      expect(shouldHold('\t\n')).toBe(false);
    });

    it('returns false for strings containing only punctuation', () => {
      expect(shouldHold('.')).toBe(false);
      expect(shouldHold('...')).toBe(false);
      expect(shouldHold('!?,;:—')).toBe(false);
      expect(shouldHold('   ... --- ???   ')).toBe(false);
    });

    it('returns false for non-string inputs', () => {
      expect(shouldHold(null as unknown as string)).toBe(false);
      expect(shouldHold(undefined as unknown as string)).toBe(false);
      expect(shouldHold(12345 as unknown as string)).toBe(false);
    });
  });
});
