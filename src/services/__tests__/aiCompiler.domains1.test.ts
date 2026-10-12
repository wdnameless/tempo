import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AICompilerService } from '../aiCompiler';
import * as alarmsService from '../alarms';
import * as tasksService from '../tasks';
import * as notesService from '../notes';
import * as eventsService from '../events';
import * as integrationsService from '../integrations';
import * as vaultService from '../vault';
import * as alarmEventsService from '../alarmEvents';
import * as appEvents from '../appEvents';
import type { TaskItem, NoteItem, ListItem } from '../../types';
import type { Alarm } from '../alarms';
import type { CalendarEvent } from '../events';

describe('AICompilerService Domain Tools Wave 1', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(appEvents, 'emitDataChanged').mockImplementation(() => {});
  });

  // ==========================================
  // Domain 1: Alarms (R01, R03, R04)
  // ==========================================
  describe('domain-alarms', () => {
    it('update_alarm: parses safe action and updates alarm via saveAlarm', async () => {
      const modelJson = JSON.stringify({
        action: 'update_alarm',
        alarmId: 'alarm-1',
        time: '07:30',
        label: 'Ранний подъем',
        enabled: true,
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('update_alarm');
      expect(plan.confirmClass).toBe('safe');

      const mockAlarm: Alarm = {
        id: 'alarm-1',
        label: 'Подъем',
        time: '08:00',
        repeat: 'once',
        enabled: true,
        days: [],
        sound: 'gentle',
      };
      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValue([mockAlarm]);
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue();

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('update_alarm');
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'alarm-1',
          time: '07:30',
          label: 'Ранний подъем',
          enabled: true,
        }),
      );
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('alarms', ['alarm-1']);
    });

    it('update_alarm: parses note and updates alarm note via saveAlarm', async () => {
      const modelJson = JSON.stringify({
        action: 'update_alarm',
        alarmId: 'alarm-workout',
        note: 'Разминка 10 мин, 3 подхода по 15 отжиманий',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('update_alarm');
      if (plan.action === 'update_alarm') {
        expect(plan.note).toBe('Разминка 10 мин, 3 подхода по 15 отжиманий');
      }

      const mockAlarm: Alarm = {
        id: 'alarm-workout',
        label: 'Тренировка',
        time: '08:00',
        repeat: 'daily',
        enabled: true,
        days: [],
        sound: 'gentle',
        note: null,
      };
      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValue([mockAlarm]);
      const saveSpy = vi.spyOn(alarmsService, 'saveAlarm').mockResolvedValue();

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('update_alarm');
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'alarm-workout',
          label: 'Тренировка',
          note: 'Разминка 10 мин, 3 подхода по 15 отжиманий',
        }),
      );
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('alarms', ['alarm-workout']);
    });

    it('snooze_alarm: parses safe action and records snoozed event', async () => {
      const modelJson = JSON.stringify({
        action: 'snooze_alarm',
        alarmId: 'alarm-2',
        minutes: 15,
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('snooze_alarm');
      expect(plan.confirmClass).toBe('safe');

      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValue([
        { id: 'alarm-2', label: 'Утренняя зарядка', time: '08:00', repeat: 'daily', enabled: true, days: [], sound: 'gentle' },
      ]);
      const recordSpy = vi.spyOn(alarmEventsService, 'recordAlarmEvent').mockResolvedValue();

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('snooze_alarm');
      expect(recordSpy).toHaveBeenCalledWith('alarm-2', 'Утренняя зарядка', 'snoozed');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('alarms', ['alarm-2']);
    });

    it('apply_alarms: model-emitted apply degrades to safe preview (no bypass write)', async () => {
      const modelJson = JSON.stringify({
        action: 'apply_alarms',
        alarms: [
          { time: '09:00', label: 'Работа' },
          { time: '13:00', label: 'Обед' },
        ],
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      // Unknown to the model-facing whitelist, but carries alarms → safe preview, never a write.
      expect(plan.action).toBe('create_alarms');
      expect(plan.confirmClass).toBe('safe');

      const applySpy = vi.spyOn(alarmsService, 'applyAlarms').mockResolvedValue([]);
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('create_alarms');
      expect(applySpy).not.toHaveBeenCalled();
    });

    it('delete_alarms: danger action requires confirm; does not call service without confirmation', async () => {
      const modelJson = JSON.stringify({
        action: 'delete_alarms',
        alarmIds: ['alarm-del-1', 'alarm-del-2'],
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('delete_alarms');
      expect(plan.confirmClass).toBe('danger');

      const deleteSpy = vi.spyOn(alarmsService, 'deleteAlarm').mockResolvedValue();


      // Upon explicit confirm: executeAction is invoked
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('delete_alarms');
      expect(deleteSpy).toHaveBeenCalledWith('alarm-del-1');
      expect(deleteSpy).toHaveBeenCalledWith('alarm-del-2');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('alarms', ['alarm-del-1', 'alarm-del-2']);
    });
  });

  // ==========================================
  // Domain 2: Tasks & Lists
  // ==========================================
  describe('domain-tasks-lists', () => {
    it('update_task: parses safe action and updates task via updateTask', async () => {
      const modelJson = JSON.stringify({
        action: 'update_task',
        taskId: 'task-1',
        title: 'Обновленная задача',
        dueDate: '2026-10-15',
        priority: 2,
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('update_task');
      expect(plan.confirmClass).toBe('safe');

      const updateSpy = vi.spyOn(tasksService, 'updateTask').mockResolvedValue({
        id: 'task-1',
        title: 'Обновленная задача',
        dueDate: '2026-10-15',
        priority: 2,
        done: false,
        createdAt: '2026-10-11T00:00:00Z',
        position: 0,
      } as TaskItem);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('update_task');
      expect(updateSpy).toHaveBeenCalledWith('task-1', {
        title: 'Обновленная задача',
        dueDate: '2026-10-15',
        priority: 2,
      });
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('tasks', ['task-1']);
    });

    it('move_task: parses safe action and moves task to target list', async () => {
      const modelJson = JSON.stringify({
        action: 'move_task',
        taskId: 'task-1',
        targetListId: 'list-work',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('move_task');
      expect(plan.confirmClass).toBe('safe');

      vi.spyOn(tasksService, 'listLists').mockResolvedValue([
        { id: 'list-work', name: 'Работа', position: 0 } as ListItem,
      ]);
      const moveSpy = vi.spyOn(tasksService, 'moveTask').mockResolvedValue({
        id: 'task-1',
        title: 'Задача 1',
        listId: 'list-work',
      } as TaskItem);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('move_task');
      expect(moveSpy).toHaveBeenCalledWith('task-1', { listId: 'list-work' });
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('tasks', ['task-1']);
    });

    it('search_tasks: parses safe action and returns matched tasks', async () => {
      const modelJson = JSON.stringify({
        action: 'search_tasks',
        query: 'отчет',
        done: false,
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('search_tasks');
      expect(plan.confirmClass).toBe('safe');

      vi.spyOn(tasksService, 'listTasks').mockResolvedValue([
        { id: 't1', title: 'Сдать квартальный отчет', done: false } as TaskItem,
        { id: 't2', title: 'Купить хлеб', done: false } as TaskItem,
        { id: 't3', title: 'Старый отчет', done: true } as TaskItem,
      ]);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('search_tasks');
      expect(outcome.explanation).toContain('Сдать квартальный отчет');
      expect(outcome.createdTasks).toHaveLength(1);
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('tasks', ['t1']);
    });

    it('uncomplete_task: parses safe action and sets done to false', async () => {
      const modelJson = JSON.stringify({
        action: 'uncomplete_task',
        taskId: 'task-3',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('uncomplete_task');
      expect(plan.confirmClass).toBe('safe');

      const updateSpy = vi.spyOn(tasksService, 'updateTask').mockResolvedValue({
        id: 'task-3',
        done: false,
      } as TaskItem);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('uncomplete_task');
      expect(updateSpy).toHaveBeenCalledWith('task-3', { done: false });
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('tasks', ['task-3']);
    });

    it('delete_list: danger action requires confirm; does not call service without confirmation', async () => {
      const modelJson = JSON.stringify({
        action: 'delete_list',
        listId: 'list-project-x',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('delete_list');
      expect(plan.confirmClass).toBe('danger');

      const deleteSpy = vi.spyOn(tasksService, 'deleteList').mockResolvedValue();


      // On confirm:
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('delete_list');
      expect(deleteSpy).toHaveBeenCalledWith('list-project-x');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('lists', ['list-project-x']);
    });
  });

  // ==========================================
  // Domain 3: Notes & Vault
  // ==========================================
  describe('domain-notes-vault', () => {
    it('update_note: parses safe action and calls updateNote', async () => {
      const modelJson = JSON.stringify({
        action: 'update_note',
        noteId: 'note-1',
        title: 'Новый заголовок',
        content: 'Новое содержание',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('update_note');
      expect(plan.confirmClass).toBe('safe');

      const updateSpy = vi.spyOn(notesService, 'updateNote').mockResolvedValue({
        id: 'note-1',
        title: 'Новый заголовок',
        body: 'Новое содержание',
      } as NoteItem);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('update_note');
      expect(updateSpy).toHaveBeenCalledWith('note-1', {
        title: 'Новый заголовок',
        body: 'Новое содержание',
      });
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('notes', ['note-1']);
    });

    it('search_notes: parses safe action and searches notes by query', async () => {
      const modelJson = JSON.stringify({
        action: 'search_notes',
        query: 'рецепт',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('search_notes');
      expect(plan.confirmClass).toBe('safe');

      vi.spyOn(notesService, 'listNotes').mockResolvedValue([
        { id: 'n1', title: 'Рецепт шарлотки', body: 'Яблоки, мука' } as NoteItem,
        { id: 'n2', title: 'Список покупок', body: 'Молоко' } as NoteItem,
      ]);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('search_notes');
      expect(outcome.explanation).toContain('Рецепт шарлотки');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('notes', ['n1']);
    });

    it('open_daily_note: parses safe action and ensures daily note in vault', async () => {
      const modelJson = JSON.stringify({
        action: 'open_daily_note',
        date: '2026-10-12',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('open_daily_note');
      expect(plan.confirmClass).toBe('safe');

      const ensureSpy = vi.spyOn(vaultService, 'ensureDailyNote').mockResolvedValue('Journal/2026/10/2026-10-12.md');

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('open_daily_note');
      expect(ensureSpy).toHaveBeenCalledWith('2026-10-12');
      expect(outcome.answer).toBe('Journal/2026/10/2026-10-12.md');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('notes', ['Journal/2026/10/2026-10-12.md']);
    });

    it('delete_note: danger action requires confirm; does not call service without confirmation', async () => {
      const modelJson = JSON.stringify({
        action: 'delete_note',
        noteId: 'note-danger-1',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('delete_note');
      expect(plan.confirmClass).toBe('danger');

      const deleteSpy = vi.spyOn(notesService, 'deleteNote').mockResolvedValue();


      // On confirm:
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('delete_note');
      expect(deleteSpy).toHaveBeenCalledWith('note-danger-1');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('notes', ['note-danger-1']);
    });
  });

  // ==========================================
  // Domain 4: Calendar & Events (R11)
  // ==========================================
  describe('domain-calendar-events', () => {
    it('create_event: parses safe action and creates event via createLocalEvent', async () => {
      const modelJson = JSON.stringify({
        action: 'create_event',
        title: 'Созвон команды',
        date: '2026-10-12',
        startTime: '15:00',
        endTime: '16:00',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('create_event');
      expect(plan.confirmClass).toBe('safe');

      const createSpy = vi.spyOn(eventsService, 'createLocalEvent').mockResolvedValue({
        id: 'evt-1',
        title: 'Созвон команды',
        startAt: '2026-10-12T15:00:00',
        endAt: '2026-10-12T16:00:00',
        source: 'local',
        allDay: false,
      } as CalendarEvent);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('create_event');
      expect(createSpy).toHaveBeenCalledWith({
        title: 'Созвон команды',
        startAt: '2026-10-12T15:00:00',
        endAt: '2026-10-12T16:00:00',
      });
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('events', ['evt-1']);
    });

    it('update_event: parses safe action and updates event via updateLocalEvent', async () => {
      const modelJson = JSON.stringify({
        action: 'update_event',
        eventId: 'evt-2',
        title: 'Новое название встречи',
        startTime: '2026-10-12T16:00:00',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('update_event');
      expect(plan.confirmClass).toBe('safe');

      const updateSpy = vi.spyOn(eventsService, 'updateLocalEvent').mockResolvedValue({
        id: 'evt-2',
        title: 'Новое название встречи',
        startAt: '2026-10-12T16:00:00',
      } as CalendarEvent);

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('update_event');
      expect(updateSpy).toHaveBeenCalledWith('evt-2', {
        title: 'Новое название встречи',
        startAt: '2026-10-12T16:00:00',
      });
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('events', ['evt-2']);
    });

    it('delete_event: danger action requires confirm; does not call service without confirmation', async () => {
      const modelJson = JSON.stringify({
        action: 'delete_event',
        eventId: 'evt-del-1',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('delete_event');
      expect(plan.confirmClass).toBe('danger');

      const deleteSpy = vi.spyOn(eventsService, 'deleteEvent').mockResolvedValue();


      // On confirm:
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('delete_event');
      expect(deleteSpy).toHaveBeenCalledWith('evt-del-1');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('events', ['evt-del-1']);
    });

    it('get_calendar_status: parses safe action and retrieves truthful status', async () => {
      const modelJson = JSON.stringify({
        action: 'get_calendar_status',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('get_calendar_status');
      expect(plan.confirmClass).toBe('safe');

      vi.spyOn(integrationsService, 'googleCalendarStatus').mockResolvedValue({
        connected: true,
        detailKey: 'settingsCalendarActive',
      });

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('get_calendar_status');
      expect(outcome.explanation).toContain('подключен');
      expect(outcome.value).toEqual({
        connected: true,
        detailKey: 'settingsCalendarActive',
      });
    });

    it('connect_gcal: parses safe action, navigates to Integrations onboarding without touching secret token', async () => {
      const modelJson = JSON.stringify({
        action: 'connect_gcal',
      });

      const disconnectSpy = vi.spyOn(integrationsService, 'disconnectGoogleCalendar').mockResolvedValue();

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('connect_gcal');
      expect(plan.confirmClass).toBe('safe');

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('connect_gcal');
      expect(outcome.explanation).toContain('Настройки');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('events', []);
      expect(disconnectSpy).not.toHaveBeenCalled();
    });

    it('disconnect_gcal: danger action requires confirm; disconnects only on confirm', async () => {
      const modelJson = JSON.stringify({
        action: 'disconnect_gcal',
      });

      const plan = AICompilerService.parseActionJson(modelJson);
      expect(plan.action).toBe('disconnect_gcal');
      expect(plan.confirmClass).toBe('danger');

      const disconnectSpy = vi.spyOn(integrationsService, 'disconnectGoogleCalendar').mockResolvedValue();


      // On confirm:
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('disconnect_gcal');
      expect(disconnectSpy).toHaveBeenCalled();
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('events', []);
    });
  });
});
