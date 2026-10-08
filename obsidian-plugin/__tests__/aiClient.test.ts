import { describe, expect, it } from 'vitest';
import {
  requestModelJson,
  type ModelRequest,
  type RequestFn,
} from '../src/aiClient';

const sampleRequest: ModelRequest = {
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'gpt-4o-mini',
  apiKey: 'test-key',
  system: 'system prompt',
  user: 'user prompt',
};

describe('aiClient - requestModelJson with injected RequestFn', () => {
  it('returns raw completion text on success', async () => {
    const mockTransport: RequestFn = async () => {
      return JSON.stringify({ action: 'create_alarms', alarms: [] });
    };

    const res = await requestModelJson(sampleRequest, mockTransport);
    expect(res).toContain('create_alarms');
  });

  it('translates 401 Unauthorized into a friendly error', async () => {
    const mockTransport: RequestFn = async () => {
      throw new Error('401 Unauthorized: invalid api key');
    };

    await expect(requestModelJson(sampleRequest, mockTransport)).rejects.toThrow(
      'Неверный API ключ (401 Unauthorized). Проверьте ключ в настройках.',
    );
  });

  it('translates network failures into a friendly error', async () => {
    const mockTransport: RequestFn = async () => {
      throw new Error('network error: fetch failed');
    };

    await expect(requestModelJson(sampleRequest, mockTransport)).rejects.toThrow(
      'Ошибка подключения к модели',
    );
  });

  it('translates timeout errors into a friendly error', async () => {
    const mockTransport: RequestFn = async () => {
      throw new Error('timeout exceeded');
    };

    await expect(requestModelJson(sampleRequest, mockTransport)).rejects.toThrow(
      'Превышено время ожидания ответа модели (30 секунд).',
    );
  });
});
