import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AICompilerService,
  defaultKBSectionResolver,
  registerKBSectionResolver,
  resolveKBSection,
} from '../aiCompiler';
import { TimerService } from '../timer';
import * as focusAudio from '../focusAudio';
import * as recorderService from '../recorder';
import * as recordingsService from '../recordings';
import * as transcribeService from '../transcribe';
import * as sttService from '../stt';
import * as translateService from '../translate';
import * as translatePresetsService from '../translatePresets';
import * as translateRulesService from '../translateRules';
import * as billingService from '../billing';
import * as setupExportService from '../setupExport';
import { StoreService } from '../store';
import { I18nService } from '../i18n';
import { AIGateway } from '../aiGateway';
import * as appEvents from '../appEvents';

describe('AICompilerService Domain Tools Wave 2 & KB Router', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    StoreService.resetCache();
    registerKBSectionResolver(defaultKBSectionResolver);
    vi.spyOn(appEvents, 'emitDataChanged').mockImplementation(() => {});
  });

  // ==========================================
  // 1. Timer, Pomodoro & Focus (R01)
  // ==========================================
  describe('domain-timer-focus', () => {
    it('start_timer: parses durationSeconds/label and starts timer', async () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'start_timer',
          durationSeconds: 1800,
          label: 'Глубокая работа',
        }),
      );
      expect(plan.action).toBe('start_timer');
      expect(plan.confirmClass).toBe('safe');
      if (plan.action === 'start_timer') {
        expect(plan.durationSeconds).toBe(1800);
        expect(plan.label).toBe('Глубокая работа');
      }

      const modeSpy = vi.spyOn(TimerService, 'setMode').mockResolvedValue();
      const durSpy = vi.spyOn(TimerService, 'setDuration').mockResolvedValue();
      const startSpy = vi.spyOn(TimerService, 'start').mockResolvedValue();

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('start_timer');
      expect(modeSpy).toHaveBeenCalledWith('pomodoro');
      expect(durSpy).toHaveBeenCalledWith(30);
      expect(startSpy).toHaveBeenCalledTimes(1);
    });

    it('pause_timer & reset_timer: parses safe actions and calls TimerService', async () => {
      const pausePlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'pause_timer' }));
      expect(pausePlan.action).toBe('pause_timer');
      expect(pausePlan.confirmClass).toBe('safe');

      const pauseSpy = vi.spyOn(TimerService, 'pause').mockResolvedValue();
      const pauseOut = await AICompilerService.executeAction(pausePlan);
      expect(pauseOut.action).toBe('pause_timer');
      expect(pauseSpy).toHaveBeenCalledTimes(1);

      const resetPlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'reset_timer' }));
      expect(resetPlan.action).toBe('reset_timer');
      expect(resetPlan.confirmClass).toBe('safe');

      const resetSpy = vi.spyOn(TimerService, 'reset').mockResolvedValue();
      const resetOut = await AICompilerService.executeAction(resetPlan);
      expect(resetOut.action).toBe('reset_timer');
      expect(resetSpy).toHaveBeenCalledTimes(1);
    });

    it('start_stopwatch & stop_stopwatch: switches mode and controls stopwatch', async () => {
      const startPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'start_stopwatch', label: 'Спринт' }),
      );
      expect(startPlan.action).toBe('start_stopwatch');
      expect(startPlan.confirmClass).toBe('safe');

      const modeSpy = vi.spyOn(TimerService, 'setMode').mockResolvedValue();
      const startSpy = vi.spyOn(TimerService, 'start').mockResolvedValue();
      const pauseSpy = vi.spyOn(TimerService, 'pause').mockResolvedValue();

      const out1 = await AICompilerService.executeAction(startPlan);
      expect(out1.action).toBe('start_stopwatch');
      expect(modeSpy).toHaveBeenCalledWith('stopwatch');
      expect(startSpy).toHaveBeenCalledTimes(1);

      const stopPlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'stop_stopwatch' }));
      expect(stopPlan.action).toBe('stop_stopwatch');
      expect(stopPlan.confirmClass).toBe('safe');

      const out2 = await AICompilerService.executeAction(stopPlan);
      expect(out2.action).toBe('stop_stopwatch');
      expect(pauseSpy).toHaveBeenCalledTimes(1);
    });

    it('start_pomodoro: parses workMinutes/breakMinutes and configures Pomodoro session', async () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'start_pomodoro',
          workMinutes: 45,
          breakMinutes: 10,
        }),
      );
      expect(plan.action).toBe('start_pomodoro');
      expect(plan.confirmClass).toBe('safe');
      if (plan.action === 'start_pomodoro') {
        expect(plan.workMinutes).toBe(45);
        expect(plan.breakMinutes).toBe(10);
      }

      const modeSpy = vi.spyOn(TimerService, 'setMode').mockResolvedValue();
      const settingsSpy = vi.spyOn(TimerService, 'setPomodoroSettings').mockResolvedValue();
      const durSpy = vi.spyOn(TimerService, 'setDuration').mockResolvedValue();
      const startSpy = vi.spyOn(TimerService, 'start').mockResolvedValue();

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('start_pomodoro');
      expect(modeSpy).toHaveBeenCalledWith('pomodoro');
      expect(settingsSpy).toHaveBeenCalledWith(45, 10, 15, false);
      expect(durSpy).toHaveBeenCalledWith(45);
      expect(startSpy).toHaveBeenCalledTimes(1);
    });

    it('switch_focus_sound: parses sound and calls startFocusAudio / stopFocusAudio', async () => {
      const startAudioSpy = vi.spyOn(focusAudio, 'startFocusAudio').mockImplementation(() => {});
      const stopAudioSpy = vi.spyOn(focusAudio, 'stopFocusAudio').mockImplementation(() => {});

      const rainPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'switch_focus_sound', sound: 'rain' }),
      );
      expect(rainPlan.action).toBe('switch_focus_sound');
      expect(rainPlan.confirmClass).toBe('safe');

      const outRain = await AICompilerService.executeAction(rainPlan);
      expect(outRain.action).toBe('switch_focus_sound');
      expect(startAudioSpy).toHaveBeenCalledWith('rain');

      const nonePlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'switch_focus_sound', sound: 'none' }),
      );
      const outNone = await AICompilerService.executeAction(nonePlan);
      expect(outNone.action).toBe('switch_focus_sound');
      expect(stopAudioSpy).toHaveBeenCalled();
    });
  });

  // ==========================================
  // 2. Recordings, STT & Transcribe (R01, R04, R09)
  // ==========================================
  describe('domain-recordings-stt', () => {
    it('start_recording & stop_recording: starts and stops media recording', async () => {
      const startPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'start_recording', mode: 'screen' }),
      );
      expect(startPlan.action).toBe('start_recording');
      expect(startPlan.confirmClass).toBe('safe');

      const recStartSpy = vi
        .spyOn(recorderService, 'startRecording')
        .mockResolvedValue({ path: '/tmp/rec.mp4', kind: 'screen' });

      const outStart = await AICompilerService.executeAction(startPlan);
      expect(outStart.action).toBe('start_recording');
      expect(recStartSpy).toHaveBeenCalledWith({ kind: 'screen' });

      const stopPlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'stop_recording' }));
      expect(stopPlan.action).toBe('stop_recording');
      expect(stopPlan.confirmClass).toBe('safe');

      vi.spyOn(recorderService, 'stopRecording').mockResolvedValue({
        path: '/tmp/rec.wav',
        duration_sec: 42,
        bytes: 12345,
      });
      const saveRecSpy = vi.spyOn(recordingsService, 'saveRecording').mockResolvedValue({
        id: 'rec-saved-1',
        title: 'Audio Recording',
        kind: 'audio',
        file_path: '/tmp/rec.wav',
        duration_sec: 42,
        transcript: null,
        transcript_status: 'none',
        updated_at: '2026-10-11T10:00:00Z',
      });

      const outStop = await AICompilerService.executeAction(stopPlan);
      expect(outStop.action).toBe('stop_recording');
      expect(saveRecSpy).toHaveBeenCalled();
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('recordings', ['rec-saved-1']);
    });

    it('transcribe_recording: transcribes recording and returns text in answer', async () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'transcribe_recording',
          recordingId: 'rec-123',
          model: 'small',
        }),
      );
      expect(plan.action).toBe('transcribe_recording');
      expect(plan.confirmClass).toBe('safe');

      const transcribeSpy = vi
        .spyOn(transcribeService, 'transcribeRecording')
        .mockResolvedValue({ text: 'Расшифрованный текст встречи' });

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('transcribe_recording');
      expect(transcribeSpy).toHaveBeenCalledWith('rec-123');
      expect(outcome.answer).toBe('Расшифрованный текст встречи');
      expect(appEvents.emitDataChanged).toHaveBeenCalledWith('recordings', ['rec-123']);
    });

    it('download_stt_model: parses safe action and downloads model', async () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'download_stt_model', modelId: 'small' }),
      );
      expect(plan.action).toBe('download_stt_model');
      expect(plan.confirmClass).toBe('safe');

      const dlSpy = vi.spyOn(sttService, 'downloadModel').mockResolvedValue();
      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('download_stt_model');
      expect(dlSpy).toHaveBeenCalledWith('small');
    });

    it('delete_recording & delete_stt_model: danger actions require confirm before calling services', async () => {
      const delRecPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_recording', recordingId: 'rec-del-9' }),
      );
      expect(delRecPlan.action).toBe('delete_recording');
      expect(delRecPlan.confirmClass).toBe('danger');

      const delRecSpy = vi.spyOn(recordingsService, 'deleteRecording').mockResolvedValue();

      const outRec = await AICompilerService.executeAction(delRecPlan);
      expect(outRec.action).toBe('delete_recording');
      expect(delRecSpy).toHaveBeenCalledWith('rec-del-9');

      const delModelPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_stt_model', modelId: 'large-v3' }),
      );
      expect(delModelPlan.action).toBe('delete_stt_model');
      expect(delModelPlan.confirmClass).toBe('danger');

      const delModelSpy = vi.spyOn(sttService, 'deleteModel').mockResolvedValue();

      const outModel = await AICompilerService.executeAction(delModelPlan);
      expect(outModel.action).toBe('delete_stt_model');
      expect(delModelSpy).toHaveBeenCalledWith('large-v3');
    });
  });

  // ==========================================
  // 3. Translation (R01, R04)
  // ==========================================
  describe('domain-translate', () => {
    it('translate_text: translates text and places result into answer', async () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'translate_text',
          text: 'Привет, мир!',
          targetLang: 'es',
          preset: 'casual',
        }),
      );
      expect(plan.action).toBe('translate_text');
      expect(plan.confirmClass).toBe('safe');

      const trSpy = vi
        .spyOn(translateService, 'translateText')
        .mockResolvedValue({ translated_text: '¡Hola, mundo!' });

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('translate_text');
      expect(trSpy).toHaveBeenCalledWith('Привет, мир!', { source: 'auto', target: 'es' });
      expect(outcome.answer).toBe('¡Hola, mundo!');
    });

    it('save_translate_preset & save_glossary_entry: saves preset and glossary rule', async () => {
      const presetPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'save_translate_preset',
          name: 'Деловой',
          tone: 'formal',
          targetLang: 'en',
        }),
      );
      expect(presetPlan.action).toBe('save_translate_preset');
      expect(presetPlan.confirmClass).toBe('safe');

      const createPresetSpy = vi.spyOn(translatePresetsService, 'createPreset').mockResolvedValue({
        id: 'formal-preset',
        name: 'Деловой',
        base_url: '',
        model: 'formal',
        is_primary: false,
      });

      const outPreset = await AICompilerService.executeAction(presetPlan);
      expect(outPreset.action).toBe('save_translate_preset');
      expect(createPresetSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Деловой', model: 'formal' }),
      );

      const glossaryPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'save_glossary_entry',
          sourceTerm: 'Vault',
          targetTerm: 'Хранилище',
          langPair: 'en-ru',
        }),
      );
      expect(glossaryPlan.action).toBe('save_glossary_entry');
      expect(glossaryPlan.confirmClass).toBe('safe');

      const ruleSpy = vi.spyOn(translateRulesService, 'addTranslateRule').mockResolvedValue({
        id: 'rule-1',
        find: 'Vault',
        replace: 'Хранилище',
        enabled: true,
      });

      const outGlossary = await AICompilerService.executeAction(glossaryPlan);
      expect(outGlossary.action).toBe('save_glossary_entry');
      expect(ruleSpy).toHaveBeenCalledWith({
        find: 'Vault',
        replace: 'Хранилище',
        enabled: true,
      });
    });

    it('delete_translate_preset: danger action requires confirm before calling deletePreset', async () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_translate_preset', presetId: 'secondary-alt' }),
      );
      expect(plan.action).toBe('delete_translate_preset');
      expect(plan.confirmClass).toBe('danger');

      const delSpy = vi.spyOn(translatePresetsService, 'deletePreset').mockResolvedValue();

      const outcome = await AICompilerService.executeAction(plan);
      expect(outcome.action).toBe('delete_translate_preset');
      expect(delSpy).toHaveBeenCalledWith('secondary-alt');
    });
  });

  // ==========================================
  // 4. Billing & Time Tracking (R01, R04, R10)
  // ==========================================
  describe('domain-billing', () => {
    it('create_client, create_project, update_project: manages clients and projects', async () => {
      const clientPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'create_client',
          name: 'Acme Corp',
          email: 'billing@acme.com',
          currency: 'USD',
        }),
      );
      expect(clientPlan.action).toBe('create_client');
      expect(clientPlan.confirmClass).toBe('safe');

      const addClientSpy = vi.spyOn(billingService, 'addClient').mockResolvedValue({
        id: 'cli-1',
        name: 'Acme Corp',
        email: 'billing@acme.com',
        note: 'Currency: USD',
        updated_at: '2026-10-11T10:00:00Z',
        deleted_at: null,
      });

      const outClient = await AICompilerService.executeAction(clientPlan);
      expect(outClient.action).toBe('create_client');
      expect(addClientSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Acme Corp', email: 'billing@acme.com' }),
      );

      const projPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'create_project',
          clientId: 'cli-1',
          name: 'Редизайн сайта',
          hourlyRate: 85,
        }),
      );
      expect(projPlan.action).toBe('create_project');
      expect(projPlan.confirmClass).toBe('safe');

      const addProjSpy = vi.spyOn(billingService, 'addProject').mockResolvedValue({
        id: 'prj-1',
        client_id: 'cli-1',
        name: 'Редизайн сайта',
        rate_cents: 8500,
        currency: 'EUR',
        color: null,
        archived: 0,
        updated_at: '2026-10-11T10:00:00Z',
        deleted_at: null,
      });

      const outProj = await AICompilerService.executeAction(projPlan);
      expect(outProj.action).toBe('create_project');
      expect(addProjSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Редизайн сайта', clientId: 'cli-1', rateCents: 8500 }),
      );

      const updProjPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'update_project',
          projectId: 'prj-1',
          name: 'Редизайн v2',
          hourlyRate: 95,
        }),
      );
      const updProjSpy = vi.spyOn(billingService, 'updateProject').mockResolvedValue({
        id: 'prj-1',
        client_id: 'cli-1',
        name: 'Редизайн v2',
        rate_cents: 9500,
        currency: 'EUR',
        color: null,
        archived: 0,
        updated_at: '2026-10-11T10:05:00Z',
        deleted_at: null,
      });

      const outUpdProj = await AICompilerService.executeAction(updProjPlan);
      expect(outUpdProj.action).toBe('update_project');
      expect(updProjSpy).toHaveBeenCalledWith('prj-1', { name: 'Редизайн v2', rateCents: 9500 });
    });

    it('create_time_entry, update_time_entry, generate_invoice: logs time and creates invoice', async () => {
      const addEntryPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'create_time_entry',
          projectId: 'prj-1',
          durationMinutes: 150,
          description: 'Верстка главной страницы',
        }),
      );
      expect(addEntryPlan.action).toBe('create_time_entry');
      expect(addEntryPlan.confirmClass).toBe('safe');

      const addEntrySpy = vi.spyOn(billingService, 'addTimeEntry').mockResolvedValue('te-1');
      const outAdd = await AICompilerService.executeAction(addEntryPlan);
      expect(outAdd.action).toBe('create_time_entry');
      expect(addEntrySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'prj-1',
          seconds: 9000,
          note: 'Верстка главной страницы',
        }),
      );

      const updEntryPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'update_time_entry',
          entryId: 'te-1',
          durationMinutes: 180,
          description: 'Верстка + адаптив',
        }),
      );
      const updEntrySpy = vi.spyOn(billingService, 'updateTimeEntry').mockResolvedValue();
      const outUpd = await AICompilerService.executeAction(updEntryPlan);
      expect(outUpd.action).toBe('update_time_entry');
      expect(updEntrySpy).toHaveBeenCalledWith('te-1', {
        seconds: 10800,
        note: 'Верстка + адаптив',
      });

      const invPlan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'generate_invoice',
          clientId: 'cli-1',
          entryIds: ['te-1'],
        }),
      );
      expect(invPlan.action).toBe('generate_invoice');
      expect(invPlan.confirmClass).toBe('safe');

      const invWeekSpy = vi.spyOn(billingService, 'invoiceFromWeek').mockResolvedValue({
        lines: [],
        totalCents: 15000,
        currency: 'EUR',
        paymentUrl: null,
        invoiceRef: 'INV-2026-001',
      });
      const markSpy = vi.spyOn(billingService, 'markInvoiced').mockResolvedValue();

      const outInv = await AICompilerService.executeAction(invPlan);
      expect(outInv.action).toBe('generate_invoice');
      expect(invWeekSpy).toHaveBeenCalled();
      expect(markSpy).toHaveBeenCalledWith(['te-1'], 'INV-2026-001');
    });

    it('delete_project, delete_time_entry, delete_client: danger classification and execution', async () => {
      const delProjPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_project', projectId: 'prj-del' }),
      );
      expect(delProjPlan.confirmClass).toBe('danger');
      const delProjSpy = vi.spyOn(billingService, 'deleteProject').mockResolvedValue();
      await AICompilerService.executeAction(delProjPlan);
      expect(delProjSpy).toHaveBeenCalledWith('prj-del');

      const delEntryPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_time_entry', entryId: 'te-del' }),
      );
      expect(delEntryPlan.confirmClass).toBe('danger');
      const delEntrySpy = vi.spyOn(billingService, 'deleteTimeEntry').mockResolvedValue();
      await AICompilerService.executeAction(delEntryPlan);
      expect(delEntrySpy).toHaveBeenCalledWith('te-del');

      const delClientPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_client', clientId: 'cli-del' }),
      );
      expect(delClientPlan.confirmClass).toBe('danger');
      const delClientSpy = vi.spyOn(billingService, 'deleteClient').mockResolvedValue();
      await AICompilerService.executeAction(delClientPlan);
      expect(delClientSpy).toHaveBeenCalledWith('cli-del');

      const delInvPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'delete_invoice', invoiceId: 'INV-001' }),
      );
      // No delete_invoice action exists (immutable exports): routes to answer-refusal, never noop/echo.
      expect(delInvPlan.action).toBe('answer');
      expect(delInvPlan.answer).toMatch(/нельзя|immutable/i);
    });
  });

  // ==========================================
  // 5. Backup & Export (R01, R04, R08)
  // ==========================================
  describe('domain-backup-export', () => {
    it('create_backup, list_backups, export_setup: creates backup, lists it, and exports setup', async () => {
      const exportJsonSpy = vi
        .spyOn(StoreService, 'exportJson')
        .mockResolvedValue(JSON.stringify({ schemaVersion: 1, alarms: [], tasks: [], notes: [] }));

      const createPlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'create_backup' }));
      expect(createPlan.action).toBe('create_backup');
      expect(createPlan.confirmClass).toBe('safe');

      const outCreate = await AICompilerService.executeAction(createPlan);
      expect(outCreate.action).toBe('create_backup');
      expect(exportJsonSpy).toHaveBeenCalledTimes(1);
      const createdId = outCreate.answer!;
      expect(createdId).toMatch(/^backup-\d+$/);

      const listPlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'list_backups' }));
      expect(listPlan.action).toBe('list_backups');
      expect(listPlan.confirmClass).toBe('safe');

      const outList = await AICompilerService.executeAction(listPlan);
      expect(outList.action).toBe('list_backups');
      expect(outList.explanation).toContain(createdId);

      const exportSetupSpy = vi
        .spyOn(setupExportService, 'exportSetupToFile')
        .mockResolvedValue('C:\\Users\\User\\Documents\\tempo-setup.json');

      const exportPlan = AICompilerService.parseActionJson(JSON.stringify({ action: 'export_setup' }));
      expect(exportPlan.action).toBe('export_setup');
      expect(exportPlan.confirmClass).toBe('safe');

      const outExport = await AICompilerService.executeAction(exportPlan);
      expect(outExport.action).toBe('export_setup');
      expect(exportSetupSpy).toHaveBeenCalledTimes(1);
      expect(outExport.answer).toBe('C:\\Users\\User\\Documents\\tempo-setup.json');
    });

    it('restore_backup: danger classification, rejects raw filesystem paths, and restores valid backupId', async () => {
      const importSpy = vi.spyOn(StoreService, 'importJson').mockResolvedValue(StoreService.snapshot());

      // 1. Raw Windows path -> rejected
      const rawWinPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'restore_backup', backupId: 'C:\\Users\\Admin\\backup.json' }),
      );
      expect(rawWinPlan.action).toBe('restore_backup');
      expect(rawWinPlan.confirmClass).toBe('danger');

      const outRawWin = await AICompilerService.executeAction(rawWinPlan);
      expect(outRawWin.error).toBeDefined();
      expect(importSpy).not.toHaveBeenCalled();

      // 2. Raw POSIX path -> rejected
      const rawPosixPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'restore_backup', backupId: '/tmp/my-backup.json' }),
      );
      const outRawPosix = await AICompilerService.executeAction(rawPosixPlan);
      expect(outRawPosix.error).toBeDefined();
      expect(importSpy).not.toHaveBeenCalled();

      // 3. Valid backupId from create_backup / list_backups -> succeeds
      vi.spyOn(StoreService, 'exportJson').mockResolvedValue(
        JSON.stringify({ schemaVersion: 1, alarms: [], tasks: [], notes: [] }),
      );
      const created = await AICompilerService.executeAction(
        AICompilerService.parseActionJson(JSON.stringify({ action: 'create_backup' })),
      );
      const validBackupId = created.answer!;

      const validPlan = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'restore_backup', backupId: validBackupId }),
      );
      const outValid = await AICompilerService.executeAction(validPlan);
      expect(outValid.error).toBeUndefined();
      expect(importSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ==========================================
  // 6. Theme & Shell Navigation (R01)
  // ==========================================
  describe('domain-theme-nav', () => {
    it('navigate_to_screen: validates screenId against App screens and dispatches tempo:navigate', async () => {
      const events: string[] = [];
      const handler = (e: Event) => {
        events.push((e as CustomEvent<string>).detail);
      };
      window.addEventListener('tempo:navigate', handler);

      try {
        const validPlan = AICompilerService.parseActionJson(
          JSON.stringify({ action: 'navigate_to_screen', screenId: 'notes' }),
        );
        expect(validPlan.action).toBe('navigate_to_screen');
        expect(validPlan.confirmClass).toBe('safe');

        const outValid = await AICompilerService.executeAction(validPlan);
        expect(outValid.error).toBeUndefined();
        expect(outValid.value).toBe('notes');
        expect(events).toEqual(['notes']);

        // Removed screens must be neither proposed as valid nor attempted.
        for (const removed of ['calendar', 'tasks', 'day', 'lists', 'non_existent_screen']) {
          const plan = AICompilerService.parseActionJson(
            JSON.stringify({ action: 'navigate_to_screen', screenId: removed }),
          );
          const out = await AICompilerService.executeAction(plan);
          expect(out.error).toBeDefined();
          expect(out.expected).toContain('dashboard');
          expect(out.expected).not.toContain(removed);
        }
        expect(events).toEqual(['notes']);
      } finally {
        window.removeEventListener('tempo:navigate', handler);
      }
    });
  });

  // ==========================================
  // 7. Knowledge Base Topic Router (R07)
  // ==========================================
  describe('kb-topic-router', () => {
    it('routes topic queries to matching RU and EN markdown sections', async () => {
      vi.spyOn(I18nService, 'getLang').mockReturnValue('ru');

      // 1. alarms
      expect(await resolveKBSection('Как отложить будильник (snooze) при звонке?')).toContain('Будильники');
      // 2. tasks_lists
      expect(await resolveKBSection('Как задать приоритет и подзадачи в списке задач?')).toContain('Задачи');
      // 3. notes_vault
      expect(await resolveKBSection('Как связать две заметки между собой через вики-ссылки?')).toContain('[[');
      // 4. pomodoro_focus
      expect(await resolveKBSection('Как работает режим фокуса и можно ли поменять длительность перерыва?')).toContain('Помодоро');
      // 5. recordings_stt
      expect(await resolveKBSection('Как настроить локальную модель Whisper и распознавать голос без интернета?')).toContain('Whisper');
      // 6. translator
      expect(await resolveKBSection('Как пользоваться экранным OCR в переводчике?')).toContain('Переводчик');
      // 7. billing
      expect(await resolveKBSection('Как сформировать счёт (инвойс) по табелю в биллинге?')).toContain('Биллинг');
      // 8. calendar_events
      expect(await resolveKBSection('Как работает сетка календаря и событие на весь день?')).toContain('Календарь');
      // 9. settings_backup
      expect(await resolveKBSection('Где вставить ключ OpenAI?')).toContain('Settings → AI');
      // Switch language to EN
      vi.spyOn(I18nService, 'getLang').mockReturnValue('en');
      const enSettings = await resolveKBSection('How do I change the data folder and configure sync?');
      expect(enSettings).not.toBeNull();
      expect(enSettings).toContain('Settings → Storage/Sync');
    });

    it('returns null for non-help commands and unrelated questions', async () => {
      const cmdResult = await resolveKBSection('Создай задачу купить хлеб');
      expect(cmdResult).toBeNull();

      const unrelatedResult = await resolveKBSection('Какая сегодня погода в Антарктиде?');
      expect(unrelatedResult).toBeNull();
    });

    it('enforces <= 2KB (2048 chars) cap with truncation marker', async () => {
      const hugeDoc = '# Huge Section\n' + 'A'.repeat(3500);
      registerKBSectionResolver(() => hugeDoc);

      const resolved = await resolveKBSection('любой вопрос');
      expect(resolved).not.toBeNull();
      expect(resolved!.length).toBeLessThanOrEqual(2048);
      expect(resolved).toContain('... [TRUNCATED]');
    });

    it('injects matching KB section into system prompt during compileIntent', async () => {
      vi.spyOn(I18nService, 'getLang').mockReturnValue('ru');
      vi.spyOn(AIGateway, 'hasKey').mockResolvedValue(true);
      const genSpy = vi.spyOn(AIGateway, 'generateCompletion').mockResolvedValue(
        JSON.stringify({
          action: 'answer',
          text: 'Используйте синтаксис [[Название заметки]] для связывания заметок.',
        }),
      );

      const plan = await AICompilerService.compileIntent('Как связать две заметки между собой?', {
        apiKey: 'sk-test',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
      });

      expect(plan.action).toBe('answer');
      expect(genSpy).toHaveBeenCalledTimes(1);
      const systemPromptArg = genSpy.mock.calls[0][0];
      expect(systemPromptArg).toContain('Справочный раздел базы знаний:');
      expect(systemPromptArg).toContain('[[Название заметки]]');
    });

    it('compiles local navigation commands like "открой панель STT" deterministically', async () => {
      const plan = AICompilerService.compileLocalIntent('открой панель STT');
      expect(plan.action).toBe('navigate_to_screen');
      if (plan.action === 'navigate_to_screen') {
        expect(plan.screenId).toBe('stt');
      }

      const dispatched: string[] = [];
      const handler = (e: Event) => dispatched.push((e as CustomEvent<string>).detail);
      window.addEventListener('tempo:navigate', handler);
      try {
        const outcome = await AICompilerService.executeAction(plan);
        expect(outcome.error).toBeUndefined();
        expect(dispatched).toEqual(['stt']);
      } finally {
        window.removeEventListener('tempo:navigate', handler);
      }

      const notesPlan = AICompilerService.compileLocalIntent('перейди в заметки');
      expect(notesPlan.action).toBe('navigate_to_screen');
      if (notesPlan.action === 'navigate_to_screen') {
        expect(notesPlan.screenId).toBe('notes');
      }
    });
  });
});
