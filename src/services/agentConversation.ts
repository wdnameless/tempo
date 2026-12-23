import type { ChatMessage } from '../types';
import type { LiveSessionRecord, LiveSessionTurn } from './liveSessions';

export function conversationHistory(chat: ChatMessage[], voice: LiveSessionRecord[], selected: string) {
  const messages = chat.slice();
  const index = new Map<string, LiveSessionRecord>();
  for (const session of voice) {
    index.set(session.id, { ...session, turns: session.turns.slice() });
    for (const turn of session.turns) {
      messages.push({
        id: `voice:${session.id}:${turn.id}`,
        sender: turn.role === 'model' ? 'assistant' : 'user',
        text: turn.text,
        timestamp: new Date(turn.at).toISOString(),
        sessionId: session.id,
      });
    }
  }
  for (const message of chat) {
    if (message.sender === 'system') continue;
    const id = message.sessionId || 'default';
    const at = Date.parse(message.timestamp) || 0;
    let session = index.get(id);
    if (!session) {
      session = { id, title: message.text.slice(0, 48), createdAt: at, updatedAt: at, turns: [] };
      index.set(id, session);
    }
    session.updatedAt = Math.max(at, session.updatedAt);
    session.turns.push({ id: `chat:${message.id}`, role: message.sender === 'user' ? 'user' : 'model', text: message.text, at });
  }
  if (!index.has(selected)) {
    index.set(selected, { id: selected, title: '', createdAt: 0, updatedAt: 0, turns: [] });
  }
  const sessions = [...index.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const s of sessions) s.turns.sort((a, b) => a.at - b.at);
  messages.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return { messages, sessions, active: index.get(selected)! };
}

export function recentConversation(turns: LiveSessionTurn[]) {
  const recent: LiveSessionTurn[] = [];
  let remaining = 2400;
  for (let i = turns.length - 1; i >= 0 && remaining > 0 && recent.length < 12; i--) {
    const turn = turns[i];
    if (!turn.text.trim()) continue;
    recent.push(turn.text.length > remaining ? { ...turn, text: turn.text.slice(-remaining) } : turn);
    remaining -= turn.text.length;
  }
  return recent.reverse();
}
