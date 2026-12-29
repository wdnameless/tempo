import { describe, expect, it, beforeEach, vi } from 'vitest';
import { AIGateway, keyProviderHint } from '../aiGateway';

/**
 * The one door to the model.
 *
 * These cover the contract every AI feature depends on: a request either yields
 * a parsed object or a reason, and a failure is never presented as a success.
 * The path used to be untested while three callers relied on it.
 */

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let tauri = true;
vi.mock('../platform', () => ({ isTauri: () => tauri }));

const { mockProviderState } = vi.hoisted(() => ({
  mockProviderState: {
    current: undefined as { id: string; name: string; baseUrl: string; model: string } | undefined,
    error: null as string | null,
  },
}));
vi.mock('../providers', () => ({
  getAIProvider: () => {
    if (mockProviderState.error) throw new Error(mockProviderState.error);
    return mockProviderState.current;
  },
}));

const request = {
  system: 'system',
  user: 'user',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

describe('AIGateway', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    tauri = true;
    mockProviderState.current = undefined;
    mockProviderState.error = null;
  });

  it('keeps earlier replies out of the system instruction and sends plain: true for legacy completions', async () => {
    invokeMock.mockResolvedValue({ content: 'plain answer', error: null });
    await AIGateway.generateCompletion('rules', 'continue', request, [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'voice reply' },
    ]);
    expect(invokeMock.mock.calls[0][1]).toMatchObject({
      plain: true,
      messages: [
        { role: 'system', content: 'rules' },
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'voice reply' },
        { role: 'user', content: 'continue' },
      ],
    });
  });
  it('parses the object the model returned', async () => {
    invokeMock.mockResolvedValue({ content: '{"alarms":[],"note":"ок"}', error: null });

    const { value, error } = await AIGateway.requestJson(request);

    expect(error).toBeNull();
    expect(value.note).toBe('ок');
  });

  it('unwraps a fenced code block, which models add despite a JSON-only request', async () => {
    invokeMock.mockResolvedValue({ content: '```json\n{"a":1}\n```', error: null });

    const { value } = await AIGateway.requestJson(request);

    expect(value.a).toBe(1);
  });

  it('recovers an object wrapped in prose', async () => {
    invokeMock.mockResolvedValue({ content: 'Конечно! Вот результат: {"a":2} Готово.', error: null });

    const { value } = await AIGateway.requestJson(request);

    expect(value.a).toBe(2);
  });

  it('flags a key whose shape does not match the Base URL provider', () => {
    expect(keyProviderHint('https://api.openai.com/v1', 'sk-or-abc')).toBe('OpenRouter');
    expect(keyProviderHint('https://openrouter.ai/api/v1', 'AIza-abc')).toBe('Google AI Studio');
    expect(keyProviderHint('https://generativelanguage.googleapis.com/v1beta/openai', 'sk-abc')).toBe('Google AI Studio');
    expect(keyProviderHint('https://api.openai.com/v1', 'sk-abc')).toBeNull();
    expect(keyProviderHint('https://openrouter.ai/api/v1', 'sk-or-abc')).toBeNull();
    expect(keyProviderHint('https://example.com/v1', 'whatever')).toBeNull();
    expect(keyProviderHint('https://api.openai.com/v1', '')).toBeNull();
  });

  it('reports the backend failure rather than returning empty success', async () => {
    // The regression this guards: a blocked or dead endpoint used to be caught
    // and reported as a successful offline edit, so the model was never called
    // and nothing said so.
    invokeMock.mockResolvedValue({ content: '', error: 'Не удалось подключиться к http://x' });

    const { value, error } = await AIGateway.requestJson(request);

    expect(error).toBe('Не удалось подключиться к http://x');
    expect(value).toEqual({});
  });

  it('rejects a non-object answer instead of pretending it parsed', async () => {
    invokeMock.mockResolvedValue({ content: '[1,2,3]', error: null });

    const { error } = await AIGateway.requestJson(request);

    expect(error).toContain('неожиданном формате');
  });

  it('reports unparseable content rather than throwing', async () => {
    invokeMock.mockResolvedValue({ content: 'это не json', error: null });

    const { value, error } = await AIGateway.requestJson(request);

    expect(error).toContain('неожиданном формате');
    expect(value).toEqual({});
  });

  it('surfaces a thrown IPC error as a message', async () => {
    invokeMock.mockRejectedValue(new Error('ipc exploded'));

    const { error } = await AIGateway.requestJson(request);

    expect(error).toBe('ipc exploded');
  });

  it('refuses outside the app instead of failing silently', async () => {
    tauri = false;

    const { error } = await AIGateway.requestJson(request);

    expect(error).toContain('только в приложении');
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('reports whether a key is stored, without reading it', async () => {
    invokeMock.mockResolvedValue(true);
    expect(await AIGateway.hasKey()).toBe(true);
    // The key itself is never returned to the webview.
    expect(invokeMock).toHaveBeenCalledWith('has_api_key');
  });

  it('reports no key outside the app', async () => {
    tauri = false;
    expect(await AIGateway.hasKey()).toBe(false);
  });

  it('sends the key to the credential store, never to the model request', async () => {
    invokeMock.mockResolvedValue(undefined);

    await AIGateway.setKey('sk-secret');

    expect(invokeMock).toHaveBeenCalledWith('set_api_key', { key: 'sk-secret' });
  });

  describe('custom provider routing', () => {
    const profile = {
      id: 'p1',
      name: 'Custom',
      baseUrl: 'https://custom.example/v1',
      model: 'custom-model',
    };

    it('routes hasKey to the active provider id', async () => {
      mockProviderState.current = profile;
      invokeMock.mockResolvedValue(true);

      expect(await AIGateway.hasKey()).toBe(true);
      expect(invokeMock).toHaveBeenCalledWith('has_api_key', { providerId: 'p1' });
    });

    it('routes requestJson to the active provider and ignores legacy URL/model/key', async () => {
      mockProviderState.current = profile;
      invokeMock.mockResolvedValue({ content: '{"ok":true}', error: null });

      const { value, error } = await AIGateway.requestJson({
        system: 's',
        user: 'u',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
      });

      expect(error).toBeNull();
      expect(value.ok).toBe(true);
      const [command, args] = invokeMock.mock.calls[0];
      expect(command).toBe('ai_complete');
      expect(args).toMatchObject({
        baseUrl: profile.baseUrl,
        model: profile.model,
        providerId: profile.id,
      });
      expect(args).not.toHaveProperty('apiKey');
    });

    it('routes generateCompletion to the active provider with its own model', async () => {
      mockProviderState.current = profile;
      invokeMock.mockResolvedValue({ content: 'done', error: null });

      await AIGateway.generateCompletion('sys', 'user', {
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
      });

      const [command, args] = invokeMock.mock.calls[0];
      expect(command).toBe('ai_complete');
      expect(args).toMatchObject({
        baseUrl: profile.baseUrl,
        model: profile.model,
        plain: true,
        providerId: profile.id,
      });
      expect(args).not.toHaveProperty('apiKey');
    });

    it('routes listModels to the active provider id', async () => {
      mockProviderState.current = profile;
      invokeMock.mockResolvedValue(['custom-model']);

      expect(await AIGateway.listModels('https://api.openai.com/v1')).toEqual(['custom-model']);
      expect(invokeMock).toHaveBeenCalledWith('ai_list_models', {
        baseUrl: profile.baseUrl,
        providerId: profile.id,
      });
    });

    it('never falls through to the legacy provider when the selected profile is stale', async () => {
      mockProviderState.error = 'provider_not_found';

      expect(await AIGateway.hasKey()).toBe(false);
      expect(invokeMock).not.toHaveBeenCalled();

      const result = await AIGateway.requestJson(request);
      expect(result.error).toBe('provider_not_found');
      expect(invokeMock).not.toHaveBeenCalled();

      await expect(AIGateway.generateCompletion('s', 'u', request)).rejects.toThrow('provider_not_found');
      expect(invokeMock).not.toHaveBeenCalled();

      expect(await AIGateway.listModels()).toEqual([]);
      expect(invokeMock).not.toHaveBeenCalled();
    });
  });
});
