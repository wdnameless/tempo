import { describe, expect, it } from 'vitest';
import {
  docProgressReducer,
  initialDocJobState,
  type DocJobState,
} from '../translateDocs';

describe('docProgressReducer', () => {
  it('starts a new translation job correctly', () => {
    const next = docProgressReducer(initialDocJobState, {
      type: 'START',
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
    });

    expect(next).toEqual<DocJobState>({
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 0,
      total: 0,
      status: 'running',
      resultPath: undefined,
      error: undefined,
    });
  });

  it('updates progress when jobId matches', () => {
    const running: DocJobState = {
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 1,
      total: 10,
      status: 'running',
    };

    const next = docProgressReducer(running, {
      type: 'PROGRESS',
      jobId: 'job-123',
      done: 5,
      total: 10,
    });

    expect(next.done).toBe(5);
    expect(next.total).toBe(10);
    expect(next.status).toBe('running');
  });

  it('ignores progress for a mismatched jobId or non-running state', () => {
    const running: DocJobState = {
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 1,
      total: 10,
      status: 'running',
    };

    const nextMismatch = docProgressReducer(running, {
      type: 'PROGRESS',
      jobId: 'job-999',
      done: 5,
      total: 10,
    });
    expect(nextMismatch.done).toBe(1);

    const completed: DocJobState = { ...running, status: 'completed' };
    const nextCompleted = docProgressReducer(completed, {
      type: 'PROGRESS',
      jobId: 'job-123',
      done: 5,
      total: 10,
    });
    expect(nextCompleted.done).toBe(1);
  });

  it('handles completion successfully', () => {
    const running: DocJobState = {
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 10,
      total: 10,
      status: 'running',
    };

    const next = docProgressReducer(running, {
      type: 'DONE',
      jobId: 'job-123',
      path: 'C:/docs/report.ru.docx',
    });

    expect(next.status).toBe('completed');
    expect(next.resultPath).toBe('C:/docs/report.ru.docx');
    expect(next.error).toBeUndefined();
  });

  it('handles error in DONE action', () => {
    const running: DocJobState = {
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 2,
      total: 10,
      status: 'running',
    };

    const next = docProgressReducer(running, {
      type: 'DONE',
      jobId: 'job-123',
      error: 'model: pdf unsupported',
    });

    expect(next.status).toBe('error');
    expect(next.error).toBe('model: pdf unsupported');
  });

  it('handles cancelled error in DONE action', () => {
    const running: DocJobState = {
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 2,
      total: 10,
      status: 'running',
    };

    const next = docProgressReducer(running, {
      type: 'DONE',
      jobId: 'job-123',
      error: 'cancelled: job was cancelled',
    });

    expect(next.status).toBe('cancelled');
  });

  it('handles manual cancellation and reset', () => {
    const running: DocJobState = {
      jobId: 'job-123',
      filePath: 'C:/docs/report.docx',
      source: 'en',
      target: 'ru',
      done: 2,
      total: 10,
      status: 'running',
    };

    const cancelled = docProgressReducer(running, {
      type: 'CANCEL',
      jobId: 'job-123',
    });
    expect(cancelled.status).toBe('cancelled');

    const reset = docProgressReducer(cancelled, { type: 'RESET' });
    expect(reset).toEqual(initialDocJobState);
  });
});
