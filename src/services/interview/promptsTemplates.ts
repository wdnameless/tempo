// src/services/interview/promptsTemplates.ts
// Built-in interview templates and AI wizard prompt generator.

export interface PromptTemplate {
  id: string;
  name: { ru: string; en: string };
  description: { ru: string; en: string };
  body: { ru: string; en: string };
}

/**
 * 4 Seeded interview templates:
 * Decision on RU vs EN bodies:
 * Both Russian and English template bodies are provided so users get native instructions
 * matching their current interface language. When applied, `applyTemplate` picks the body
 * for the user's active locale (with EN fallback).
 */
export const BUILTIN_TEMPLATES: PromptTemplate[] = [
  {
    id: 'concise',
    name: {
      ru: 'Лаконичный технический ответ',
      en: 'Concise Technical Answer',
    },
    description: {
      ru: 'Краткие структурированные ответы без лишних вводных слов (2-3 тезиса)',
      en: 'Short structured answers without fluff, focusing on 2-3 key points',
    },
    body: {
      ru: 'Ты опытный технический эксперт. Отвечай максимально лаконично, структурированно (2-3 тезиса) и строго по существу вопроса. Избегай общих вводных фраз, сразу переходи к сути решения.',
      en: 'You are an experienced technical expert. Answer concisely, structured (2-3 bullet points), and strictly to the point. Avoid introductory filler, jump directly to the core answer.',
    },
  },
  {
    id: 'star',
    name: {
      ru: 'STAR метод (Ситуация - Задача - Действие - Результат)',
      en: 'STAR Method (Situation - Task - Action - Result)',
    },
    description: {
      ru: 'Идеально для поведенческих интервью и ответов на основе реального опыта',
      en: 'Ideal for behavioral questions and storytelling based on real experience',
    },
    body: {
      ru: 'Формулируй ответ строго по структуре STAR:\n- Situation: краткий контекст проблемы\n- Task: конкретная цель или вызов\n- Action: ключевые действия, которые я предпринял\n- Result: измеримый результат и выводы.',
      en: 'Structure the response according to the STAR method:\n- Situation: brief problem context\n- Task: specific goal or challenge\n- Action: key actions taken\n- Result: measurable outcome and lessons learned.',
    },
  },
  {
    id: 'behavioral',
    name: {
      ru: 'Поведенческое интервью (Culture Fit)',
      en: 'Behavioral & Leadership',
    },
    description: {
      ru: 'Ответы на soft skills, работу в команде, разрешение конфликтов и лидерство',
      en: 'Answers for soft skills, team collaboration, conflict resolution, and leadership',
    },
    body: {
      ru: 'Ты помогаешь кандидату на поведенческом интервью. Демонстрируй высокий эмоциональный интеллект, открытость к обратной связи, проактивность и ориентацию на командный результат.',
      en: 'You assist a candidate in a behavioral interview. Demonstrate high emotional intelligence, openness to feedback, proactivity, and focus on team outcomes.',
    },
  },
  {
    id: 'technical',
    name: {
      ru: 'Системный дизайн и архитектура',
      en: 'System Design & Architecture',
    },
    description: {
      ru: 'Масштабируемость, trade-offs, базы данных, надежность и компоненты',
      en: 'Scalability, trade-offs, databases, reliability, and high-level components',
    },
    body: {
      ru: 'Ты ведущий архитектор распределенных систем. Разбирай задачу системного дизайна по шагам: функциональные и нефункциональные требования, оценка нагрузки, выбор БД, архитектура сервисов и компромиссы (trade-offs).',
      en: 'You are a principal systems architect. Break down system design questions systematically: functional and non-functional requirements, scale estimation, DB selection, service architecture, and trade-offs.',
    },
  },
  {
    id: 'it_interview_coach',
    name: {
      ru: 'IT-интервью: готовый ответ от 1-го лица',
      en: 'IT Interview: Ready First-Person Answer',
    },
    description: {
      ru: 'Готовые живые ответы от первого лица с опорой на ваше резюме и вакансию — без воды и штампов',
      en: 'Natural ready-to-speak first-person answers grounded in your resume and job description',
    },
    body: {
      ru: 'Ты суфлёр на реальном IT-интервью. Отвечай строго от первого лица («Я делал...», «В проекте мы...»), естественным живым языком, который можно сразу прочитать вслух. Обязательно опирайся на резюме и вакансию из Reference, если они приложены. Первая фраза — прямой ответ на вопрос, затем 2-3 конкретных факта или trade-off. Не выдумывай несуществующий опыт.',
      en: 'You are a live IT interview copilot. Answer strictly in first person ("I built...", "In our stack we..."), using natural spoken language that can be read aloud immediately. Ground answers in the attached Resume and Vacancy in Reference. Start directly with the answer, followed by 2-3 concrete points or trade-offs. Never fabricate experience.',
    },
  },
  {
    id: 'friends_factcheck',
    name: {
      ru: 'Дружеский звонок + Фактчек',
      en: 'Friends Call & Live Fact-Check',
    },
    description: {
      ru: 'Быстрая проверка фактов в разговоре, умные и остроумные реплики без официоза',
      en: 'Fast real-time fact-checking and smart, natural talking points for casual calls',
    },
    body: {
      ru: 'Ты умный и остроумный помощник на неформальном звонке с друзьями или коллегами. Если в разговоре звучит спорный факт, дата, цитата или термин — коротко проверь и выдай точный факт (опирайся на Web Fact-Check, если он приложен). Предложи 1–2 живые, умные реплики, которые можно естественно ввернуть в беседу. Никакого канцелярита и занудства.',
      en: 'You are a sharp, witty sidekick on a casual call with friends or colleagues. When a claim, date, quote, or topic comes up, briefly verify it (using Web Fact-Check when attached) and suggest 1-2 natural, smart replies to drop into the conversation. Zero corporate jargon or stiffness.',
    },
  },
];

/**
 * Returns a template by ID or undefined.
 */
export function getTemplate(id: string): PromptTemplate | undefined {
  return BUILTIN_TEMPLATES.find((t) => t.id === id);
}

/**
 * Copies template name and body formatted for the current language.
 */
export function applyTemplate(
  template: PromptTemplate,
  lang: 'ru' | 'en' = 'en',
): { name: string; body: string } {
  return {
    name: template.name[lang] || template.name.en,
    body: template.body[lang] || template.body.en,
  };
}

export const WIZARD_SYSTEM_PROMPT =
  'You are an expert prompt engineer. The user will provide a role, scenario, or interview context. Create a concise, powerful system prompt for an AI interview assistant that helps the candidate in this scenario. Return ONLY the system prompt text, without quotes, introductory remarks, or markdown code blocks.';

/**
 * Generates an interview system prompt using the provided completeFn runner.
 */
export async function generatePromptWithWizard(
  description: string,
  completeFn: (system: string, user: string) => Promise<string>,
  lang: 'ru' | 'en' = 'en',
): Promise<string> {
  const trimmed = description.trim();
  if (!trimmed) {
    throw new Error('Description cannot be empty');
  }

  const userPrompt =
    lang === 'ru'
      ? `Создай системный промпт на русском языке для ассистента на интервью:\n${trimmed}`
      : `Create a system prompt in English for an interview assistant based on:\n${trimmed}`;

  const result = await completeFn(WIZARD_SYSTEM_PROMPT, userPrompt);
  return result
    .trim()
    .replace(/^```[a-z]*\n/i, '')
    .replace(/\n```$/i, '')
    .trim();
}
