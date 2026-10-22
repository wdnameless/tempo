import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AICompilerService, parseLocalAlarms } from '../aiCompiler';
import * as alarmsService from '../alarms';
import { AIGateway } from '../aiGateway';
import * as tasksService from '../tasks';
import * as notesService from '../notes';
import * as sessionStore from '../sessionStore';
import * as alarmEventsService from '../alarmEvents';
import * as statsService from '../stats';
import type { TaskItem, ListItem, AISettings } from '../../types';

describe('AICompilerService (R36)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });


  it('builds a day plan from a sentence and produces expected tasks', async () => {
    const createdTasks: TaskItem[] = [];
    vi.spyOn(tasksService, 'createTask').mockImplementation(async (input) => {
      const task: TaskItem = {
        id: `t-${createdTasks.length + 1}`,
        title: input.title,
        done: false,
        priority: input.priority ?? 0,
        dueDate: input.dueDate ?? null,
        startAt: input.startAt ?? null,
        plannedMinutes: input.plannedMinutes ?? null,
        completedAt: null,
        listId: input.listId ?? null,
        parentId: input.parentId ?? null,
        position: createdTasks.length,
        createdAt: '2026-09-20T10:00:00Z',
      };
      createdTasks.push(task);
      return task;
    });

    const fixedDate = new Date('2026-09-20T08:00:00Z');
    const actionPlan = AICompilerService.compileLocalIntent('распланируй утро: зарядка, отчёт, созвон', fixedDate);

    expect(actionPlan.action).toBe('build_plan');
    expect(actionPlan.plan?.tasks).toHaveLength(3);
    expect(actionPlan.plan?.tasks.map((t) => t.title)).toEqual(['зарядка', 'отчёт', 'созвон']);

    const outcome = await AICompilerService.executeAction(actionPlan);
    expect(outcome.action).toBe('build_plan');
    expect(outcome.createdTasks).toHaveLength(3);
    expect(tasksService.createTask).toHaveBeenCalledTimes(3);
    expect(tasksService.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'зарядка', dueDate: '2026-09-20' }),
    );
  });

  it('creates task through tasksService with optional due date', async () => {
    vi.spyOn(tasksService, 'createTask').mockResolvedValueOnce({
      id: 't-123',
      title: 'Купить молоко',
      done: false,
      priority: 0,
      dueDate: '2026-09-20',
      startAt: null,
      plannedMinutes: null,
      completedAt: null,
      listId: null,
      position: 0,
      createdAt: '2026-09-20T10:00:00Z',
    });

    const fixedDate = new Date('2026-09-20T08:00:00Z');
    const plan = AICompilerService.compileLocalIntent('создай задачу Купить молоко на сегодня', fixedDate);
    expect(plan.action).toBe('create_task');
    expect(plan.task?.title).toBe('Купить молоко');

    const outcome = await AICompilerService.executeAction(plan);
    expect(outcome.createdTasks?.[0].title).toBe('Купить молоко');
    expect(tasksService.createTask).toHaveBeenCalledWith({
      title: 'Купить молоко',
      dueDate: '2026-09-20',
      listId: null,
      priority: 0,
    });
  });

  it('correctly parses and strips relative dates (завтра, на завтра, послезавтра, today, tomorrow)', () => {
    const fixedDate = new Date('2026-09-20T08:00:00Z');

    // 1. Bare "завтра"
    const p1 = AICompilerService.compileLocalIntent('создай задачу купить хлеб завтра', fixedDate);
    expect(p1.task?.dueDate).toBe('2026-09-21');
    expect(p1.task?.title).toBe('купить хлеб');

    // 2. "на завтра"
    const p2 = AICompilerService.compileLocalIntent('создай задачу купить хлеб на завтра', fixedDate);
    expect(p2.task?.dueDate).toBe('2026-09-21');
    expect(p2.task?.title).toBe('купить хлеб');

    // 3. "послезавтра" (+2 days)
    const p3 = AICompilerService.compileLocalIntent('добавь задачу подготовить презентацию послезавтра', fixedDate);
    expect(p3.task?.dueDate).toBe('2026-09-22');
    expect(p3.task?.title).toBe('подготовить презентацию');

    // 4. "на послезавтра"
    const p4 = AICompilerService.compileLocalIntent('создай задачу отчет на послезавтра', fixedDate);
    expect(p4.task?.dueDate).toBe('2026-09-22');
    expect(p4.task?.title).toBe('отчет');

    // 5. Bare "сегодня"
    const p5 = AICompilerService.compileLocalIntent('задача: позвонить врачу сегодня', fixedDate);
    expect(p5.task?.dueDate).toBe('2026-09-20');
    expect(p5.task?.title).toBe('позвонить врачу');

    // 6. English "tomorrow"
    const p6 = AICompilerService.compileLocalIntent('create task buy groceries tomorrow', fixedDate);
    expect(p6.task?.dueDate).toBe('2026-09-21');
    expect(p6.task?.title).toBe('buy groceries');

    // 7. English "today"
    const p7 = AICompilerService.compileLocalIntent('add task call mom today', fixedDate);
    expect(p7.task?.dueDate).toBe('2026-09-20');
    expect(p7.task?.title).toBe('call mom');
  });

  it('does not offer or resurrect a deleted list when naming a list', async () => {
    // listLists() returns only active non-deleted lists from repo.all()
    const activeLists: ListItem[] = [
      { id: 'list-active', name: 'Дом', color: '#ff0000', position: 0, createdAt: '2026-09-20T00:00:00Z' },
    ];
    vi.spyOn(tasksService, 'listLists').mockResolvedValue(activeLists);
    const createTaskSpy = vi.spyOn(tasksService, 'createTask').mockResolvedValue({
      id: 't-99',
      title: 'Задача',
      done: false,
      priority: 0,
      dueDate: null,
      startAt: null,
      plannedMinutes: null,
      completedAt: null,
      listId: null,
      position: 0,
      createdAt: '2026-09-20T10:00:00Z',
    });

    // Request naming a deleted list 'Архив' (which is not in activeLists)
    const plan = {
      action: 'create_task' as const,
      explanation: 'Создать задачу',
      task: {
        title: 'Старый документ',
        listName: 'Архив',
      },
    };

    await AICompilerService.executeAction(plan);
    // listId must remain null because 'Архив' does not exist among active lists
    expect(createTaskSpy).toHaveBeenCalledWith({
      title: 'Старый документ',
      dueDate: null,
      listId: null,
      priority: 0,
    });
  });

  it('handles malformed model response safely without breaking the UI', () => {
    const malformed = 'Not JSON at all, totally broken response';
    const plan = AICompilerService.parseActionJson(malformed);
    expect(plan.action).toBe('noop');
    expect(plan.explanation).toContain('ошибка формата');
  });

  it('removed abilities are gone — old commands do nothing destructive', () => {
    // A command that previously hid buttons or panels now does nothing destructive
    const plan = AICompilerService.compileLocalIntent('скрой кнопки и режим сна');
    expect(plan.action).toBe('noop');
    expect(plan).not.toHaveProperty('ui');
    expect(plan).not.toHaveProperty('directions');
  });

  it('creates list through tasksService createList', async () => {
    vi.spyOn(tasksService, 'createList').mockResolvedValueOnce({
      id: 'l-1',
      name: 'Покупки',
      color: null,
      position: 1,
      createdAt: '2026-09-20T00:00:00Z',
    });

    const plan = AICompilerService.compileLocalIntent('создай список Покупки');
    expect(plan.action).toBe('create_list');
    expect(plan.list?.name).toBe('Покупки');

    const outcome = await AICompilerService.executeAction(plan);
    expect(outcome.createdList?.name).toBe('Покупки');
    expect(tasksService.createList).toHaveBeenCalledWith('Покупки', null);
  });

  it('creates note through notesService createNote', async () => {
    vi.spyOn(notesService, 'createNote').mockResolvedValueOnce({
      id: 'n-1',
      title: 'Идея',
      body: 'Текст заметки',
      pinned: false,
      createdAt: '2026-09-20T10:00:00Z',
      updatedAt: '2026-09-20T10:00:00Z',
    });

    const plan = AICompilerService.compileLocalIntent('создай заметку Идея\nТекст заметки');
    expect(plan.action).toBe('create_note');
    expect(plan.note?.title).toBe('Идея');
    expect(plan.note?.body).toBe('Текст заметки');

    const outcome = await AICompilerService.executeAction(plan);
    expect(outcome.createdNote?.title).toBe('Идея');
    expect(notesService.createNote).toHaveBeenCalledWith({
      title: 'Идея',
      body: 'Текст заметки',
    });
  });

  it('parses a schedule-shaped model reply into create_alarms with the right alarms', () => {
    const modelReply = JSON.stringify({
      action: 'create_alarms',
      reply: 'Настроил расписание тренировок',
      alarms: [
        {
          label: 'Разминка',
          time: '07:30',
          repeat: 'days',
          days: [0, 2, 4],
          date: null,
          intervalMinutes: null,
          windowStart: null,
          windowEnd: null,
        },
        {
          label: 'Кардио',
          time: '19:00',
          repeat: 'days',
          days: [0, 2, 4],
          date: null,
          intervalMinutes: null,
          windowStart: null,
          windowEnd: null,
        },
      ],
    });

    const plan = AICompilerService.parseActionJson(modelReply);
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toHaveLength(2);
    expect(plan.alarms?.[0]).toEqual(
      expect.objectContaining({
        label: 'Разминка',
        time: '07:30',
        repeat: 'days',
        days: [0, 2, 4],
      }),
    );
    expect(plan.alarms?.[1]).toEqual(
      expect.objectContaining({
        label: 'Кардио',
        time: '19:00',
        repeat: 'days',
        days: [0, 2, 4],
      }),
    );
  });

  it('workout text that previously produced build_plan now produces alarms (R03)', () => {
    // Texts that mention workouts or schedule with times
    const plan1 = AICompilerService.compileLocalIntent(
      'расписание тренировок: пн, ср, пт в 07:30 разминка, в 19:00 кардио',
    );
    expect(plan1.action).toBe('create_alarms');
    expect(plan1.alarms).toHaveLength(2);
    expect(plan1.alarms?.[0].time).toBe('07:30');
    expect(plan1.alarms?.[0].repeat).toBe('days');
    expect(plan1.alarms?.[0].days).toEqual([1, 3, 5]);

    const plan2 = AICompilerService.compileLocalIntent(
      'план тренировок: понедельник 08:00 бег, среда 08:00 силовая, пятница 08:00 растяжка',
    );
    expect(plan2.action).toBe('create_alarms');
    expect(plan2.alarms).toHaveLength(3);
    expect(plan2.alarms?.[0]).toEqual(
      expect.objectContaining({ label: 'Бег', time: '08:00', repeat: 'days', days: [1] }),
    );
  });

  it('interval repeat parses into interval alarm with minutes and window', () => {
    const plan = AICompilerService.compileLocalIntent('каждые 2 часа с 09:00 до 18:00 пить воду');
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toHaveLength(1);
    expect(plan.alarms?.[0]).toEqual(
      expect.objectContaining({
        repeat: 'interval',
        intervalMinutes: 120,
        windowStart: '09:00',
        windowEnd: '18:00',
        label: 'Пить воду',
      }),
    );
  });

  it('uses unrecognizedCommand key for unknown input (R12)', () => {
    const plan = AICompilerService.compileLocalIntent('какая-то случайная белиберда qwerty12345');
    expect(plan.action).toBe('noop');
    expect(plan.explanation).toBe('Команда не распознана');
  });

  it('pins weekday mapping 0=Sunday (Пн, Ср, Пт -> [1, 3, 5], по будням -> [1,2,3,4,5], по выходным -> [0,6])', () => {
    const plan = AICompilerService.compileLocalIntent('будильник: пн, ср, пт 07:00 разминка');
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms?.[0].days).toEqual([1, 3, 5]);

    const weekdaysPlan = AICompilerService.compileLocalIntent('будильник по будням 08:00 подъём');
    expect(weekdaysPlan.alarms?.[0].days).toEqual([1, 2, 3, 4, 5]);

    const weekendPlan = AICompilerService.compileLocalIntent('будильник по выходным 10:00 отдых');
    expect(weekendPlan.alarms?.[0].days).toEqual([0, 6]);
  });

  it('cleans leading prepositions from alarm label when schedule segment has spaces', () => {
    const plan = AICompilerService.compileLocalIntent('расписание тренировок: пн 07:00 в разминка, ср 19:00 на кардио');
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms?.[0].label).toBe('Разминка');
    expect(plan.alarms?.[1].label).toBe('Кардио');
  });

  it('parseLocalAlarms: places long workout description after time into note and short title in label', () => {
    const prompt = 'поставь будильник на 07:00 Утренняя зарядка. Разминка шеи 10 раз, приседания 20 раз, планка 60 секунд.';
    const alarms = parseLocalAlarms(prompt);
    expect(alarms).toHaveLength(1);
    expect(alarms[0].time).toBe('07:00');
    expect(alarms[0].label).toBe('Утренняя зарядка');
    expect(alarms[0].note).toBe('Разминка шеи 10 раз, приседания 20 раз, планка 60 секунд.');

    // Long text > 60 chars without sentence delimiter
    const longPrompt = '08:00 Разминка спины и плеч затем растяжка ног и глубокие приседания с выпрыгиванием и задержкой дыхания';
    const longAlarms = parseLocalAlarms(longPrompt);
    expect(longAlarms).toHaveLength(1);
    expect(longAlarms[0].label.length).toBeLessThanOrEqual(60);
    expect(longAlarms[0].note).toBeDefined();
  });

  it('buildDomainContext: includes alarm notes and truncates notes longer than 500 characters with marker', async () => {
    const longNote = 'A'.repeat(600);
    vi.spyOn(alarmsService, 'listAlarms').mockResolvedValue([
      {
        id: 'alarm-short',
        label: 'Зарядка',
        time: '07:00',
        repeat: 'daily',
        enabled: true,
        days: [],
        sound: 'gentle',
        note: 'Короткая заметка',
      },
      {
        id: 'alarm-long',
        label: 'Интенсив',
        time: '19:00',
        repeat: 'once',
        enabled: true,
        days: [],
        sound: 'gentle',
        note: longNote,
      },
    ]);

    const ctx = await AICompilerService.buildDomainContext();
    const alarms = ctx.alarms as { items: Array<{ id: string; label: string; note: string | null; noteTruncated?: boolean }> };
    expect(alarms.items).toHaveLength(2);
    expect(alarms.items[0].note).toBe('Короткая заметка');
    expect(alarms.items[0].noteTruncated).toBeUndefined();

    expect(alarms.items[1].note).toContain('\n... [TRUNCATED]');
    expect(alarms.items[1].note?.startsWith('A'.repeat(500))).toBe(true);
    expect(alarms.items[1].noteTruncated).toBe(true);
  });

  it('reports empty create_alarms proposal honestly rather than Готово', async () => {
    const modelJson = JSON.stringify({
      action: 'create_alarms',
      alarms: [],
    });
    const plan = AICompilerService.parseActionJson(modelJson);
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toEqual([]);
    expect(plan.explanation).not.toBe('Готово');
    expect(plan.explanation).toContain('Будильники не созданы');

    const outcome = await AICompilerService.executeAction({
      action: 'create_alarms',
      explanation: 'Готово',
      alarms: [],
    });
    expect(outcome.action).toBe('noop');
    expect(outcome.explanation).not.toBe('Готово');
    expect(outcome.explanation).toContain('Будильники не созданы');
  });

  it('maps unknown model action to noop and preserves explanation without task dump', async () => {
    vi.spyOn(tasksService, 'listTasks').mockResolvedValueOnce([
      { id: 't1', title: 'Секретная задача', done: false, priority: 0, createdAt: '2026-09-22T00:00:00Z', position: 0 } as TaskItem,
    ]);

    const modelJson = JSON.stringify({
      action: 'delete_everything',
      explanation: 'Действие не поддерживается.',
    });

    const plan = AICompilerService.parseActionJson(modelJson);
    expect(plan.action).toBe('noop');
    expect(plan.explanation).toBe('Действие не поддерживается.');

    const outcome = await AICompilerService.executeAction(plan);
    expect(outcome.action).toBe('noop');
    expect(outcome.explanation).toBe('Действие не поддерживается.');
    expect(outcome.explanation).not.toContain('Секретная задача');
  });

  it('enables remote LLM path when AIGateway has key even if settings.apiKey is empty', async () => {
    vi.spyOn(AIGateway, 'hasKey').mockResolvedValueOnce(true);
    const genSpy = vi.spyOn(AIGateway, 'generateCompletion').mockResolvedValueOnce(
      JSON.stringify({ action: 'noop', explanation: 'Ответ от удалённой модели' }),
    );

    const emptySettings: AISettings = {
      apiKey: '',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'google/gemini-2.5-flash',
    };

    const plan = await AICompilerService.compileIntent('привет', emptySettings);
    expect(genSpy).toHaveBeenCalled();
    expect(plan.explanation).toBe('Ответ от удалённой модели');
  });

  it('parses RU workout schedule with >=3 tasks into create_alarms drafts', () => {
    const plan = AICompilerService.compileLocalIntent('09:00 зарядка, 10:00 завтрак, 18:00 тренировка');
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toHaveLength(3);
    expect(plan.alarms?.[0]).toEqual(
      expect.objectContaining({ label: 'Зарядка', time: '09:00', repeat: 'once' }),
    );
    expect(plan.alarms?.[1]).toEqual(
      expect.objectContaining({ label: 'Завтрак', time: '10:00', repeat: 'once' }),
    );
    expect(plan.alarms?.[2]).toEqual(
      expect.objectContaining({ label: 'Тренировка', time: '18:00', repeat: 'once' }),
    );
  });

  it('parses hourly reminder with window «пить воду каждый час с 9 до 18» into interval draft', () => {
    const plan = AICompilerService.compileLocalIntent('пить воду каждый час с 9 до 18');
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toHaveLength(1);
    expect(plan.alarms?.[0]).toEqual(
      expect.objectContaining({
        label: 'Пить воду',
        time: '09:00',
        repeat: 'interval',
        intervalMinutes: 60,
        windowStart: '09:00',
        windowEnd: '18:00',
      }),
    );
  });

  it('parses multi-line day schedule with mixed fixed alarms and interval reminder', () => {
    const scheduleText = `09:00 зарядка
10:00 завтрак
пить воду каждый час с 9 до 18
18:00 тренировка`;
    const plan = AICompilerService.compileLocalIntent(scheduleText);
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toHaveLength(4);
    expect(plan.alarms?.[0]).toEqual(expect.objectContaining({ label: 'Зарядка', time: '09:00' }));
    expect(plan.alarms?.[1]).toEqual(expect.objectContaining({ label: 'Завтрак', time: '10:00' }));
    expect(plan.alarms?.[2]).toEqual(
      expect.objectContaining({
        label: 'Пить воду',
        repeat: 'interval',
        intervalMinutes: 60,
        windowStart: '09:00',
        windowEnd: '18:00',
      }),
    );
    expect(plan.alarms?.[3]).toEqual(expect.objectContaining({ label: 'Тренировка', time: '18:00' }));
  });

  it('parses English interval reminder into interval alarm draft', () => {
    const plan = AICompilerService.compileLocalIntent('stretch every 45 minutes from 10:00 to 17:00');
    expect(plan.action).toBe('create_alarms');
    expect(plan.alarms).toHaveLength(1);
    expect(plan.alarms?.[0]).toEqual(
      expect.objectContaining({
        label: 'Stretch',
        repeat: 'interval',
        intervalMinutes: 45,
        windowStart: '10:00',
        windowEnd: '17:00',
      }),
    );
  });

  describe('T1 FixAiContext regressions (R01, R03, R07)', () => {
    it('KNOWN_ACTIONS: dispatches build_plan instead of falling back to noop', async () => {
      const modelJson = JSON.stringify({
        action: 'build_plan',
        plan: {
          tasks: [
            { title: 'Разминка', dueDate: '2026-10-22' },
            { title: 'Силовая тренировка', dueDate: '2026-10-22' },
          ],
        },
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('build_plan');
      expect(plan.plan?.tasks).toHaveLength(2);

      const createSpy = vi.spyOn(tasksService, 'createTask').mockImplementation(async (draft) => ({
        id: `t-${draft.title}`,
        title: draft.title,
        dueDate: draft.dueDate ?? null,
        done: false,
        priority: 0,
        createdAt: '2026-10-21T10:00:00Z',
        position: 0,
      }));

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('build_plan');
      expect(createSpy).toHaveBeenCalledTimes(2);
    });

    it('buildDomainContext: preserves full alarm rules (repeat, days 0=Sun, sound, voicePrompt, note)', async () => {
      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValueOnce([
        {
          id: 'alarm-workout',
          label: 'Тренировка ног',
          time: '07:15',
          repeat: 'days',
          days: [0, 2, 4], // 0=Sun, 2=Tue, 4=Thu
          enabled: true,
          sound: 'bell',
          voicePrompt: 'Приседания 4x12',
          note: 'Разминка, затем 4 подхода приседаний',
        },
      ]);

      const ctx = await AICompilerService.buildDomainContext();
      const alarms = ctx.alarms as {
        total: number;
        items: Array<{
          id: string;
          label: string;
          time: string;
          repeat: string;
          days: number[];
          sound: string;
          voicePrompt: string | null;
          note: string | null;
        }>;
      };
      expect(alarms.items).toHaveLength(1);
      const item = alarms.items[0];
      expect(item.repeat).toBe('days');
      expect(item.days).toEqual([0, 2, 4]);
      expect(item.sound).toBe('bell');
      expect(item.voicePrompt).toBe('Приседания 4x12');
      expect(item.note).toBe('Разминка, затем 4 подхода приседаний');
    });

    it('buildDomainContext: aggregates timer sessions and caps recent to <=20', async () => {
      const mockSessions: sessionStore.StoredSession[] = Array.from({ length: 30 }, (_, i) => ({
        id: `sess-${i}`,
        kind: i % 2 === 0 ? 'pomodoro' : 'stopwatch',
        started_at: new Date(2026, 9, (i % 28) + 1, 10, 0).toISOString(),
        ended_at: null,
        duration_sec: 1800,
        completed: true,
        task_id: null,
      }));

      vi.spyOn(sessionStore, 'listSessions').mockResolvedValueOnce(mockSessions);

      const ctx = await AICompilerService.buildDomainContext();
      const timerSessions = ctx.timerSessions as {
        total: number;
        aggregates: {
          totalDurationSec: number;
          completedCount: number;
          pomodoroCount: number;
          currentStreak: number;
          longestStreak: number;
        };
        recent: Array<unknown>;
        items: Array<unknown>;
      };

      expect(timerSessions.total).toBe(30);
      expect(timerSessions.aggregates).toBeDefined();
      expect(timerSessions.aggregates.totalDurationSec).toBe(30 * 1800);
      expect(timerSessions.aggregates.completedCount).toBe(30);
      expect(timerSessions.recent.length).toBeLessThanOrEqual(20);
      expect(timerSessions.items.length).toBeLessThanOrEqual(20);
    });

    it('update_alarm: parses and validates days (0-6), repeat enum, sound, voicePrompt, and intervalMinutes', async () => {
      const modelJson = JSON.stringify({
        action: 'update_alarm',
        alarmId: 'alarm-patch',
        label: 'Кардио',
        days: [0, 1, 7, -1, 3.5, 5], // should filter to 0, 1, 5
        repeat: 'days',
        sound: 'radar',
        voicePrompt: 'Бег 5 км',
        intervalMinutes: 45,
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('update_alarm');
      if (plan.action === 'update_alarm') {
        expect(plan.days).toEqual([0, 1, 5]);
        expect(plan.repeat).toBe('days');
        expect(plan.sound).toBe('radar');
        expect(plan.voicePrompt).toBe('Бег 5 км');
        expect(plan.intervalMinutes).toBe(45);
      }

      // Invalid repeat enum falls back to undefined
      const invalidRepeatPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'update_alarm',
          alarmId: 'alarm-patch',
          repeat: 'every_other_blue_moon',
        }),
      );
      if (invalidRepeatPlan.action === 'update_alarm') {
        expect(invalidRepeatPlan.repeat).toBeUndefined();
      }
    });

    it('update_alarm: executeAction patches days/repeat/sound/voicePrompt on existing alarm', async () => {
      const existing: alarmsService.Alarm = {
        id: 'alarm-existing',
        label: 'Зарядка',
        time: '08:00',
        repeat: 'once',
        enabled: true,
        days: [],
        sound: 'gentle',
        note: 'старая заметка',
      };
      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValueOnce([existing]);
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValueOnce();

      const plan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'update_alarm',
          alarmId: 'alarm-existing',
          days: [1, 3, 5],
          sound: 'bell',
          voicePrompt: 'Пора заниматься',
        }),
      );

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('update_alarm');
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'alarm-existing',
          label: 'Зарядка',
          time: '08:00',
          repeat: 'days',
          days: [1, 3, 5],
          sound: 'bell',
          voicePrompt: 'Пора заниматься',
          note: 'старая заметка',
        }),
      );
    });

    it('weekday preview: computeLocalAlarmPreview honors 0=Sunday convention', () => {
      // 2026-10-18 is Sunday (getDay() === 0)
      const sundayMorning = new Date('2026-10-18T07:00:00');
      const sundayAlarm: alarmsService.Alarm = {
        id: 'a-sun',
        label: 'Воскресный кросс',
        time: '09:00',
        repeat: 'days',
        days: [0], // Sunday
        enabled: true,
        sound: 'gentle',
      };

      const preview = alarmsService.computeLocalAlarmPreview(sundayAlarm, 2, sundayMorning);
      expect(preview.next).toHaveLength(2);
      expect(preview.next[0]).toBe('2026-10-18T09:00:00'); // today
      expect(preview.next[1]).toBe('2026-10-25T09:00:00'); // next Sunday
    });
  });

  describe('T2 AddStatsReads regressions (R01, R05)', () => {
    it('single source: buildDomainContext statsDigest matches get_stats_digest numbers', async () => {
      const fixedNow = new Date('2026-10-21T12:00:00Z');
      const mockSessions: sessionStore.StoredSession[] = [
        {
          id: 's1',
          kind: 'pomodoro',
          started_at: '2026-10-21T09:00:00Z',
          ended_at: '2026-10-21T09:25:00Z',
          duration_sec: 1500,
          completed: true,
          task_id: null,
        },
        {
          id: 's2',
          kind: 'pomodoro',
          started_at: '2026-10-20T10:00:00Z',
          ended_at: '2026-10-20T10:25:00Z',
          duration_sec: 1500,
          completed: true,
          task_id: null,
        },
      ];
      vi.spyOn(sessionStore, 'listSessions').mockResolvedValue(mockSessions);
      vi.spyOn(alarmEventsService, 'alarmStats').mockResolvedValue({
        fired: 5,
        done: 4,
        missed: 1,
        snoozed: 0,
        completionRate: 0.8,
        streakDays: 2,
        perAlarm: [{ alarmId: 'a1', label: 'Тренировка', fired: 5, done: 4, adherencePct: 80, trend: 'flat', missStreak: 0 }],
        missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
        missedByHour: Array(24).fill(0),
        worstWeekday: 0,
        worstHour: 0,
      });

      const ctx = await AICompilerService.buildDomainContext({ now: fixedNow });
      const plan = {
        action: 'get_stats_digest' as const,
        explanation: 'Сводка статистики',
        period: 'week' as const,
        now: fixedNow,
      };
      const outcome = await AICompilerService.executeAction(plan);

      expect(ctx.statsDigest).toBeDefined();
      expect(outcome.action).toBe('get_stats_digest');
      expect(outcome.statsDigest).toBeDefined();

      const ctxDigest = ctx.statsDigest as statsService.StatsDigest;
      const actionDigest = outcome.statsDigest!;

      expect(ctxDigest.alarmCompletionPct).toBe(80);
      expect(actionDigest.alarmCompletionPct).toBe(ctxDigest.alarmCompletionPct);
      expect(actionDigest.alarmDone).toBe(ctxDigest.alarmDone);
      expect(actionDigest.alarmFired).toBe(ctxDigest.alarmFired);
      expect(actionDigest.alarmMissed).toBe(ctxDigest.alarmMissed);
      expect(actionDigest.currentStreak).toBe(ctxDigest.currentStreak);
      expect(actionDigest.longestStreak).toBe(ctxDigest.longestStreak);
      expect(actionDigest.pomodoroCount).toBe(ctxDigest.pomodoroCount);
      expect(actionDigest.focusSecByDay).toEqual(ctxDigest.focusSecByDay);
    });

    it('empty-history honesty: zero stats and honest "мало данных" fallback', async () => {
      const fixedNow = new Date('2026-10-21T12:00:00Z');
      vi.spyOn(sessionStore, 'listSessions').mockResolvedValue([]);
      vi.spyOn(alarmEventsService, 'alarmStats').mockResolvedValue({
        fired: 0,
        done: 0,
        missed: 0,
        snoozed: 0,
        completionRate: 0,
        streakDays: 0,
        perAlarm: [],
        missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
        missedByHour: Array(24).fill(0),
        worstWeekday: 0,
        worstHour: 0,
      });
      vi.spyOn(alarmEventsService, 'getAlarmHistory').mockResolvedValue([]);

      const ctx = await AICompilerService.buildDomainContext({ now: fixedNow });
      const ctxDigest = ctx.statsDigest as statsService.StatsDigest;
      expect(ctxDigest.alarmCompletionPct).toBe(0);
      expect(ctxDigest.alarmDone).toBe(0);
      expect(ctxDigest.currentStreak).toBe(0);
      expect(ctxDigest.pomodoroCount).toBe(0);

      // Local keyword fallback responds honestly with "мало данных" / "недостаточно данных"
      const emptyPlan = AICompilerService.compileLocalIntent('дай совет по статистике тренировок', fixedNow);
      expect(emptyPlan.action).toBe('answer');
      const answerText = 'answer' in emptyPlan && typeof emptyPlan.answer === 'string' ? emptyPlan.answer : '';
      expect(answerText.toLowerCase()).toMatch(/недостаточно данных|мало данных/);
    });

    it('alarm history: returns events newest-first and respects limit', async () => {
      const mockEvents: alarmEventsService.AlarmEvent[] = [
        {
          id: 'ev-newest',
          alarmId: 'alarm-1',
          label: 'Утро',
          kind: 'done',
          firedAt: '2026-10-21T10:00:00.000Z',
        },
        {
          id: 'ev-middle',
          alarmId: 'alarm-1',
          label: 'Утро',
          kind: 'snoozed',
          firedAt: '2026-10-20T10:00:00.000Z',
        },
        {
          id: 'ev-oldest',
          alarmId: 'alarm-2',
          label: 'Вечер',
          kind: 'missed',
          firedAt: '2026-10-19T10:00:00.000Z',
        },
      ];

      vi.spyOn(alarmEventsService, 'getAlarmHistory').mockImplementation(async (opts) => {
        let events = [...mockEvents];
        if (opts?.alarmId) events = events.filter((e) => e.alarmId === opts.alarmId);
        events.sort((a, b) => new Date(b.firedAt).getTime() - new Date(a.firedAt).getTime());
        if (opts?.limit && opts.limit > 0) events = events.slice(0, opts.limit);
        return events;
      });

      const outcome = await AICompilerService.executeAction({
        action: 'get_alarm_history',
        explanation: 'История будильников',
        limit: 2,
      });

      expect(outcome.action).toBe('get_alarm_history');
      expect(outcome.alarmHistory).toHaveLength(2);
      expect(outcome.alarmHistory![0].id).toBe('ev-newest');
      expect(outcome.alarmHistory![1].id).toBe('ev-middle');
    });

    it('query_focus: returns totalSec, byDay, byHour, streaks', async () => {
      const fixedNow = new Date('2026-10-21T12:00:00Z');
      const mockSessions: sessionStore.StoredSession[] = [
        {
          id: 's1',
          kind: 'pomodoro',
          started_at: '2026-10-21T10:00:00Z',
          ended_at: '2026-10-21T10:25:00Z',
          duration_sec: 1500,
          completed: true,
          task_id: null,
        },
      ];
      vi.spyOn(sessionStore, 'listSessions').mockResolvedValue(mockSessions);

      const outcome = await AICompilerService.executeAction({
        action: 'query_focus',
        explanation: 'Запрос фокуса',
        days: 7,
        now: fixedNow,
      } as Parameters<typeof AICompilerService.executeAction>[0]);

      expect(outcome.action).toBe('query_focus');
      expect(outcome.focusData).toBeDefined();
      expect(outcome.focusData!.totalSec).toBe(1500);
      expect(outcome.focusData!.byDay).toHaveLength(7);
      expect(outcome.focusData!.byHour).toHaveLength(24);
      expect(outcome.focusData!.streaks).toBeDefined();
    });
  });
});
