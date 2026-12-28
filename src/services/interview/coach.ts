import { invoke } from '@tauri-apps/api/core';

export const gemma = 'google/gemma-4-26b-a4b-it:free';
export const freeRouter = 'openrouter/free';
export const coachPreference = 'tempo_interview_coach_model';

export function coachHint(model: string, language: string, topic: string, question: string, previous: string) {
  return invoke<string>('interview_coach_hint', { model, language, topic, question, previous });
}

export function coachError(error: unknown, ru: boolean) {
  const reason = String(error);
  if (/coach_auth_error|coach_not_configured/.test(reason)) return ru ? 'Проверьте ключ OpenRouter в настройках интервью.' : 'Check your OpenRouter key in interview settings.';
  if (reason.includes('coach_rate_limited')) return ru ? 'Лимит OpenRouter. Повторите позже или выберите другой бесплатный маршрут.' : 'OpenRouter limit reached. Retry later or change the free route.';
  if (reason.includes('coach_timeout')) return ru ? 'Суфлёр не успел ответить. Повторите запрос.' : 'Coach timed out. Try again.';
  if (reason.includes('busy')) return ru ? 'Остановите другой сеанс Live или диктовки.' : 'Stop the other Live or dictation session.';
  if (reason.includes('interview_requires_gemini_live')) return ru ? 'Выберите Gemini Live в настройках голоса.' : 'Select Gemini Live in voice settings.';
  if (reason.includes('coach_')) return ru ? 'Нет ответа OpenRouter. Проверьте сеть и доступность модели.' : 'No OpenRouter response. Check your connection and model availability.';
  return ru ? 'Не удалось подключить Live. Проверьте микрофон и ключ Gemini в настройках голоса.' : 'Live connection failed. Check your microphone and Gemini key in voice settings.';
}
