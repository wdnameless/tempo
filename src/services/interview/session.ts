// src/services/interview/session.ts
// Pure speech transcript assembler for the TEMPO interview module.

export type Scenario = 'interview' | 'chat' | 'code';
export type TurnRole = 'question' | 'answer' | 'note';


export interface VocabCorrection {
  wrong: string;
  right: string;
}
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
  autoAsk?: boolean;
  corrections?: VocabCorrection[];
}

export class InterviewAssembler {
  private buffer: string[] = [];
  private monologueBuffer: string[] = [];
  public autoAsk: boolean = true;
  private timer: number | null = null;
  private scenario: Scenario;
  private customFlushMs: number | null = null;
  private onQuestion?: (question: string) => void;
  private corrections: VocabCorrection[] = [];
  constructor(options: AssemblerOptions = {}) {
    this.scenario = options.scenario ?? 'interview';
    if (options.flushMs !== undefined) {
      this.customFlushMs = options.flushMs;
    }
    this.onQuestion = options.onQuestion;
    if (options.autoAsk !== undefined) {
      this.autoAsk = options.autoAsk;
    }
    if (options.corrections) {
      this.corrections = options.corrections;
    }

  }

  public getScenario(): Scenario {
    return this.scenario;
  }

  public setScenario(scenario: Scenario): void {
    this.scenario = scenario;
  }

  public setCorrections(corrections: VocabCorrection[]): void {
    this.corrections = corrections;
  }

  public getCorrections(): VocabCorrection[] {
    return this.corrections;
  }

  public applyCorrections(text: string): string {
    if (!text || this.corrections.length === 0) return text;
    let res = text;
    for (const { wrong, right } of this.corrections) {
      if (!wrong || !wrong.trim()) continue;
      const escaped = wrong.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      res = res.replace(new RegExp(escaped, 'gi'), right);
    }
    return res;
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

  public getAutoAsk(): boolean {
    return this.autoAsk;
  }

  public setAutoAsk(v: boolean): void {
    this.autoAsk = v;
  }

  public getMonologue(): string {
    return this.monologueBuffer.join(' ');
  }

  public clearMonologue(): void {
    this.monologueBuffer = [];
  }

  public flushMonologue(): string | null {
    if (this.buffer.length > 0) {
      this.flush();
    }
    const monologue = this.monologueBuffer.join(' ').trim();
    this.monologueBuffer = [];
    if (!monologue) {
      return null;
    }
    if (this.onQuestion) {
      this.onQuestion(monologue);
    }
    return monologue;
  }


  public pushFinal(text: string): void {
    const corrected = this.applyCorrections(text);
    const trimmed = corrected.trim();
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
    const raw = this.buffer.join(' ').trim();
    this.buffer = [];
    const question = this.applyCorrections(raw);
    if (!question) {
      return null;
    }
    if (!this.autoAsk) {
      this.monologueBuffer.push(question);
      return question;
    }
    if (this.onQuestion) {
      this.onQuestion(question);
    }
    return question;
  }

  public destroy(): void {
    this.clearTimer();
    this.buffer = [];
    this.monologueBuffer = [];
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
