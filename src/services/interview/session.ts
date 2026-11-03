// src/services/interview/session.ts
// Pure speech transcript assembler for the TEMPO interview module.

export type Scenario = 'interview' | 'chat' | 'code';
export type TurnRole = 'question' | 'answer' | 'note';

export interface ScenarioProfile {
  flushMs: number;
  maxHistory: number;
  answerLen: number;
}

export const SCENARIO_PROFILES: Record<Scenario, ScenarioProfile> = {
  interview: {
    flushMs: 1200,
    maxHistory: 10,
    answerLen: 400,
  },
  chat: {
    flushMs: 1200,
    maxHistory: 16,
    answerLen: 600,
  },
  code: {
    flushMs: 1500,
    maxHistory: 8,
    answerLen: 800,
  },
};

export interface AssemblerOptions {
  scenario?: Scenario;
  flushMs?: number;
  onQuestion?: (question: string) => void;
}

export class InterviewAssembler {
  private buffer: string[] = [];
  private timer: number | null = null;
  private scenario: Scenario;
  private customFlushMs: number | null = null;
  private onQuestion?: (question: string) => void;

  constructor(options: AssemblerOptions = {}) {
    this.scenario = options.scenario ?? 'interview';
    if (options.flushMs !== undefined) {
      this.customFlushMs = options.flushMs;
    }
    this.onQuestion = options.onQuestion;

  }

  public getScenario(): Scenario {
    return this.scenario;
  }

  public setScenario(scenario: Scenario): void {
    this.scenario = scenario;
  }

  public getProfile(): ScenarioProfile {
    return SCENARIO_PROFILES[this.scenario];
  }

  public get flushMs(): number {
    return this.customFlushMs ?? SCENARIO_PROFILES[this.scenario].flushMs;
  }

  public setFlushMs(ms: number | null): void {
    this.customFlushMs = ms;
  }

  public setOnQuestion(callback?: (question: string) => void): void {
    this.onQuestion = callback;
  }


  public pushFinal(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;

    this.buffer.push(trimmed);
    this.resetTimer();
  }

  public getBuffer(): string {
    return this.buffer.join(' ');
  }

  public clearBuffer(): void {
    this.clearTimer();
    this.buffer = [];
  }

  public flush(): string | null {
    this.clearTimer();
    if (this.buffer.length === 0) {
      return null;
    }
    const question = this.buffer.join(' ').trim();
    this.buffer = [];
    if (!question) {
      return null;
    }
    if (this.onQuestion) {
      this.onQuestion(question);
    }
    return question;
  }

  public destroy(): void {
    this.clearTimer();
    this.buffer = [];
  }

  private resetTimer(): void {
    this.clearTimer();
    // SAFETY: setTimeout return value is normalized to number across browser and node environments
    this.timer = (typeof window !== 'undefined' ? window.setTimeout : setTimeout)(() => {
      this.flush();
    }, this.flushMs) as unknown as number;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      (typeof window !== 'undefined' ? window.clearTimeout : clearTimeout)(this.timer);
      this.timer = null;
    }
  }
}
