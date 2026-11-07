// src/services/interview/__tests__/session.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InterviewAssembler, SCENARIO_PROFILES } from '../session';

describe('InterviewAssembler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('accumulates finals into buffer and flushes on silence timeout', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });

    assembler.pushFinal('Привет');
    assembler.pushFinal('как дела?');

    expect(assembler.getBuffer()).toBe('Привет как дела?');
    expect(onQuestion).not.toHaveBeenCalled();

    // Advance timers before 1200ms
    vi.advanceTimersByTime(1000);
    expect(onQuestion).not.toHaveBeenCalled();

    // Advance past 1200ms default
    vi.advanceTimersByTime(250);
    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledWith('Привет как дела?');
    expect(assembler.getBuffer()).toBe('');
  });

  it('resets silence timer on each pushFinal call', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });

    assembler.pushFinal('Часть 1');
    vi.advanceTimersByTime(800);

    // Another final arrives before timeout
    assembler.pushFinal('Часть 2');
    vi.advanceTimersByTime(800);
    expect(onQuestion).not.toHaveBeenCalled();

    vi.advanceTimersByTime(450);
    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledWith('Часть 1 Часть 2');
  });

  it('supports manual flush trigger', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });

    assembler.pushFinal('Срочный вопрос');
    const flushed = assembler.flush();

    expect(flushed).toBe('Срочный вопрос');
    expect(onQuestion).toHaveBeenCalledWith('Срочный вопрос');
    expect(assembler.getBuffer()).toBe('');

    // Timer shouldn't trigger a second time
    vi.advanceTimersByTime(2000);
    expect(onQuestion).toHaveBeenCalledTimes(1);
  });

  it('returns null on flush when buffer is empty', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });

    const flushed = assembler.flush();
    expect(flushed).toBeNull();
    expect(onQuestion).not.toHaveBeenCalled();
  });

  it('ignores empty or whitespace finals', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });

    assembler.pushFinal('   ');
    expect(assembler.getBuffer()).toBe('');
    vi.advanceTimersByTime(2000);
    expect(onQuestion).not.toHaveBeenCalled();
  });

  it('scenario profiles switch flushMs and limits', () => {
    const assembler = new InterviewAssembler({ scenario: 'code' });
    expect(assembler.getScenario()).toBe('code');
    expect(assembler.flushMs).toBe(SCENARIO_PROFILES.code.flushMs);
    expect(assembler.getProfile().answerLen).toBe(800);

    assembler.setScenario('chat');
    expect(assembler.getScenario()).toBe('chat');
    expect(assembler.flushMs).toBe(SCENARIO_PROFILES.chat.flushMs);

    assembler.setScenario('interview');
    expect(assembler.flushMs).toBe(1200);
  });

  it('autoAsk on invokes onQuestion on silence flush', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion, autoAsk: true });
    expect(assembler.autoAsk).toBe(true);
    expect(assembler.getAutoAsk()).toBe(true);

    assembler.pushFinal('Вопрос автоответа');
    vi.advanceTimersByTime(1200);

    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledWith('Вопрос автоответа');
    expect(assembler.getMonologue()).toBe('');
  });

  it('autoAsk off accumulates monologue without onQuestion and flushes manually', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });
    assembler.setAutoAsk(false);
    expect(assembler.autoAsk).toBe(false);
    expect(assembler.getAutoAsk()).toBe(false);

    assembler.pushFinal('Первая мысль');
    vi.advanceTimersByTime(1200);

    expect(onQuestion).not.toHaveBeenCalled();
    expect(assembler.getMonologue()).toBe('Первая мысль');

    assembler.pushFinal('Вторая мысль');
    vi.advanceTimersByTime(1200);

    expect(onQuestion).not.toHaveBeenCalled();
    expect(assembler.getMonologue()).toBe('Первая мысль Вторая мысль');

    // Manual flush path: flushes accumulated monologue to onQuestion
    const manualResult = assembler.flushMonologue();
    expect(manualResult).toBe('Первая мысль Вторая мысль');
    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledWith('Первая мысль Вторая мысль');
    expect(assembler.getMonologue()).toBe('');

    // Calling clearMonologue resets buffer
    assembler.pushFinal('Третья мысль');
    assembler.flush();
    expect(assembler.getMonologue()).toBe('Третья мысль');
    assembler.clearMonologue();
    expect(assembler.getMonologue()).toBe('');
  });

  it('applies vocab corrections case-insensitively on pushFinal and flush', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({
      onQuestion,
      corrections: [
        { wrong: 'тайпскрипт', right: 'TypeScript' },
        { wrong: 'джаваскрипт', right: 'JavaScript' },
      ],
    });

    assembler.pushFinal('Расскажи про Тайпскрипт и ДЖАВАСКРИПТ');
    expect(assembler.getBuffer()).toBe('Расскажи про TypeScript и JavaScript');

    const flushed = assembler.flush();
    expect(flushed).toBe('Расскажи про TypeScript и JavaScript');
    expect(onQuestion).toHaveBeenCalledWith('Расскажи про TypeScript и JavaScript');
  });

  it('supports updating corrections dynamically via setCorrections', () => {
    const onQuestion = vi.fn();
    const assembler = new InterviewAssembler({ onQuestion });

    assembler.pushFinal('Используем кубернетес');
    expect(assembler.getBuffer()).toBe('Используем кубернетес');

    assembler.setCorrections([{ wrong: 'кубернетес', right: 'Kubernetes' }]);
    assembler.pushFinal('в проде');
    expect(assembler.getBuffer()).toBe('Используем кубернетес в проде');

    const flushed = assembler.flush();
    expect(flushed).toBe('Используем Kubernetes в проде');
  });

});
