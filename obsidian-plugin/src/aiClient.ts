import { requestUrl } from 'obsidian';

export interface ModelRequest {
  baseUrl: string;
  model: string;
  apiKey: string;
  system: string;
  user: string;
}

export type RequestFn = (req: ModelRequest) => Promise<string>;

export async function defaultRequestFn(req: ModelRequest): Promise<string> {
  const url = `${req.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const body = JSON.stringify({
    model: req.model,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ],
    response_format: { type: 'json_object' },
    temperature: 0,
  });

  let timeoutTimer: number | NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutTimer = setTimeout(() => {
      reject(new Error('Превышено время ожидания ответа модели (30 секунд).'));
    }, 30000);
  });

  try {
    const fetchPromise = requestUrl({
      url,
      method: 'POST',
      contentType: 'application/json',
      body,
      headers: {
        Authorization: `Bearer ${req.apiKey.trim()}`,
      },
      throw: false,
    });

    const res = await Promise.race([fetchPromise, timeoutPromise]);

    if (res.status === 401) {
      throw new Error('Неверный API ключ (401 Unauthorized). Проверьте ключ в настройках.');
    }
    if (res.status >= 400) {
      let errorDetail = `HTTP ${res.status}`;
      if (res.json && typeof res.json === 'object' && 'error' in res.json) {
        const errObj = res.json.error;
        if (errObj && typeof errObj === 'object' && 'message' in errObj && typeof errObj.message === 'string') {
          errorDetail = errObj.message;
        }
      }
      throw new Error(`Ошибка модели (${res.status}): ${errorDetail}`);
    }

    if (res.json && typeof res.json === 'object' && 'choices' in res.json && Array.isArray(res.json.choices)) {
      const firstChoice = res.json.choices[0];
      if (firstChoice && typeof firstChoice === 'object' && 'message' in firstChoice) {
        const messageObj = firstChoice.message;
        if (messageObj && typeof messageObj === 'object' && 'content' in messageObj && typeof messageObj.content === 'string') {
          return messageObj.content;
        }
      }
    }

    throw new Error('Ответ модели не содержит текста.');
  } finally {
    clearTimeout(timeoutTimer);
  }
}

export async function requestModelJson(req: ModelRequest, fn?: RequestFn): Promise<string> {
  try {
    const runner = fn ?? defaultRequestFn;
    return await runner(req);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/401|unauthorized/i.test(msg)) {
      throw new Error('Неверный API ключ (401 Unauthorized). Проверьте ключ в настройках.');
    }
    if (/timeout|таймаут|ETIMEDOUT/i.test(msg)) {
      throw new Error('Превышено время ожидания ответа модели (30 секунд).');
    }
    if (/network|offline|failed to fetch|econnrefused|ENOTFOUND/i.test(msg)) {
      throw new Error(`Ошибка подключения к модели: ${msg}`);
    }
    throw err instanceof Error ? err : new Error(msg);
  }
}
