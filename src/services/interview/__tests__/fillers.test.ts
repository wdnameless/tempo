// src/services/interview/__tests__/fillers.test.ts
import { describe, it, expect } from 'vitest';
import { FILLERS, pickFiller, type FillerLang } from '../fillers';

describe('fillers', () => {
  describe('pool sizes and quality', () => {
    it('has at least 6 RU fillers', () => {
      expect(FILLERS.ru.length).toBeGreaterThanOrEqual(6);
    });

    it('has at least 6 EN fillers', () => {
      expect(FILLERS.en.length).toBeGreaterThanOrEqual(6);
    });

    it('contains only non-empty, trimmed strings in RU pool', () => {
      for (const phrase of FILLERS.ru) {
        expect(typeof phrase).toBe('string');
        expect(phrase.trim().length).toBeGreaterThan(0);
        expect(phrase).toBe(phrase.trim());
      }
    });

    it('contains only non-empty, trimmed strings in EN pool', () => {
      for (const phrase of FILLERS.en) {
        expect(typeof phrase).toBe('string');
        expect(phrase.trim().length).toBeGreaterThan(0);
        expect(phrase).toBe(phrase.trim());
      }
    });

    it('includes natural conversational RU phrase "Да, секундочку…"', () => {
      expect(FILLERS.ru).toContain('Да, секундочку…');
    });
  });

  describe('injected-rand determinism', () => {
    it('picks the first filler when rand returns 0', () => {
      expect(pickFiller('ru', () => 0)).toBe(FILLERS.ru[0]);
      expect(pickFiller('en', () => 0)).toBe(FILLERS.en[0]);
    });

    it('picks the last filler when rand returns just below 1', () => {
      const lastRuIndex = FILLERS.ru.length - 1;
      const lastEnIndex = FILLERS.en.length - 1;

      expect(pickFiller('ru', () => 0.9999)).toBe(FILLERS.ru[lastRuIndex]);
      expect(pickFiller('en', () => 0.9999)).toBe(FILLERS.en[lastEnIndex]);
    });

    it('picks intermediate index deterministically', () => {
      const midRuIndex = Math.floor(0.5 * FILLERS.ru.length);
      const midEnIndex = Math.floor(0.5 * FILLERS.en.length);

      expect(pickFiller('ru', () => 0.5)).toBe(FILLERS.ru[midRuIndex]);
      expect(pickFiller('en', () => 0.5)).toBe(FILLERS.en[midEnIndex]);
    });

    it('clamps rand values outside [0, 1) safely', () => {
      expect(pickFiller('ru', () => -0.5)).toBe(FILLERS.ru[0]);
      expect(pickFiller('ru', () => 1.5)).toBe(FILLERS.ru[FILLERS.ru.length - 1]);
    });
  });

  describe('defaults and fallback', () => {
    it('returns a valid member of RU pool when rand is omitted', () => {
      const result = pickFiller('ru');
      expect(FILLERS.ru).toContain(result);
    });

    it('returns a valid member of EN pool when rand is omitted', () => {
      const result = pickFiller('en');
      expect(FILLERS.en).toContain(result);
    });

    it('falls back to EN pool when language is invalid', () => {
      const fallback = pickFiller('fr' as unknown as FillerLang, () => 0);
      expect(fallback).toBe(FILLERS.en[0]);
    });
  });
});
