// src/services/interview/__tests__/answerMode.test.ts
import { describe, it, expect, beforeEach } from 'vitest';
import {
  getAnswerMode,
  setAnswerMode,
  subscribeAnswerMode,
  resetAnswerMode,
} from '../answerMode';

describe('answerMode store', () => {
  beforeEach(() => {
    resetAnswerMode();
  });

  it('defaults to interview mode', () => {
    expect(getAnswerMode()).toBe('interview');
  });

  it('updates mode and notifies subscribers', () => {
    const received: string[] = [];
    const unsubscribe = subscribeAnswerMode((mode) => received.push(mode));

    setAnswerMode('thought');
    expect(getAnswerMode()).toBe('thought');
    expect(received).toEqual(['thought']);

    setAnswerMode('livecode');
    expect(getAnswerMode()).toBe('livecode');
    expect(received).toEqual(['thought', 'livecode']);

    // Setting same mode does not notify
    setAnswerMode('livecode');
    expect(received).toEqual(['thought', 'livecode']);

    unsubscribe();
    setAnswerMode('interview');
    expect(getAnswerMode()).toBe('interview');
    expect(received).toEqual(['thought', 'livecode']);
  });

  it('resetAnswerMode reverts to interview', () => {
    setAnswerMode('livecode');
    expect(getAnswerMode()).toBe('livecode');
    resetAnswerMode();
    expect(getAnswerMode()).toBe('interview');
  });
});
