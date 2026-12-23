export type HudRequest = { action: 'start' | 'stop' } | { action: 'send'; text: string };
const channelName = 'tempo-live-session';

export function serveHudSession(handle: (request: HudRequest) => Promise<void>) {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = async ({ data }) => {
    if (!data?.request) return;
    try {
      await handle(data.request);
      channel.postMessage({ id: data.id });
    } catch (error) {
      channel.postMessage({ id: data.id, error: String(error) });
    }
  };
  return () => channel.close();
}

export async function requestHudSession(request: HudRequest) {
  const channel = new BroadcastChannel(channelName);
  const id = crypto.randomUUID();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => reject(new Error('Tempo: нет ответа от основного окна. Проверьте состояние сессии.')), 60000);
  try {
    channel.onmessage = ({ data }) => {
      if (data?.id !== id) return;
      if (data.error) reject(new Error(data.error));
      else resolve();
    };
    channel.postMessage({ id, request });
    await promise;
  } finally {
    clearTimeout(timer);
    channel.close();
  }
}
