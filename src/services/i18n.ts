import { StoreService } from './store';

export type Language = 'ru' | 'en';

export interface Translations {
  // Existing keys
  tabAlarms: string;
  tabTasks: string;
  tabDashboard: string;
  tabSettings: string;
  assistantPrompt: string;
  quickAddAlarm: string;
  quickAddTask: string;
  voiceActionFailed: string;
  networkError: string;
  noSpeechDetected: string;
  unrecognizedCommand: string;
  soundPreviewFailed: string;
  // Alarms MVP
  alarmsTitle: string;
  alarmsNew: string;
  alarmsEmpty: string;
  alarmsNext: string;
  alarmsRepeatOnce: string;
  alarmsRepeatDaily: string;
  alarmsRepeatDays: string;
  alarmsRepeatDate: string;
  alarmsRepeatInterval: string;
  alarmsDate: string;
  alarmsTime: string;
  alarmsLabel: string;
  alarmsLabelPlaceholder: string;
  alarmsIntervalEvery: string;
  alarmsIntervalMinutes: string;
  alarmsIntervalHours: string;
  alarmsWindowFrom: string;
  alarmsWindowTo: string;
  alarmsEnabled: string;
  alarmsDisabled: string;
  alarmsDelete: string;
  alarmsSave: string;
  alarmsCancel: string;
  alarmsToday: string;
  alarmsTomorrow: string;
  alarmsNever: string;
  aiAlarmsPreviewTitle: string;
  aiAlarmsConfirm: string;
  aiAlarmsCancel: string;
  aiAlarmsCreated: string;
  aiAlarmsNone: string;
  alarmsNote: string;
  alarmsNotePlaceholder: string;
  alarmsSnooze: string;
  alarmsSound: string;
  alarmsSectionUpcoming: string;
  alarmsSectionAll: string;
  alarmsSkipped: string;
  alarmsNextAt: string;

  // New shell - navigation / sidebar
  navDashboard: string;
  navAlarms: string;
  navTasks: string;
  navNotes: string;
  sidebarAlarms: string;
  sidebarTasks: string;
  statsEmptyTitle: string;
  statsEmptyBody: string;
  statsEmptyHint: string;
  statsTitle: string;
  statsSubtitle: string;
  statsPeriodDay: string;
  statsPeriodWeek: string;
  statsFocusDays: string;
  statsFocusWeeks: string;
  statsTotalDays: string;
  statsTotalWeeks: string;
  statsPomodoros: string;
  statsCompletedSessions: string;
  statsStreak: string;
  statsDaysShort: string;
  statsTasksCard: string;
  statsFocusChart: string;
  statsHeatmap: string;
  statsHeatLess: string;
  statsHeatMore: string;
  statsPeakHours: string;
  statsCompletedChart: string;
  statsTotalWord: string;
  statsBestStreak: string;
  statsDoneOfTotal: string;
  statsPeakAt: string;
  syncTitle: string;
  syncDisabled: string;
  syncSavePath: string;
  syncSharedFolder: string;
  syncSharedFolderPath: string;
  syncError: string;
  syncMediaFiles: string;
  syncBackgroundTitle: string;
  syncBackgroundDescription: string;
  syncBackgroundInterval: string;
  syncMethod: string;
  syncFolderPlaceholder: string;
  syncCancel: string;
  syncConfirmMedia: string;
  syncEnableMedia: string;
  syncDeviceIdFull: string;
  syncLastSync: string;
  syncNeverSynced: string;
  syncUnavailable: string;
  syncMediaWarning: string;
  syncDriveBlocked: string;
  syncDriveTitle: string;
  syncNow: string;
  syncChangesPending: string;
  syncOutcomeSent: string;
  syncOutcomeReceived: string;
  syncOutcomeApplied: string;
  syncOutcomeMediaCopied: string;
  syncOutcomeConflictSingle: string;
  syncOutcomeConflictPlural: string;
  syncConfirmMediaDescription: string;
  syncSelectAiModel: string;
  syncAiModelPlaceholder: string;
  syncApiKeyPlaceholderStored: string;
  syncApiKeyPlaceholderEmpty: string;
  settingsTitle: string;
  settingsSubtitle: string;
  settingsTimerFocus: string;
  settingsDefaultMode: string;
  settingsModePomodoro: string;
  settingsModeStopwatch: string;
  settingsBlockPreset: string;
  settingsEndSound: string;
  settingsSoundChime: string;
  settingsSoundBell: string;
  settingsSoundAlarm: string;
  settingsSoundDigital: string;
  settingsFocusMinutes: string;
  settingsShortBreak: string;
  settingsLongBreak: string;
  settingsLongBreakEvery: string;
  settingsFocusDurationAria: string;
  settingsShortBreakAria: string;
  settingsLongBreakAria: string;
  settingsLongBreakEveryAria: string;
  settingsAccent: string;
  settingsDynamicBackground: string;
  settingsDynamicBackgroundHint: string;
  settingsRollover: string;
  settingsRolloverHour: string;
  settingsRolloverHint: string;
  settingsTimeZone: string;
  settingsMedia: string;
  settingsMediaHint: string;
  settingsPruneMedia: string;
  settingsMediaUsed: string;
  settingsMediaLimit: string;
  settingsCategoriesTracked: string;
  settingsEnabled: string;
  settingsDisabled: string;
  settingsAutostart: string;
  settingsAutostartHint: string;
  settingsRecognitionStatus: string;
  settingsWhisperInstalled: string;
  settingsWhisperNotFound: string;
  settingsWhisperNotFoundHint: string;
  settingsStorageAndSystem: string;
  settingsStorageAndSystemHint: string;
  settingsDirectories: string;
  settingsDirModels: string;
  settingsDirEngine: string;
  settingsDirLogs: string;
  settingsOpenFolder: string;
  settingsPortableDesc: string;
  settingsCheckingUpdates: string;
  settingsLatestVersionInstalled: string;
  settingsCheckUpdateFailed: string;
  settingsCheckUpdateHint: string;
  settingsCheckUpdate: string;
  settingsCheckAgain: string;
  settingsChecking: string;
  settingsUpdatesTitle: string;
  settingsUpdatesSubtitle: string;
  settingsExternalAccountsUnlinked: string;
  settingsRemove: string;
  settingsAssistant: string;
  settingsApiKey: string;
  settingsApiKeyAria: string;
  settingsSaveKey: string;
  settingsSaving: string;
  settingsSaved: string;
  settingsKeyStored: string;
  settingsKeyHidden: string;
  settingsKeyOptionalHint: string;
  settingsBaseUrl: string;
  settingsBaseUrlAria: string;
  settingsModel: string;
  settingsModelAria: string;
  settingsAiTab: string;
  settingsFetchModels: string;
  settingsKeyMismatch: string;
  settingsFetchingModels: string;
  settingsModelsFetched: string;
  settingsCustomModelHint: string;
  settingsModelsFailed: string;
  settingsAlarmAudio: string;
  settingsAlarmSoundEnabled: string;
  settingsAlarmSoundDisabled: string;
  settingsAlarmVolume: string;
  settingsAlarmSoundProfile: string;
  settingsAlarmCustomFile: string;
  settingsAlarmCustomFileHint: string;
  settingsAlarmChooseFile: string;
  settingsAlarmResetToBuiltin: string;
  settingsAlarmCustomActiveHint: string;
  settingsAlarmPreview: string;
  settingsAlarmPreviewCustom: string;
  settingsAlarmClearCustom: string;
  settingsIntegrationsHint: string;
  settingsGoogleCalendar: string;
  settingsNotConnected: string;
  settingsConnected: string;
  settingsGoogleBlocked: string;
  settingsGoogleMissing: string;
  settingsGoogleAwaiting: string;
  settingsCalendarActive: string;
  settingsObsidianTitle: string;
  settingsObsidianHint: string;
  settingsObsidianExport: string;
  settingsObsidianExporting: string;
  settingsObsidianExportSuccess: string;
  settingsSpeech: string;
  settingsSpeechHint: string;
  settingsSpeechEnable: string;
  settingsSpeechEnableHint: string;
  settingsSpeechHotkey: string;
  settingsSpeechHotkeyPlaceholder: string;
  settingsSpeechHotkeyActive: string;
  settingsSpeechHotkeyBlocked: string;
  settingsSpeechHotkeySuspended: string;
  settingsSpeechGlobalHotkeys: string;
  settingsSpeechGlobalHotkeysHint: string;
  settingsSpeechCancelHotkey: string;
  settingsSpeechCancelHotkeyPlaceholder: string;
  settingsSpeechActivationMode: string;
  settingsSpeechActivationHoldOrToggle: string;
  settingsSpeechActivationHoldOrToggleDesc: string;
  settingsSpeechActivationPushToTalk: string;
  settingsSpeechActivationPushToTalkDesc: string;
  settingsSpeechActivationToggle: string;
  settingsSpeechActivationToggleDesc: string;
  settingsSpeechHoldThreshold: string;
  settingsSpeechHoldThresholdDesc: string;
  settingsSpeechTabModels: string;
  settingsSpeechTabPtt: string;
  settingsSpeechTabAudio: string;
  settingsSpeechTabDelivery: string;
  settingsSpeechTabFeedback: string;
  settingsSpeechTabLanguage: string;
  settingsSpeechTabHistory: string;
  settingsSpeechTabPostprocess: string;
  settingsSpeechTabAdvanced: string;
  settingsSpeechTabDebug: string;
  settingsSpeechModelsSearch: string;
  settingsSpeechModelsFilterAll: string;
  settingsSpeechModelsFilterInstalled: string;
  settingsSpeechModelsFilterRecommended: string;
  settingsSpeechModelsFilterLanguages: string;
  settingsSpeechModelsRescan: string;
  settingsSpeechModelsImport: string;
  settingsSpeechModelsOpenDir: string;
  settingsSpeechModelsFreeDisk: string;
  settingsSpeechModelActive: string;
  settingsSpeechModelUse: string;
  settingsSpeechModelDownload: string;
  settingsSpeechModelDownloading: string;
  settingsSpeechModelVerifying: string;
  settingsSpeechModelDelete: string;
  settingsSpeechModelDeleteConfirm: string;
  settingsSpeechModelCancelDownload: string;
  settingsSpeechModelSpeed: string;
  settingsSpeechModelAccuracy: string;
  settingsSpeechModelParameters: string;
  settingsSpeechModelQuant: string;
  settingsSpeechModelLanguages: string;
  settingsSpeechModelCustom: string;
  settingsSpeechModelEngine: string;
  settingsSpeechModelExtracting: string;
  settingsSpeechModelArchive: string;
  settingsSpeechModelUnavailable: string;
  settingsSpeechModelEngineUnsupported: string;
  settingsSpeechModelRussianBadge: string;
  settingsSpeechInputDevice: string;
  settingsSpeechInputDeviceDefault: string;
  settingsSpeechInputChannel: string;
  settingsSpeechInputChannelDefault: string;
  settingsSpeechVadBackend: string;
  settingsSpeechVadEnergy: string;
  settingsSpeechVadEarshot: string;
  settingsSpeechVadSilero: string;
  settingsSpeechVadSileroDesc: string;
  settingsSpeechVadSileroReady: string;
  settingsSpeechOverlayStyle: string;
  settingsSpeechOverlayStyleHint: string;
  settingsSpeechOverlayNone: string;
  settingsSpeechOverlayMinimal: string;
  settingsSpeechOverlayLive: string;
  settingsSpeechOverlayPosition: string;
  settingsSpeechOverlayBottom: string;
  settingsSpeechOverlayTop: string;
  settingsSpeechMuteWhileRecording: string;
  settingsSpeechMuteWhileRecordingHint: string;
  settingsSpeechOutputDevice: string;
  settingsSpeechOutputDefault: string;
  settingsSpeechCustomFillers: string;
  settingsSpeechCustomFillersHint: string;
  settingsSpeechCapitalizeSentences: string;
  settingsSpeechCapitalizeSentencesHint: string;
  settingsSpeechFixDoubleCapitals: string;
  settingsSpeechFixDoubleCapitalsHint: string;
  settingsSpeechPhraseExpansions: string;
  settingsSpeechPhraseExpansionsHint: string;
  settingsSpeechPhraseTrigger: string;
  settingsSpeechPhraseReplacement: string;
  settingsSpeechApplyInterviewVocab: string;
  settingsSpeechApplyInterviewVocabHint: string;
  settingsSpeechSharedVocab: string;
  settingsSpeechSharedVocabHint: string;
  settingsSpeechVocabWrong: string;
  settingsSpeechVocabRight: string;
  settingsSpeechChineseScript: string;
  settingsSpeechChineseScriptHint: string;
  settingsSpeechChineseAsTranscribed: string;
  settingsSpeechChineseSimplified: string;
  settingsSpeechChineseTraditional: string;
  settingsSpeechPreferredLanguages: string;
  settingsSpeechPreferredLanguagesHint: string;
  settingsSpeechUnloadTimeout: string;
  settingsSpeechUnloadNever: string;
  settingsSpeechUnloadImmediately: string;
  settingsSpeechUnloadMinutes: string;
  settingsSpeechUnloadHour: string;
  settingsSpeechCapabilityStreaming: string;
  settingsSpeechCapabilityTranslate: string;
  settingsSpeechVadSileroNeedsDownload: string;
  settingsSpeechVadSileroDownloadBtn: string;
  settingsSpeechVadSileroDownloading: string;
  settingsSpeechVadSileroCatalogHint: string;
  settingsSpeechVadFallbackNotice: string;
  settingsSpeechVadThreshold: string;
  settingsSpeechTestMic: string;
  settingsSpeechTestMicStop: string;
  settingsSpeechMicLevel: string;
  settingsSpeechDenoiseTitle: string;
  settingsSpeechDenoiseSubtitle: string;
  settingsSpeechDenoiseRnnoise: string;
  settingsSpeechDenoiseRnnoiseDesc: string;
  settingsSpeechDenoiseHighpass: string;
  settingsSpeechDenoiseHighpassDesc: string;
  settingsSpeechDenoiseHighpassHz: string;
  settingsSpeechDenoiseGate: string;
  settingsSpeechDenoiseGateDesc: string;
  settingsSpeechDenoiseGateDb: string;
  settingsSpeechDenoiseAgc: string;
  settingsSpeechDenoiseAgcDesc: string;
  settingsSpeechDenoiseAgcTargetDb: string;
  settingsSpeechModelsGroupRussian: string;
  settingsSpeechModelsGroupMultilingual: string;
  settingsSpeechModelsGroupEnglishOnly: string;
  settingsSpeechModelsGroupDownloaded: string;
  settingsSpeechModelsGroupAvailable: string;
  settingsSpeechModelLoaded: string;
  settingsSpeechModelsStreamingBadge: string;
  settingsSpeechModelsNoMatches: string;
  settingsSpeechPasteMethod: string;
  settingsSpeechPasteMethodCtrlV: string;
  settingsSpeechPasteMethodShiftInsert: string;
  settingsSpeechPasteMethodDirect: string;
  settingsSpeechClipboardBehavior: string;
  settingsSpeechClipboardRestore: string;
  settingsSpeechClipboardKeep: string;
  settingsSpeechPasteDelayBefore: string;
  settingsSpeechPasteDelayAfter: string;
  settingsSpeechAppendSpace: string;
  settingsSpeechAutoSubmit: string;
  settingsSpeechFeedbackEnabled: string;
  settingsSpeechFeedbackEnabledDesc: string;
  settingsSpeechFeedbackVolume: string;
  settingsSpeechSoundTheme: string;
  settingsSpeechSoundThemeDefault: string;
  settingsSpeechSoundThemeSoft: string;
  settingsSpeechSoundThemeMechanical: string;
  settingsSpeechPlayTestStart: string;
  settingsSpeechPlayTestStop: string;
  settingsSpeechLanguage: string;
  settingsSpeechLanguageAuto: string;
  settingsSpeechTranslateToEnglish: string;
  settingsSpeechTranslateToEnglishDesc: string;
  settingsSpeechCustomWords: string;
  settingsSpeechCustomWordsPlaceholder: string;
  settingsSpeechCustomWordsDesc: string;
  settingsSpeechRemoveFillerWords: string;
  settingsSpeechRemoveFillerWordsDesc: string;
  settingsSpeechHistoryEnabled: string;
  settingsSpeechHistoryLimit: string;
  settingsSpeechHistoryRetention: string;
  settingsSpeechHistoryRetentionDays: string;
  settingsSpeechHistoryRetentionForever: string;
  settingsSpeechHistoryClear: string;
  settingsSpeechHistoryClearConfirm: string;
  settingsSpeechHistoryEmpty: string;
  settingsSpeechHistorySearch: string;
  settingsSpeechHistoryCopy: string;
  settingsSpeechHistoryCopied: string;
  settingsSpeechHistoryRetry: string;
  settingsSpeechHistoryDelete: string;
  settingsSpeechHistorySave: string;
  settingsSpeechHistoryUnsave: string;
  settingsSpeechHistoryPlay: string;
  settingsSpeechHistoryDuration: string;
  settingsSpeechPostprocessEnabled: string;
  settingsSpeechPostprocessDesc: string;
  settingsSpeechPostprocessPrompt: string;
  settingsSpeechPostprocessPromptPlaceholder: string;
  settingsSpeechPostprocessTest: string;
  settingsSpeechPostprocessTestInput: string;
  settingsSpeechPostprocessTestRun: string;
  settingsSpeechPostprocessTestResult: string;
  settingsSpeechOnboardingTitle: string;
  settingsSpeechOnboardingSubtitle: string;
  settingsSpeechOnboardingStep1: string;
  settingsSpeechOnboardingStep2: string;
  settingsSpeechOnboardingStep3: string;
  settingsSpeechOnboardingStep4: string;
  settingsSpeechOnboardingNext: string;
  settingsSpeechOnboardingBack: string;
  settingsSpeechOnboardingFinish: string;
  settingsSpeechOnboardingSkip: string;
  settingsSpeechOnboardingStartTest: string;
  settingsSpeechDebugTitle: string;
  settingsSpeechDebugPaths: string;
  settingsSpeechDebugModelsDir: string;
  settingsSpeechDebugState: string;
  settingsSpeechDebugLastErrors: string;
  settingsSpeechDebugNoErrors: string;
  settingsSpeechDebugRerunOnboarding: string;
  settingsSpeechAdvancedTitle: string;
  settingsSpeechAccelerator: string;
  settingsSpeechAcceleratorDesc: string;
  settingsSpeechAcceleratorAuto: string;
  settingsSpeechAcceleratorCpu: string;
  settingsSpeechAcceleratorNoGpu: string;
  settingsSpeechAcceleratorMissing: string;
  settingsSpeechModelUnload: string;
  settingsSpeechModelUnloadDesc: string;
  settingsSpeechModelUnloadNever: string;
  settingsSpeechModelUnload2Min: string;
  settingsSpeechModelUnload5Min: string;
  settingsSpeechModelUnload10Min: string;
  settingsSpeechModelUnload15Min: string;
  dictationIndicatorRecording: string;
  dictationIndicatorTranscribing: string;
  dictationIndicatorCancel: string;
  dictationIndicatorStop: string;
  settingsWhisperModel: string;
  settingsWhisperTiny: string;
  settingsWhisperBase: string;
  settingsWhisperSmall: string;
  settingsWhisperHint: string;
  sttErrorNoModel: string;
  sttErrorNoMic: string;
  sttErrorCloudRefused: string;
  sttErrorInjectionFailed: string;
  sttErrorNetwork: string;
  sttErrorDiskSpace: string;
  sttErrorModelVerifyFailed: string;
  sttErrorHotkeyInvalid: string;
  sttErrorHotkeyTaken: string;
  sttErrorNoDevice: string;
  sttErrorImportFailed: string;
  sttErrorPostprocessFailed: string;
  sttNoticeHotkeyError: string;
  sttNoticeHotkeyErrorWithReason: string;
  sttNoticeVadFallback: string;
  sttNoticeVadFallbackWithReason: string;
  sttNoticeModelFailed: string;
  sttNoticeModelFailedWithReason: string;
  sttNoticeDismiss: string;
  sttCopiedToClipboard: string;
  sttInsertedIntoWindow: string;
  recTranscribe: string;
  recTranscribeAll: string;
  recTranscript: string;
  recTranscriptPending: string;
  recTranscriptFailed: string;
  recTranscriptDone: string;
  sttEngineLocal: string;
  sttEngineCloud: string;
  sttDownloadCancel: string;
  sttDeleteModel: string;
  sttDownloadModel: string;
  sttSize: string;
  sttQuality: string;
  sttModelInstalled: string;
  settingsShortcutsHint: string;
  settingsShortcutsEmpty: string;
  settingsAboutHint: string;
  settingsVersion: string;
  settingsVersionHint: string;
  settingsEnvironment: string;
  settingsEnvironmentHint: string;
  settingsPortable: string;
  settingsInstalled: string;
  settingsUpdate: string;
  settingsUpdateHint: string;
  settingsInstallUpdate: string;
  settingsInstalling: string;
  settingsGoogleAccount: string;
  settingsActive: string;
  settingsUnlinked: string;
  settingsIntegrationsTab: string;
  settingsShortcutsTab: string;
  settingsNotificationsTab: string;
  notifMissedTitle: string;
  notifMissedHint: string;
  notifMissedMax: string;
  notifSoundTitle: string;
  notifSoundHint: string;
  notifVolume: string;
  notifUpdatesTitle: string;
  notifAutoCheck: string;
  notifAutoCheckHint: string;
  settingsAboutTab: string;
  navStats: string;
  navStt: string;
  navSettings: string;
  navInterview: string;
  interviewStart: string;
  interviewStop: string;
  interviewQuestion: string;
  interviewAnswer: string;
  interviewEmpty: string;
  interviewError: string;
  interviewStatusListening: string;
  interviewStatusIdle: string;
  interviewStatusAnswering: string;
  interviewScenarioInterview: string;
  interviewScenarioChat: string;
  interviewScenarioCode: string;
  interviewPlaceholder: string;
  interviewNote: string;
  interviewNotePlaceholder: string;
  interviewClear: string;
  interviewOpenPill: string;
  interviewTabLive: string;
  interviewTabHistory: string;
  interviewTabPrompts: string;
  interviewHistoryTitle: string;
  interviewHistoryEmpty: string;
  interviewHistoryTurns: string;
  interviewHistoryDelete: string;
  interviewHistoryDeleteConfirm: string;
  interviewHistoryNonTauri: string;
  interviewHistorySelectSession: string;
  interviewPromptTitle: string;
  interviewPromptEmpty: string;
  interviewPromptNew: string;
  interviewPromptEdit: string;
  interviewPromptName: string;
  interviewPromptBody: string;
  interviewPromptSave: string;
  interviewPromptCancel: string;
  interviewPromptDelete: string;
  interviewPromptDeleteConfirm: string;
  interviewPromptSetDefault: string;
  interviewPromptUnsetDefault: string;
  interviewPromptDefaultBadge: string;
  interviewPromptNonTauri: string;
  interviewTabContext: string;
  interviewContextTitle: string;
  interviewContextEmpty: string;
  interviewContextUpload: string;
  interviewContextUploadHint: string;
  interviewContextDelete: string;
  interviewContextDeleteConfirm: string;
  interviewContextNonTauri: string;
  interviewContextEnable: string;
  interviewContextDisable: string;
  interviewContextErrorTooLarge: string;
  interviewContextErrorInvalidType: string;
  interviewContextErrorRead: string;
  // Resume, Vacancy, Job Profiles, Memory, Document Extraction
  resume_title: string;
  resume_upload: string;
  resume_empty: string;
  vacancy_title: string;
  vacancy_upload: string;
  vacancy_empty: string;
  job_profiles_title: string;
  job_create_placeholder: string;
  job_create_button: string;
  job_activate: string;
  job_active: string;
  job_no_resume: string;
  job_no_vacancy: string;
  job_empty: string;
  job_delete: string;
  job_delete_confirm: string;
  job_select_resume: string;
  job_select_vacancy: string;
  memory_title: string;
  memory_empty: string;
  extractErr_ext: string;
  extractErr_size: string;
  extractErr_empty: string;
  extractErr_generic: string;
  interviewTabLearn: string;
  interviewLearnTitle: string;
  interviewLearnEmpty: string;
  interviewLearnNew: string;
  interviewLearnEdit: string;
  interviewLearnText: string;
  interviewLearnSave: string;
  interviewLearnCancel: string;
  interviewLearnDelete: string;
  interviewLearnDeleteConfirm: string;
  interviewLearnEnable: string;
  interviewLearnDisable: string;
  interviewLearnCapture: string;
  interviewLearnNonTauri: string;
  interviewLearnSourceManual: string;
  interviewLearnSourceAnswer: string;
  interviewScoreButton: string;
  interviewScoreScoring: string;
  interviewScoreTitle: string;
  interviewScoreBadge: string;
  interviewScoreEmpty: string;
  interviewScoreError: string;
  turnGateWaiting: string;
  turnGateForce: string;
  turnGate_waiting?: string;
  turnGate_force?: string;
  interviewAutoAskOn: string;
  interviewAutoAskOff: string;
  interviewAutoAskAria: string;
  autoAsk_on?: string;
  autoAsk_off?: string;
  autoAsk_aria?: string;
  interviewLoopbackOn: string;
  interviewLoopbackOff: string;
  interviewLoopbackAria: string;
  loopback_on?: string;
  loopback_off?: string;
  loopback_aria?: string;
  thought_title?: string;
  thought_copy?: string;
  thought_copied?: string;
  thought_toggle?: string;
  livecode_plan?: string;
  livecode_copy?: string;
  livecode_copied?: string;
  livecode_narration?: string;
  mode_interview?: string;
  mode_thought?: string;
  mode_livecode?: string;
  subtitle_original?: string;
  subtitle_translation?: string;
  subtitle_translating?: string;
  vocab_title?: string;
  vocab_empty?: string;
  vocab_wrong?: string;
  vocab_right?: string;
  vocab_save?: string;
  vocab_cancel?: string;
  vocab_delete?: string;
  vocab_edit?: string;
  vocab_saved?: string;
  feedback_thumbs_up_aria?: string;
  feedback_thumbs_down_aria?: string;
  feedback_toast_up?: string;
  feedback_toast_saved?: string;
  feedback_reasons_title?: string;
  feedback_note_placeholder?: string;
  feedback_submit?: string;
  feedback_cancel?: string;
  feedback_reason_verbosity?: string;
  feedback_reason_academic_tone?: string;
  feedback_reason_cliches?: string;
  feedback_reason_too_long?: string;
  feedback_reason_too_short?: string;
  feedback_reason_off_topic?: string;
  feedback_reason_wrong_lang?: string;
  feedback_reason_no_example?: string;
  feedback_reason_too_formal?: string;
  feedback_reason_repeats_question?: string;
  feedback_reason_misses_context?: string;
  feedback_reason_other?: string;
  banner_candidate_title?: string;
  banner_candidate_apply?: string;
  banner_candidate_dismiss?: string;
  banner_candidate_aria?: string;
  watch_prompt_title?: string;
  watch_shorten_title?: string;
  watch_elaborate_title?: string;
  watch_shorten_rule?: string;
  watch_elaborate_rule?: string;
  watch_apply?: string;
  watch_dismiss?: string;
  interviewTabSetup?: string;
  historySearch_placeholder?: string;
  historySearch_empty?: string;
  historyExport_all?: string;
  historyExport_json?: string;
  historyExport_md?: string;
  threadExport_button?: string;
  threadSend_placeholder?: string;
  threadSend_send?: string;
  threadSend_roleQuestion?: string;
  threadSend_roleNote?: string;
  promptsSearch_placeholder?: string;
  promptsSearch_empty?: string;
  template_sectionTitle?: string;
  template_apply?: string;
  template_applied?: string;
  wizard_button?: string;
  wizard_title?: string;
  wizard_descPlaceholder?: string;
  wizard_generate?: string;
  wizard_generating?: string;
  wizard_error?: string;
  wizard_cancel?: string;
  setup_title?: string;
  responses_title?: string;
  responses_lenLabel?: string;
  responses_lenAuto?: string;
  responses_lenShort?: string;
  responses_lenMedium?: string;
  responses_lenLong?: string;
  responses_langLabel?: string;
  responses_langAuto?: string;
  responses_langRu?: string;
  responses_langEn?: string;
  responses_autoscroll?: string;
  responses_autoscrollDesc?: string;
  audio_title?: string;
  audio_micLabel?: string;
  audio_loopbackLabel?: string;
  audio_refresh?: string;
  audio_defaultDevice?: string;
  audio_noDevices?: string;
  screenshotCfg_title?: string;
  screenshotCfg_methodLabel?: string;
  screenshotCfg_fullscreen?: string;
  screenshotCfg_region?: string;
  screenshotCfg_modeLabel?: string;
  screenshotCfg_manual?: string;
  screenshotCfg_auto?: string;
  setup_linksTitle?: string;
  setup_linkStt?: string;
  setup_linkAi?: string;
  setup_currentBadge?: string;
  navDailyPlanning: string;
  toggleSidebar: string;
  sttScreenTitle: string;
  sttScreenSubtitle: string;
  sttTabModels: string;
  sttTabKeys: string;
  sttTabAnimation: string;
  sttTabSound: string;
  sttTabText: string;
  sttTabHistory: string;
  sttTabAdvanced: string;
  sttAnimationTitle: string;
  sttAnimationWave: string;
  sttAnimationWaveDesc: string;
  sttAnimationWaveBars: string;
  sttAnimationWaveBarsDesc: string;
  sttAnimationOverlay: string;
  sttAnimationOverlayDesc: string;
  // Screen titles & headings
  titleDashboard: string;
  titleAlarms: string;
  titleTasks: string;
  titleNotes: string;
  titleStats: string;
  titleSettings: string;

  searchPlaceholder: string;
  searchEmpty: string;
  searchNoResults: string;
  searchGroupCommands: string;
  searchGroupScreens: string;
  searchGroupAlarms: string;
  searchGroupSessions: string;
  searchHintOpen: string;
  changeAccent: string;

  navLists: string;
  commonAdd: string;
  commonLoading: string;
  titleLists: string;
  tasksNew: string;
  tasksEmpty: string;
  tasksCompleted: string;
  tasksSubtasks: string;
  tasksPriority: string;
  priorityNone: string;
  priorityLow: string;
  priorityMedium: string;
  priorityHigh: string;
  tasksDueDate: string;
  tasksStartAt: string;
  tasksPlanned: string;
  tasksMinutesShort: string;
  tasksDelete: string;
  tasksSortManual: string;
  tasksSortDue: string;
  tasksSortPriority: string;
  tasksAddSubtask: string;
  listsNew: string;
  listsEmpty: string;
  listsName: string;
  listsToTask: string;
  listsDelete: string;

  navCalendar: string;
  calendarMonth: string;
  calendarWeek: string;
  calendarDay: string;
  calendarToday: string;
  calendarNewEvent: string;
  calendarEditEvent: string;
  calendarDeleteEvent: string;
  calendarEventTitle: string;
  calendarAllDay: string;
  calendarStart: string;
  calendarEnd: string;
  calendarLocation: string;
  calendarSource: string;
  calendarSourceLocal: string;
  calendarSourceGoogle: string;
  calendarSourceTask: string;
  calendarFilterAll: string;
  calendarShowTasks: string;
  calendarEmptyMonth: string;
  calendarEmptyDay: string;
  calendarSave: string;
  calendarCancel: string;
  calendarConfirmDelete: string;
  calendarTimeSlotError: string;

  navDay: string;
  titleDay: string;
  dayStepPlan: string;
  dayStepExecute: string;
  dayStepReview: string;
  dayToday: string;
  dayTomorrow: string;
  dayYesterday: string;
  dayEmpty: string;
  dayEmptyHint: string;
  dayPickMain: string;
  dayUnplanned: string;
  dayDone: string;
  dayUnfinished: string;
  dayCarryOver: string;
  dayCarriedOver: string;
  dayAllDay: string;
  dayConflict: string;
  dayConflictHint: string;
  dayNewEvent: string;
  dayEventTitle: string;
  dayFromGoogle: string;
  rollover: string;
  rolloverAfter: string;
  rolloverHint: string;
  rolloverTimezone: string;
  rolloverDisabledHint: string;

  notesNew: string;
  notesEmpty: string;
  notesBody: string;
  notesPreview: string;
  notesBacklinks: string;
  notesNoBacklinks: string;
  notesCreateTarget: string;
  notesBrokenLink: string;
  notesDelete: string;
  notesPin: string;
  notesUnpin: string;
  notesLinkHint: string;
  vaultTitle: string;
  vaultFolder: string;
  vaultChangeFolder: string;
  vaultOpenFolder: string;
  vaultRefresh: string;
  vaultToday: string;
  vaultNewNote: string;
  vaultNewFolder: string;
  vaultRename: string;
  vaultDelete: string;
  vaultConfirmDelete: string;
  vaultExternalChanged: string;
  vaultReload: string;
  vaultKeepMine: string;
  vaultEmptyTree: string;
  vaultMigrationDone: string;
  notesUnsaved: string;
  notesSaved: string;
  notesSaving: string;
  notesDeleteConfirm: string;
  notesCancel: string;
  notesTitle: string;
  notesExternalDeleted: string;
  notesSaveAsNew: string;
  notesDiscard: string;
  notesCollapseList: string;
  notesExpandList: string;
  editorPlaceholder: string;
  notesFilesHint: string;

  navRecordings: string;
  navPlayer: string;
  playerAddFiles: string;
  playerQueue: string;
  playerPlaylists: string;
  playerNewPlaylist: string;
  playerEmptyQueue: string;
  playerNowPlaying: string;
  playerNoFile: string;
  playerRemove: string;
  playerImportError: string;
  vkConnect: string;
  vkConnected: string;
  vkPasteLink: string;
  vkAdd: string;
  vkBadLink: string;
  vkNoToken: string;
  vkAppIdMissing: string;
  vkAppIdTitle: string;
  vkAppIdHint: string;
  recLibrary: string;
  recTabAudio: string;
  recTabScreen: string;
  recMic: string;
  recSystem: string;
  recDevice: string;
  recDefaultDevice: string;
  recSource: string;
  recMonitors: string;
  recWindows: string;
  recStart: string;
  recStop: string;
  recPause: string;
  recResume: string;
  recCancel: string;
  recRecording: string;
  recPaused: string;
  recEmpty: string;
  recDelete: string;
  recRename: string;
  recDuration: string;
  recSize: string;
  recNoDevices: string;
  recNoSources: string;
  recPermissionMic: string;
  recPermissionScreen: string;
  recPermissionHint: string;
  recDiscard: string;
  recKindAudio: string;
  recKindScreen: string;
  recPreviewHint: string;
  recConfirmScreen: string;
  recConfirmNeeded: string;
  recChannels: string;
  recChannelsMono: string;
  recChannelsStereo: string;
  playerPlay: string;
  playerPause: string;
  playerSeek: string;
  playerVolume: string;
  playerMute: string;
  playerUnmute: string;
  navDrawings: string;
  drawingsNew: string;
  drawingsEmpty: string;
  drawToolPen: string;
  drawToolMarker: string;
  drawToolEraser: string;
  drawToolLine: string;
  drawToolRect: string;
  drawToolEllipse: string;
  drawToolText: string;
  drawColor: string;
  drawWidth: string;
  drawZoom: string;
  drawReset: string;
  drawExportPng: string;
  drawExportSvg: string;
  drawToolbarHint: string;
  drawingsDelete: string;
  storageUsage: string;
  storageUsageHint: string;

  // Pomodoro (wave 1)
  pomodoroFocus: string;
  pomodoroShortRest: string;
  pomodoroLongRest: string;
  pomodoroIdle: string;
  pomodoroStopwatch: string;
  pomodoroMode: string;
  pomodoroOf: string;
  pomodoroToday: string;
  pomodoroStart: string;
  pomodoroPause: string;
  pomodoroReset: string;
  pomodoroSkip: string;
  pomodoroSettings: string;
  minutesShort: string;
  pomodoroFocusLength: string;
  pomodoroShortRestLength: string;
  pomodoroLongRestLength: string;
  pomodoroAutoStart: string;
  pomodoroAutoStartHint: string;
  pomodoroCycleHint: string;
  focusAudio: string;
  focusAudioHint: string;
  focusSoundNone: string;
  focusSoundBrown: string;
  focusSoundWhite: string;
  focusSoundRain: string;
  focusSoundCafe: string;
  dynamicBackground: string;
  dynamicBackgroundHint: string;

  // Settings section names
  settingsGeneral: string;
  settingsAppearance: string;
  settingsSound: string;
  settingsAI: string;
  settingsShortcuts: string;
  settingsIntegrations: string;
  settingsAbout: string;
  settingsSpeechToText: string;

  // Shortcuts section UI
  shortcutsTitle: string;
  shortcutsDescription: string;
  shortcutGroupGeneral: string;
  shortcutGroupNavigation: string;
  shortcutGroupActions: string;

  // Shortcut action labels
  shortcutSpotlight: string;
  shortcutToggleSidebar: string;
  shortcutNavNotes: string;
  shortcutNavStats: string;
  shortcutNavSettings: string;
  shortcutDrawing: string;
  shortcutRecordings: string;
  shortcutChangeBackground: string;
  shortcutResetMusic: string;
  shortcutScreenshot: string;
  // Pill & parity shortcuts UI (P1)
  pillModeDictation: string;
  pillModeMeeting: string;
  pillPin: string;
  pillPinned: string;
  pillUnpinned: string;
  pillStealth: string;
  pillStealthOn: string;
  pillStealthOff: string;
  pillCodeMode: string;
  pillCodeModeOn: string;
  pillCodeModeOff: string;
  pillOpacity: string;
  pillExpand: string;
  pillCollapse: string;
  pillListening: string;
  pillIdle: string;
  pillAnswering: string;
  pillMicActive: string;
  pillMicMuted: string;
  pillDockedPanel: string;
  pillMode_dictation: string;
  pillMode_meeting: string;
  pillMode_dictation_hint: string;
  pillMode_meeting_dual_me: string;
  pillMode_meeting_dual_them: string;
  dictation_textarea_placeholder: string;
  dictation_insert_btn: string;
  dictation_copy_btn: string;
  dictation_clear_btn: string;
  dictation_copied: string;
  dictation_inserted: string;
  dictation_lang_note: string;
  dictation_target_hint: string;
  shortcutGroupPill: string;
  shortcutConflict: string;
  shortcutReset: string;
  shortcutPillToggle: string;
  shortcutPillEsc: string;
  shortcutPillOpenInterview: string;
  shortcutPillToggleLoopback: string;
  shortcutPillToggleDictation: string;
  shortcutPillFocusInput: string;
  shortcutPillCodeMode: string;
  shortcutPillLangSwitch: string;
  shortcutPillScreenshot: string;
  shortcutPillMove: string;
  chatYesterday: string;
  chatNew: string;
  chatClear: string;
  chatClearTitle: string;
  chatModel: string;
  chatCustomModel: string;
  chatRecentSessions: string;
  chatUntitled: string;

  // Window controls & sidebar (interfaces.md §2)
  titleBarMinimize: string;
  titleBarMaximize: string;
  titleBarCloseToTray: string;
  titleBarPin: string;
  titleBarUnpin: string;
  titleBarCompact: string;
  sidebarCollapse: string;
  sidebarExpand: string;
  sidebarExit: string;
  navSidebarLabel: string;
  navGroupMain: string;
  navGroupTime: string;
  navGroupCreate: string;
  navGroupTools: string;
  navLive: string;
  liveHubStart: string;
  liveHubSettings: string;
  liveHubGuidePcTitle: string;
  liveHubGuidePcBody: string;
  liveHubGuideDevTitle: string;
  liveHubGuideDevBody: string;
  liveHubGuideDictationTitle: string;
  liveHubGuideDictationBody: string;

  // Update (interfaces.md §2)
  updateIdle: string;
  updateChecking: string;
  updateUpToDate: string;
  updateAvailable: string;
  updateDownloading: string;
  updateReady: string;
  updateFailed: string;

  // Chat and alarms (interfaces.md §2)
  chatNeedKey: string;
  chatNewChat: string;
  alarmsQuickIn30: string;
  alarmsQuickTomorrow8: string;
  alarmsQuickDaily730: string;

  // Swept component keys
  chatInputPlaceholder: string;
  chatCompiling: string;
  chatSend: string;
  chatOnline: string;
  chatOffline: string;

  // Stats (StatsView.tsx)
  statsLoading: string;
  statsFocusActivity: string;
  statsCurrentStreak: string;
  statsLongest: string;
  statsDays: string;
  statsFocusedTime: string;
  statsLast14Days: string;
  statsLast12Weeks: string;

  // Speech (src/components/speech/)
  speechOverlayIndicator: string;
  speechOverlayIndicatorHint: string;
  speechRerunSetupHint: string;
  speechRerunSetup: string;
  speechClearLog: string;
  speechClearAllWords: string;
  speechClear: string;
  speechAdd: string;
  speechModelRussian: string;
  speechModelMultilingual: string;
  speechModelEnglishOnly: string;
  speechSaved: string;
  speechReady: string;
  speechStopTestRecording: string;
  speechClearShortcut: string;
  speechOnboardingSelectModel: string;

  // Bottom player (WinterBottomPlayer.tsx)
  playerToggleMenu: string;
  playerPhaseSelector: string;
  playerTimerPresets: string;
  playerStartTimer: string;
  playerPauseTimer: string;
  playerResetTimer: string;
  playerSkipPhase: string;
  playerFocusAudio: string;
  playerFocusAudioActive: string;

  // Views & tools (Day, Calendar, Lists, Tasks, Notes, Recordings, Overlay, Timer, Palette)
  dayPreviousDay: string;
  dayNextDay: string;
  dayMarkTaskDone: string;
  dayMarkAsActive: string;
  dayMarkAsCompleted: string;
  dayToggleTask: string;
  calendarPrevious: string;
  calendarNext: string;
  calendarAddEvent: string;
  listsRenameList: string;
  listsRenameItem: string;
  tasksMinutesPlaceholder: string;
  notesTaskCompleted: string;
  notesTaskIncomplete: string;
  recordingsPreviewAlt: string;
  overlayClose: string;
  timerPomodoroMode: string;
  timerStopwatchMode: string;
  paletteDialogLabel: string;
  // Billing Core (U1-U4)
  billingTitle: string;
  billingWeek: string;
  billingPrevWeek: string;
  billingNextWeek: string;
  billingThisWeek: string;
  billingAddEntry: string;
  billingEditEntry: string;
  billingDeleteEntry: string;
  billingGenerateInvoice: string;
  billingNoEntries: string;
  billingTotalHours: string;
  billingBillableHours: string;
  billingTotalAmount: string;
  billingBillable: string;
  billingDate: string;
  billingProject: string;
  billingDescription: string;
  billingHours: string;
  billingRate: string;
  billingAmount: string;
  billingActions: string;
  billingStart: string;
  billingEnd: string;
  billingDuration: string;
  billingProjectPlaceholder: string;
  billingNotePlaceholder: string;
  billingConfirmDelete: string;
  billingLemonStatus: string;
  billingLemonConfigured: string;
  billingLemonNotConfigured: string;
  billingLemonKeyLabel: string;
  billingLemonKeyPlaceholder: string;
  billingPaymentUrlLabel: string;
  billingPaymentUrlPlaceholder: string;
  billingSaveSettings: string;
  billingSaved: string;
  billingSettingsTitle: string;
  billingCreatePaymentLink: string;
  billingProjects: string;
  billingProjectsTitle: string;
  billingAddProject: string;
  billingEditProject: string;
  billingDeleteProject: string;
  billingProjectName: string;
  billingClient: string;
  billingClientPlaceholder: string;
  billingRatePerHour: string;
  billingCurrency: string;
  billingNoProjects: string;
  billingConfirmDeleteProject: string;
  billingSelectProject: string;
  billingCustomProject: string;
  billingRateLabel: string;
  billingCancel: string;
  billingSave: string;
  invoiceTitle: string;
  invoiceRef: string;
  invoiceDate: string;
  invoicePeriod: string;
  invoiceBilledTo: string;
  invoiceFrom: string;
  invoiceItem: string;
  invoiceHours: string;
  invoiceRate: string;
  invoiceAmount: string;
  invoiceTotalDue: string;
  invoicePaymentDetails: string;
  invoicePaymentLink: string;
  invoicePrint: string;
  invoiceClose: string;
  invoiceCurrency: string;
  invoiceLanguage: string;
  invoiceLangRu: string;
  invoiceLangEn: string;
  invoiceMarkInvoiced: string;
  invoiceMarkedSuccess: string;
  invoiceNoBillableLines: string;
  // Translation / Quick Translate
  tempo_translate_err_empty: string;
  tempo_translate_err_offline: string;
  tempo_translate_err_auth: string;
  tempo_translate_err_timeout: string;
  tempo_translate_err_model: string;
  tempo_translate_err_no_selection: string;
  tempo_translate_err_elevated: string;
  tempo_translate_err_ocr_empty: string;
  tempo_translate_err_cancelled: string;
  tempo_translate_title: string;
  tempo_translate_source: string;
  tempo_translate_target: string;
  tempo_translate_replace: string;
  tempo_translate_copy: string;
  tempo_translate_copied: string;
  tempo_translate_close: string;
  tempo_translate_translating: string;
  tempo_translate_detected: string;
  tempo_translate_swap: string;
  tempo_translate_retry: string;
  tempo_translate_hotkey_quick: string;
  tempo_translate_hotkey_replace: string;
  shortcutTranslateQuick: string;
  shortcutTranslateReplace: string;
  // Translation Panel & History (T3)
  tempo_translate_panel_title: string;
  tempo_translate_panel_source_label: string;
  tempo_translate_panel_target_label: string;
  tempo_translate_panel_back_trans: string;
  tempo_translate_panel_unwrap: string;
  tempo_translate_panel_copy: string;
  tempo_translate_panel_paste: string;
  tempo_translate_panel_clear: string;
  tempo_translate_panel_swap: string;
  tempo_translate_panel_pinned: string;
  tempo_translate_panel_cycle_hint: string;
  tempo_translate_panel_translating: string;
  tempo_translate_hist_title: string;
  tempo_translate_hist_empty: string;
  tempo_translate_hist_clear: string;
  tempo_translate_hist_restore: string;
  tempo_translate_hist_delete: string;
  tempo_translate_hist_count: string;
  tempo_translate_panel_source_auto: string;
  tempo_translate_panel_source_placeholder: string;
  tempo_translate_panel_target_placeholder: string;
  // Translation Comparison & Presets (T4)
  tempo_translate_cmp_title: string;
  tempo_translate_cmp_subtitle: string;
  tempo_translate_cmp_primary: string;
  tempo_translate_cmp_secondary: string;
  tempo_translate_cmp_translating: string;
  tempo_translate_cmp_error: string;
  tempo_translate_cmp_no_presets: string;
  tempo_translate_cmp_copy: string;
  tempo_translate_cmp_copied: string;
  tempo_translate_cmp_empty_input: string;
  tempo_translate_cmp_diff: string;
  tempo_translate_cmp_active_pair: string;
  tempo_translate_preset_title: string;
  tempo_translate_preset_name: string;
  tempo_translate_preset_base_url: string;
  tempo_translate_preset_model: string;
  tempo_translate_preset_api_key: string;
  tempo_translate_preset_api_key_stored: string;
  tempo_translate_preset_api_key_placeholder: string;
  tempo_translate_preset_add: string;
  tempo_translate_preset_edit: string;
  tempo_translate_preset_delete: string;
  tempo_translate_preset_save: string;
  tempo_translate_preset_cancel: string;
  tempo_translate_preset_is_primary: string;
  tempo_translate_preset_primary_badge: string;
  tempo_translate_preset_active: string;
  tempo_translate_preset_empty: string;
  tempo_translate_preset_id_invalid: string;
  // Reference & Glossary (T6)
  tempo_translate_ref_title: string;
  tempo_translate_ref_term_placeholder: string;
  tempo_translate_ref_tab_dict: string;
  tempo_translate_ref_tab_wiki: string;
  tempo_translate_ref_tab_images: string;
  tempo_translate_ref_tab_glossary: string;
  tempo_translate_ref_lookup: string;
  tempo_translate_ref_loading: string;
  tempo_translate_ref_empty: string;
  tempo_translate_ref_empty_prompt: string;
  tempo_translate_ref_license: string;
  tempo_translate_ref_source: string;
  tempo_translate_ref_open_link: string;
  tempo_translate_ref_glossary_file: string;
  tempo_translate_ref_glossary_browse: string;
  tempo_translate_ref_glossary_term_col: string;
  tempo_translate_ref_glossary_def_col: string;
  tempo_translate_ref_glossary_save: string;
  tempo_translate_ref_glossary_saved: string;
  tempo_translate_ref_glossary_not_configured: string;
  tempo_translate_ref_close_preview: string;
  tempo_translate_ref_error: string;
  // OCR Screen Region (T5)
  tempo_translate_ocr_title: string;
  tempo_translate_ocr_hint: string;
  tempo_translate_ocr_copy_text: string;
  tempo_translate_ocr_copy_trans: string;
  tempo_translate_ocr_inject: string;
  tempo_translate_ocr_empty: string;
  tempo_translate_ocr_recognizing: string;
  tempo_translate_ocr_recrop: string;
  tempo_translate_ocr_cancel: string;
  // AI-Text & Rules (T7)
  tempo_translate_ai_title: string;
  tempo_translate_ai_tab_summarize: string;
  tempo_translate_ai_tab_rewrite: string;
  tempo_translate_ai_tab_rules: string;
  tempo_translate_ai_len_short: string;
  tempo_translate_ai_len_medium: string;
  tempo_translate_ai_len_detailed: string;
  tempo_translate_ai_style_formal: string;
  tempo_translate_ai_style_casual: string;
  tempo_translate_ai_style_concise: string;
  tempo_translate_ai_style_detailed: string;
  tempo_translate_ai_style_simplified: string;
  tempo_translate_ai_btn_summarize: string;
  tempo_translate_ai_btn_rewrite: string;
  tempo_translate_ai_processing: string;
  tempo_translate_ai_result_placeholder: string;
  tempo_translate_ai_copy: string;
  tempo_translate_ai_to_cabinet: string;
  tempo_translate_ai_rules_title: string;
  tempo_translate_ai_rules_applied: string;
  tempo_translate_ai_rules_add: string;
  tempo_translate_ai_rules_find: string;
  tempo_translate_ai_rules_replace: string;
  tempo_translate_ai_rules_empty: string;
  // Document Translation (T8)
  tempo_translate_doc_title: string;
  tempo_translate_doc_select_file: string;
  tempo_translate_doc_no_file: string;
  tempo_translate_doc_start: string;
  tempo_translate_doc_cancel: string;
  tempo_translate_doc_progress: string;
  tempo_translate_doc_open_result: string;
  tempo_translate_doc_completed: string;
  tempo_translate_doc_error: string;
  tempo_translate_doc_supported_formats: string;
  // Notes Editor (T1-T3)
  notes_editor_slash_h1: string;
  notes_editor_slash_h2: string;
  notes_editor_slash_h3: string;
  notes_editor_slash_bullet: string;
  notes_editor_slash_ordered: string;
  notes_editor_slash_task: string;
  notes_editor_slash_quote: string;
  notes_editor_slash_code: string;
  notes_editor_slash_hr: string;
  notes_editor_slash_table3x3: string;
  notes_editor_slash_canvas: string;
  notes_editor_slash_canvas_tooltip: string;
  notes_editor_slash_no_matches: string;
  notes_editor_block_duplicate: string;
  notes_editor_block_delete: string;
  notes_editor_block_turn_into: string;
  notes_editor_block_turn_h1: string;
  notes_editor_block_turn_h2: string;
  notes_editor_block_turn_h3: string;
  notes_editor_block_turn_quote: string;
  notes_editor_block_turn_code: string;
  notes_editor_block_handle_label: string;
  // Notes Outline (T4)
  notes_outline_title: string;
  notes_outline_empty: string;
  notes_outline_toggle: string;
  // Notes Links (T5)
  notes_links_title: string;
  notes_links_backlinks: string;
  notes_links_no_backlinks: string;
  notes_links_create_target: string;
  // Notes Canvas (T6)
  notes_canvas_title: string;
  notes_canvas_click_to_open: string;
  notes_canvas_missing: string;
  notes_canvas_invalid: string;
  notes_canvas_corrupt: string;
  notes_canvas_loading: string;
  // Gemini Live Voice (Slice 5)
  settingsVoiceTab: string;
  settingsMemoryTab: string;
  settingsVoiceModel: string;
  settingsVoiceExecutorTitle: string;
  settingsVoiceExecutorHint: string;
  settingsVoiceExecutorMode: string;
  settingsVoiceExecutorModeSame: string;
  settingsVoiceExecutorModeExternal: string;
  settingsVoiceExecutorPreset: string;
  settingsVoiceExecutorProvider: string;
  settingsVoiceExecutorBaseUrl: string;
  settingsVoiceExecutorModel: string;
  settingsVoiceExecutorKey: string;
  settingsVoiceExecutorKeyPlaceholder: string;
  settingsVoiceExecutorKeySaved: string;
  settingsVoiceExecutorFetchModels: string;
  settingsVoiceVadSilence: string;
  settingsVoiceControlTitle: string;
  settingsVoiceFrameDedup: string;
  settingsVoiceFrameDedupHint: string;
  settingsVoicePostActionFrame: string;
  settingsVoicePostActionFrameHint: string;
  settingsVoiceTakeoverGuard: string;
  settingsVoiceTakeoverGuardHint: string;
  settingsVoiceSmoothMouse: string;
  settingsVoiceSmoothMouseHint: string;
  settingsVoiceParkWindow: string;
  settingsVoiceParkWindowHint: string;
  settingsVoiceOcrGrounding: string;
  settingsVoiceOcrGroundingHint: string;
  settingsVoiceFastLocal: string;
  settingsVoiceFastLocalHint: string;
  settingsVoiceTransport: string;
  settingsVoiceTransportGemini: string;
  settingsVoiceTransportLocal: string;
  settingsVoiceTransportHint: string;
  settingsVoiceCoderProvider: string;
  settingsVoiceCoderModel: string;
  settingsVoiceCoderHint: string;
  settingsVoiceSpeechGated: string;
  settingsVoiceSpeechGatedHint: string;
  settingsVoiceGlobalEsc: string;
  settingsVoiceGlobalEscHint: string;
  settingsVoiceAutoOpenHud: string;
  settingsVoiceAutoOpenHudHint: string;
  settingsVoiceOverlayInvisible: string;
  settingsVoiceOverlayInvisibleHint: string;
  settingsVoiceHeadphonesMode: string;
  settingsVoiceHeadphonesModeHint: string;
  settingsNotesTab: string;
  settingsNotesTitle: string;
  settingsNotesSubtitle: string;
  settingsNotesPathLabel: string;
  settingsNotesPathPlaceholder: string;
  settingsNotesBrowse: string;
  settingsNotesSave: string;
  settingsNotesOpenFolder: string;
  settingsNotesSaved: string;
  settingsVoicePrivateMode: string;
  settingsVoicePrivateModeHint: string;
  settingsVoiceNarrationMode: string;
  settingsVoiceNarrationModeHint: string;
  settingsVoiceMicroJudge: string;
  settingsVoiceMicroJudgeHint: string;
  settingsVoiceMicroJudgeModel: string;
  settingsVoiceCdpPort: string;
  settingsVoiceLocalMcpServer: string;
  settingsVoiceLocalMcpServerHint: string;
  settingsVoiceLocalMcpPort: string;
  settingsVoiceAmbientFilter: string;
  settingsVoiceAmbientFilterHint: string;
  settingsVoiceAmbientFilterOff: string;
  settingsVoiceAmbientFilterSmart: string;
  settingsVoiceAmbientFilterWake: string;
  settingsVoiceWakeWords: string;
  settingsVoiceWakeWordsHint: string;
  liveAmbientFilterSmart: string;
  liveAmbientFilterWake: string;
  liveAmbientFilterOff: string;
  settingsVoiceCustomInstructions: string;
  settingsVoiceCustomInstructionsHint: string;
  settingsHindsightTitle: string;
  settingsHindsightSubtitle: string;
  settingsHindsightEnabled: string;
  settingsHindsightBaseUrl: string;
  settingsHindsightBankId: string;
  settingsHindsightKey: string;
  settingsHindsightKeySaved: string;
  settingsHindsightTest: string;
  settingsHindsightAutoRecall: string;
  settingsHindsightAutoRetain: string;
  liveHudToggle: string;
  liveHudToggleActive: string;
  liveMemoryTitle: string;
  liveMemoryPlaceholder: string;
  liveMemoryRecall: string;
  liveMemoryReflect: string;
  liveMemorySavePlaceholder: string;
  liveMemorySave: string;
  liveTelemetrySaved: string;
  contextUsageLabel: string;
  contextUsageExact: string;
  contextUsageEstimated: string;
  contextUsageNearLimit: string;
  liveTakeoverNotice: string;
  liveModelsLoading: string;
  liveModelsError: string;
  liveModelsRetry: string;
  liveModelsEmpty: string;
  liveModelsRefresh: string;
  liveModelsSaved: string;
  liveModelsDesktopRequired: string;
  settingsVoiceVoice: string;
  settingsVoiceCustomVoice: string;
  settingsVoiceAccess: string;
  settingsVoiceAccessAsk: string;
  settingsVoiceAccessApps: string;
  settingsVoiceAccessFull: string;
  settingsVoiceEndpointing: string;
  settingsVoiceEndpointingOff: string;
  settingsVoiceInterruption: string;
  settingsVoiceInterruptionServer: string;
  settingsVoiceInterruptionLocal: string;
  settingsVoiceLanguage: string;
  settingsVoiceVisionSessionHint: string;
  settingsVoiceMcpServers: string;
  settingsVoiceMcpHint: string;
  settingsVoiceMcpName: string;
  settingsVoiceMcpProgram: string;
  settingsVoiceMcpArgs: string;
  settingsVoiceMcpEnv: string;
  settingsVoiceMcpAdd: string;
  settingsVoiceMcpRemove: string;
  settingsVoiceMcpSave: string;
  settingsVoiceMcpSaved: string;
  settingsVoiceMcpError: string;
  settingsVoiceGoogleKey: string;
  settingsVoiceGoogleKeyPlaceholder: string;
  settingsVoiceCheckKey: string;
  settingsVoiceCheckingKey: string;
  settingsVoiceKeyOk: string;
  settingsVoiceVisionOff: string;
  settingsVoiceVisionOnce: string;
  settingsVoiceVisionContinuous: string;
  liveErrorNoKey: string;
  liveErrorNoMic: string;
  liveErrorAuth: string;
  liveErrorQuota: string;
  liveErrorBusy: string;
  liveErrorNetwork: string;
  liveErrorProtocol: string;
  liveErrorUnknown: string;
  liveStateIdle: string;
  liveStateConnecting: string;
  liveStateListening: string;
  liveStateThinking: string;
  liveStateSpeaking: string;
  liveStateReconnecting: string;
  liveStatePaused: string;
  livePause: string;
  liveResume: string;
  liveStateError: string;
  liveStop: string;
  liveVisionMode: string;
  livePcControl: string;
  livePcControlEnabled: string;
  livePcControlDisabled: string;
  /** Monitor picker labels for Live screen sharing. */
  liveMonitorSelectLabel: string;
  liveMonitorAuto: string;
  liveMonitorPrimary: string;
  /** Persistent Live sessions & chat composer labels. */
  liveSessionsTitle: string;
  liveSessionNew: string;
  liveSessionEmpty: string;
  liveSessionDelete: string;
  liveSessionMemoryActive: string;
  liveChatPlaceholder: string;
  liveChatSend: string;
  liveControlsToggle: string;
  liveControlsSectionVoice: string;
  liveControlsSectionScreen: string;
  liveEmptyGreeting: string;
  sttLivePausedTitle: string;
  sttLivePausedHint: string;
  sttLivePausedStopBtn: string;
  settingsVoiceMemoryTitle: string;
  settingsVoiceSaveSessions: string;
  settingsVoiceSaveSessionsHint: string;
  settingsVoiceInjectContext: string;
  settingsVoiceInjectContextHint: string;
  settingsVoiceAutoCleanup: string;
  settingsVoiceCleanupNever: string;
  settingsVoiceCleanupDays: string;
  settingsVoicePruneNow: string;
  settingsVoiceClearSessions: string;
  settingsVoiceSessionsSavedCount: string;
  /** Mic mute toggle labels in the Live panel toolbar. */
  liveMicMutedLabel: string;
  liveMicLiveLabel: string;
  /** Empty-state hint inside the voice panel (not the chat drawer's prompt). */
  liveEmptyHint: string;
  /** Agent playback volume slider label. */
  liveAgentVolume: string;
  /** Spoken-history section title in the Live panel. */
  liveHistoryTitle: string;
  /** Clear spoken history button. */
  liveHistoryClear: string;
  /** Mode tabs inside the assistant panel. */
  assistantTabChat: string;
  assistantTabLive: string;
  liveAwaitingArmPrompt: string;
  liveOpenSettings: string;
  liveScreenPermission: string;
  liveVisionContinuousAction: string;
  liveJobRunning: string;
  liveJobCompleted: string;
  liveJobFailed: string;
  liveJobCancelled: string;
  liveJobCancel: string;
  liveJobCancelError: string;
  liveRetry: string;
  liveStartFailed: string;
  confirmOsShell: string;
  confirmOsWindowClose: string;
  confirmOsRecycleFile: string;
  confirmOsApprove: string;
  confirmOsDecline: string;
  confirmDevTask: string;
  confirmDevFollowup: string;
  confirmDevStop: string;
  confirmDevApprove: string;
  confirmDevSend: string;
  confirmDevPromptLabel: string;
  liveJobKindPaseo: string;
  liveConfirmTitle: string;
}

export const TRANSLATIONS: Record<Language, Translations> = {
  ru: {
    // Existing keys
    tabAlarms: 'Будильники',
    tabTasks: 'Задачи',
    tabDashboard: 'Дашборд',
    tabSettings: 'Настройки',
    assistantPrompt: 'Чем могу помочь?',
    quickAddAlarm: 'Будильник установлен',
    quickAddTask: 'Задача добавлена',
    voiceActionFailed: 'Не удалось распознать голосовую команду',
    networkError: 'Ошибка сети при обращении к ассистенту',
    noSpeechDetected:
      'Речь не обнаружена. Проверьте микрофон по умолчанию: если система выбрала молчащее устройство (например, линейный вход без сигнала), выберите другое в STT → Audio.',
    unrecognizedCommand: 'Команда не распознана',
    soundPreviewFailed: 'Не удалось воспроизвести звук',
    // Alarms MVP
    alarmsTitle: 'Будильники',
    alarmsNew: 'Новый будильник',
    alarmsEmpty: 'Нет будильников',
    alarmsNext: 'Следующий',
    alarmsRepeatOnce: 'Один раз',
    alarmsRepeatDaily: 'Каждый день',
    alarmsRepeatDays: 'По дням',
    alarmsRepeatDate: 'На дату',
    alarmsRepeatInterval: 'Интервал',
    alarmsDate: 'Дата',
    alarmsTime: 'Время',
    alarmsLabel: 'Название',
    alarmsLabelPlaceholder: 'Например: Тренировка',
    alarmsIntervalEvery: 'Каждые',
    alarmsIntervalMinutes: 'мин',
    alarmsIntervalHours: 'ч',
    alarmsWindowFrom: 'С',
    alarmsWindowTo: 'До',
    alarmsEnabled: 'Включен',
    alarmsDisabled: 'Выключен',
    alarmsDelete: 'Удалить',
    alarmsSave: 'Сохранить',
    alarmsCancel: 'Отмена',
    alarmsToday: 'Сегодня',
    alarmsTomorrow: 'Завтра',
    alarmsNever: 'Никогда',
    aiAlarmsPreviewTitle: 'Предпросмотр будильников',
    aiAlarmsConfirm: 'Создать',
    aiAlarmsCancel: 'Отмена',
    aiAlarmsCreated: 'Будильники созданы',
    aiAlarmsNone: 'Будильников не найдено',
    alarmsNote: 'Заметка',
    alarmsNotePlaceholder: 'Что нужно сделать при срабатывании',
    alarmsSnooze: 'Отложить',
    alarmsSound: 'Звук',
    alarmsSectionUpcoming: 'Ближайшие',
    alarmsSectionAll: 'Все будильники',
    alarmsSkipped: 'Пропущен',
    alarmsNextAt: 'Сработает в',

    // New shell - navigation / sidebar
    navDashboard: 'Помодоро',
    navAlarms: 'Будильники',
    navTasks: 'Задачи',
    navNotes: 'Заметки',
    sidebarAlarms: 'Будильники',
    sidebarTasks: 'Задачи',
    statsEmptyTitle: 'Статистика пока пуста',
    statsEmptyBody: 'Здесь появятся часы концентрации, тепловая карта активности за 12 недель, серии продуктивности и пиковые часы дня.',
    statsEmptyHint: 'Завершите сессию таймера для старта',
    statsTitle: 'Статистика',
    statsSubtitle: 'Обзор времени концентрации и выполнения задач',
    statsPeriodDay: 'По дням',
    statsPeriodWeek: 'По неделям',
    statsFocusDays: 'Фокус (14 дней)',
    statsFocusWeeks: 'Фокус (12 недель)',
    statsTotalDays: 'Итого за 14 дней',
    statsTotalWeeks: 'Итого за 12 недель',
    statsPomodoros: 'Помодоро',
    statsCompletedSessions: 'Завершённых сессий',
    statsStreak: 'Серия дней',
    statsDaysShort: 'дн.',
    statsTasksCard: 'Задачи',
    statsFocusChart: 'Время концентрации по дням (2 недели)',
    statsHeatmap: 'Тепловая карта активности (12 недель)',
    statsHeatLess: 'Меньше',
    statsHeatMore: 'Больше',
    statsPeakHours: 'Пиковые часы (24 ч)',
    statsCompletedChart: 'Выполнено задач за 14 дней',
    statsTotalWord: 'всего',
    statsBestStreak: 'Рекорд: {n} дн.',
    statsDoneOfTotal: '{done} из {total} выполнено',
    statsPeakAt: 'Пик: {hour}:00',
    syncTitle: 'Синхронизация устройств',
    syncDisabled: 'Выключена',
    syncSavePath: 'Сохранить путь',
    syncSharedFolder: 'Общая папка',
    syncSharedFolderPath: 'Путь к общей папке',
    syncError: 'Ошибка синхронизации',
    syncMediaFiles: 'Синхронизировать медиафайлы',
    syncBackgroundTitle: 'Фоновая синхронизация',
    syncBackgroundDescription: 'Автоматически синхронизировать общую папку по расписанию и обновлять открытые вкладки',
    syncBackgroundInterval: 'Интервал',
    syncMethod: 'Способ синхронизации',
    syncFolderPlaceholder: '/путь/к/папке',
    syncCancel: 'Отмена',
    syncConfirmMedia: 'Подтвердите передачу медиафайлов',
    syncEnableMedia: 'Включить передачу медиа',
    syncDeviceIdFull: 'Полный идентификатор устройства: {id}',
    syncLastSync: 'Последняя синхронизация: {when}',
    syncNeverSynced: 'Ещё не синхронизировалось',
    syncUnavailable: 'Недоступно',
    syncMediaWarning: 'При включении аудио и медиафайлы покинут это устройство и попадут в общую папку.',
    syncDriveBlocked: 'Синхронизация с Google Drive требует вашего Cloud-проекта и OAuth Client ID. Прямая синхронизация с Drive пока недоступна — используйте общую папку, которую синхронизирует клиент Google Drive.',
    syncDriveTitle: 'Google Drive',
    settingsTitle: 'Настройки',
    settingsSubtitle: 'Поведение, горячие клавиши и интеграции',
    settingsTimerFocus: 'Таймер и фокус',
    settingsDefaultMode: 'Режим таймера по умолчанию',
    syncNow: 'Синхронизировать сейчас',
    syncChangesPending: 'Ожидает изменений: {count}',
    syncOutcomeSent: 'Отправлено: {count}',
    syncOutcomeReceived: 'Получено: {count}',
    syncOutcomeApplied: 'Применено: {count}',
    syncOutcomeMediaCopied: 'Медиа скопировано: {count}',
    syncOutcomeConflictSingle: '1 изменение разрешено в пользу более поздней правки',
    syncOutcomeConflictPlural: '{count} изменений разрешено в пользу более поздней правки',
    syncConfirmMediaDescription: 'Включение синхронизации медиа копирует аудиозаписи и прикреплённые медиафайлы в общую папку для доступа с других устройств. Файлы покинут это устройство.',
    syncSelectAiModel: 'Выберите модель ИИ',
    syncAiModelPlaceholder: 'например, gpt-4o, claude-3-5-sonnet...',
    syncApiKeyPlaceholderStored: '•••••••••••••••• (Сохранён безопасно)',
    syncApiKeyPlaceholderEmpty: 'Введите ключ API...',
    settingsModePomodoro: 'Помодоро',
    settingsModeStopwatch: 'Секундомер',
    settingsBlockPreset: 'Пресет блоков',
    settingsEndSound: 'Звук окончания',
    settingsSoundChime: 'Перезвон',
    settingsSoundBell: 'Колокол',
    settingsSoundAlarm: 'Будильник',
    settingsSoundDigital: 'Цифровой',
    settingsFocusMinutes: 'Фокус (мин)',
    settingsShortBreak: 'Короткий перерыв (мин)',
    settingsLongBreak: 'Длинный перерыв (мин)',
    settingsLongBreakEvery: 'Длинный перерыв каждые',
    settingsFocusDurationAria: 'Длительность фокуса',
    settingsShortBreakAria: 'Длительность короткого перерыва',
    settingsLongBreakAria: 'Длительность длинного перерыва',
    settingsLongBreakEveryAria: 'Интервал длинного перерыва',
    settingsAccent: 'Акцентный цвет',
    settingsDynamicBackground: 'Динамический фон',
    settingsDynamicBackgroundHint: 'Фон следует за фазами таймера и состоянием',
    settingsRollover: 'Начало дня',
    settingsRolloverHour: 'Час начала дня',
    settingsRolloverHint: 'Определяет местные даты и интервалы',
    settingsTimeZone: 'Часовой пояс',
    settingsMedia: 'Медиа хранилище',
    settingsMediaHint: 'Рисунки, записи и превью в кэше',
    settingsAssistant: 'Ассистент',
    settingsPruneMedia: 'Очистить медиа',
    settingsMediaUsed: 'Занято медиа: {used}',
    settingsMediaLimit: 'Лимит: {limit}',
    settingsCategoriesTracked: 'Категорий отслеживается: {count}',
    settingsRemove: 'Убрать',
    settingsApiKey: 'Ключ API',
    settingsApiKeyAria: 'Поле ключа API',
    settingsSaveKey: 'Сохранить ключ',
    settingsSaving: 'Сохранение…',
    settingsSaved: 'Сохранено',
    settingsKeyStored: 'Хранится в системном хранилище, не в открытом виде.',
    settingsKeyHidden: 'Ключ хранится в системном хранилище и не показывается.',
    settingsKeyOptionalHint: 'Без ключа перевод работает бесплатно через Google. Ключ нужен только для AI-функций и облачного STT.',
    settingsBaseUrl: 'Базовый URL',
    settingsBaseUrlAria: 'Базовый URL ассистента',
    settingsModel: 'Модель',
    settingsModelAria: 'Модель ассистента',
    settingsAiTab: 'ИИ',
    settingsFetchModels: 'Загрузить список моделей',
    settingsKeyMismatch: 'Ключ похож на {provider}, а адрес — другой. Проверьте пару «ключ ↔ Base URL».',
    settingsEnabled: 'Включено',
    settingsDisabled: 'Выключено',
    settingsAutostart: 'Запускать свёрнутым в трей',
    settingsAutostartHint: 'Окно не появляется при старте — приложение ждёт в трее.',
    settingsRecognitionStatus: 'Состояние распознавания',
    settingsWhisperInstalled: 'Модель Whisper установлена: {model} ({size} MB)',
    settingsWhisperNotFound: 'Модель распознавания не найдена. Откройте раздел STT и скачайте подходящую.',
    settingsWhisperNotFoundHint: 'Моделей пока нет — скачайте на странице «Speech to Text».',
    settingsStorageAndSystem: 'Хранилище и система',
    settingsStorageAndSystemHint: 'Расположение моделей, кэша и режим работы приложения',
    settingsDirectories: 'Каталоги',
    settingsDirModels: 'Модели',
    settingsDirEngine: 'Движок',
    settingsDirLogs: 'Логи',
    settingsOpenFolder: 'Открыть папку',
    settingsPortableDesc: 'Все файлы хранятся в одной папке рядом с приложением. Можно распаковать на флешку и переносить вместе с моделями.',
    settingsCheckingUpdates: 'Проверка наличия обновлений...',
    settingsLatestVersionInstalled: 'У вас установлена последняя версия ({version})',
    settingsCheckUpdateFailed: 'Не удалось проверить обновления',
    settingsCheckUpdateHint: 'Нажмите кнопку для проверки новых релизов',
    settingsCheckAgain: 'Проверить снова',
    settingsCheckUpdate: 'Проверить обновления',
    settingsChecking: 'Проверка...',
    settingsUpdatesTitle: 'Обновления',
    settingsUpdatesSubtitle: 'Проверка наличия новых версий приложения Tempo',
    settingsExternalAccountsUnlinked: 'Внешние облачные аккаунты не привязаны. Ожидается OAuth в Wave 8.',
    settingsFetchingModels: 'Загрузка моделей…',
    settingsModelsFetched: 'Модели загружены',
    settingsCustomModelHint: 'Или введите название модели вручную',
    settingsModelsFailed: 'Не удалось получить список моделей',
    settingsAlarmAudio: 'Звук будильника',
    settingsAlarmSoundEnabled: 'Включён',
    settingsAlarmSoundDisabled: 'Выключен',
    settingsAlarmVolume: 'Громкость будильника',
    settingsAlarmSoundProfile: 'Встроенные звуки',
    settingsAlarmCustomFile: 'Свой звук',
    settingsAlarmCustomFileHint: 'Поддерживаются аудиофайлы (MP3, WAV, FLAC и др.)',
    settingsAlarmChooseFile: 'Выбрать файл…',
    settingsAlarmResetToBuiltin: 'Вернуть встроенный',
    settingsAlarmCustomActiveHint: 'Используется свой аудиофайл',
    settingsAlarmPreview: 'Прослушать',
    settingsAlarmPreviewCustom: 'Прослушать свой звук',
    settingsAlarmClearCustom: 'Очистить свой звук',
    settingsIntegrationsHint: 'Прямые интеграции с внешними сервисами',
    settingsGoogleCalendar: 'Google Календарь',
    settingsNotConnected: 'Не подключён',
    settingsConnected: 'Подключён',
    settingsGoogleBlocked: 'Google OAuth не настроен: нужен Cloud-проект пользователя (нет client ID).',
    settingsGoogleMissing: 'В проекте нет настроек Google OAuth.',
    settingsGoogleAwaiting: 'Ожидаются учётные данные Cloud-проекта',
    settingsCalendarActive: 'Синхронизация календаря работает.',
    settingsObsidianTitle: 'Obsidian Companion',
    settingsObsidianHint: 'Экспорт будильников и настроек помодоро в JSON-документ для плагина Obsidian',
    settingsObsidianExport: 'Экспорт для Obsidian',
    settingsObsidianExporting: 'Экспорт...',
    settingsObsidianExportSuccess: 'Экспортировано: {path}',
    settingsSpeech: 'Распознавание речи',
    settingsSpeechHint: 'Локальная расшифровка и голосовые команды',
    settingsSpeechEnable: 'Включить распознавание речи',
    settingsSpeechEnableHint: 'Глобальная клавиша записывает и расшифровывает звук',
    settingsSpeechHotkey: 'Клавиша диктовки',
    settingsSpeechHotkeyPlaceholder: 'напр. CommandOrControl+Shift+Space',
    settingsSpeechHotkeyActive: 'активна',
    settingsSpeechHotkeyBlocked: 'не зарегистрирована (занята или ошибка)',
    settingsSpeechHotkeySuspended: 'Приостановлены на время записи клавиши',
    settingsSpeechGlobalHotkeys: 'Глобальные горячие клавиши',
    settingsSpeechGlobalHotkeysHint: 'Выключите, если игра перехватывает вашу PTT-клавишу.',
    settingsSpeechCancelHotkey: 'Клавиша отмены',
    settingsSpeechCancelHotkeyPlaceholder: 'напр. Escape',
    settingsSpeechActivationMode: 'Режим активации',
    settingsSpeechActivationHoldOrToggle: 'Удержание или переключение',
    settingsSpeechActivationHoldOrToggleDesc: 'Короткое нажатие фиксирует запись, долгое — работает пока держите',
    settingsSpeechActivationPushToTalk: 'Рация (PTT)',
    settingsSpeechActivationPushToTalkDesc: 'Запись идёт только пока клавиша зажата',
    settingsSpeechActivationToggle: 'Переключение',
    settingsSpeechActivationToggleDesc: 'Нажмите один раз для старта, второй раз для завершения',
    settingsSpeechHoldThreshold: 'Порог удержания',
    settingsSpeechHoldThresholdDesc: 'Время в миллисекундах для различения тапа и зажатия',
    settingsSpeechTabModels: 'Модели',
    settingsSpeechTabPtt: 'Активация и клавиши',
    settingsSpeechTabAudio: 'Аудио и VAD',
    settingsSpeechTabDelivery: 'Вставка текста',
    settingsSpeechTabFeedback: 'Звуковой отклик',
    settingsSpeechTabLanguage: 'Язык и словарь',
    settingsSpeechTabHistory: 'История',
    settingsSpeechTabPostprocess: 'Пост-обработка',
    settingsSpeechTabAdvanced: 'Расширенные',
    settingsSpeechTabDebug: 'Диагностика',
    settingsSpeechModelsSearch: 'Поиск моделей...',
    settingsSpeechModelsFilterAll: 'Все',
    settingsSpeechModelsFilterInstalled: 'Установленные',
    settingsSpeechModelsFilterRecommended: 'Рекомендуемые',
    settingsSpeechModelsFilterLanguages: 'Все языки',
    settingsSpeechModelsRescan: 'Пересканировать папку',
    settingsSpeechModelsImport: 'Импорт .gguf',
    settingsSpeechModelsOpenDir: 'Открыть папку',
    settingsSpeechModelsFreeDisk: 'Свободно на диске',
    settingsSpeechModelActive: 'Активная',
    settingsSpeechModelUse: 'Выбрать',
    settingsSpeechModelDownload: 'Скачать',
    settingsSpeechModelDownloading: 'Скачивание...',
    settingsSpeechModelVerifying: 'Проверка целостности...',
    settingsSpeechModelDelete: 'Удалить',
    settingsSpeechModelDeleteConfirm: 'Вы уверены, что хотите удалить эту модель?',
    settingsSpeechModelCancelDownload: 'Отменить',
    settingsSpeechModelSpeed: 'Скорость',
    settingsSpeechModelAccuracy: 'Точность',
    settingsSpeechModelParameters: 'Параметры',
    settingsSpeechModelQuant: 'Квантование',
    settingsSpeechModelLanguages: 'Языки',
    settingsSpeechModelCustom: 'Своя модель',
    settingsSpeechModelEngine: 'Движок',
    settingsSpeechModelExtracting: 'Распаковка архива...',
    settingsSpeechModelArchive: 'Архив',
    settingsSpeechModelUnavailable: 'Недоступно',
    settingsSpeechModelEngineUnsupported: 'Движок не поддерживается в этой системе',
    settingsSpeechModelRussianBadge: 'Русский',
    settingsSpeechInputDevice: 'Микрофон',
    settingsSpeechInputDeviceDefault: 'По умолчанию',
    settingsSpeechInputChannel: 'Канал аудио',
    settingsSpeechInputChannelDefault: 'Все / Моно',
    settingsSpeechVadBackend: 'Детектор активности (VAD)',
    settingsSpeechVadEnergy: 'По энергии (RMS)',
    settingsSpeechVadEarshot: 'Earshot (Нейросеть)',
    settingsSpeechVadSilero: 'Silero (Нейросеть)',
    settingsSpeechVadSileroDesc: 'Нейросетевой детектор находит речь при низком отношении сигнал/шум, где пороги по энергии бессильны.',
    settingsSpeechVadSileroReady: 'Модель Silero VAD установлена и готова к работе.',
    settingsSpeechOverlayStyle: 'Стиль оверлея',
    settingsSpeechOverlayStyleHint:
      'Живой показывает текст по мере речи, минимальный — только индикатор, «нет» скрывает оверлей.',
    settingsSpeechOverlayNone: 'Нет',
    settingsSpeechOverlayMinimal: 'Минимальный',
    settingsSpeechOverlayLive: 'Живой текст',
    settingsSpeechOverlayPosition: 'Положение оверлея',
    settingsSpeechOverlayBottom: 'Снизу',
    settingsSpeechOverlayTop: 'Сверху',
    settingsSpeechMuteWhileRecording: 'Глушить звук при записи',
    settingsSpeechMuteWhileRecordingHint:
      'Выключает звук системы на время диктовки, чтобы микрофон не слышал колонки. Исходное состояние восстанавливается.',
    settingsSpeechOutputDevice: 'Устройство вывода',
    settingsSpeechOutputDefault: 'Системное по умолчанию',
    settingsSpeechCustomFillers: 'Свои слова-паразиты',
    settingsSpeechCustomFillersHint: 'Удаляются из готового текста целиком, не внутри других слов.',
    settingsSpeechCapitalizeSentences: 'Заглавная буква в начале предложения',
    settingsSpeechCapitalizeSentencesHint: 'Поднимает первую букву предложения и текста.',
    settingsSpeechFixDoubleCapitals: 'Исправлять двойные заглавные',
    settingsSpeechFixDoubleCapitalsHint: '«HEllo» → «Hello», но аббревиатуры вроде NASA не трогает.',
    settingsSpeechPhraseExpansions: 'Свои фразы-замены',
    settingsSpeechPhraseExpansionsHint: 'Целиком на границах слов: «омв» → «на моём пути». Длинная фраза выигрывает у короткой.',
    settingsSpeechPhraseTrigger: 'Слышится',
    settingsSpeechPhraseReplacement: 'Вставляется',
    settingsSpeechApplyInterviewVocab: 'Общий словарь собеседований',
    settingsSpeechApplyInterviewVocabHint: 'Применять те же правки «слышится → правильно», что и в собеседованиях, к диктовке.',
    settingsSpeechSharedVocab: 'Общие правки словаря',
    settingsSpeechSharedVocabHint: 'Один список для диктовки и собеседований: правки, сохранённые здесь, видны там, и наоборот.',
    settingsSpeechVocabWrong: 'Слышно',
    settingsSpeechVocabRight: 'Правильно',
    settingsSpeechChineseScript: 'Китайский шрифт',
    settingsSpeechChineseScriptHint: 'Применяется только к китайской речи.',
    settingsSpeechChineseAsTranscribed: 'Как распознано',
    settingsSpeechChineseSimplified: 'Упрощённый',
    settingsSpeechChineseTraditional: 'Традиционный',
    settingsSpeechPreferredLanguages: 'Предпочитаемые языки',
    settingsSpeechPreferredLanguagesHint: 'Показываются первыми в выборе языка.',
    settingsSpeechUnloadTimeout: 'Выгружать модель через',
    settingsSpeechUnloadNever: 'Никогда',
    settingsSpeechUnloadImmediately: 'Сразу',
    settingsSpeechUnloadMinutes: '{n} мин',
    settingsSpeechUnloadHour: '1 час',
    settingsSpeechCapabilityStreaming: 'Потоковая',
    settingsSpeechCapabilityTranslate: 'Перевод',
    settingsSpeechVadSileroNeedsDownload: 'Требуется загрузка модели Silero VAD (каталог: silero-vad, ~1.8 МБ).',
    settingsSpeechVadSileroDownloadBtn: 'Скачать silero-vad',
    settingsSpeechVadSileroDownloading: 'Загрузка silero-vad...',
    settingsSpeechVadSileroCatalogHint: 'Модель доступна в каталоге под именем «silero-vad».',
    settingsSpeechVadFallbackNotice: 'Внимание: используется резервный детектор по энергии. Причина:',
    settingsSpeechVadThreshold: 'Порог чувствительности VAD',
    settingsSpeechTestMic: 'Проверить микрофон',
    settingsSpeechTestMicStop: 'Остановить проверку',
    settingsSpeechMicLevel: 'Уровень входного сигнала',
    settingsSpeechDenoiseTitle: 'Шумоподавление и фильтры',
    settingsSpeechDenoiseSubtitle: 'Обработка микрофона перед распознаванием речи',
    settingsSpeechDenoiseRnnoise: 'Нейросетевой шумодав (RNNoise)',
    settingsSpeechDenoiseRnnoiseDesc: 'Устраняет фоновый шум и гул окружения с помощью рекуррентной нейросети.',
    settingsSpeechDenoiseHighpass: 'Фильтр высоких частот (High-pass)',
    settingsSpeechDenoiseHighpassDesc: 'Срезает низкочастотный гул стола, микрофонные задувания и вибрации.',
    settingsSpeechDenoiseHighpassHz: 'Частота среза',
    settingsSpeechDenoiseGate: 'Шумовой гейт (Noise gate)',
    settingsSpeechDenoiseGateDesc: 'Глушит фоновый шум и дыхание в паузах. Может съедать тихую речь — включайте только при шумном фоне.',
    settingsSpeechDenoiseGateDb: 'Порог срабатывания гейта',
    settingsSpeechDenoiseAgc: 'Нормализация громкости (AGC)',
    settingsSpeechDenoiseAgcDesc: 'Выравнивает уровень громкости между тихими и громкими фразами.',
    settingsSpeechDenoiseAgcTargetDb: 'Целевой уровень громкости',
    settingsSpeechModelsGroupRussian: 'Русские модели (GigaAM)',
    settingsSpeechModelsGroupMultilingual: 'Многоязычные модели',
    settingsSpeechModelsGroupEnglishOnly: 'Только английский',
    settingsSpeechModelsGroupDownloaded: 'Загруженные',
    settingsSpeechModelsGroupAvailable: 'Доступные для скачивания',
    settingsSpeechModelLoaded: 'В памяти · {location}',
    settingsSpeechModelsStreamingBadge: 'Streaming',
    settingsSpeechModelsNoMatches: 'Нет моделей, соответствующих поиску или фильтрам.',
    settingsSpeechPasteMethod: 'Метод вставки',
    settingsSpeechPasteMethodCtrlV: 'Ctrl+V',
    settingsSpeechPasteMethodShiftInsert: 'Shift+Insert',
    settingsSpeechPasteMethodDirect: 'Прямой ввод',
    settingsSpeechClipboardBehavior: 'Поведение буфера обмена',
    settingsSpeechClipboardRestore: 'Восстанавливать предыдущее содержимое',
    settingsSpeechClipboardKeep: 'Оставлять распознанный текст',
    settingsSpeechPasteDelayBefore: 'Задержка перед вставкой (мс)',
    settingsSpeechPasteDelayAfter: 'Задержка после вставки (мс)',
    settingsSpeechAppendSpace: 'Добавлять пробел в конце',
    settingsSpeechAutoSubmit: 'Авто-отправка (Enter после вставки)',
    settingsSpeechFeedbackEnabled: 'Звуковой отклик',
    settingsSpeechFeedbackEnabledDesc: 'Воспроизводить звуки при начале и завершении записи',
    settingsSpeechFeedbackVolume: 'Громкость звуков',
    settingsSpeechSoundTheme: 'Звуковая тема',
    settingsSpeechSoundThemeDefault: 'По умолчанию',
    settingsSpeechSoundThemeSoft: 'Мягкая (Soft)',
    settingsSpeechSoundThemeMechanical: 'Механическая (Mechanical)',
    settingsSpeechPlayTestStart: 'Звук старта',
    settingsSpeechPlayTestStop: 'Звук остановки',
    settingsSpeechLanguage: 'Язык распознавания',
    settingsSpeechLanguageAuto: 'Автоопределение',
    settingsSpeechTranslateToEnglish: 'Переводить на английский',
    settingsSpeechTranslateToEnglishDesc: 'Распознанный текст на любом языке будет переведён на английский',
    settingsSpeechCustomWords: 'Собственный словарь',
    settingsSpeechCustomWordsPlaceholder: 'Слова и термины через запятую или с новой строки',
    settingsSpeechCustomWordsDesc: 'Подсказка для модели для редких терминов, имен и акронимов',
    settingsSpeechRemoveFillerWords: 'Удалять слова-паразиты',
    settingsSpeechRemoveFillerWordsDesc: 'Автоматически вырезать "эээ", "ну", "типа", "um", "uh" из текста',
    settingsSpeechHistoryEnabled: 'Сохранять историю диктовки',
    settingsSpeechHistoryLimit: 'Лимит записей в истории',
    settingsSpeechHistoryRetention: 'Срок хранения записей',
    settingsSpeechHistoryRetentionDays: '{count} дн.',
    settingsSpeechHistoryRetentionForever: 'Бессрочно',
    settingsSpeechHistoryClear: 'Очистить историю',
    settingsSpeechHistoryClearConfirm: 'Удалить все записи из истории?',
    settingsSpeechHistoryEmpty: 'История диктовки пуста',
    settingsSpeechHistorySearch: 'Поиск по истории...',
    settingsSpeechHistoryCopy: 'Копировать текст',
    settingsSpeechHistoryCopied: 'Скопировано!',
    settingsSpeechHistoryRetry: 'Распознать заново',
    settingsSpeechHistoryDelete: 'Удалить запись',
    settingsSpeechHistorySave: 'Сохранить',
    settingsSpeechHistoryUnsave: 'Убрать из сохранённых',
    settingsSpeechHistoryPlay: 'Слушать аудио',
    settingsSpeechHistoryDuration: 'Длительность: {duration}',
    settingsSpeechPostprocessEnabled: 'Включить ИИ пост-обработку',
    settingsSpeechPostprocessDesc: 'Автоматически улучшать пунктуацию, стиль и форматирование с помощью модели',
    settingsSpeechPostprocessPrompt: 'Системный промпт',
    settingsSpeechPostprocessPromptPlaceholder: 'Инструкции для ИИ...',
    settingsSpeechPostprocessTest: 'Тестовый прогон',
    settingsSpeechPostprocessTestInput: 'Текст для теста',
    settingsSpeechPostprocessTestRun: 'Обработать',
    settingsSpeechPostprocessTestResult: 'Результат',
    settingsSpeechOnboardingTitle: 'Настройка распознавания речи',
    settingsSpeechOnboardingSubtitle: 'Настройте локальную модель и горячую клавишу за 4 простых шага',
    settingsSpeechOnboardingStep1: '1. Выбор модели',
    settingsSpeechOnboardingStep2: '2. Загрузка',
    settingsSpeechOnboardingStep3: '3. Клавиша диктовки',
    settingsSpeechOnboardingStep4: '4. Проверка работы',
    settingsSpeechOnboardingNext: 'Далее',
    settingsSpeechOnboardingBack: 'Назад',
    settingsSpeechOnboardingFinish: 'Завершить настройку',
    settingsSpeechOnboardingSkip: 'Пропустить',
    settingsSpeechOnboardingStartTest: 'Нажмите и говорите для теста',
    settingsSpeechDebugTitle: 'Диагностика речи',
    settingsSpeechDebugPaths: 'Системные пути',
    settingsSpeechDebugModelsDir: 'Папка моделей',
    settingsSpeechDebugState: 'Текущее состояние',
    settingsSpeechDebugLastErrors: 'Последние ошибки',
    settingsSpeechDebugNoErrors: 'Ошибок нет',
    settingsSpeechDebugRerunOnboarding: 'Пройти мастер настройки заново',
    settingsSpeechAdvancedTitle: 'Расширенные настройки',
    settingsSpeechAccelerator: 'Ускоритель вычислений',
    settingsSpeechAcceleratorDesc: 'Устройство для распознавания речи Whisper (автовыбор, GPU или процессор)',
    settingsSpeechAcceleratorAuto: 'Автовыбор',
    settingsSpeechAcceleratorCpu: 'Процессор (CPU)',
    settingsSpeechAcceleratorNoGpu: 'Подходящие графические ускорители (GPU) не обнаружены',
    settingsSpeechAcceleratorMissing: 'Выбранное ранее устройство недоступно, используется автовыбор',
    settingsSpeechModelUnload: 'Выгрузка модели из памяти',
    settingsSpeechModelUnloadDesc: 'Автоматически освобождать память при отсутствии активности',
    settingsSpeechModelUnloadNever: 'Не выгружать',
    settingsSpeechModelUnload2Min: '2 минуты',
    settingsSpeechModelUnload5Min: '5 минут',
    settingsSpeechModelUnload10Min: '10 минут',
    settingsSpeechModelUnload15Min: '15 минут',
    dictationIndicatorRecording: 'Запись...',
    dictationIndicatorTranscribing: 'Распознаём…',
    dictationIndicatorCancel: 'Отмена',
    dictationIndicatorStop: 'Завершить',
    settingsWhisperModel: 'Модель Whisper',
    settingsWhisperTiny: 'Whisper Tiny (~75 МБ)',
    settingsWhisperBase: 'Whisper Base (~145 МБ)',
    settingsWhisperSmall: 'Whisper Small (~480 МБ)',
    settingsWhisperHint: 'Модель загрузится автоматически при первом включении.',
    sttErrorNoModel: 'Модель распознавания не загружена',
    sttErrorNoMic: 'Микрофон недоступен',
    sttErrorCloudRefused: 'Ошибка облачного распознавания',
    sttErrorInjectionFailed: 'Не удалось вставить текст в окно (скопировано в буфер)',
    sttErrorNetwork: 'Сетевая ошибка при загрузке модели или обращении к облаку',
    sttErrorDiskSpace: 'Недостаточно места на диске для загрузки модели',
    sttErrorModelVerifyFailed: 'Не удалось проверить целостность модели (не совпала контрольная сумма)',
    sttErrorHotkeyInvalid: 'Недопустимая комбинация клавиш',
    sttErrorHotkeyTaken: 'Комбинация клавиш уже занята другим приложением',
    sttErrorNoDevice: 'Устройство аудиовхода не найдено',
    sttErrorImportFailed: 'Не удалось импортировать модель .gguf',
    sttErrorPostprocessFailed: 'Ошибка ИИ пост-обработки транскрипта',
    sttNoticeHotkeyError: 'Не удалось активировать клавишу {hotkey}',
    sttNoticeHotkeyErrorWithReason: 'Не удалось активировать клавишу {hotkey}: {reason}',
    sttNoticeVadFallback: 'Детектор голоса переключён на {backend}',
    sttNoticeVadFallbackWithReason: 'Детектор голоса переключён на {backend}: {reason}',
    sttNoticeModelFailed: 'Не удалось загрузить модель {modelId}',
    sttNoticeModelFailedWithReason: 'Не удалось загрузить модель {modelId}: {reason}',
    sttNoticeDismiss: 'Закрыть уведомление',
    sttCopiedToClipboard: 'Текст скопирован в буфер обмена',
    sttInsertedIntoWindow: 'Текст вставлен в активное окно',
    settingsShortcutsHint: 'Список берётся из реестра горячих клавиш',
    settingsShortcutsEmpty: 'Горячие клавиши не зарегистрированы.',
    settingsAboutHint: 'Сборка, портативный режим и подключённые сервисы',
    settingsVersion: 'Версия Tempo',
    settingsVersionHint: 'Версия сборки приложения',
    settingsEnvironment: 'Режим окружения',
    settingsEnvironmentHint: 'Портативный каталог или установка',
    settingsPortable: 'Портативный режим',
    recTranscribe: 'Распознать речь',
    recTranscribeAll: 'Распознать все записи',
    recTranscript: 'Транскрипт',
    recTranscriptPending: 'Ожидает распознавания',
    recTranscriptFailed: 'Ошибка распознавания',
    recTranscriptDone: 'Распознано',
    sttEngineLocal: 'Локальная (Whisper)',
    sttEngineCloud: 'Облачная (BYOK)',
    sttDownloadCancel: 'Отменить',
    sttDeleteModel: 'Удалить модель',
    sttDownloadModel: 'Скачать модель',
    sttSize: 'Размер',
    sttQuality: 'Качество (WER)',
    sttModelInstalled: 'Установлена',
    settingsInstalled: 'Обычная установка',
    settingsUpdate: 'Обновление',
    settingsUpdateHint: 'Проверить доступные версии',
    settingsInstallUpdate: 'Установить обновление',
    settingsInstalling: 'Установка…',
    settingsGoogleAccount: 'Аккаунт Google',
    settingsActive: 'Активен',
    settingsUnlinked: 'Не привязан',
    settingsIntegrationsTab: 'Интеграции',
    settingsShortcutsTab: 'Горячие клавиши',
    settingsNotificationsTab: 'Уведомления',
    notifMissedTitle: 'Пропущенные будильники',
    notifMissedHint: 'Показывать карточку «Пропущено сегодня»',
    notifMissedMax: 'Строк в карточке',
    notifSoundTitle: 'Звук будильника',
    notifSoundHint: 'Звонить со звуком (иначе только экран)',
    notifVolume: 'Громкость',
    notifUpdatesTitle: 'Обновления',
    notifAutoCheck: 'Проверять автоматически при запуске',
    notifAutoCheckHint: 'Без проверки не будет баннера о новой версии',
    settingsAboutTab: 'О программе и аккаунт',
    navStats: 'Статистика',
    navStt: 'Диктовка',
    navSettings: 'Настройки',
    navInterview: 'Интервью',
    interviewStart: 'Начать сессию',
    interviewStop: 'Остановить',
    interviewQuestion: 'Вопрос',
    interviewAnswer: 'Ответить',
    interviewEmpty: 'Нет сообщений. Начните сессию или произнесите вопрос.',
    interviewError: 'Ошибка сессии',
    interviewStatusListening: 'Слушаем...',
    interviewStatusIdle: 'Остановлено',
    interviewStatusAnswering: 'Генерация ответа...',
    interviewScenarioInterview: 'Интервью',
    interviewScenarioChat: 'Чат',
    interviewScenarioCode: 'Код',
    interviewPlaceholder: 'Введите вопрос или говорите в микрофон...',
    interviewNote: 'Заметка',
    interviewNotePlaceholder: 'Добавить заметку к сессии...',
    interviewClear: 'Очистить',
    interviewOpenPill: 'Открыть пилюлю',
    interviewTabLive: 'Сессия',
    interviewTabHistory: 'История',
    interviewTabPrompts: 'Промпты',
    interviewHistoryTitle: 'История сессий',
    interviewHistoryEmpty: 'История сессий пуста',
    interviewHistoryTurns: 'реплик',
    interviewHistoryDelete: 'Удалить сессию',
    interviewHistoryDeleteConfirm: 'Удалить?',
    interviewHistoryNonTauri: 'История сессий доступна в настольной версии приложения.',
    interviewHistorySelectSession: 'Выберите сессию из списка слева для просмотра.',
    interviewPromptTitle: 'Пользовательские промпты',
    interviewPromptEmpty: 'Нет сохраненных промптов',
    interviewPromptNew: 'Новый промпт',
    interviewPromptEdit: 'Редактировать',
    interviewPromptName: 'Название промпта',
    interviewPromptBody: 'Системный промпт',
    interviewPromptSave: 'Сохранить',
    interviewPromptCancel: 'Отмена',
    interviewPromptDelete: 'Удалить промпт',
    interviewPromptDeleteConfirm: 'Удалить?',
    interviewPromptSetDefault: 'Сделать по умолчанию',
    interviewPromptUnsetDefault: 'Снять по умолчанию',
    interviewPromptDefaultBadge: 'По умолчанию',
    interviewPromptNonTauri: 'Управление промптами доступно в настольной версии приложения.',
    interviewTabContext: 'Контекст',
    interviewContextTitle: 'Документы контекста',
    interviewContextEmpty: 'Нет загруженных документов',
    interviewContextUpload: 'Загрузить документ',
    interviewContextUploadHint: 'Файлы .txt и .md до 200 КБ',
    interviewContextDelete: 'Удалить документ',
    interviewContextDeleteConfirm: 'Удалить?',
    interviewContextNonTauri: 'Документы контекста доступны в настольной версии приложения.',
    interviewContextEnable: 'Включить в контекст',
    interviewContextDisable: 'Отключить из контекста',
    interviewContextErrorTooLarge: 'Файл превышает лимит 200 КБ',
    interviewContextErrorInvalidType: 'Поддерживаются только файлы .txt и .md',
    interviewContextErrorRead: 'Не удалось прочитать файл',
    resume_title: 'Резюме',
    resume_upload: 'Загрузить резюме',
    resume_empty: 'Резюме не загружено',
    vacancy_title: 'Вакансия',
    vacancy_upload: 'Загрузить вакансию',
    vacancy_empty: 'Вакансия не загружена',
    job_profiles_title: 'Профили вакансий',
    job_create_placeholder: 'Название вакансии...',
    job_create_button: 'Создать',
    job_activate: 'Активировать',
    job_active: 'Активен',
    job_no_resume: 'Без резюме',
    job_no_vacancy: 'Без вакансии',
    job_empty: 'Нет профилей вакансий',
    job_delete: 'Удалить',
    job_delete_confirm: 'Подтвердить?',
    job_select_resume: 'Выбрать резюме',
    job_select_vacancy: 'Выбрать вакансию',
    memory_title: 'Память',
    memory_empty: 'Память пуста',
    extractErr_ext: 'Неподдерживаемый формат файла (поддерживаются .pdf, .docx, .txt, .md)',
    extractErr_size: 'Файл превышает лимит размера (5 МБ)',
    extractErr_empty: 'Документ не содержит текста',
    extractErr_generic: 'Ошибка чтения файла',
    interviewTabLearn: 'Обучение',
    interviewLearnTitle: 'Правила и коррекции',
    interviewLearnEmpty: 'Нет сохраненных правил. Добавьте вручную или сохраняйте удачные ответы реплик.',
    interviewLearnNew: 'Новое правило',
    interviewLearnEdit: 'Редактировать правило',
    interviewLearnText: 'Текст правила или коррекции',
    interviewLearnSave: 'Сохранить',
    interviewLearnCancel: 'Отмена',
    interviewLearnDelete: 'Удалить правило',
    interviewLearnDeleteConfirm: 'Удалить?',
    interviewLearnEnable: 'Включить правило',
    interviewLearnDisable: 'Отключить правило',
    interviewLearnCapture: 'Сохранить как правило',
    interviewLearnNonTauri: 'Обучение и правила доступны в настольной версии приложения.',
    interviewLearnSourceManual: 'Вручную',
    interviewLearnSourceAnswer: 'Из ответа',
    interviewScoreButton: 'Оценить сессию',
    interviewScoreScoring: 'Оценка...',
    interviewScoreTitle: 'Оценка сессии',
    interviewScoreBadge: 'Балл',
    interviewScoreEmpty: 'Сессия еще не оценена',
    interviewScoreError: 'Не удалось получить оценку',
    turnGateWaiting: 'Ждёт продолжения',
    turnGateForce: 'Ответить всё равно',
    turnGate_waiting: 'Ждёт продолжения',
    turnGate_force: 'Ответить всё равно',
    interviewAutoAskOn: 'Автоответ вкл',
    interviewAutoAskOff: 'Автоответ выкл',
    interviewAutoAskAria: 'Автоматический ответ на распознанные вопросы',
    autoAsk_on: 'Автоответ вкл',
    autoAsk_off: 'Автоответ выкл',
    autoAsk_aria: 'Автоматический ответ на распознанные вопросы',
    interviewLoopbackOn: 'Системный звук вкл',
    interviewLoopbackOff: 'Системный звук выкл',
    interviewLoopbackAria: 'Захват системного звука (Loopback)',
    loopback_on: 'Системный звук вкл',
    loopback_off: 'Системный звук выкл',
    loopback_aria: 'Захват системного звука (Loopback)',
    thought_title: 'Ход мыслей',
    thought_copy: 'Скопировать ответ',
    thought_copied: 'Скопировано',
    thought_toggle: 'Рассуждения',
    livecode_plan: 'План решения',
    livecode_copy: 'Скопировать код',
    livecode_copied: 'Код скопирован',
    livecode_narration: 'Пояснение',
    mode_interview: 'Ответ',
    mode_thought: 'Мысли',
    mode_livecode: 'Код',
    subtitle_original: 'Оригинал',
    subtitle_translation: 'Перевод',
    subtitle_translating: 'Перевод...',
    vocab_title: 'Словарь коррекций',
    vocab_empty: 'Нет сохраненных коррекций',
    vocab_wrong: 'Распознано неверно',
    vocab_right: 'Правильный вариант',
    vocab_save: 'Сохранить',
    vocab_cancel: 'Отмена',
    vocab_delete: 'Удалить',
    vocab_edit: 'Добавить коррекцию',
    vocab_saved: 'Коррекция сохранена',
    feedback_thumbs_up_aria: 'Полезный ответ',
    feedback_thumbs_down_aria: 'Неудачный ответ',
    feedback_toast_up: 'Спасибо за отзыв!',
    feedback_toast_saved: 'Правило стиля сохранено',
    feedback_reasons_title: 'Что не так с ответом?',
    feedback_note_placeholder: 'Дополнительное пожелание к стилю (необязательно)...',
    feedback_submit: 'Сохранить правило',
    feedback_cancel: 'Отмена',
    feedback_reason_verbosity: 'Многословие',
    feedback_reason_academic_tone: 'Академический тон',
    feedback_reason_cliches: 'Штампы и клише',
    feedback_reason_too_long: 'Слишком длинно',
    feedback_reason_too_short: 'Слишком коротко',
    feedback_reason_off_topic: 'Не по теме',
    feedback_reason_wrong_lang: 'Не тот язык',
    feedback_reason_no_example: 'Нет примеров',
    feedback_reason_too_formal: 'Слишком формально',
    feedback_reason_repeats_question: 'Повторяет вопрос',
    feedback_reason_misses_context: 'Упускает контекст',
    feedback_reason_other: 'Другое',
    banner_candidate_title: 'Обнаружено пожелание к стилю ответа',
    banner_candidate_apply: 'Применить',
    banner_candidate_dismiss: 'Отклонить',
    banner_candidate_aria: 'Предложение правила',
    watch_prompt_title: 'Замечено повторяющееся пожелание к ответам',
    watch_shorten_title: 'Вы несколько раз запросили краткие ответы',
    watch_elaborate_title: 'Вы несколько раз запросили подробные ответы',
    watch_shorten_rule: 'Отвечать более кратко и лаконично',
    watch_elaborate_rule: 'Давать более подробные и развернутые ответы',
    watch_apply: 'Добавить правило',
    watch_dismiss: 'Не напоминать',
    interviewTabSetup: 'Настройки',
    historySearch_placeholder: 'Поиск по истории...',
    historySearch_empty: 'Сессии не найдены',
    historyExport_all: 'Экспорт всех',
    historyExport_json: 'Экспорт JSON',
    historyExport_md: 'Экспорт Markdown',
    threadExport_button: 'Экспорт чата',
    threadSend_placeholder: 'Введите сообщение или заметку...',
    threadSend_send: 'Отправить',
    threadSend_roleQuestion: 'Вопрос',
    threadSend_roleNote: 'Заметка',
    promptsSearch_placeholder: 'Поиск по промптам...',
    promptsSearch_empty: 'Промпты не найдены',
    template_sectionTitle: 'Встроенные шаблоны',
    template_apply: 'Применить',
    template_applied: 'Шаблон применен',
    wizard_button: 'AI-мастер',
    wizard_title: 'Мастер системных промптов',
    wizard_descPlaceholder: 'Опишите роль, компанию или требования к ответам...',
    wizard_generate: 'Сгенерировать',
    wizard_generating: 'Генерация...',
    wizard_error: 'Не удалось сгенерировать промпт',
    wizard_cancel: 'Отмена',
    setup_title: 'Настройки интервью',
    responses_title: 'Параметры ответов',
    responses_lenLabel: 'Длина ответа',
    responses_lenAuto: 'Авто',
    responses_lenShort: 'Короткий (~200)',
    responses_lenMedium: 'Средний (~600)',
    responses_lenLong: 'Развернутый (~1200)',
    responses_langLabel: 'Язык ответов',
    responses_langAuto: 'Авто',
    responses_langRu: 'Русский',
    responses_langEn: 'English',
    responses_autoscroll: 'Автопрокрутка ленты',
    responses_autoscrollDesc: 'Прокручивать экран к новым сообщениям',
    audio_title: 'Аудиоустройства',
    audio_micLabel: 'Микрофон (я)',
    audio_loopbackLabel: 'Захват звука системы (собеседник)',
    audio_refresh: 'Обновить устройства',
    audio_defaultDevice: 'Системное устройство по умолчанию',
    audio_noDevices: 'Устройства не найдены',
    screenshotCfg_title: 'Конфигурация скриншотов',
    screenshotCfg_methodLabel: 'Метод захвата',
    screenshotCfg_fullscreen: 'Весь экран',
    screenshotCfg_region: 'Выделенная область',
    screenshotCfg_modeLabel: 'Режим обработки',
    screenshotCfg_manual: 'Ручное прикрепление',
    screenshotCfg_auto: 'Автоматическая отправка',
    setup_linksTitle: 'Службы и настройки',
    setup_linkStt: 'Каталог моделей STT',
    setup_linkAi: 'Провайдеры AI',
    setup_currentBadge: 'Текущий провайдер',
    navDailyPlanning: 'План на день',
    toggleSidebar: 'Свернуть/развернуть боковую панель',
    sttScreenTitle: 'Распознавание речи (STT)',
    sttScreenSubtitle: 'Настройки моделей, клавиш, индикации и звука',
    sttTabModels: 'Модели',
    sttTabKeys: 'Клавиши',
    sttTabAnimation: 'Анимация',
    sttTabSound: 'Звук',
    sttTabText: 'Текст',
    sttTabHistory: 'История',
    sttTabAdvanced: 'Расширенные',
    sttAnimationTitle: 'Внешний вид индикатора',
    sttAnimationWave: 'Волна вместо полоски',
    sttAnimationWaveDesc: 'Отображает живую ленту волн Handy с подсветкой при диктовке',
    sttAnimationWaveBars: 'Количество столбиков волны',
    sttAnimationWaveBarsDesc: 'Ширина и детализация ленты волны (от 12 до 48)',
    sttAnimationOverlay: 'Отображать плавающий индикатор',
    sttAnimationOverlayDesc: 'Показывать индикатор диктовки поверх всех окон',
    // Screen titles & headings
    titleDashboard: 'Дашборд',
    titleAlarms: 'Будильники',
    titleTasks: 'Задачи',
    titleNotes: 'Заметки',
    titleStats: 'Статистика',
    titleSettings: 'Настройки',

    // Settings section names
    searchPlaceholder: 'Поиск по функциям и содержимому',
    searchEmpty: 'Начните печатать — или выберите команду',
    searchNoResults: 'Ничего не найдено',
    searchGroupCommands: 'Команды',
    searchGroupScreens: 'Экраны',
    searchGroupAlarms: 'Будильники',
    searchGroupSessions: 'Сессии',
    searchHintOpen: 'Открыть',
    changeAccent: 'Сменить акцент',
    navLists: 'Списки',
    commonAdd: 'Добавить',
    commonLoading: 'Загрузка…',
    titleLists: 'Списки',
    tasksNew: 'Новая задача',
    tasksEmpty: 'Пока пусто. Добавьте задачу — она появится здесь.',
    tasksCompleted: 'Выполненные',
    tasksSubtasks: 'Подзадачи',
    tasksPriority: 'Приоритет',
    priorityNone: 'Обычный',
    priorityLow: 'Низкий',
    priorityMedium: 'Средний',
    priorityHigh: 'Высокий',
    tasksDueDate: 'Срок',
    tasksStartAt: 'Начало',
    tasksPlanned: 'Запланировано',
    tasksMinutesShort: 'мин',
    tasksDelete: 'Удалить',
    tasksSortManual: 'Вручную',
    tasksSortDue: 'По сроку',
    tasksSortPriority: 'По приоритету',
    tasksAddSubtask: 'Добавить подзадачу',
    listsNew: 'Новый список',
    listsEmpty: 'Пустой список',
    listsName: 'Название',
    listsToTask: 'В задачу',
    listsDelete: 'Удалить список',
    navCalendar: 'Календарь',
    calendarMonth: 'Месяц',
    calendarWeek: 'Неделя',
    calendarDay: 'День',
    calendarToday: 'Сегодня',
    calendarNewEvent: 'Новое событие',
    calendarEditEvent: 'Редактировать событие',
    calendarDeleteEvent: 'Удалить событие',
    calendarEventTitle: 'Название события',
    calendarAllDay: 'Весь день',
    calendarStart: 'Начало',
    calendarEnd: 'Конец',
    calendarLocation: 'Место проведения',
    calendarSource: 'Источник',
    calendarSourceLocal: 'Локальный',
    calendarSourceGoogle: 'Google',
    calendarSourceTask: 'Задача',
    calendarFilterAll: 'Все события',
    calendarShowTasks: 'Показывать задачи',
    calendarEmptyMonth: 'В этом месяце нет событий',
    calendarEmptyDay: 'На этот день нет событий',
    calendarSave: 'Сохранить',
    calendarCancel: 'Отмена',
    calendarConfirmDelete: 'Удалить это событие?',
    calendarTimeSlotError: 'Время окончания не может быть раньше времени начала',

    navDay: 'День',
    titleDay: 'Планирование дня',
    dayStepPlan: 'План',
    dayStepExecute: 'День',
    dayStepReview: 'Обзор',
    dayToday: 'Сегодня',
    dayTomorrow: 'Завтра',
    dayYesterday: 'Вчера',
    dayEmpty: 'На этот день ничего не запланировано',
    dayEmptyHint: 'Выберите задачи на сегодня и расставьте их по слотам — или добавьте событие.',
    dayPickMain: 'Выберите главное на сегодня',
    dayUnplanned: 'Без времени',
    dayDone: 'Сделано за день',
    dayUnfinished: 'Незавершённое',
    dayCarryOver: 'Перенести на завтра',
    dayCarriedOver: 'Перенесено на завтра',
    dayAllDay: 'Весь день',
    dayConflict: 'Пересечение',
    dayConflictHint: 'Это время уже занято — выберите другое',
    dayNewEvent: 'Новое событие',
    dayEventTitle: 'Название события',
    dayFromGoogle: 'Из Google',
    rollover: 'Перенос задач',
    rolloverAfter: 'Переносить после',
    rolloverHint: 'Незавершённые задачи прошлых дней переезжают на сегодня, устаревшее время начала очищается.',
    rolloverTimezone: 'Часовой пояс',
    rolloverDisabledHint: 'Выключено: задачи остаются в своих днях.',
    notesNew: 'Новая заметка',
    notesEmpty: 'Пока пусто. Создайте первый документ.',
    notesBody: 'Текст заметки',
    notesPreview: 'Просмотр',
    notesBacklinks: 'Упоминается в',
    notesNoBacklinks: 'Нигде не упоминается',
    notesCreateTarget: 'Создать заметку',
    notesBrokenLink: 'Ссылка ведёт в никуда',
    notesDelete: 'Удалить заметку',
    notesPin: 'Закрепить',
    notesUnpin: 'Открепить',
    notesLinkHint: '[[ — ссылка на другую заметку',
    vaultTitle: 'Хранилище',
    vaultFolder: 'Папка',
    vaultChangeFolder: 'Сменить папку',
    vaultOpenFolder: 'Открыть в проводнике',
    vaultRefresh: 'Обновить',
    vaultToday: 'Сегодня',
    vaultNewNote: 'Новая заметка',
    vaultNewFolder: 'Новая папка',
    vaultRename: 'Переименовать',
    vaultDelete: 'Удалить',
    vaultConfirmDelete: 'Удалить {name}?',
    vaultExternalChanged: 'Файл был изменён снаружи',
    vaultReload: 'Перезагрузить с диска',
    vaultKeepMine: 'Оставить мою версию',
    vaultEmptyTree: 'В хранилище пока нет файлов',
    vaultMigrationDone: 'Заметки экспортированы в файлы',
    notesUnsaved: 'Есть несохранённые изменения',
    notesSaved: 'Сохранено',
    notesSaving: 'Сохранение…',
    notesDeleteConfirm: 'Удалить эту заметку? Файл будет удалён безвозвратно.',
    notesCancel: 'Отмена',
    notesTitle: 'Заголовок',
    notesExternalDeleted: 'Эта заметка была удалена вне редактора. Несохранённые изменения ещё на экране.',
    notesSaveAsNew: 'Сохранить как новую',
    notesDiscard: 'Отбросить',
    notesCollapseList: 'Свернуть список документов',
    notesExpandList: 'Развернуть список документов',
    editorPlaceholder: 'Начните писать…',
    notesFilesHint: 'Заметки хранятся как .md файлы',
    navRecordings: 'Записи',
    navPlayer: 'Плеер',
    playerAddFiles: 'Добавить файлы',
    playerQueue: 'Очередь',
    playerPlaylists: 'Плейлисты',
    playerNewPlaylist: 'Новый плейлист',
    playerEmptyQueue: 'Очередь пуста, добавьте файлы',
    playerNowPlaying: 'Сейчас играет',
    playerNoFile: 'Выберите аудио или видео',
    playerRemove: 'Убрать',
    playerImportError: 'Не удалось импортировать',
    vkConnect: 'Подключить VK',
    vkConnected: 'VK подключён',
    vkPasteLink: 'Ссылка на трек VK',
    vkAdd: 'Добавить',
    vkBadLink: 'Не ссылка на трек',
    vkNoToken: 'Сначала подключите VK',
    vkAppIdMissing: 'Укажите VK App ID в настройках',
    vkAppIdTitle: 'VK App ID для музыки',
    vkAppIdHint: 'ID приложения из vk.com/apps — нужен для кнопки входа VK в плеере.',
    recLibrary: 'Библиотека записей',
    recTabAudio: 'Звук',
    recTabScreen: 'Экран',
    recMic: 'Микрофон',
    recSystem: 'Системный звук',
    recDevice: 'Устройство',
    recDefaultDevice: 'По умолчанию',
    recSource: 'Источник',
    recMonitors: 'Мониторы',
    recWindows: 'Окна',
    recStart: 'Начать запись',
    recStop: 'Остановить',
    recPause: 'Пауза',
    recResume: 'Продолжить',
    recCancel: 'Отменить',
    recRecording: 'Идёт запись',
    recPaused: 'Пауза',
    recEmpty: 'Пока пусто. Запишите звук или экран — файлы лягут в ту же библиотеку, что и рисунки.',
    recDelete: 'Удалить запись',
    recRename: 'Переименовать',
    recDuration: 'Длительность',
    recSize: 'Размер',
    recNoDevices: 'Устройства записи не найдены.',
    recNoSources: 'Нет доступных мониторов или окон.',
    recPermissionMic: 'Микрофон недоступен',
    recPermissionScreen: 'Захват экрана недоступен',
    recPermissionHint: 'Проверьте, что приложение не выключено в разделе «Конфиденциальность → Микрофон» и что устройство не занято другой программой.',
    recDiscard: 'Отбросить запись',
    recKindAudio: 'Звук',
    recKindScreen: 'Экран',
    recPreviewHint: 'Кадр источника сохранится в медиа и появится в списке.',
    recConfirmScreen: 'Подтверждаю, что записываю этот источник',
    recConfirmNeeded: 'Отметьте подтверждение под списком источников — запись экрана начинается только после него.',
    recChannels: 'Каналы',
    recChannelsMono: 'Моно',
    recChannelsStereo: 'Стерео',
    playerPlay: 'Воспроизвести',
    playerPause: 'Пауза',
    playerSeek: 'Перемотка',
    playerVolume: 'Громкость',
    playerMute: 'Выключить звук',
    playerUnmute: 'Включить звук',
    navDrawings: 'Рисунки',
    drawingsNew: 'Новый рисунок',
    drawingsEmpty: 'Пока пусто. Создайте рисунок — холст бесконечный, рисуйте куда угодно.',
    drawToolPen: 'Перо',
    drawToolMarker: 'Маркер',
    drawToolEraser: 'Ластик',
    drawToolLine: 'Линия',
    drawToolRect: 'Прямоугольник',
    drawToolEllipse: 'Эллипс',
    drawToolText: 'Текст',
    drawColor: 'Цвет',
    drawWidth: 'Толщина',
    drawZoom: 'Масштаб',
    drawReset: 'Сбросить вид',
    drawExportPng: 'Экспорт PNG',
    drawExportSvg: 'Экспорт SVG',
    drawToolbarHint: 'Колесо — зум, средняя кнопка или пробел — панорама',
    drawingsDelete: 'Удалить рисунок',
    storageUsage: 'Занято медиа',
    storageUsageHint: 'Рисунки, записи и превью. Старое удаляется автоматически при превышении потолка.',
    pomodoroFocus: 'Фокус',
    pomodoroShortRest: 'Перерыв',
    pomodoroLongRest: 'Длинный перерыв',
    pomodoroIdle: 'Готов',
    pomodoroStopwatch: 'Стоп-вотч',
    pomodoroMode: 'Режим',
    pomodoroOf: 'из',
    pomodoroToday: 'Сегодня',
    pomodoroStart: 'Старт',
    pomodoroPause: 'Пауза',
    pomodoroReset: 'Сброс',
    pomodoroSkip: 'Пропустить фазу',
    pomodoroSettings: 'Помодоро',
    minutesShort: 'мин',
    pomodoroFocusLength: 'Длительность фокуса',
    pomodoroShortRestLength: 'Короткий перерыв',
    pomodoroLongRestLength: 'Длинный перерыв',
    pomodoroAutoStart: 'Автостарт фокуса',
    pomodoroAutoStartHint: 'Начинать следующий фокус самому после перерыва. Перерыв стартует сам всегда.',
    pomodoroCycleHint: 'После четвёртого помодоро идёт длинный перерыв.',
    focusAudio: 'Звук фокуса',
    focusAudioHint: 'Играет во время фокуса и замолкает на перерыве.',
    focusSoundNone: 'Без звука',
    focusSoundBrown: 'Коричневый шум',
    focusSoundWhite: 'Белый шум',
    focusSoundRain: 'Дождь',
    focusSoundCafe: 'Кофейня',
    dynamicBackground: 'Динамический фон',
    dynamicBackgroundHint: 'Оттенок фона следует за фазой таймера и временем суток.',
    settingsGeneral: 'Основные',
    settingsAppearance: 'Внешний вид и тема',
    settingsSound: 'Звук',
    settingsAI: 'ИИ ассистент',
    settingsShortcuts: 'Горячие клавиши',
    settingsIntegrations: 'Внешние календари и сервисы',
    settingsAbout: 'О Tempo',
    settingsSpeechToText: 'Речь в текст',

    // Shortcuts section UI
    shortcutsTitle: 'Горячие клавиши',
    shortcutsDescription: 'Клавиатурные комбинации для быстрой навигации и управления',
    shortcutGroupGeneral: 'Общие',
    shortcutGroupNavigation: 'Навигация',
    shortcutGroupActions: 'Действия',

    // Shortcut action labels
    shortcutSpotlight: 'Быстрый поиск (Spotlight)',
    shortcutToggleSidebar: 'Свернуть/развернуть боковую панель',
    shortcutNavNotes: 'Открыть заметки',
    shortcutNavStats: 'Открыть статистику',
    shortcutNavSettings: 'Открыть настройки',
    shortcutDrawing: 'Холст для рисования',
    shortcutRecordings: 'Аудиозаписи',
    shortcutChangeBackground: 'Сменить фон',
    shortcutResetMusic: 'Сбросить музыку',
    shortcutScreenshot: 'Снимок экрана',
    // Pill & parity shortcuts UI (P1)
    pillModeDictation: 'Диктовка',
    pillModeMeeting: 'Встреча',
    pillPin: 'Закрепить поверх окон',
    pillPinned: 'Закреплено',
    pillUnpinned: 'Откреплено',
    pillStealth: 'Скрытный режим (защита от записи)',
    pillStealthOn: 'Скрытный режим включен',
    pillStealthOff: 'Скрытный режим выключен',
    pillCodeMode: 'Режим кода',
    pillCodeModeOn: 'Режим кода включен',
    pillCodeModeOff: 'Режим кода выключен',
    pillOpacity: 'Прозрачность',
    pillExpand: 'Развернуть панель',
    pillCollapse: 'Свернуть панель',
    pillListening: 'Слушаю...',
    pillIdle: 'В ожидании',
    pillAnswering: 'Генерация ответа...',
    pillMicActive: 'Микрофон активен',
    pillMicMuted: 'Микрофон отключен',
    pillDockedPanel: 'Панель диалога',
    pillMode_dictation: 'Диктовка',
    pillMode_meeting: 'Встреча',
    pillMode_dictation_hint: 'Вставка в активное окно',
    pillMode_meeting_dual_me: 'Вы (микрофон)',
    pillMode_meeting_dual_them: 'Собеседник (система)',
    dictation_textarea_placeholder: 'Говорите в микрофон — распознанный текст появится здесь...',
    dictation_insert_btn: 'Вставить',
    dictation_copy_btn: 'Копировать',
    dictation_clear_btn: 'Очистить',
    dictation_copied: 'Скопировано',
    dictation_inserted: 'Вставлено',
    dictation_lang_note: 'Язык',
    dictation_target_hint: 'Вставка в фокус ввода',
    shortcutGroupPill: 'Плавающая пилюля',
    shortcutConflict: 'Конфликт с комбинацией',
    shortcutReset: 'Сбросить комбинацию',
    shortcutPillToggle: 'Показать / скрыть пилюлю',
    shortcutPillEsc: 'Контекстный Esc (скрыть / отменить)',
    shortcutPillOpenInterview: 'Открыть вкладку интервью',
    shortcutPillToggleLoopback: 'Переключить захват звука (loopback)',
    shortcutPillToggleDictation: 'Переключить запись микрофона',
    shortcutPillFocusInput: 'Фокус на поле ввода пилюли',
    shortcutPillCodeMode: 'Переключить режим кода',
    shortcutPillLangSwitch: 'Переключить язык (RU / EN)',
    shortcutPillScreenshot: 'Сделать снимок экрана',
    shortcutPillMove: 'Переместить пилюлю (стрелки)',
    chatYesterday: 'вчера',
    chatNew: 'Новый чат',
    chatClear: 'Очистить',
    chatClearTitle: 'Очистить текущий чат',
    chatModel: 'Модель',
    chatCustomModel: 'Своя модель...',
    chatRecentSessions: 'Недавние чаты',
    chatUntitled: 'Новый чат',

    // Window controls & sidebar (interfaces.md §2)
    titleBarMinimize: 'Свернуть',
    titleBarMaximize: 'Развернуть на весь экран',
    titleBarCloseToTray: 'Скрыть в трей (фоновая работа)',
    titleBarPin: 'Закрепить поверх всех окон',
    titleBarUnpin: 'Открепить',
    titleBarCompact: 'Свернуть в мини-виджет',
    sidebarCollapse: 'Свернуть меню',
    sidebarExpand: 'Развернуть меню',
    sidebarExit: 'Выход из Tempo',
    navSidebarLabel: 'Основная навигация',
    navGroupMain: 'Ассистент',
    navGroupTime: 'Время и фокус',
    navGroupCreate: 'Создание',
    navGroupTools: 'Инструменты',
    navLive: 'AI',
    liveHubStart: 'Запустить Live',
    liveHubSettings: 'Настройки Voice/Live',
    liveHubGuidePcTitle: 'Голосовое управление ПК',
    liveHubGuidePcBody: '«открой браузер, переключи окно, кликни…»',
    liveHubGuideDevTitle: 'Постановка задач разработки в OMP',
    liveHubGuideDevBody: '«опиши задачу своими словами → Tempo соберёт структурированный промпт и запустит OMP в Paseo»',
    liveHubGuideDictationTitle: 'Быстрая диктовка',
    liveHubGuideDictationBody: 'Ctrl+Space локально в любое окно',

    // Update (interfaces.md §2)
    updateIdle: 'Проверить обновления',
    updateChecking: 'Проверяем…',
    updateUpToDate: 'Версия актуальна',
    updateAvailable: 'Обновить до {version}',
    updateDownloading: 'Скачивание {percent}%',
    updateReady: 'Перезапустить',
    updateFailed: 'Не удалось обновить',

    // Chat and alarms (interfaces.md §2)
    chatNeedKey: 'Добавьте ключ в Настройки → ИИ',
    chatNewChat: 'Новый чат',
    alarmsQuickIn30: 'Через 30 минут',
    alarmsQuickTomorrow8: 'Завтра в 8:00',
    alarmsQuickDaily730: 'Каждый день в 7:30',

    // Swept component keys
    chatInputPlaceholder: 'Создать задачу, список, заметку, расписание…',
    chatCompiling: 'Анализирую и применяю…',
    chatSend: 'Отправить сообщение',
    chatOnline: 'Онлайн ИИ',
    chatOffline: 'Офлайн режим',

    // Stats (StatsView.tsx)
    statsLoading: 'Загружаем статистику…',
    statsFocusActivity: 'Активность фокуса',
    statsCurrentStreak: 'Текущая серия',
    statsLongest: 'Рекорд: {n}',
    statsDays: 'дней',
    statsFocusedTime: 'Время в фокусе',
    statsLast14Days: 'ПОСЛЕДНИЕ 14 ДНЕЙ',
    statsLast12Weeks: 'ПОСЛЕДНИЕ 12 НЕДЕЛЬ',

    // Speech (src/components/speech/)
    speechOverlayIndicator: 'Показывать индикатор записи',
    speechOverlayIndicatorHint: 'Уровень, режим и таймер во время диктовки (оверлей и пилюля)',
    speechRerunSetupHint: 'Сбросить состояние знакомства и запустить начальный мастер из 4 шагов',
    speechRerunSetup: 'Пройти мастер заново',
    speechClearLog: 'Очистить журнал',
    speechClearAllWords: 'Удалить все слова',
    speechClear: 'Очистить',
    speechAdd: 'Добавить',
    speechModelRussian: 'Русский (GigaAM)',
    speechModelMultilingual: 'Многоязычные (99+)',
    speechModelEnglishOnly: 'Только английский',
    speechSaved: 'Сохранённые',
    speechReady: 'Готово',
    speechStopTestRecording: 'Остановить пробную запись',
    speechClearShortcut: 'Сбросить сочетание',
    speechOnboardingSelectModel: 'Выберите локальную модель распознавания. Рекомендованные модели — разумный баланс скорости и точности.',

    // Bottom player (WinterBottomPlayer.tsx)
    playerToggleMenu: 'Меню навигации',
    playerPhaseSelector: 'Выбор фазы',
    playerTimerPresets: 'Наборы времени',
    playerStartTimer: 'Запустить таймер',
    playerPauseTimer: 'Пауза',
    playerResetTimer: 'Сбросить таймер',
    playerSkipPhase: 'Пропустить фазу',
    playerFocusAudio: 'Звук фокуса',
    playerFocusAudioActive: 'Звук фокуса включён',

    // Views & tools (Day, Calendar, Lists, Tasks, Notes, Recordings, Overlay, Timer, Palette)
    dayPreviousDay: 'Предыдущий день',
    dayNextDay: 'Следующий день',
    dayMarkTaskDone: 'Отметить задачу выполненной',
    dayMarkAsActive: 'Вернуть в работу',
    dayMarkAsCompleted: 'Отметить выполненной',
    dayToggleTask: 'Переключить задачу',
    calendarPrevious: 'Предыдущий месяц',
    calendarNext: 'Следующий месяц',
    calendarAddEvent: 'Добавить событие',
    listsRenameList: 'Переименовать список',
    listsRenameItem: 'Переименовать пункт',
    tasksMinutesPlaceholder: 'мин',
    notesTaskCompleted: 'Задача выполнена',
    notesTaskIncomplete: 'Задача не выполнена',
    recordingsPreviewAlt: 'Превью записи экрана',
    overlayClose: 'Закрыть оверлей',
    timerPomodoroMode: 'Режим «Помодоро»',
    timerStopwatchMode: 'Режим секундомера',
    paletteDialogLabel: 'Командная палитра',
    // Billing Core (U1-U4)
    billingTitle: 'Биллинг и таймшит',
    billingWeek: 'Неделя',
    billingPrevWeek: 'Предыдущая неделя',
    billingNextWeek: 'Следующая неделя',
    billingThisWeek: 'Текущая неделя',
    billingAddEntry: 'Добавить запись',
    billingEditEntry: 'Редактировать запись',
    billingDeleteEntry: 'Удалить',
    billingGenerateInvoice: 'Выставить счёт за неделю',
    billingNoEntries: 'Нет записей за выбранную неделю',
    billingTotalHours: 'Всего часов',
    billingBillableHours: 'Оплачиваемые часы',
    billingTotalAmount: 'К оплате',
    billingBillable: 'Оплачиваемый',
    billingDate: 'Дата',
    billingProject: 'Проект',
    billingDescription: 'Описание',
    billingHours: 'Часы',
    billingRate: 'Ставка/ч',
    billingAmount: 'Сумма',
    billingActions: 'Действия',
    billingStart: 'Начало',
    billingEnd: 'Конец',
    billingDuration: 'Длительность (ч)',
    billingProjectPlaceholder: 'Название проекта',
    billingNotePlaceholder: 'Что было сделано',
    billingConfirmDelete: 'Удалить эту запись времени?',
    billingLemonStatus: 'Lemon Squeezy',
    billingLemonConfigured: 'Настроен',
    billingLemonNotConfigured: 'не настроен',
    billingLemonKeyLabel: 'API-ключ Lemon Squeezy',
    billingLemonKeyPlaceholder: 'Введите API-ключ',
    billingPaymentUrlLabel: 'Ссылка на оплату',
    billingPaymentUrlPlaceholder: 'https://...',
    billingSaveSettings: 'Сохранить',
    billingSaved: 'Сохранено',
    billingSettingsTitle: 'Настройки оплаты',
    billingCreatePaymentLink: 'Создать ссылку на оплату',
    billingProjects: 'Проекты',
    billingProjectsTitle: 'Проекты и клиенты',
    billingAddProject: 'Новый проект',
    billingEditProject: 'Редактировать проект',
    billingDeleteProject: 'Удалить проект',
    billingProjectName: 'Название проекта',
    billingClient: 'Клиент',
    billingClientPlaceholder: 'Имя клиента',
    billingRatePerHour: 'Ставка в час',
    billingCurrency: 'Валюта',
    billingNoProjects: 'Нет созданных проектов',
    billingConfirmDeleteProject: 'Удалить этот проект?',
    billingSelectProject: 'Выберите проект',
    billingCustomProject: 'Вручную / другой',
    billingRateLabel: 'Ставка',
    billingCancel: 'Отмена',
    billingSave: 'Сохранить',
    invoiceTitle: 'СЧЁТ НА ОПЛАТУ',
    invoiceRef: 'Счёт №',
    invoiceDate: 'Дата счёта',
    invoicePeriod: 'Период',
    invoiceBilledTo: 'Плательщик',
    invoiceFrom: 'Исполнитель',
    invoiceItem: 'Услуга / Проект',
    invoiceHours: 'Часы',
    invoiceRate: 'Ставка',
    invoiceAmount: 'Сумма',
    invoiceTotalDue: 'Итого к оплате',
    invoicePaymentDetails: 'Реквизиты и оплата',
    invoicePaymentLink: 'Оплатить по ссылке',
    invoicePrint: 'Печать / PDF',
    invoiceClose: 'Закрыть',
    invoiceCurrency: 'Валюта',
    invoiceLanguage: 'Язык шаблона',
    invoiceLangRu: 'Русский',
    invoiceLangEn: 'English',
    invoiceMarkInvoiced: 'Пометить как выставленный',
    invoiceMarkedSuccess: 'Записи помечены выставленными',
    invoiceNoBillableLines: 'Нет оплачиваемых записей для выставления счёта',
    // Translation / Quick Translate
    tempo_translate_err_empty: 'Текст для перевода пуст',
    tempo_translate_err_offline: 'Нет подключения к сервису перевода',
    tempo_translate_err_auth: 'Ошибка авторизации: проверьте API-ключ',
    tempo_translate_err_timeout: 'Время ожидания ответа истекло',
    tempo_translate_err_model: 'Ошибка модели или некорректный целевой язык',
    tempo_translate_err_no_selection: 'Текст не выделен',
    tempo_translate_err_elevated: 'Окно запущено с повышенными правами; текст скопирован в буфер',
    tempo_translate_err_ocr_empty: 'В выделенной области текст не найден',
    tempo_translate_err_cancelled: 'Перевод отменён',
    tempo_translate_title: 'Быстрый перевод',
    tempo_translate_source: 'Исходный язык',
    tempo_translate_target: 'Целевой язык',
    tempo_translate_replace: 'Заменить в окне',
    tempo_translate_copy: 'Копировать',
    tempo_translate_copied: 'Скопировано!',
    tempo_translate_close: 'Закрыть',
    tempo_translate_translating: 'Перевод...',
    tempo_translate_detected: 'Определён язык',
    tempo_translate_swap: 'Поменять языки местами',
    tempo_translate_retry: 'Повторить',
    tempo_translate_hotkey_quick: 'Быстрый перевод выделения',
    tempo_translate_hotkey_replace: 'Замена выделения переводом',
    shortcutTranslateQuick: 'Быстрый перевод выделения',
    shortcutTranslateReplace: 'Замена выделения переводом',
    // Translation Panel & History (T3)
    tempo_translate_panel_title: 'Переводчик',
    tempo_translate_panel_source_label: 'Исходный текст',
    tempo_translate_panel_target_label: 'Перевод',
    tempo_translate_panel_back_trans: 'Обратный перевод',
    tempo_translate_panel_unwrap: 'Убрать переносы',
    tempo_translate_panel_copy: 'Копировать',
    tempo_translate_panel_paste: 'Вставить из буфера',
    tempo_translate_panel_clear: 'Очистить',
    tempo_translate_panel_swap: 'Поменять языки местами',
    tempo_translate_panel_pinned: 'Быстрые языки',
    tempo_translate_panel_cycle_hint: 'Ctrl+L: переключить пин',
    tempo_translate_panel_translating: 'Перевод...',
    tempo_translate_hist_title: 'История переводов',
    tempo_translate_hist_empty: 'История переводов пуста',
    tempo_translate_hist_clear: 'Очистить историю',
    tempo_translate_hist_restore: 'Восстановить',
    tempo_translate_hist_delete: 'Удалить из истории',
    tempo_translate_hist_count: 'записей (макс. 200)',
    tempo_translate_panel_source_auto: 'Авто',
    tempo_translate_panel_source_placeholder: 'Введите текст для перевода...',
    tempo_translate_panel_target_placeholder: 'Перевод появится здесь...',
    // Translation Comparison & Presets (T4)
    tempo_translate_cmp_title: 'Сравнение движков',
    tempo_translate_cmp_subtitle: 'Сравнение перевода на нескольких моделях',
    tempo_translate_cmp_primary: 'Основной движок',
    tempo_translate_cmp_secondary: 'Вторичный движок',
    tempo_translate_cmp_translating: 'Сравнение движков...',
    tempo_translate_cmp_error: 'Ошибка движка',
    tempo_translate_cmp_no_presets: 'Добавьте пресеты для сравнения движков',
    tempo_translate_cmp_copy: 'Скопировать перевод',
    tempo_translate_cmp_copied: 'Скопировано!',
    tempo_translate_cmp_empty_input: 'Введите текст выше для сравнения перевода',
    tempo_translate_cmp_diff: 'Различия',
    tempo_translate_cmp_active_pair: 'Пара для сравнения',
    tempo_translate_preset_title: 'Пресеты перевода',
    tempo_translate_preset_name: 'Название пресета',
    tempo_translate_preset_base_url: 'Базовый URL',
    tempo_translate_preset_model: 'Модель',
    tempo_translate_preset_api_key: 'API-ключ',
    tempo_translate_preset_api_key_stored: 'Сохранён в хранилище системы',
    tempo_translate_preset_api_key_placeholder: 'sk-...',
    tempo_translate_preset_add: 'Добавить пресет',
    tempo_translate_preset_edit: 'Редактировать пресет',
    tempo_translate_preset_delete: 'Удалить',
    tempo_translate_preset_save: 'Сохранить',
    tempo_translate_preset_cancel: 'Отмена',
    tempo_translate_preset_is_primary: 'Основной движок',
    tempo_translate_preset_primary_badge: 'Основной',
    tempo_translate_preset_active: 'Активный пресет',
    tempo_translate_preset_empty: 'Нет настроенных пресетов',
    tempo_translate_preset_id_invalid: 'ID пресета может содержать только a-z, 0-9 и дефисы',
    // Reference & Glossary (T6)
    tempo_translate_ref_title: 'Справочник',
    tempo_translate_ref_term_placeholder: 'Введите слово или выделите в тексте...',
    tempo_translate_ref_tab_dict: 'Определение',
    tempo_translate_ref_tab_wiki: 'Википедия',
    tempo_translate_ref_tab_images: 'Картинки',
    tempo_translate_ref_tab_glossary: 'Глоссарий',
    tempo_translate_ref_lookup: 'Найти',
    tempo_translate_ref_loading: 'Поиск...',
    tempo_translate_ref_empty: 'Ничего не найдено',
    tempo_translate_ref_empty_prompt: 'Введите слово для поиска в словарях и справочниках',
    tempo_translate_ref_license: 'Лицензия',
    tempo_translate_ref_source: 'Источник',
    tempo_translate_ref_open_link: 'Открыть страницу',
    tempo_translate_ref_glossary_file: 'CSV-файл глоссария',
    tempo_translate_ref_glossary_browse: 'Обзор...',
    tempo_translate_ref_glossary_term_col: 'Колонка слова (0-based)',
    tempo_translate_ref_glossary_def_col: 'Колонка значения (0-based)',
    tempo_translate_ref_glossary_save: 'Сохранить глоссарий',
    tempo_translate_ref_glossary_saved: 'Настройки глоссария сохранены',
    tempo_translate_ref_glossary_not_configured: 'Глоссарий не настроен. Укажите CSV-файл и колонки.',
    tempo_translate_ref_close_preview: 'Закрыть просмотр',
    tempo_translate_ref_error: 'Ошибка поиска',
    // OCR Screen Region (T5)
    tempo_translate_ocr_title: 'Экранный OCR',
    tempo_translate_ocr_hint: 'Выделите область экрана мышью. Esc — закрыть, повторное выделение — изменить область.',
    tempo_translate_ocr_copy_text: 'Копировать текст',
    tempo_translate_ocr_copy_trans: 'Скопировать перевод',
    tempo_translate_ocr_inject: 'Заменить в окне',
    tempo_translate_ocr_empty: 'В выделенной области текст не найден',
    tempo_translate_ocr_recognizing: 'Распознавание и перевод...',
    tempo_translate_ocr_recrop: 'Перевыделить',
    tempo_translate_ocr_cancel: 'Отмена',
    // AI-Text & Rules (T7)
    tempo_translate_ai_title: 'AI-текст',
    tempo_translate_ai_tab_summarize: 'Суммаризация',
    tempo_translate_ai_tab_rewrite: 'Рерайт',
    tempo_translate_ai_tab_rules: 'Правила автозамены',
    tempo_translate_ai_len_short: 'Кратко',
    tempo_translate_ai_len_medium: 'Средне',
    tempo_translate_ai_len_detailed: 'Подробно',
    tempo_translate_ai_style_formal: 'Деловой',
    tempo_translate_ai_style_casual: 'Разговорный',
    tempo_translate_ai_style_concise: 'Лаконичный',
    tempo_translate_ai_style_detailed: 'Развёрнутый',
    tempo_translate_ai_style_simplified: 'Упрощённый',
    tempo_translate_ai_btn_summarize: 'Суммаризировать',
    tempo_translate_ai_btn_rewrite: 'Переписать',
    tempo_translate_ai_processing: 'Обработка AI...',
    tempo_translate_ai_result_placeholder: 'Результат AI появится здесь...',
    tempo_translate_ai_copy: 'Копировать результат',
    tempo_translate_ai_to_cabinet: 'В кабинет',
    tempo_translate_ai_rules_title: 'Правила автозамены',
    tempo_translate_ai_rules_applied: 'Применено правил',
    tempo_translate_ai_rules_add: 'Добавить правило',
    tempo_translate_ai_rules_find: 'Найти',
    tempo_translate_ai_rules_replace: 'Заменить на',
    tempo_translate_ai_rules_empty: 'Нет правил автозамены',
    // Document Translation (T8)
    tempo_translate_doc_title: 'Документы',
    tempo_translate_doc_select_file: 'Выбрать файл...',
    tempo_translate_doc_no_file: 'Файл не выбран',
    tempo_translate_doc_start: 'Перевести документ',
    tempo_translate_doc_cancel: 'Отменить',
    tempo_translate_doc_progress: 'Перевод документа...',
    tempo_translate_doc_open_result: 'Открыть результат',
    tempo_translate_doc_completed: 'Перевод завершён!',
    tempo_translate_doc_error: 'Ошибка перевода документа',
    tempo_translate_doc_supported_formats: 'Поддерживаются форматы: TXT, MD, SRT, VTT, DOCX',
    // Notes Editor (T1-T3)
    notes_editor_slash_h1: 'Заголовок 1',
    notes_editor_slash_h2: 'Заголовок 2',
    notes_editor_slash_h3: 'Заголовок 3',
    notes_editor_slash_bullet: 'Маркированный список',
    notes_editor_slash_ordered: 'Нумерованный список',
    notes_editor_slash_task: 'Список задач',
    notes_editor_slash_quote: 'Цитата',
    notes_editor_slash_code: 'Блок кода',
    notes_editor_slash_hr: 'Разделитель',
    notes_editor_slash_table3x3: 'Таблица 3×3',
    notes_editor_slash_canvas: 'Рисунок Excalidraw',
    notes_editor_slash_canvas_tooltip: 'Сохраните заметку, чтобы вставить рисунок',
    notes_editor_slash_no_matches: 'Нет подходящих команд',
    notes_editor_block_duplicate: 'Дублировать',
    notes_editor_block_delete: 'Удалить',
    notes_editor_block_turn_into: 'Превратить в',
    notes_editor_block_turn_h1: 'Заголовок 1',
    notes_editor_block_turn_h2: 'Заголовок 2',
    notes_editor_block_turn_h3: 'Заголовок 3',
    notes_editor_block_turn_quote: 'Цитату',
    notes_editor_block_turn_code: 'Код',
    notes_editor_block_handle_label: 'Действия с блоком',
    notes_outline_title: 'Оглавление',
    notes_outline_empty: 'В документе нет заголовков',
    notes_outline_toggle: 'Оглавление',
    notes_links_title: 'Связи',
    notes_links_backlinks: 'Упоминается в',
    notes_links_no_backlinks: 'Нигде не упоминается',
    notes_links_create_target: 'Создать «{title}»',
    notes_canvas_title: 'Рисунок',
    notes_canvas_click_to_open: 'Нажмите, чтобы открыть канву',
    notes_canvas_missing: 'Рисунок не найден',
    notes_canvas_invalid: 'Недопустимый путь к рисунку',
    notes_canvas_corrupt: 'Файл рисунка повреждён',
    notes_canvas_loading: 'Загрузка рисунка...',
    // Gemini Live Voice (Slice 5)
    settingsVoiceTab: 'Голос',
    settingsMemoryTab: 'Память и контекст',
    settingsVoiceModel: 'Модель разговора (Live)',
    settingsVoiceExecutorTitle: 'Модель исполнителя (экран и GUI)',
    settingsVoiceExecutorHint: 'Разделите роли: дорогая Live-модель ведёт диалог, а дешёвая облачная или бесплатная локальная Vision-модель (Ollama Qwen3-VL / Gemini Flash) находит кнопки и управляет экраном по запросу — без непрерывного видеопотока.',
    settingsVoiceExecutorMode: 'Режим исполнителя',
    settingsVoiceExecutorModeSame: 'Та же модель (Gemini Live)',
    settingsVoiceExecutorModeExternal: 'Отдельная модель исполнителя (дешевле / локально)',
    settingsVoiceExecutorPreset: 'Быстрый пресет',
    settingsVoiceExecutorProvider: 'Протокол провайдера',
    settingsVoiceExecutorBaseUrl: 'Base URL исполнителя',
    settingsVoiceExecutorModel: 'Модель исполнителя',
    settingsVoiceExecutorKey: 'API-ключ исполнителя (опционально)',
    settingsVoiceExecutorKeyPlaceholder: 'Пусто — используется ключ Google Live / локально для Ollama',
    settingsVoiceExecutorKeySaved: 'Ключ исполнителя сохранён в системном хранилище',
    settingsVoiceExecutorFetchModels: 'Загрузить модели',
    settingsVoiceVadSilence: 'Пауза тишины VAD (отклик после речи)',
    settingsVoiceControlTitle: 'Управление ПК и оптимизация',
    settingsVoiceFrameDedup: 'Пропускать неизменные кадры',
    settingsVoiceFrameDedupHint: 'Не отправляет дубликаты экрана в простое (экономия токенов до 4–5×)',
    settingsVoicePostActionFrame: 'Скриншот сразу в ответе инструмента',
    settingsVoicePostActionFrameHint: 'Прикрепляет свежий кадр прямо в toolResponse после кликов и ввода',
    settingsVoiceTakeoverGuard: 'Мгновенный перехват управления (Takeover)',
    settingsVoiceTakeoverGuardHint: 'Останавливает GUI-действия при сдвиге мыши, нажатии клавиш или Esc',
    settingsVoiceSmoothMouse: 'Плавное движение курсора',
    settingsVoiceSmoothMouseHint: 'Интерполирует перемещение мыши, чтобы вы видели траекторию клика',
    settingsVoiceParkWindow: 'Прятать окно Tempo под кликом',
    settingsVoiceParkWindowHint: 'Временно скрывает неактивное окно Tempo, если целевая кнопка под ним',
    settingsVoiceOcrGrounding: 'Локальный WinRT OCR для координат',
    settingsVoiceOcrGroundingHint: 'Оффлайн-поиск русских и английских кнопок за $0 и <150 мс',
    settingsVoiceFastLocal: 'Мгновенные локальные команды без LLM',
    settingsVoiceFastLocalHint: '«прокрути вниз», «открой калькулятор», «нажми ctrl+c», «скриншот» за <15 мс',
    settingsVoiceTransport: 'Голосовой транспорт',
    settingsVoiceTransportGemini: 'Gemini Live (реальное время WebSocket)',
    settingsVoiceTransportLocal: 'Локальный STT + Исполнитель ($0 в простое)',
    settingsVoiceTransportHint: 'Локальный режим использует Whisper/Parakeet оффлайн и вызывает модель исполнителя только на реальные фразы',
    settingsVoiceCoderProvider: 'Провайдер агента разработки (OMP/Paseo)',
    settingsVoiceCoderModel: 'Предпочитаемая модель кодера (опционально)',
    settingsVoiceCoderHint: 'Используется по умолчанию при запуске задач разработки через dev_start_task',
    settingsVoiceSpeechGated: 'Speech-Gated Vision (кадры только при речи)',
    settingsVoiceSpeechGatedHint: 'Пропускает кадры экрана в тишине — экономит 80–90% стоимости видеопотока',
    settingsVoiceGlobalEsc: 'Глобальная аварийная кнопка Esc',
    settingsVoiceGlobalEscHint: 'Регистрируется только во время GUI-действий для мгновенной остановки',
    settingsVoiceAutoOpenHud: 'Автоматически открывать плавающий HUD-виджет',
    settingsVoiceAutoOpenHudHint: 'Показывает виджет визуализации агента поверх окон при запуске Live-режима (можно закрыть крестиком или через ПКМ)',
    settingsVoiceOverlayInvisible: 'Скрывать виджет от скриншотов (Invis-режим)',
    settingsVoiceOverlayInvisibleHint: 'Выключено: виджет и оверлеи видны на скриншотах. Включено: исключаются из захвата экрана (WDA_EXCLUDEFROMCAPTURE)',
    settingsVoiceHeadphonesMode: 'Режим наушников (мгновенное перебивание)',
    settingsVoiceHeadphonesModeHint: 'Отключает подавление эха динамиков для мгновенного barge-in, если звук идёт в наушники',
    settingsNotesTab: 'Заметки',
    settingsNotesTitle: 'Хранилище заметок',
    settingsNotesSubtitle: 'Укажите папку на диске, в которой Tempo хранит и индексирует Markdown-заметки',
    settingsNotesPathLabel: 'Путь к папке хранилища заметок',
    settingsNotesPathPlaceholder: 'Например: D:\\Notes\\Tempo',
    settingsNotesBrowse: 'Выбрать папку…',
    settingsNotesSave: 'Сохранить путь',
    settingsNotesOpenFolder: 'Открыть папку',
    settingsNotesSaved: 'Путь сохранён ({count} заметок проиндексировано)',
    settingsVoicePrivateMode: 'Приватный режим Live',
    settingsVoicePrivateModeHint: 'Не сохраняет транскрипты, не подставляет прошлую сессию и отключает авто-память Hindsight',
    settingsVoiceNarrationMode: 'Непрерывное повествование',
    settingsVoiceNarrationModeHint: 'Позволяет длинные рассказы и чтение без обрыва на 1–2 фразах до команды «стоп»',
    settingsVoiceMicroJudge: 'Two-Brain Micro-Judge',
    settingsVoiceMicroJudgeHint: 'Быстрая лёгкая модель для дешёвых проверок экрана перед вызовом основной модели',
    settingsVoiceMicroJudgeModel: 'Модель Micro-Judge',
    settingsVoiceCdpPort: 'Порт Browser CDP (127.0.0.1)',
    settingsVoiceLocalMcpServer: 'Локальный MCP-сервер TEMPO (opt-in)',
    settingsVoiceLocalMcpServerHint: 'Открывает защищённые инструменты экрана для Claude Code / Codex / Hermes только на 127.0.0.1',
    settingsVoiceLocalMcpPort: 'Порт локального MCP',
    settingsVoiceAmbientFilter: 'Фильтрация смыслов (как в Skydive)',
    settingsVoiceAmbientFilterHint: 'Агент слушает всё, но молчит на мычание, бубнёж, мысли вслух и разговоры не с ним',
    settingsVoiceAmbientFilterOff: 'Выкл (отвечать на всё)',
    settingsVoiceAmbientFilterSmart: 'Умный (Skydive)',
    settingsVoiceAmbientFilterWake: 'По имени (Темпо)',
    settingsVoiceWakeWords: 'Ключевые слова обращения',
    settingsVoiceWakeWordsHint: 'Через запятую — всегда привлекают внимание агента (например: Темпо, Tempo)',
    liveAmbientFilterSmart: 'Фильтр: Умный',
    liveAmbientFilterWake: 'Фильтр: По имени',
    liveAmbientFilterOff: 'Фильтр: Выкл',
    settingsVoiceCustomInstructions: 'Персональные инструкции оператора',
    settingsVoiceCustomInstructionsHint: 'Добавляются к системному промпту Live-агента и модели исполнителя',
    settingsHindsightTitle: 'Долговременная память Hindsight',
    settingsHindsightSubtitle: 'Персистентная память между сессиями: авто-вспоминание контекста, сохранение решений и аналитический reflect',
    settingsHindsightEnabled: 'Включить память Hindsight',
    settingsHindsightBaseUrl: 'URL сервера Hindsight',
    settingsHindsightBankId: 'Bank ID памяти',
    settingsHindsightKey: 'API-ключ Hindsight (опционально, хранится в OS Keyring)',
    settingsHindsightKeySaved: 'Ключ сохранён в системном хранилище',
    settingsHindsightTest: 'Проверить связь',
    settingsHindsightAutoRecall: 'Автоматически подтягивать память при старте',
    settingsHindsightAutoRetain: 'Разрешить авто-сохранение итогов в память',
    liveHudToggle: 'Открепить виджет',
    liveHudToggleActive: 'Виджет открыт',
    liveMemoryTitle: 'Память Hindsight',
    liveMemoryPlaceholder: 'Найти в памяти или спросить reflect…',
    liveMemoryRecall: 'Найти',
    liveMemoryReflect: 'Синтез',
    liveMemorySavePlaceholder: 'Запомнить факт или предпочтение…',
    liveMemorySave: 'Запомнить',
    liveTelemetrySaved: 'сэкономлено',
    contextUsageLabel: 'Контекст',
    contextUsageExact: 'Точно от модели',
    contextUsageEstimated: 'Оценка заполнения',
    contextUsageNearLimit: 'Контекст почти заполнен — начните новую сессию, чтобы сохранить точность',
    liveTakeoverNotice: 'Пауза · Вы перехватили управление',
    liveModelsLoading: 'Загрузка моделей…',
    liveModelsError: 'Не удалось загрузить модели Live: {error}',
    liveModelsRetry: 'Повторить',
    liveModelsEmpty: 'Gemini не вернул ни одной Live-модели.',
    liveModelsRefresh: 'Обновить список моделей',
    liveModelsSaved: 'сохранённая',
    liveModelsDesktopRequired: 'Список моделей Live доступен только в десктопной версии.',
    settingsVoiceVoice: 'Голос',
    settingsVoiceCustomVoice: 'Свой голос (например, для Gemini 4)',
    settingsVoiceAccess: 'Доступ к компьютеру',
    settingsVoiceAccessAsk: 'Спрашивать (Hermes — по подтверждению)',
    settingsVoiceAccessApps: 'Только приложения из списка',
    settingsVoiceAccessFull: 'Полный (Hermes + система без подтверждений)',
    settingsVoiceEndpointing: 'Пауза перед финализацией ответа',
    settingsVoiceEndpointingOff: 'Сразу (без паузы)',
    settingsVoiceInterruption: 'Источник прерывания',
    settingsVoiceInterruptionServer: 'Сервер (сигнал API)',
    settingsVoiceInterruptionLocal: 'Локально (микрофон + сервер)',
    settingsVoiceLanguage: 'Язык',
    settingsVoiceVisionSessionHint: 'Видимость экрана управляется только в самой сессии Live: кнопки «Один кадр» и «Непрерывно» в панели, разрешение на экран и управление ПК даёт пользователь на месте.',
    settingsVoiceMcpServers: 'MCP-серверы',
    settingsVoiceMcpHint: 'Явный список серверов для Live. Пусто — MCP не используется; серверы по умолчанию не запускаются.',
    settingsVoiceMcpName: 'Имя',
    settingsVoiceMcpProgram: 'Программа',
    settingsVoiceMcpArgs: 'Аргументы (по одному на строку)',
    settingsVoiceMcpEnv: 'Переменные окружения KEY=VALUE (по одной на строку)',
    settingsVoiceMcpAdd: 'Добавить сервер',
    settingsVoiceMcpRemove: 'Удалить',
    settingsVoiceMcpSave: 'Сохранить MCP-серверы',
    settingsVoiceMcpSaved: 'MCP-серверы сохранены',
    settingsVoiceMcpError: 'Не удалось сохранить MCP-серверы: {error}',
    settingsVoiceGoogleKey: 'Ключ Google API',
    settingsVoiceGoogleKeyPlaceholder: 'Вставьте ключ Gemini Live...',
    settingsVoiceCheckKey: 'Проверить ключ',
    settingsVoiceCheckingKey: 'Проверка ключа...',
    settingsVoiceKeyOk: 'Ключ действителен',
    settingsVoiceVisionOff: 'Выключено',
    settingsVoiceVisionOnce: 'Один кадр',
    settingsVoiceVisionContinuous: 'Непрерывно (1 к/с)',
    liveErrorNoKey: 'Ключ Google API не настроен. Укажите ключ в настройках.',
    liveErrorNoMic: 'Микрофон не найден или недоступен. Проверьте подключение микрофона.',
    liveErrorAuth: 'Ошибка авторизации Google API. Проверьте правильность ключа.',
    liveErrorQuota: 'Превышена квота запросов к Google API. Попробуйте позже.',
    liveErrorBusy: 'Микрофон занят диктовкой или другой записью.',
    liveErrorNetwork: 'Ошибка сетевого соединения с сервером Google Live.',
    liveErrorProtocol: 'Ошибка протокола обмена данными с Google Live.',
    liveErrorUnknown: 'Произошла непредвиденная ошибка голосовой сессии.',
    liveStateIdle: 'Не активен',
    liveStateConnecting: 'Подключение...',
    liveStateListening: 'Слушаю...',
    liveStateThinking: 'Думаю...',
    liveStateSpeaking: 'Говорю...',
    liveStateReconnecting: 'Переподключение...',
    liveStatePaused: 'Пауза',
    livePause: 'Пауза',
    liveResume: 'Продолжить',
    liveStateError: 'Ошибка',
    liveStop: 'Остановить',
    liveVisionMode: 'Зрение',
    livePcControl: 'Управление ПК',
    livePcControlEnabled: 'Управление ПК разрешено',
    livePcControlDisabled: 'Управление ПК запрещено',
    liveMonitorSelectLabel: 'Монитор для демонстрации',
    liveMonitorAuto: 'Авто (под курсором)',
    liveMonitorPrimary: 'основной',
    liveSessionsTitle: 'Сессии Live',
    liveSessionNew: 'Новый чат',
    liveSessionEmpty: 'Сохранённых сессий пока нет',
    liveSessionDelete: 'Удалить сессию',
    liveSessionMemoryActive: 'Память контекста активна',
    liveChatPlaceholder: 'Напишите агенту или говорите в микрофон…',
    liveChatSend: 'Отправить',
    liveControlsToggle: 'Параметры',
    liveControlsSectionVoice: 'Голос и звук',
    liveControlsSectionScreen: 'Экран',
    liveEmptyGreeting: 'Чем помочь?',
    sttLivePausedTitle: 'Диктовка временно приостановлена — активен Live-агент',
    sttLivePausedHint: 'Микрофон и аудиопоток заняты разговором с Live-агентом; локальные STT-модели выгружены из памяти во избежание конфликта.',
    sttLivePausedStopBtn: 'Остановить Live',
    settingsVoiceMemoryTitle: 'Память и история сессий Live',
    settingsVoiceSaveSessions: 'Сохранять сессии Live',
    settingsVoiceSaveSessionsHint: 'Хранить историю диалогов и восстанавливать её после перезапуска.',
    settingsVoiceInjectContext: 'Подтягивать контекст предыдущей сессии',
    settingsVoiceInjectContextHint: 'Новые сессии автоматически получают краткий контекст прошлого диалога.',
    settingsVoiceAutoCleanup: 'Автоочистка старых сессий',
    settingsVoiceCleanupNever: 'Никогда не удалять',
    settingsVoiceCleanupDays: 'Старше {days} дн.',
    settingsVoicePruneNow: 'Очистить старые',
    settingsVoiceClearSessions: 'Удалить все сессии',
    settingsVoiceSessionsSavedCount: 'Сохранено сессий: {count}',
    liveMicMutedLabel: 'Мут',
    liveMicLiveLabel: 'Мик',
    liveEmptyHint: 'Нажмите «Запустить Live» и говорите',
    liveAgentVolume: 'Громкость агента',
    liveHistoryTitle: 'История разговора',
    liveHistoryClear: 'Очистить',
    assistantTabChat: 'Чат',
    assistantTabLive: 'Live',
    liveAwaitingArmPrompt: 'Модель запрашивает доступ к клавиатуре и мыши. Чтобы разрешить, включите «Управление ПК» внизу.',
    liveOpenSettings: 'Открыть настройки',
    liveScreenPermission: 'Экран',
    liveVisionContinuousAction: 'Непрерывно',
    liveJobRunning: 'Выполняется',
    liveJobCompleted: 'Готово',
    liveJobFailed: 'Ошибка',
    liveJobCancelled: 'Отменено',
    liveJobCancel: 'Отменить',
    liveJobCancelError: 'Не удалось отменить задачу: {error}',
    liveRetry: 'Повторить',
    liveStartFailed: 'Не удалось начать сессию: {error}',
    confirmOsShell: 'Выполнение команды оболочки',
    confirmOsWindowClose: 'Закрытие окна',
    confirmOsRecycleFile: 'Перемещение файла в корзину',
    confirmOsApprove: 'Разрешить',
    confirmOsDecline: 'Отклонить',
    confirmDevTask: 'Задача разработки · OMP',
    confirmDevFollowup: 'Уточнение в OMP-сессию',
    confirmDevStop: 'Остановка OMP-сессии',
    confirmDevApprove: 'Запустить',
    confirmDevSend: 'Отправить',
    confirmDevPromptLabel: 'Сформированный промпт:',
    liveJobKindPaseo: 'OMP / Paseo',
    liveConfirmTitle: 'Подтверждение голосового действия',
  },

  en: {
    settingsAboutHint: 'App details, portable mode status, and connected services',
    settingsAboutTab: 'About & Account',
    settingsAccent: 'Accent Color',
    settingsActive: 'Active',
    settingsApiKey: 'API Key',
    settingsApiKeyAria: 'API Key input',
    settingsAssistant: 'Assistant',
    settingsBaseUrl: 'Base URL',
    settingsBaseUrlAria: 'AI Base URL',
    settingsBlockPreset: 'Block Preset',
    settingsCalendarActive: 'Calendar sync is active.',
    settingsConnected: 'Connected',
    settingsDefaultMode: 'Default Timer Mode',
    settingsDynamicBackground: 'Dynamic Background',
    settingsDynamicBackgroundHint: 'Background follows timer phases and ambient state',
    settingsEndSound: 'End Sound',
    settingsEnvironment: 'Environment Mode',
    settingsEnvironmentHint: 'Portable single-directory vs installed',
    settingsFocusDurationAria: 'Focus duration',
    settingsFocusMinutes: 'Focus (min)',
    settingsGoogleAccount: 'Google Account',
    settingsGoogleAwaiting: 'Awaiting Google Cloud project credentials',
    settingsGoogleBlocked: 'Google OAuth not configured. Blocked on user Cloud project setup (OAuth client ID missing).',
    settingsGoogleCalendar: 'Google Calendar',
    settingsGoogleMissing: 'Google OAuth configuration is missing in the current project.',
    settingsObsidianTitle: 'Obsidian Companion',
    settingsObsidianHint: 'Export alarms and pomodoro settings to a JSON document for Obsidian plugin',
    settingsObsidianExport: 'Export for Obsidian',
    settingsObsidianExporting: 'Exporting...',
    settingsObsidianExportSuccess: 'Exported: {path}',
    settingsInstallUpdate: 'Install Update',
    settingsInstalled: 'Standard Installation',
    settingsInstalling: 'Installing...',
    settingsIntegrationsHint: 'Direct integrations with external productivity providers',
    settingsIntegrationsTab: 'Integrations',
    settingsKeyHidden: 'API key is stored in your OS keychain and is never displayed.',
    settingsKeyStored: 'Stored in the OS keychain. Never stored in plaintext.',
    settingsKeyOptionalHint: 'Without a key, translation is free via Google. The key is only needed for AI features and cloud STT.',
    settingsLongBreak: 'Long Break (min)',
    settingsLongBreakAria: 'Long break duration',
    settingsLongBreakEvery: 'Long Break Every',
    settingsLongBreakEveryAria: 'Long break interval',
    settingsMedia: 'Media storage',
    settingsMediaHint: 'Stored drawings, recordings, and cached previews',
    settingsModePomodoro: 'Pomodoro',
    settingsPruneMedia: 'Prune Media',
    settingsMediaUsed: 'Media Used: {used}',
    settingsMediaLimit: 'Limit: {limit}',
    settingsCategoriesTracked: '{count} categories tracked',
    settingsModeStopwatch: 'Stopwatch',
    settingsModel: 'Model',
    settingsModelAria: 'AI Model',
    settingsNotConnected: 'Not Connected',
    settingsPortable: 'Portable Mode',
    settingsRemove: 'Remove',
    settingsRollover: 'Day rollover',
    settingsRolloverHint: 'Calculates local dates and intervals',
    settingsRolloverHour: 'Day rollover hour',
    settingsSaveKey: 'Save Key',
    settingsSaved: 'Saved',
    settingsSaving: 'Saving...',
    settingsShortBreak: 'Short Break (min)',
    settingsShortBreakAria: 'Short break duration',
    settingsShortcutsEmpty: 'No shortcuts currently registered.',
    settingsShortcutsHint: 'Loaded dynamically from the internal shortcuts registry',
    settingsShortcutsTab: 'Shortcuts',
    settingsNotificationsTab: 'Notifications',
    notifMissedTitle: 'Missed alarms',
    notifMissedHint: 'Show the “Missed today” card',
    notifMissedMax: 'Card rows',
    notifSoundTitle: 'Alarm sound',
    notifSoundHint: 'Ring with sound (otherwise screen only)',
    notifVolume: 'Volume',
    notifUpdatesTitle: 'Updates',
    notifAutoCheck: 'Check automatically on startup',
    notifAutoCheckHint: 'No check, no update banner',
    settingsSoundAlarm: 'Alarm',
    settingsSoundBell: 'Bell',
    settingsSoundChime: 'Chime',
    settingsSoundDigital: 'Digital',
    settingsAiTab: 'AI',
    settingsFetchModels: 'Fetch models',
    settingsKeyMismatch: 'Key looks like {provider}, but the URL does not match. Check the key ↔ Base URL pair.',
    settingsFetchingModels: 'Fetching models...',
    settingsModelsFetched: 'Models fetched',
    settingsCustomModelHint: 'Or enter model name manually',
    settingsModelsFailed: 'Failed to fetch model list',
    settingsAlarmAudio: 'Alarm sound',
    settingsAlarmSoundEnabled: 'Enabled',
    settingsAlarmSoundDisabled: 'Disabled',
    settingsAlarmVolume: 'Alarm volume',
    settingsAlarmSoundProfile: 'Built-in sounds',
    settingsAlarmCustomFile: 'Use my own file',
    settingsAlarmCustomFileHint: 'Supports audio files (MP3, WAV, FLAC, etc.)',
    settingsAlarmChooseFile: 'Choose file...',
    settingsAlarmResetToBuiltin: 'Reset to built-in',
    settingsAlarmCustomActiveHint: 'Custom audio file is active',
    settingsAlarmPreview: 'Preview',
    settingsAlarmPreviewCustom: 'Preview custom sound',
    settingsAlarmClearCustom: 'Clear custom sound',
    settingsSpeech: 'Speech Recognition (Wave 11)',
    settingsSpeechEnable: 'Enable Speech to Text',
    settingsSpeechEnableHint: 'Allow pressing a global shortcut to record and transcribe audio',
    settingsSpeechHint: 'Local on-device transcription and voice commands',
    settingsSpeechHotkey: 'Dictation Shortcut',
    settingsSpeechHotkeyPlaceholder: 'e.g. CommandOrControl+Shift+Space',
    settingsSpeechHotkeyActive: 'active',
    settingsSpeechHotkeyBlocked: 'not registered (busy or error)',
    settingsSpeechHotkeySuspended: 'Suspended while recording a hotkey',
    settingsSpeechGlobalHotkeys: 'Global hotkeys',
    settingsSpeechGlobalHotkeysHint: 'Turn off if a game uses your PTT key.',
    settingsSpeechCancelHotkey: 'Cancel Shortcut',
    settingsSpeechCancelHotkeyPlaceholder: 'e.g. Escape',
    settingsSpeechActivationMode: 'Activation Mode',
    settingsSpeechActivationHoldOrToggle: 'Hold or Toggle',
    settingsSpeechActivationHoldOrToggleDesc: 'Short tap toggles recording, long press records while held',
    settingsSpeechActivationPushToTalk: 'Push to Talk',
    settingsSpeechActivationPushToTalkDesc: 'Records only while key is pressed down',
    settingsSpeechActivationToggle: 'Toggle',
    settingsSpeechActivationToggleDesc: 'Press once to start recording, press again to stop',
    settingsSpeechHoldThreshold: 'Hold Threshold',
    settingsSpeechHoldThresholdDesc: 'Time in milliseconds to distinguish tap from hold',
    settingsSpeechTabModels: 'Models',
    settingsSpeechTabPtt: 'Activation & Hotkeys',
    settingsSpeechTabAudio: 'Audio & VAD',
    settingsSpeechTabDelivery: 'Text Delivery',
    settingsSpeechTabFeedback: 'Sound & Feedback',
    settingsSpeechTabLanguage: 'Language & Words',
    settingsSpeechTabHistory: 'History',
    settingsSpeechTabPostprocess: 'Post-processing',
    settingsSpeechTabAdvanced: 'Advanced',
    settingsSpeechTabDebug: 'Diagnostics',
    settingsSpeechModelsSearch: 'Search models...',
    settingsSpeechModelsFilterAll: 'All',
    settingsSpeechModelsFilterInstalled: 'Installed',
    settingsSpeechModelsFilterRecommended: 'Recommended',
    settingsSpeechModelsFilterLanguages: 'All languages',
    settingsSpeechModelsRescan: 'Rescan models folder',
    settingsSpeechModelsImport: 'Import .gguf',
    settingsSpeechModelsOpenDir: 'Open models folder',
    settingsSpeechModelsFreeDisk: 'Free disk space',
    settingsSpeechModelActive: 'Active',
    settingsSpeechModelUse: 'Use Model',
    settingsSpeechModelDownload: 'Download',
    settingsSpeechModelDownloading: 'Downloading...',
    settingsSpeechModelVerifying: 'Verifying checksum...',
    settingsSpeechModelDelete: 'Delete',
    settingsSpeechModelDeleteConfirm: 'Are you sure you want to delete this model?',
    settingsSpeechModelCancelDownload: 'Cancel',
    settingsSpeechModelSpeed: 'Speed',
    settingsSpeechModelAccuracy: 'Accuracy',
    settingsSpeechModelParameters: 'Parameters',
    settingsSpeechModelQuant: 'Quantization',
    settingsSpeechModelLanguages: 'Languages',
    settingsSpeechModelCustom: 'Custom Model',
    settingsSpeechModelEngine: 'Engine',
    settingsSpeechModelExtracting: 'Extracting archive...',
    settingsSpeechModelArchive: 'Archive',
    settingsSpeechModelUnavailable: 'Unavailable',
    settingsSpeechModelEngineUnsupported: 'Engine is not supported on this system',
    settingsSpeechModelRussianBadge: 'Russian',
    settingsSpeechInputDevice: 'Microphone',
    settingsSpeechInputDeviceDefault: 'Default Device',
    settingsSpeechInputChannel: 'Audio Channel',
    settingsSpeechInputChannelDefault: 'All / Mono',
    settingsSpeechVadBackend: 'Voice Activity Detection (VAD)',
    settingsSpeechVadEnergy: 'Energy (RMS)',
    settingsSpeechVadEarshot: 'Earshot (Neural)',
    settingsSpeechVadSilero: 'Silero (Neural)',
    settingsSpeechVadSileroDesc: 'Neural detector finds speech at a low signal-to-noise ratio where energy thresholds give up.',
    settingsSpeechVadSileroReady: 'Silero VAD model is installed and ready.',
    settingsSpeechOverlayStyle: 'Overlay style',
    settingsSpeechOverlayStyleHint:
      'Live shows the transcript as you speak, minimal shows only the indicator, none hides the overlay.',
    settingsSpeechOverlayNone: 'None',
    settingsSpeechOverlayMinimal: 'Minimal',
    settingsSpeechOverlayLive: 'Live transcript',
    settingsSpeechOverlayPosition: 'Overlay position',
    settingsSpeechOverlayBottom: 'Bottom',
    settingsSpeechOverlayTop: 'Top',
    settingsSpeechMuteWhileRecording: 'Mute audio while recording',
    settingsSpeechMuteWhileRecordingHint:
      'Silences system playback during dictation so the microphone cannot hear your speakers. The previous state is restored.',
    settingsSpeechOutputDevice: 'Output device',
    settingsSpeechOutputDefault: 'System default',
    settingsSpeechCustomFillers: 'Custom filler words',
    settingsSpeechCustomFillersHint: 'Removed from the final text as whole words, never inside longer words.',
    settingsSpeechCapitalizeSentences: 'Capitalize sentence starts',
    settingsSpeechCapitalizeSentencesHint: 'Capitalizes the first letter of the text and each sentence.',
    settingsSpeechFixDoubleCapitals: 'Fix double initial capitals',
    settingsSpeechFixDoubleCapitalsHint: '"HEllo" becomes "Hello", while acronyms like NASA are left alone.',
    settingsSpeechPhraseExpansions: 'Phrase expansions',
    settingsSpeechPhraseExpansionsHint: 'Whole phrases at word boundaries: "omw" becomes "on my way". Longer triggers win.',
    settingsSpeechPhraseTrigger: 'Heard as',
    settingsSpeechPhraseReplacement: 'Inserted',
    settingsSpeechApplyInterviewVocab: 'Shared interview dictionary',
    settingsSpeechApplyInterviewVocabHint: 'Apply the same heard-as → correct-it corrections used in interviews to dictation.',
    settingsSpeechSharedVocab: 'Shared vocabulary corrections',
    settingsSpeechSharedVocabHint: 'One list for dictation and interviews: corrections saved here appear there, and vice versa.',
    settingsSpeechVocabWrong: 'Heard as',
    settingsSpeechVocabRight: 'Correct form',
    settingsSpeechChineseScript: 'Chinese script',
    settingsSpeechChineseScriptHint: 'Applies to Chinese speech only.',
    settingsSpeechChineseAsTranscribed: 'As transcribed',
    settingsSpeechChineseSimplified: 'Simplified',
    settingsSpeechChineseTraditional: 'Traditional',
    settingsSpeechPreferredLanguages: 'Preferred languages',
    settingsSpeechPreferredLanguagesHint: 'Shown first in the language picker.',
    settingsSpeechUnloadTimeout: 'Unload model after',
    settingsSpeechUnloadNever: 'Never',
    settingsSpeechUnloadImmediately: 'Immediately',
    settingsSpeechUnloadMinutes: '{n} min',
    settingsSpeechUnloadHour: '1 hour',
    settingsSpeechCapabilityStreaming: 'Streaming',
    settingsSpeechCapabilityTranslate: 'Translate',
    settingsSpeechVadSileroNeedsDownload: 'Silero VAD model needs downloading (catalog: silero-vad, ~1.8 MB).',
    settingsSpeechVadSileroDownloadBtn: 'Download silero-vad',
    settingsSpeechVadSileroDownloading: 'Downloading silero-vad...',
    settingsSpeechVadSileroCatalogHint: 'The model is available in the catalog under "silero-vad".',
    settingsSpeechVadFallbackNotice: 'Notice: falling back to energy detector. Reason:',
    settingsSpeechVadThreshold: 'VAD Sensitivity Threshold',
    settingsSpeechTestMic: 'Test Microphone',
    settingsSpeechTestMicStop: 'Stop Test',
    settingsSpeechMicLevel: 'Input Level',
    settingsSpeechDenoiseTitle: 'Noise Suppression & Filters',
    settingsSpeechDenoiseSubtitle: 'Microphone audio processing before speech recognition',
    settingsSpeechDenoiseRnnoise: 'Neural noise suppression (RNNoise)',
    settingsSpeechDenoiseRnnoiseDesc: 'Eliminates background noise and ambient hum using a recurrent neural network.',
    settingsSpeechDenoiseHighpass: 'High-pass filter',
    settingsSpeechDenoiseHighpassDesc: 'Cuts low-frequency desk rumble, wind noise, and mic thumps.',
    settingsSpeechDenoiseHighpassHz: 'Cutoff frequency',
    settingsSpeechDenoiseGate: 'Noise gate',
    settingsSpeechDenoiseGateDesc: 'Silences background noise and breathing during pauses. May eat quiet speech — enable only with a noisy background.',
    settingsSpeechDenoiseGateDb: 'Gate threshold',
    settingsSpeechDenoiseAgc: 'Level normalisation (AGC)',
    settingsSpeechDenoiseAgcDesc: 'Automatically evens out volume between quiet and loud phrases.',
    settingsSpeechDenoiseAgcTargetDb: 'Target volume level',
    settingsSpeechModelsGroupRussian: 'Russian models (GigaAM)',
    settingsSpeechModelsGroupMultilingual: 'Multilingual models',
    settingsSpeechModelsGroupEnglishOnly: 'English only models',
    settingsSpeechModelsGroupDownloaded: 'Downloaded models',
    settingsSpeechModelsGroupAvailable: 'Available to download',
    settingsSpeechModelLoaded: 'In memory · {location}',
    settingsSpeechModelsStreamingBadge: 'Streaming',
    settingsSpeechModelsNoMatches: 'No models match current search or filters.',
    settingsSpeechPasteMethod: 'Paste Method',
    settingsSpeechPasteMethodCtrlV: 'Ctrl+V',
    settingsSpeechPasteMethodShiftInsert: 'Shift+Insert',
    settingsSpeechPasteMethodDirect: 'Direct Typing',
    settingsSpeechClipboardBehavior: 'Clipboard Behavior',
    settingsSpeechClipboardRestore: 'Restore previous clipboard',
    settingsSpeechClipboardKeep: 'Keep recognized text in clipboard',
    settingsSpeechPasteDelayBefore: 'Delay before paste (ms)',
    settingsSpeechPasteDelayAfter: 'Delay after paste (ms)',
    settingsSpeechAppendSpace: 'Append trailing space',
    settingsSpeechAutoSubmit: 'Auto-submit (Enter after paste)',
    settingsSpeechFeedbackEnabled: 'Sound Feedback',
    settingsSpeechFeedbackEnabledDesc: 'Play sounds when recording starts and stops',
    settingsSpeechFeedbackVolume: 'Sound Volume',
    settingsSpeechSoundTheme: 'Sound Theme',
    settingsSpeechSoundThemeDefault: 'Default',
    settingsSpeechSoundThemeSoft: 'Soft',
    settingsSpeechSoundThemeMechanical: 'Mechanical',
    settingsSpeechPlayTestStart: 'Test Start Sound',
    settingsSpeechPlayTestStop: 'Test Stop Sound',
    settingsSpeechLanguage: 'Recognition Language',
    settingsSpeechLanguageAuto: 'Auto Detect',
    settingsSpeechTranslateToEnglish: 'Translate to English',
    settingsSpeechTranslateToEnglishDesc: 'Speech in any language will be translated into English',
    settingsSpeechCustomWords: 'Custom Vocabulary',
    settingsSpeechCustomWordsPlaceholder: 'Words or phrases, separated by commas or newlines',
    settingsSpeechCustomWordsDesc: 'Prompt hints for model on rare terms, names, and acronyms',
    settingsSpeechRemoveFillerWords: 'Remove Filler Words',
    settingsSpeechRemoveFillerWordsDesc: 'Automatically filter out hesitation words (um, uh, эээ, ну)',
    settingsSpeechHistoryEnabled: 'Save Dictation History',
    settingsSpeechHistoryLimit: 'History Limit',
    settingsSpeechHistoryRetention: 'Retention Period',
    settingsSpeechHistoryRetentionDays: '{count} days',
    settingsSpeechHistoryRetentionForever: 'Keep forever',
    settingsSpeechHistoryClear: 'Clear History',
    settingsSpeechHistoryClearConfirm: 'Delete all history entries?',
    settingsSpeechHistoryEmpty: 'No dictation history yet',
    settingsSpeechHistorySearch: 'Search history...',
    settingsSpeechHistoryCopy: 'Copy text',
    settingsSpeechHistoryCopied: 'Copied!',
    settingsSpeechHistoryRetry: 'Transcribe again',
    settingsSpeechHistoryDelete: 'Delete entry',
    settingsSpeechHistorySave: 'Save',
    settingsSpeechHistoryUnsave: 'Unsave',
    settingsSpeechHistoryPlay: 'Play audio',
    settingsSpeechHistoryDuration: 'Duration: {duration}',
    settingsSpeechPostprocessEnabled: 'Enable AI Post-processing',
    settingsSpeechPostprocessDesc: 'Automatically polish punctuation, style, and formatting using AI',
    settingsSpeechPostprocessPrompt: 'System Prompt',
    settingsSpeechPostprocessPromptPlaceholder: 'Instructions for AI...',
    settingsSpeechPostprocessTest: 'Test Run',
    settingsSpeechPostprocessTestInput: 'Sample text to test',
    settingsSpeechPostprocessTestRun: 'Process',
    settingsSpeechPostprocessTestResult: 'Result',
    settingsSpeechOnboardingTitle: 'Speech to Text Setup',
    settingsSpeechOnboardingSubtitle: 'Set up local model and dictation shortcut in 4 easy steps',
    settingsSpeechOnboardingStep1: '1. Choose Model',
    settingsSpeechOnboardingStep2: '2. Download',
    settingsSpeechOnboardingStep3: '3. Dictation Shortcut',
    settingsSpeechOnboardingStep4: '4. Test',
    settingsSpeechOnboardingNext: 'Next',
    settingsSpeechOnboardingBack: 'Back',
    settingsSpeechOnboardingFinish: 'Finish Setup',
    settingsSpeechOnboardingSkip: 'Skip',
    settingsSpeechOnboardingStartTest: 'Press and speak to test',
    settingsSpeechDebugTitle: 'Speech Diagnostics',
    settingsSpeechDebugPaths: 'System Paths',
    settingsSpeechDebugModelsDir: 'Models Directory',
    settingsSpeechDebugState: 'Current State',
    settingsSpeechDebugLastErrors: 'Recent Errors',
    settingsSpeechDebugNoErrors: 'No errors recorded',
    settingsSpeechDebugRerunOnboarding: 'Rerun Setup Wizard',
    settingsSpeechAdvancedTitle: 'Advanced Settings',
    settingsSpeechAccelerator: 'Compute Device',
    settingsSpeechAcceleratorDesc: 'Device used for Whisper speech transcription (Auto, GPU, or CPU)',
    settingsSpeechAcceleratorAuto: 'Auto',
    settingsSpeechAcceleratorCpu: 'CPU',
    settingsSpeechAcceleratorNoGpu: 'No compatible GPU detected',
    settingsSpeechAcceleratorMissing: 'Previously selected device is missing, falling back to auto',
    settingsSpeechModelUnload: 'Model Unload Timeout',
    settingsSpeechModelUnloadDesc: 'Automatically free memory after a period of inactivity',
    settingsSpeechModelUnloadNever: 'Never',
    settingsSpeechModelUnload2Min: '2 minutes',
    settingsSpeechModelUnload5Min: '5 minutes',
    settingsSpeechModelUnload10Min: '10 minutes',
    settingsSpeechModelUnload15Min: '15 minutes',
    dictationIndicatorRecording: 'Recording...',
    dictationIndicatorTranscribing: 'Transcribing…',
    dictationIndicatorCancel: 'Cancel',
    dictationIndicatorStop: 'Stop',
    settingsSubtitle: 'Configure Tempo behavior, shortcuts, and integrations',
    settingsTimeZone: 'Time Zone',
    settingsTimerFocus: 'Timer & Focus',
    syncTitle: 'Device Sync',
    syncDisabled: 'Disabled',
    syncSavePath: 'Save Path',
    syncSharedFolder: 'Shared Folder',
    syncSharedFolderPath: 'Shared Folder Path',
    syncError: 'Sync Error',
    syncMediaFiles: 'Sync Media Files',
    syncBackgroundTitle: 'Background Sync',
    syncBackgroundDescription: 'Automatically sync the shared folder on a schedule and refresh open views',
    syncBackgroundInterval: 'Interval',
    syncMethod: 'Sync Method',
    syncFolderPlaceholder: '/path/to/sync-folder',
    syncCancel: 'Cancel',
    syncConfirmMedia: 'Confirm Media File Sync',
    syncEnableMedia: 'Enable Media Sync',
    syncDeviceIdFull: 'Full device ID: {id}',
    syncLastSync: 'Last sync: {when}',
    syncNeverSynced: 'Never synced',
    syncUnavailable: 'Unavailable',
    syncMediaWarning: 'With this enabled, audio and media files leave this device to the shared folder.',
    syncDriveBlocked: 'Google Drive sync requires your own Google Cloud project and OAuth Client ID. Direct Drive sync is currently not available; use a shared folder synced by Google Drive desktop instead.',
    syncDriveTitle: 'Google Drive',
    syncNow: 'Sync Now',
    syncChangesPending: '{count} {pendingText}',
    syncOutcomeSent: 'Sent: {count}',
    syncOutcomeReceived: 'Received: {count}',
    syncOutcomeApplied: 'Applied: {count}',
    syncOutcomeMediaCopied: 'Media copied: {count}',
    syncOutcomeConflictSingle: '1 change was resolved in favour of the later edit',
    syncOutcomeConflictPlural: '{count} changes were resolved in favour of the later edit',
    syncConfirmMediaDescription: 'Enabling media sync copies audio recordings and attached media files to the sync folder so other devices can access them. Files leave this device.',
    syncSelectAiModel: 'Select AI Model',
    syncAiModelPlaceholder: 'e.g. gpt-4o, claude-3-5-sonnet...',
    syncApiKeyPlaceholderStored: '•••••••••••••••• (Stored securely)',
    syncApiKeyPlaceholderEmpty: 'Enter API Key...',
    settingsTitle: 'Settings',
    settingsUnlinked: 'Unlinked',
    settingsUpdate: 'Software Update',
    settingsUpdateHint: 'Check for available releases',
    settingsVersion: 'Tempo Version',
    settingsVersionHint: 'Application build version',
    settingsWhisperBase: 'Whisper Base (~145 MB)',
    settingsWhisperHint: 'The model downloads automatically on first use.',
    settingsWhisperModel: 'Whisper Model',
    settingsWhisperSmall: 'Whisper Small (~480 MB)',
    settingsWhisperTiny: 'Whisper Tiny (~75 MB)',
    sttErrorNoModel: 'Speech recognition model not downloaded',
    sttErrorNoMic: 'Microphone unavailable',
    sttErrorCloudRefused: 'Cloud speech service refused',
    sttErrorInjectionFailed: 'Could not inject text into active window (copied to clipboard)',
    sttErrorNetwork: 'Network error downloading model or contacting cloud',
    sttErrorDiskSpace: 'Not enough disk space to download model',
    sttErrorModelVerifyFailed: 'Model verification failed (checksum mismatch)',
    sttErrorHotkeyInvalid: 'Invalid keyboard shortcut',
    sttErrorHotkeyTaken: 'Keyboard shortcut is already in use',
    sttErrorNoDevice: 'Audio input device not found',
    sttErrorImportFailed: 'Failed to import .gguf model',
    sttErrorPostprocessFailed: 'AI post-processing failed',
    sttNoticeHotkeyError: 'Failed to register shortcut {hotkey}',
    sttNoticeHotkeyErrorWithReason: 'Failed to register shortcut {hotkey}: {reason}',
    sttNoticeVadFallback: 'Voice detector switched to {backend}',
    sttNoticeVadFallbackWithReason: 'Voice detector switched to {backend}: {reason}',
    sttNoticeModelFailed: 'Failed to load model {modelId}',
    sttNoticeModelFailedWithReason: 'Failed to load model {modelId}: {reason}',
    sttNoticeDismiss: 'Dismiss notice',
    sttCopiedToClipboard: 'Text copied to clipboard',
    sttInsertedIntoWindow: 'Text inserted into active window',
    // Existing keys
    tabAlarms: 'Alarms',
    tabTasks: 'Tasks',
    tabDashboard: 'Dashboard',
    tabSettings: 'Settings',
    assistantPrompt: 'How can I help?',
    quickAddAlarm: 'Alarm set',
    quickAddTask: 'Task added',
    voiceActionFailed: 'Voice command failed',
    networkError: 'Network error contacting assistant',
    noSpeechDetected:
      'No speech detected. Check the system default microphone: if the OS picked a silent input (an unused line-in, for example), pick another one in STT → Audio.',
    unrecognizedCommand: 'Unrecognized command',
    soundPreviewFailed: 'Failed to play sound preview',
    // Alarms MVP
    alarmsTitle: 'Alarms',
    alarmsNew: 'New Alarm',
    alarmsEmpty: 'No alarms',
    alarmsNext: 'Next',
    alarmsRepeatOnce: 'Once',
    alarmsRepeatDaily: 'Daily',
    alarmsRepeatDays: 'Days of week',
    alarmsRepeatDate: 'Specific date',
    alarmsRepeatInterval: 'Interval',
    alarmsDate: 'Date',
    alarmsTime: 'Time',
    settingsEnabled: 'Enabled',
    settingsDisabled: 'Disabled',
    settingsAutostart: 'Start minimized to tray',
    settingsAutostartHint: 'Window does not appear on start — app stays in tray.',
    settingsRecognitionStatus: 'Recognition Status',
    settingsWhisperInstalled: 'Whisper model installed: {model} ({size} MB)',
    settingsWhisperNotFound: 'Recognition model not found. Open the STT section and download one.',
    settingsWhisperNotFoundHint: 'No models yet — download one on the "Speech to Text" page.',
    settingsStorageAndSystem: 'Storage & System',
    settingsStorageAndSystemHint: 'Model locations, cache, and application operating mode',
    settingsDirectories: 'Directories',
    settingsDirModels: 'Models',
    settingsDirEngine: 'Engine',
    settingsDirLogs: 'Logs',
    settingsOpenFolder: 'Open folder',
    settingsPortableDesc: 'All files are stored in a single folder next to the app. Can be unpacked onto a USB drive and transferred with models.',
    settingsCheckingUpdates: 'Checking for updates...',
    settingsLatestVersionInstalled: 'You have the latest version installed ({version})',
    settingsCheckUpdateFailed: 'Failed to check for updates',
    settingsCheckUpdateHint: 'Click the button to check for new releases',
    settingsCheckAgain: 'Check again',
    settingsChecking: 'Checking...',
    settingsCheckUpdate: 'Check for updates',
    settingsUpdatesTitle: 'Updates',
    settingsUpdatesSubtitle: 'Check for new versions of Tempo app',
    settingsExternalAccountsUnlinked: 'External cloud accounts are unlinked. Wave 8 OAuth pending.',
    alarmsLabel: 'Label',
    alarmsLabelPlaceholder: 'e.g. Workout',
    alarmsIntervalEvery: 'Every',
    alarmsIntervalMinutes: 'min',
    alarmsIntervalHours: 'h',
    alarmsWindowFrom: 'From',
    alarmsWindowTo: 'To',
    alarmsEnabled: 'Enabled',
    alarmsDisabled: 'Disabled',
    alarmsDelete: 'Delete',
    alarmsSave: 'Save',
    alarmsCancel: 'Cancel',
    alarmsToday: 'Today',
    alarmsTomorrow: 'Tomorrow',
    alarmsNever: 'Never',
    aiAlarmsPreviewTitle: 'Alarm Preview',
    aiAlarmsConfirm: 'Create',
    aiAlarmsCancel: 'Cancel',
    aiAlarmsCreated: 'Alarms created',
    aiAlarmsNone: 'No alarms found',
    alarmsNote: 'Note',
    alarmsNotePlaceholder: 'What to do when alarm fires',
    alarmsSnooze: 'Snooze',
    alarmsSound: 'Sound',
    alarmsSectionUpcoming: 'Upcoming',
    alarmsSectionAll: 'All Alarms',
    alarmsSkipped: 'Missed',
    alarmsNextAt: 'Fires at',

    // New shell - navigation / sidebar
    navDashboard: 'Pomodoro',
    navAlarms: 'Alarms',
    navTasks: 'Tasks',
    navNotes: 'Notes',
    sidebarAlarms: 'Alarms',
    sidebarTasks: 'Tasks',
    statsEmptyTitle: 'No statistics yet',
    statsEmptyBody: 'Focus hours, a 12-week activity heat map, productive streaks, and peak hours will appear here.',
    recTranscribe: 'Transcribe',
    recTranscribeAll: 'Transcribe all pending',
    recTranscript: 'Transcript',
    recTranscriptPending: 'Pending transcription',
    recTranscriptFailed: 'Transcription failed',
    recTranscriptDone: 'Transcribed',
    sttEngineLocal: 'Local (Whisper)',
    sttEngineCloud: 'Cloud (BYOK)',
    sttDownloadCancel: 'Cancel',
    sttDeleteModel: 'Delete model',
    sttDownloadModel: 'Download model',
    sttSize: 'Size',
    sttQuality: 'Quality (WER)',
    sttModelInstalled: 'Installed',
    statsEmptyHint: 'Complete a timer session to get started',
    statsTitle: 'Statistics',
    statsSubtitle: 'Overview of focus time and completed tasks',
    statsPeriodDay: 'Days',
    statsPeriodWeek: 'Weeks',
    statsFocusDays: 'Focus (14 days)',
    statsFocusWeeks: 'Focus (12 weeks)',
    statsTotalDays: 'Total for 14 days',
    statsTotalWeeks: 'Total for 12 weeks',
    statsPomodoros: 'Pomodoros',
    statsCompletedSessions: 'Completed sessions',
    statsStreak: 'Day streak',
    statsDaysShort: 'd',
    statsTasksCard: 'Tasks',
    statsFocusChart: 'Focus time by day (2 weeks)',
    statsHeatmap: 'Activity heat map (12 weeks)',
    statsHeatLess: 'Less',
    statsHeatMore: 'More',
    statsPeakHours: 'Peak hours (24h)',
    statsCompletedChart: 'Tasks completed in 14 days',
    statsTotalWord: 'total',
    statsBestStreak: 'Record: {n} d',
    statsDoneOfTotal: '{done} of {total} done',
    statsPeakAt: 'Peak: {hour}:00',
    navStats: 'Stats',
    navStt: 'Dictation',
    navSettings: 'Settings',
    navInterview: 'Interview',
    interviewStart: 'Start session',
    interviewStop: 'Stop',
    interviewQuestion: 'Question',
    interviewAnswer: 'Answer',
    interviewEmpty: 'No messages yet. Start a session or ask a question.',
    interviewError: 'Session error',
    interviewStatusListening: 'Listening...',
    interviewStatusIdle: 'Idle',
    interviewStatusAnswering: 'Generating answer...',
    interviewScenarioInterview: 'Interview',
    interviewScenarioChat: 'Chat',
    interviewScenarioCode: 'Code',
    interviewPlaceholder: 'Type a question or speak into microphone...',
    interviewNote: 'Note',
    interviewNotePlaceholder: 'Add a note to session...',
    interviewClear: 'Clear',
    interviewOpenPill: 'Open pill',
    interviewTabLive: 'Session',
    interviewTabHistory: 'History',
    interviewTabPrompts: 'Prompts',
    interviewHistoryTitle: 'Session History',
    interviewHistoryEmpty: 'No sessions recorded yet',
    interviewHistoryTurns: 'turns',
    interviewHistoryDelete: 'Delete session',
    interviewHistoryDeleteConfirm: 'Delete?',
    interviewHistoryNonTauri: 'Session history is available in the desktop application.',
    interviewHistorySelectSession: 'Select a session from the list on the left to view.',
    interviewPromptTitle: 'Custom Prompts',
    interviewPromptEmpty: 'No custom prompts saved yet',
    interviewPromptNew: 'New prompt',
    interviewPromptEdit: 'Edit',
    interviewPromptName: 'Prompt name',
    interviewPromptBody: 'System prompt body',
    interviewPromptSave: 'Save',
    interviewPromptCancel: 'Cancel',
    interviewPromptDelete: 'Delete prompt',
    interviewPromptDeleteConfirm: 'Delete?',
    interviewPromptSetDefault: 'Set as default',
    interviewPromptUnsetDefault: 'Remove default',
    interviewPromptDefaultBadge: 'Default',
    interviewPromptNonTauri: 'Custom prompts are available in the desktop application.',
    interviewTabContext: 'Context',
    interviewContextTitle: 'Context Documents',
    interviewContextEmpty: 'No documents uploaded yet',
    interviewContextUpload: 'Upload document',
    interviewContextUploadHint: '.txt and .md files up to 200 KB',
    interviewContextDelete: 'Delete document',
    interviewContextDeleteConfirm: 'Delete?',
    interviewContextNonTauri: 'Context documents are available in the desktop application.',
    interviewContextEnable: 'Enable in context',
    interviewContextDisable: 'Disable from context',
    interviewContextErrorTooLarge: 'File exceeds 200 KB limit',
    interviewContextErrorInvalidType: 'Only .txt and .md files are supported',
    interviewContextErrorRead: 'Failed to read file',
    resume_title: 'Resume',
    resume_upload: 'Upload resume',
    resume_empty: 'No resume uploaded',
    vacancy_title: 'Vacancy',
    vacancy_upload: 'Upload vacancy',
    vacancy_empty: 'No vacancy uploaded',
    job_profiles_title: 'Job Profiles',
    job_create_placeholder: 'Job profile name...',
    job_create_button: 'Create',
    job_activate: 'Activate',
    job_active: 'Active',
    job_no_resume: 'No resume',
    job_no_vacancy: 'No vacancy',
    job_empty: 'No job profiles yet',
    job_delete: 'Delete',
    job_delete_confirm: 'Confirm?',
    job_select_resume: 'Select resume',
    job_select_vacancy: 'Select vacancy',
    memory_title: 'Memory',
    memory_empty: 'Memory is empty',
    extractErr_ext: 'Unsupported file format (.pdf, .docx, .txt, .md)',
    extractErr_size: 'File exceeds 5 MB size limit',
    extractErr_empty: 'Document text is empty',
    extractErr_generic: 'Failed to extract document text',
    interviewTabLearn: 'Learn',
    interviewLearnTitle: 'Rules & Corrections',
    interviewLearnEmpty: 'No saved rules yet. Add rules manually or capture from answer turns.',
    interviewLearnNew: 'New rule',
    interviewLearnEdit: 'Edit rule',
    interviewLearnText: 'Rule or correction text',
    interviewLearnSave: 'Save',
    interviewLearnCancel: 'Cancel',
    interviewLearnDelete: 'Delete rule',
    interviewLearnDeleteConfirm: 'Delete?',
    interviewLearnEnable: 'Enable rule',
    interviewLearnDisable: 'Disable rule',
    interviewLearnCapture: 'Save as rule',
    interviewLearnNonTauri: 'Learning and rules are available in the desktop application.',
    interviewLearnSourceManual: 'Manual',
    interviewLearnSourceAnswer: 'From answer',
    interviewScoreButton: 'Score session',
    interviewScoreScoring: 'Scoring...',
    interviewScoreTitle: 'Session score',
    interviewScoreBadge: 'Score',
    interviewScoreEmpty: 'Session has not been scored yet',
    interviewScoreError: 'Failed to score session',
    turnGateWaiting: 'Waiting for continuation',
    turnGateForce: 'Answer anyway',
    turnGate_waiting: 'Waiting for continuation',
    turnGate_force: 'Answer anyway',
    interviewAutoAskOn: 'Auto-ask on',
    interviewAutoAskOff: 'Auto-ask off',
    interviewAutoAskAria: 'Automatic answer to recognized questions',
    autoAsk_on: 'Auto-ask on',
    autoAsk_off: 'Auto-ask off',
    autoAsk_aria: 'Automatic answer to recognized questions',
    interviewLoopbackOn: 'System audio on',
    interviewLoopbackOff: 'System audio off',
    interviewLoopbackAria: 'Capture system loopback audio',
    loopback_on: 'System audio on',
    loopback_off: 'System audio off',
    loopback_aria: 'Capture system loopback audio',
    thought_title: 'Thought Process',
    thought_copy: 'Copy answer',
    thought_copied: 'Copied',
    thought_toggle: 'Reasoning',
    livecode_plan: 'Solution plan',
    livecode_copy: 'Copy code',
    livecode_copied: 'Code copied',
    livecode_narration: 'Explanation',
    mode_interview: 'Answer',
    mode_thought: 'Thought',
    mode_livecode: 'Code',
    subtitle_original: 'Original',
    subtitle_translation: 'Translation',
    subtitle_translating: 'Translating...',
    vocab_title: 'Vocabulary Corrections',
    vocab_empty: 'No corrections saved yet',
    vocab_wrong: 'Wrong text',
    vocab_right: 'Correction',
    vocab_save: 'Save',
    vocab_cancel: 'Cancel',
    vocab_delete: 'Delete',
    vocab_edit: 'Add correction',
    vocab_saved: 'Correction saved',
    feedback_thumbs_up_aria: 'Good answer',
    feedback_thumbs_down_aria: 'Poor answer',
    feedback_toast_up: 'Thanks for feedback!',
    feedback_toast_saved: 'Style rule saved',
    feedback_reasons_title: 'What went wrong?',
    feedback_note_placeholder: 'Optional note on preferred style...',
    feedback_submit: 'Save rule',
    feedback_cancel: 'Cancel',
    feedback_reason_verbosity: 'Verbosity',
    feedback_reason_academic_tone: 'Academic tone',
    feedback_reason_cliches: 'Clichés',
    feedback_reason_too_long: 'Too long',
    feedback_reason_too_short: 'Too short',
    feedback_reason_off_topic: 'Off topic',
    feedback_reason_wrong_lang: 'Wrong language',
    feedback_reason_no_example: 'No examples',
    feedback_reason_too_formal: 'Too formal',
    feedback_reason_repeats_question: 'Repeats question',
    feedback_reason_misses_context: 'Misses context',
    feedback_reason_other: 'Other',
    banner_candidate_title: 'Detected style preference',
    banner_candidate_apply: 'Apply',
    banner_candidate_dismiss: 'Dismiss',
    banner_candidate_aria: 'Rule candidate banner',
    watch_prompt_title: 'Repeated answer style preference detected',
    watch_shorten_title: 'You repeatedly requested shorter answers',
    watch_elaborate_title: 'You repeatedly requested detailed answers',
    watch_shorten_rule: 'Keep answers concise and brief',
    watch_elaborate_rule: 'Provide more detailed and comprehensive answers',
    watch_apply: 'Add rule',
    watch_dismiss: 'Dismiss',
    interviewTabSetup: 'Setup',
    historySearch_placeholder: 'Search history...',
    historySearch_empty: 'No sessions found',
    historyExport_all: 'Export all',
    historyExport_json: 'Export JSON',
    historyExport_md: 'Export Markdown',
    threadExport_button: 'Export chat',
    threadSend_placeholder: 'Type a message or note...',
    threadSend_send: 'Send',
    threadSend_roleQuestion: 'Question',
    threadSend_roleNote: 'Note',
    promptsSearch_placeholder: 'Search prompts...',
    promptsSearch_empty: 'No prompts found',
    template_sectionTitle: 'Built-in templates',
    template_apply: 'Apply',
    template_applied: 'Template applied',
    wizard_button: 'AI Wizard',
    wizard_title: 'System Prompt Wizard',
    wizard_descPlaceholder: 'Describe role, company or answer style...',
    wizard_generate: 'Generate',
    wizard_generating: 'Generating...',
    wizard_error: 'Failed to generate prompt',
    wizard_cancel: 'Cancel',
    setup_title: 'Interview Setup',
    responses_title: 'Responses Presets',
    responses_lenLabel: 'Response Length',
    responses_lenAuto: 'Auto',
    responses_lenShort: 'Short (~200)',
    responses_lenMedium: 'Medium (~600)',
    responses_lenLong: 'Long (~1200)',
    responses_langLabel: 'Output Language',
    responses_langAuto: 'Auto',
    responses_langRu: 'Russian',
    responses_langEn: 'English',
    responses_autoscroll: 'Auto-scroll feed',
    responses_autoscrollDesc: 'Automatically scroll to bottom on new messages',
    audio_title: 'Audio Devices',
    audio_micLabel: 'Microphone (Me)',
    audio_loopbackLabel: 'System Loopback (Them)',
    audio_refresh: 'Refresh Devices',
    audio_defaultDevice: 'System Default',
    audio_noDevices: 'No devices found',
    screenshotCfg_title: 'Screenshot Configuration',
    screenshotCfg_methodLabel: 'Capture Method',
    screenshotCfg_fullscreen: 'Fullscreen',
    screenshotCfg_region: 'Region',
    screenshotCfg_modeLabel: 'Processing Mode',
    screenshotCfg_manual: 'Manual Attach',
    screenshotCfg_auto: 'Auto Submit',
    setup_linksTitle: 'Services & Settings',
    setup_linkStt: 'STT Models',
    setup_linkAi: 'AI Providers',
    setup_currentBadge: 'Active Provider',
    navDailyPlanning: 'Daily Planning',
    toggleSidebar: 'Toggle sidebar',
    sttScreenTitle: 'Speech to Text (STT)',
    sttScreenSubtitle: 'Configure models, hotkeys, animation and sound',
    sttTabModels: 'Models',
    sttTabKeys: 'Hotkeys',
    sttTabAnimation: 'Animation',
    sttTabSound: 'Sound',
    sttTabText: 'Text',
    sttTabHistory: 'History',
    sttTabAdvanced: 'Advanced',
    sttAnimationTitle: 'Indicator appearance',
    sttAnimationWave: 'Wave ribbon instead of bar',
    sttAnimationWaveDesc: 'Displays a live Handy wave ribbon with glow during dictation',
    sttAnimationWaveBars: 'Number of wave bars',
    sttAnimationWaveBarsDesc: 'Width and detail of the wave ribbon (from 12 to 48)',
    sttAnimationOverlay: 'Show floating indicator',
    sttAnimationOverlayDesc: 'Display the dictation indicator on top of all windows',
    // Screen titles & headings
    titleDashboard: 'Dashboard',
    titleAlarms: 'Alarms',
    titleTasks: 'Tasks',
    titleNotes: 'Notes',
    titleStats: 'Stats',
    titleSettings: 'Settings',

    // Settings section names
    searchPlaceholder: 'Search actions and content',
    searchEmpty: 'Start typing — or pick a command',
    searchNoResults: 'Nothing found',
    searchGroupCommands: 'Commands',
    searchGroupScreens: 'Screens',
    searchGroupAlarms: 'Alarms',
    searchGroupSessions: 'Sessions',
    searchHintOpen: 'Open',
    changeAccent: 'Change accent',
    navLists: 'Lists',
    commonAdd: 'Add',
    commonLoading: 'Loading…',
    titleLists: 'Lists',
    tasksNew: 'New task',
    tasksEmpty: 'Nothing yet. Add a task and it shows up here.',
    tasksCompleted: 'Completed',
    tasksSubtasks: 'Subtasks',
    tasksPriority: 'Priority',
    priorityNone: 'Normal',
    priorityLow: 'Low',
    priorityMedium: 'Medium',
    priorityHigh: 'High',
    tasksDueDate: 'Due',
    tasksStartAt: 'Start',
    tasksPlanned: 'Planned',
    tasksMinutesShort: 'min',
    tasksDelete: 'Delete',
    tasksSortManual: 'Manual',
    tasksSortDue: 'By due date',
    tasksSortPriority: 'By priority',
    tasksAddSubtask: 'Add subtask',
    listsNew: 'New list',
    listsEmpty: 'Empty list',
    listsName: 'Name',
    listsToTask: 'To task',
    listsDelete: 'Delete list',
    navCalendar: 'Calendar',
    calendarMonth: 'Month',
    calendarWeek: 'Week',
    calendarDay: 'Day',
    calendarToday: 'Today',
    calendarNewEvent: 'New Event',
    calendarEditEvent: 'Edit Event',
    calendarDeleteEvent: 'Delete Event',
    calendarEventTitle: 'Event Title',
    calendarAllDay: 'All Day',
    calendarStart: 'Start',
    calendarEnd: 'End',
    calendarLocation: 'Location',
    calendarSource: 'Source',
    calendarSourceLocal: 'Local',
    calendarSourceGoogle: 'Google',
    calendarSourceTask: 'Task',
    calendarFilterAll: 'All Events',
    calendarShowTasks: 'Show Tasks',
    calendarEmptyMonth: 'No events in this month',
    calendarEmptyDay: 'No events for this day',
    calendarSave: 'Save',
    calendarCancel: 'Cancel',
    calendarConfirmDelete: 'Delete this event?',
    calendarTimeSlotError: 'End time cannot be earlier than start time',

    navDay: 'Day',
    titleDay: 'Daily planning',
    dayStepPlan: 'Plan',
    dayStepExecute: 'Day',
    dayStepReview: 'Review',
    dayToday: 'Today',
    dayTomorrow: 'Tomorrow',
    dayYesterday: 'Yesterday',
    dayEmpty: 'Nothing planned for this day',
    dayEmptyHint: 'Pick what matters today and place it in slots — or add an event.',
    dayPickMain: 'Pick what matters most today',
    dayUnplanned: 'Without a time',
    dayDone: 'Done today',
    dayUnfinished: 'Unfinished',
    dayCarryOver: 'Move to tomorrow',
    dayCarriedOver: 'Moved to tomorrow',
    dayAllDay: 'All day',
    dayConflict: 'Overlap',
    dayConflictHint: 'That time is taken — pick another',
    dayNewEvent: 'New event',
    dayEventTitle: 'Event title',
    dayFromGoogle: 'From Google',
    rollover: 'Task rollover',
    rolloverAfter: 'Carry over after',
    rolloverHint: 'Unfinished tasks from older days move onto today and their stale start time is cleared.',
    rolloverTimezone: 'Time zone',
    rolloverDisabledHint: 'Off: tasks stay in their own days.',
    notesNew: 'New note',
    notesEmpty: 'Nothing yet. Create your first document.',
    notesBody: 'Note body',
    notesPreview: 'Preview',
    notesBacklinks: 'Mentioned in',
    notesNoBacklinks: 'Not mentioned anywhere',
    notesCreateTarget: 'Create note',
    notesBrokenLink: 'This link leads nowhere',
    notesDelete: 'Delete note',
    notesPin: 'Pin',
    notesUnpin: 'Unpin',
    notesLinkHint: '[[ links to another note',
    vaultTitle: 'Vault',
    vaultFolder: 'Folder',
    vaultChangeFolder: 'Change folder',
    vaultOpenFolder: 'Open in Explorer',
    vaultRefresh: 'Refresh',
    vaultToday: 'Today',
    vaultNewNote: 'New note',
    vaultNewFolder: 'New folder',
    vaultRename: 'Rename',
    vaultDelete: 'Delete',
    vaultConfirmDelete: 'Delete {name}?',
    vaultExternalChanged: 'File was modified externally',
    vaultReload: 'Reload from disk',
    vaultKeepMine: 'Keep my version',
    vaultEmptyTree: 'No files in vault yet',
    vaultMigrationDone: 'Notes exported to files',
    notesUnsaved: 'Unsaved changes',
    notesSaved: 'Saved',
    notesSaving: 'Saving…',
    notesDeleteConfirm: 'Delete this note? Its file will be permanently removed.',
    notesCancel: 'Cancel',
    notesTitle: 'Title',
    notesExternalDeleted: 'This note was deleted outside the editor. Your unsaved changes are still on screen.',
    notesSaveAsNew: 'Save as new',
    notesDiscard: 'Discard',
    notesCollapseList: 'Collapse document list',
    notesExpandList: 'Expand document list',
    editorPlaceholder: 'Start writing…',
    notesFilesHint: 'Notes are stored as .md files',
    navRecordings: 'Recordings',
    navPlayer: 'Player',
    playerAddFiles: 'Add files',
    playerQueue: 'Queue',
    playerPlaylists: 'Playlists',
    playerNewPlaylist: 'New playlist',
    playerEmptyQueue: 'Queue is empty, add files',
    playerNowPlaying: 'Now playing',
    playerNoFile: 'Pick an audio or video file',
    playerRemove: 'Remove',
    playerImportError: 'Import failed',
    vkConnect: 'Connect VK',
    vkConnected: 'VK connected',
    vkPasteLink: 'VK track link',
    vkAdd: 'Add',
    vkBadLink: 'Not a track link',
    vkNoToken: 'Connect VK first',
    vkAppIdMissing: 'Set VK App ID in settings',
    vkAppIdTitle: 'VK App ID for music',
    vkAppIdHint: 'App ID from vk.com/apps — needed for the VK login button in the player.',
    recLibrary: 'Recording library',
    recTabAudio: 'Audio',
    recTabScreen: 'Screen',
    recMic: 'Microphone',
    recSystem: 'System sound',
    recDevice: 'Device',
    recDefaultDevice: 'Default',
    recSource: 'Source',
    recMonitors: 'Monitors',
    recWindows: 'Windows',
    recStart: 'Start recording',
    recStop: 'Stop',
    recPause: 'Pause',
    recResume: 'Resume',
    recCancel: 'Cancel',
    recRecording: 'Recording',
    recPaused: 'Paused',
    recEmpty: 'Nothing yet. Record audio or the screen — files land in the same library as drawings.',
    recDelete: 'Delete recording',
    recRename: 'Rename',
    recDuration: 'Duration',
    recSize: 'Size',
    recNoDevices: 'No recording devices found.',
    recNoSources: 'No monitors or windows available.',
    recPermissionMic: 'Microphone unavailable',
    recPermissionScreen: 'Screen capture unavailable',
    recPermissionHint: 'Check that the app is not switched off under Privacy → Microphone, and that the device is not held by another program.',
    recDiscard: 'Discard recording',
    recKindAudio: 'Audio',
    recKindScreen: 'Screen',
    recPreviewHint: 'A frame of the source is saved to media and shown in the list.',
    recConfirmScreen: 'I understand which source will be recorded',
    recConfirmNeeded: 'Tick the confirmation under the source list — screen capture starts only after it.',
    recChannels: 'Channels',
    recChannelsMono: 'Mono',
    recChannelsStereo: 'Stereo',
    playerPlay: 'Play',
    playerPause: 'Pause',
    playerSeek: 'Seek',
    playerVolume: 'Volume',
    playerMute: 'Mute',
    playerUnmute: 'Unmute',
    navDrawings: 'Drawings',
    drawingsNew: 'New drawing',
    drawingsEmpty: 'Nothing yet. Create a drawing — the canvas is infinite, draw anywhere.',
    drawToolPen: 'Pen',
    drawToolMarker: 'Marker',
    drawToolEraser: 'Eraser',
    drawToolLine: 'Line',
    drawToolRect: 'Rectangle',
    drawToolEllipse: 'Ellipse',
    drawToolText: 'Text',
    drawColor: 'Colour',
    drawWidth: 'Width',
    drawZoom: 'Zoom',
    drawReset: 'Reset view',
    drawExportPng: 'Export PNG',
    drawExportSvg: 'Export SVG',
    drawToolbarHint: 'Wheel zooms, middle button or space pans',
    drawingsDelete: 'Delete drawing',
    storageUsage: 'Media used',
    storageUsageHint: 'Drawings, recordings and previews. The oldest is pruned when the cap is exceeded.',
    pomodoroFocus: 'Focus',
    pomodoroShortRest: 'Break',
    pomodoroLongRest: 'Long break',
    pomodoroIdle: 'Ready',
    pomodoroStopwatch: 'Stopwatch',
    pomodoroMode: 'Mode',
    pomodoroOf: 'of',
    pomodoroToday: 'Today',
    pomodoroStart: 'Start',
    pomodoroPause: 'Pause',
    pomodoroReset: 'Reset',
    pomodoroSkip: 'Skip phase',
    pomodoroSettings: 'Pomodoro',
    minutesShort: 'min',
    pomodoroFocusLength: 'Focus length',
    pomodoroShortRestLength: 'Short break',
    pomodoroLongRestLength: 'Long break',
    pomodoroAutoStart: 'Auto-start focus',
    pomodoroAutoStartHint: 'Start the next focus by itself after a break. Breaks always start on their own.',
    pomodoroCycleHint: 'A long break follows every fourth pomodoro.',
    focusAudio: 'Focus audio',
    focusAudioHint: 'Plays during focus and falls silent on a break.',
    focusSoundNone: 'No sound',
    focusSoundBrown: 'Brown noise',
    focusSoundWhite: 'White noise',
    focusSoundRain: 'Rain',
    focusSoundCafe: 'Cafe',
    dynamicBackground: 'Dynamic background',
    dynamicBackgroundHint: 'The hue follows the timer phase and the time of day.',
    settingsGeneral: 'General',
    settingsAppearance: 'Appearance & Theme',
    settingsSound: 'Sound',
    settingsAI: 'AI Assistant',
    settingsShortcuts: 'Registered Keyboard Shortcuts',
    settingsIntegrations: 'External Calendars & Services',
    settingsAbout: 'About Tempo',
    settingsSpeechToText: 'Speech to Text',

    // Shortcuts section UI
    shortcutsTitle: 'Keyboard Shortcuts',
    shortcutsDescription: 'Keyboard shortcuts for fast navigation and control',
    shortcutGroupGeneral: 'General',
    shortcutGroupNavigation: 'Navigation',
    shortcutGroupActions: 'Actions',

    // Shortcut action labels
    shortcutSpotlight: 'Spotlight Search',
    shortcutToggleSidebar: 'Toggle sidebar',
    shortcutNavNotes: 'Go to Notes',
    shortcutNavStats: 'Go to Stats',
    shortcutNavSettings: 'Go to Settings',
    shortcutDrawing: 'Drawing Board',
    shortcutRecordings: 'Recordings',
    shortcutChangeBackground: 'Change Background',
    shortcutResetMusic: 'Reset Music',
    shortcutScreenshot: 'Screenshot',
    // Pill & parity shortcuts UI (P1)
    pillModeDictation: 'Dictation',
    pillModeMeeting: 'Meeting',
    pillPin: 'Always on top',
    pillPinned: 'Pinned',
    pillUnpinned: 'Unpinned',
    pillStealth: 'Stealth mode (screen capture protection)',
    pillStealthOn: 'Stealth mode active',
    pillStealthOff: 'Stealth mode off',
    pillCodeMode: 'Code mode',
    pillCodeModeOn: 'Code mode active',
    pillCodeModeOff: 'Code mode off',
    pillOpacity: 'Opacity',
    pillExpand: 'Expand panel',
    pillCollapse: 'Collapse panel',
    pillListening: 'Listening...',
    pillIdle: 'Idle',
    pillAnswering: 'Answering...',
    pillMicActive: 'Microphone active',
    pillMicMuted: 'Microphone muted',
    pillDockedPanel: 'Docked Panel',
    pillMode_dictation: 'Dictation',
    pillMode_meeting: 'Meeting',
    pillMode_dictation_hint: 'Inserts into active window',
    pillMode_meeting_dual_me: 'You (mic)',
    pillMode_meeting_dual_them: 'Them (system)',
    dictation_textarea_placeholder: 'Speak into microphone — transcribed text will appear here...',
    dictation_insert_btn: 'Insert',
    dictation_copy_btn: 'Copy',
    dictation_clear_btn: 'Clear',
    dictation_copied: 'Copied',
    dictation_inserted: 'Inserted',
    dictation_lang_note: 'Language',
    dictation_target_hint: 'Insert into target',
    shortcutGroupPill: 'Pill Overlay',
    shortcutConflict: 'Shortcut conflict with',
    shortcutReset: 'Reset shortcut',
    shortcutPillToggle: 'Toggle pill window',
    shortcutPillEsc: 'Contextual Esc (hide / cancel)',
    shortcutPillOpenInterview: 'Open interview tab',
    shortcutPillToggleLoopback: 'Toggle loopback audio capture',
    shortcutPillToggleDictation: 'Toggle microphone dictation',
    shortcutPillFocusInput: 'Focus pill text input',
    shortcutPillCodeMode: 'Toggle code mode',
    shortcutPillLangSwitch: 'Switch language (RU / EN)',
    shortcutPillScreenshot: 'Capture screenshot',
    shortcutPillMove: 'Move pill window (arrows)',
    chatYesterday: 'yesterday',
    chatNew: 'New chat',
    chatClear: 'Clear',
    chatClearTitle: 'Clear current chat',
    chatModel: 'Model',
    chatCustomModel: 'Custom model...',
    chatRecentSessions: 'Recent chats',
    chatUntitled: 'New chat',

    // Window controls & sidebar (interfaces.md §2)
    titleBarMinimize: 'Minimize',
    titleBarMaximize: 'Maximize',
    titleBarCloseToTray: 'Hide to tray (keeps running)',
    titleBarPin: 'Keep on top',
    titleBarUnpin: 'Stop keeping on top',
    titleBarCompact: 'Collapse to mini widget',
    sidebarCollapse: 'Collapse menu',
    sidebarExpand: 'Expand menu',
    sidebarExit: 'Quit Tempo',
    navSidebarLabel: 'Main navigation',
    navGroupMain: 'Assistant',
    navGroupTime: 'Time & focus',
    navGroupCreate: 'Create',
    navGroupTools: 'Tools',
    navLive: 'AI',
    liveHubStart: 'Start Live',
    liveHubSettings: 'Voice/Live settings',
    liveHubGuidePcTitle: 'Voice PC control',
    liveHubGuidePcBody: '"open the browser, switch window, click…"',
    liveHubGuideDevTitle: 'Dev tasks in OMP',
    liveHubGuideDevBody: '"describe the task in your words → Tempo builds a structured prompt and launches OMP in Paseo"',
    liveHubGuideDictationTitle: 'Quick dictation',
    liveHubGuideDictationBody: 'Ctrl+Space locally into any window',

    // Update (interfaces.md §2)
    updateIdle: 'Check for updates',
    updateChecking: 'Checking…',
    updateUpToDate: 'Up to date',
    updateAvailable: 'Update to {version}',
    updateDownloading: 'Downloading {percent}%',
    updateReady: 'Restart',
    updateFailed: 'Update failed',

    // Chat and alarms (interfaces.md §2)
    chatNeedKey: 'Add a key in Settings → AI',
    chatNewChat: 'New chat',
    alarmsQuickIn30: 'In 30 minutes',
    alarmsQuickTomorrow8: 'Tomorrow at 8:00',
    alarmsQuickDaily730: 'Every day at 7:30',

    // Swept component keys
    chatInputPlaceholder: 'Create a task, list, note, schedule…',
    chatCompiling: 'Analyzing and applying…',
    chatSend: 'Send message',
    chatOnline: 'Online LLM',
    chatOffline: 'Offline Mode',

    // Stats (StatsView.tsx)
    statsLoading: 'Loading statistics...',
    statsFocusActivity: 'Focus Activity',
    statsCurrentStreak: 'Current Streak',
    statsLongest: 'Longest: {n}',
    statsDays: 'days',
    statsFocusedTime: 'Focused Time',
    statsLast14Days: 'LAST 14 DAYS',
    statsLast12Weeks: 'LAST 12 WEEKS',

    // Speech (src/components/speech/)
    speechOverlayIndicator: 'Show recording overlay indicator',
    speechOverlayIndicatorHint: 'Display visual level meter, mode and timer while dictating (overlay and pill)',
    speechRerunSetupHint: 'Reset onboarding state to launch the initial 4-step setup wizard',
    speechRerunSetup: 'Rerun Setup',
    speechClearLog: 'Clear log',
    speechClearAllWords: 'Clear all words',
    speechClear: 'Clear',
    speechAdd: 'Add',
    speechModelRussian: 'Russian (GigaAM)',
    speechModelMultilingual: 'Multilingual (99+)',
    speechModelEnglishOnly: 'English only',
    speechSaved: 'Saved',
    speechReady: 'Ready',
    speechStopTestRecording: 'Stop test recording',
    speechClearShortcut: 'Clear shortcut',
    speechOnboardingSelectModel: 'Select a local speech model. Recommended models balance speed and transcription accuracy.',

    // Bottom player (WinterBottomPlayer.tsx)
    playerToggleMenu: 'Toggle navigation menu',
    playerPhaseSelector: 'Phase selector',
    playerTimerPresets: 'Timer presets',
    playerStartTimer: 'Start timer',
    playerPauseTimer: 'Pause timer',
    playerResetTimer: 'Reset timer',
    playerSkipPhase: 'Skip phase',
    playerFocusAudio: 'Focus audio',
    playerFocusAudioActive: 'Focus audio active',

    // Views & tools (Day, Calendar, Lists, Tasks, Notes, Recordings, Overlay, Timer, Palette)
    dayPreviousDay: 'Previous day',
    dayNextDay: 'Next day',
    dayMarkTaskDone: 'Mark task done',
    dayMarkAsActive: 'Mark as active',
    dayMarkAsCompleted: 'Mark as completed',
    dayToggleTask: 'Toggle task',
    calendarPrevious: 'Previous',
    calendarNext: 'Next',
    calendarAddEvent: 'Add event',
    listsRenameList: 'Rename list',
    listsRenameItem: 'Rename item',
    tasksMinutesPlaceholder: 'min',
    notesTaskCompleted: 'Completed task',
    notesTaskIncomplete: 'Incomplete task',
    recordingsPreviewAlt: 'Preview',
    overlayClose: 'Close overlay',
    timerPomodoroMode: 'Pomodoro mode',
    timerStopwatchMode: 'Stopwatch mode',
    paletteDialogLabel: 'Command Palette',
    // Billing Core (U1-U4)
    billingTitle: 'Billing & Timesheet',
    billingWeek: 'Week',
    billingPrevWeek: 'Previous week',
    billingNextWeek: 'Next week',
    billingThisWeek: 'This week',
    billingAddEntry: 'Add entry',
    billingEditEntry: 'Edit entry',
    billingDeleteEntry: 'Delete',
    billingGenerateInvoice: 'Generate invoice from this week',
    billingNoEntries: 'No entries for this week',
    billingTotalHours: 'Total hours',
    billingBillableHours: 'Billable hours',
    billingTotalAmount: 'Total amount',
    billingBillable: 'Billable',
    billingDate: 'Date',
    billingProject: 'Project',
    billingDescription: 'Description',
    billingHours: 'Hours',
    billingRate: 'Rate/h',
    billingAmount: 'Amount',
    billingActions: 'Actions',
    billingStart: 'Start',
    billingEnd: 'End',
    billingDuration: 'Duration (h)',
    billingProjectPlaceholder: 'Project name',
    billingNotePlaceholder: 'What was done',
    billingConfirmDelete: 'Delete this time entry?',
    billingLemonStatus: 'Lemon Squeezy',
    billingLemonConfigured: 'Configured',
    billingLemonNotConfigured: 'not configured',
    billingLemonKeyLabel: 'Lemon Squeezy API Key',
    billingLemonKeyPlaceholder: 'Enter API key',
    billingPaymentUrlLabel: 'Payment link',
    billingPaymentUrlPlaceholder: 'https://...',
    billingSaveSettings: 'Save',
    billingSaved: 'Saved',
    billingSettingsTitle: 'Payment Settings',
    billingCreatePaymentLink: 'Create payment link',
    billingProjects: 'Projects',
    billingProjectsTitle: 'Projects & Clients',
    billingAddProject: 'New project',
    billingEditProject: 'Edit project',
    billingDeleteProject: 'Delete project',
    billingProjectName: 'Project name',
    billingClient: 'Client',
    billingClientPlaceholder: 'Client name',
    billingRatePerHour: 'Rate per hour',
    billingCurrency: 'Currency',
    billingNoProjects: 'No projects created yet',
    billingConfirmDeleteProject: 'Delete this project?',
    billingSelectProject: 'Select project',
    billingCustomProject: 'Custom / free text',
    billingRateLabel: 'Rate',
    billingCancel: 'Cancel',
    billingSave: 'Save',
    invoiceTitle: 'INVOICE',
    invoiceRef: 'Invoice #',
    invoiceDate: 'Invoice Date',
    invoicePeriod: 'Period',
    invoiceBilledTo: 'Billed To',
    invoiceFrom: 'From',
    invoiceItem: 'Item / Project',
    invoiceHours: 'Hours',
    invoiceRate: 'Rate',
    invoiceAmount: 'Amount',
    invoiceTotalDue: 'Total Due',
    invoicePaymentDetails: 'Payment Details',
    invoicePaymentLink: 'Pay via link',
    invoicePrint: 'Print / PDF',
    invoiceClose: 'Close',
    invoiceCurrency: 'Currency',
    invoiceLanguage: 'Template Language',
    invoiceLangRu: 'Russian',
    invoiceLangEn: 'English',
    invoiceMarkInvoiced: 'Mark as invoiced',
    invoiceMarkedSuccess: 'Entries marked as invoiced',
    invoiceNoBillableLines: 'No billable entries to invoice',
    // Translation / Quick Translate
    tempo_translate_err_empty: 'Text for translation is empty',
    tempo_translate_err_offline: 'No connection to translation service',
    tempo_translate_err_auth: 'Authentication error: check your API key',
    tempo_translate_err_timeout: 'Translation request timed out',
    tempo_translate_err_model: 'Model error or invalid target language',
    tempo_translate_err_no_selection: 'No text selected',
    tempo_translate_err_elevated: 'Target window is elevated; translation copied to clipboard',
    tempo_translate_err_ocr_empty: 'No text found in selected region',
    tempo_translate_err_cancelled: 'Translation cancelled',
    tempo_translate_title: 'Quick Translate',
    tempo_translate_source: 'Source Language',
    tempo_translate_target: 'Target Language',
    tempo_translate_replace: 'Replace in window',
    tempo_translate_copy: 'Copy',
    tempo_translate_copied: 'Copied!',
    tempo_translate_close: 'Close',
    tempo_translate_translating: 'Translating...',
    tempo_translate_detected: 'Detected language',
    tempo_translate_swap: 'Swap languages',
    tempo_translate_retry: 'Retry',
    tempo_translate_hotkey_quick: 'Quick translate selection',
    tempo_translate_hotkey_replace: 'Replace selection with translation',
    shortcutTranslateQuick: 'Quick translate selection',
    shortcutTranslateReplace: 'Replace selection with translation',
    // Translation Panel & History (T3)
    tempo_translate_panel_title: 'Translator',
    tempo_translate_panel_source_label: 'Source text',
    tempo_translate_panel_target_label: 'Translation',
    tempo_translate_panel_back_trans: 'Back translation',
    tempo_translate_panel_unwrap: 'Remove line breaks',
    tempo_translate_panel_copy: 'Copy',
    tempo_translate_panel_paste: 'Paste from clipboard',
    tempo_translate_panel_clear: 'Clear',
    tempo_translate_panel_swap: 'Swap languages',
    tempo_translate_panel_pinned: 'Pinned languages',
    tempo_translate_panel_cycle_hint: 'Ctrl+L to cycle pinned',
    tempo_translate_panel_translating: 'Translating...',
    tempo_translate_hist_title: 'Translation history',
    tempo_translate_hist_empty: 'Translation history is empty',
    tempo_translate_hist_clear: 'Clear history',
    tempo_translate_hist_restore: 'Restore',
    tempo_translate_hist_delete: 'Delete from history',
    tempo_translate_hist_count: 'entries (max 200)',
    tempo_translate_panel_source_auto: 'Auto',
    tempo_translate_panel_source_placeholder: 'Enter text to translate...',
    tempo_translate_panel_target_placeholder: 'Translation will appear here...',
    // Translation Comparison & Presets (T4)
    tempo_translate_cmp_title: 'Engine Comparison',
    tempo_translate_cmp_subtitle: 'Compare translations across multiple models',
    tempo_translate_cmp_primary: 'Primary Engine',
    tempo_translate_cmp_secondary: 'Secondary Engine',
    tempo_translate_cmp_translating: 'Comparing engines...',
    tempo_translate_cmp_error: 'Engine error',
    tempo_translate_cmp_no_presets: 'Add presets to compare engines',
    tempo_translate_cmp_copy: 'Copy translation',
    tempo_translate_cmp_copied: 'Copied!',
    tempo_translate_cmp_empty_input: 'Enter text above to compare translations',
    tempo_translate_cmp_diff: 'Differences',
    tempo_translate_cmp_active_pair: 'Comparison Pair',
    tempo_translate_preset_title: 'Translation Presets',
    tempo_translate_preset_name: 'Preset Name',
    tempo_translate_preset_base_url: 'Base URL',
    tempo_translate_preset_model: 'Model',
    tempo_translate_preset_api_key: 'API Key',
    tempo_translate_preset_api_key_stored: 'Saved in OS credential store',
    tempo_translate_preset_api_key_placeholder: 'sk-...',
    tempo_translate_preset_add: 'Add Preset',
    tempo_translate_preset_edit: 'Edit Preset',
    tempo_translate_preset_delete: 'Delete',
    tempo_translate_preset_save: 'Save',
    tempo_translate_preset_cancel: 'Cancel',
    tempo_translate_preset_is_primary: 'Primary Engine',
    tempo_translate_preset_primary_badge: 'Primary',
    tempo_translate_preset_active: 'Active Preset',
    tempo_translate_preset_empty: 'No presets configured',
    tempo_translate_preset_id_invalid: 'Preset ID can only contain a-z, 0-9 and hyphens',
    // Reference & Glossary (T6)
    tempo_translate_ref_title: 'Reference',
    tempo_translate_ref_term_placeholder: 'Enter a term or select in text...',
    tempo_translate_ref_tab_dict: 'Definition',
    tempo_translate_ref_tab_wiki: 'Wikipedia',
    tempo_translate_ref_tab_images: 'Images',
    tempo_translate_ref_tab_glossary: 'Glossary',
    tempo_translate_ref_lookup: 'Lookup',
    tempo_translate_ref_loading: 'Searching...',
    tempo_translate_ref_empty: 'No results found',
    tempo_translate_ref_empty_prompt: 'Enter a word to look up definitions and references',
    tempo_translate_ref_license: 'License',
    tempo_translate_ref_source: 'Source',
    tempo_translate_ref_open_link: 'Open page',
    tempo_translate_ref_glossary_file: 'Glossary CSV file',
    tempo_translate_ref_glossary_browse: 'Browse...',
    tempo_translate_ref_glossary_term_col: 'Term column (0-based)',
    tempo_translate_ref_glossary_def_col: 'Definition column (0-based)',
    tempo_translate_ref_glossary_save: 'Save Glossary',
    tempo_translate_ref_glossary_saved: 'Glossary settings saved',
    tempo_translate_ref_glossary_not_configured: 'Glossary not configured. Specify CSV file and columns.',
    tempo_translate_ref_close_preview: 'Close preview',
    tempo_translate_ref_error: 'Lookup error',
    // OCR Screen Region (T5)
    tempo_translate_ocr_title: 'Screen OCR',
    tempo_translate_ocr_hint: 'Drag mouse to select an area. Esc to close, re-drag to crop again.',
    tempo_translate_ocr_copy_text: 'Copy text',
    tempo_translate_ocr_copy_trans: 'Copy translation',
    tempo_translate_ocr_inject: 'Replace in window',
    tempo_translate_ocr_empty: 'No text found in selected region',
    tempo_translate_ocr_recognizing: 'Recognizing and translating...',
    tempo_translate_ocr_recrop: 'Re-crop',
    tempo_translate_ocr_cancel: 'Cancel',
    // AI-Text & Rules (T7)
    tempo_translate_ai_title: 'AI Text',
    tempo_translate_ai_tab_summarize: 'Summarize',
    tempo_translate_ai_tab_rewrite: 'Rewrite',
    tempo_translate_ai_tab_rules: 'Auto-replace Rules',
    tempo_translate_ai_len_short: 'Short',
    tempo_translate_ai_len_medium: 'Medium',
    tempo_translate_ai_len_detailed: 'Detailed',
    tempo_translate_ai_style_formal: 'Formal',
    tempo_translate_ai_style_casual: 'Casual',
    tempo_translate_ai_style_concise: 'Concise',
    tempo_translate_ai_style_detailed: 'Detailed',
    tempo_translate_ai_style_simplified: 'Simplified',
    tempo_translate_ai_btn_summarize: 'Summarize',
    tempo_translate_ai_btn_rewrite: 'Rewrite',
    tempo_translate_ai_processing: 'Processing AI...',
    tempo_translate_ai_result_placeholder: 'AI result will appear here...',
    tempo_translate_ai_copy: 'Copy result',
    tempo_translate_ai_to_cabinet: 'To cabinet',
    tempo_translate_ai_rules_title: 'Auto-replace Rules',
    tempo_translate_ai_rules_applied: 'Rules applied',
    tempo_translate_ai_rules_add: 'Add rule',
    tempo_translate_ai_rules_find: 'Find',
    tempo_translate_ai_rules_replace: 'Replace with',
    tempo_translate_ai_rules_empty: 'No auto-replace rules',
    // Document Translation (T8)
    tempo_translate_doc_title: 'Documents',
    tempo_translate_doc_select_file: 'Select file...',
    tempo_translate_doc_no_file: 'No file selected',
    tempo_translate_doc_start: 'Translate document',
    tempo_translate_doc_cancel: 'Cancel',
    tempo_translate_doc_progress: 'Translating document...',
    tempo_translate_doc_open_result: 'Open result',
    tempo_translate_doc_completed: 'Translation completed!',
    tempo_translate_doc_error: 'Document translation error',
    tempo_translate_doc_supported_formats: 'Supported formats: TXT, MD, SRT, VTT, DOCX',
    // Notes Editor (T1-T3)
    notes_editor_slash_h1: 'Heading 1',
    notes_editor_slash_h2: 'Heading 2',
    notes_editor_slash_h3: 'Heading 3',
    notes_editor_slash_bullet: 'Bullet list',
    notes_editor_slash_ordered: 'Numbered list',
    notes_editor_slash_task: 'To-do list',
    notes_editor_slash_quote: 'Quote',
    notes_editor_slash_code: 'Code block',
    notes_editor_slash_hr: 'Divider',
    notes_editor_slash_table3x3: 'Table 3×3',
    notes_editor_slash_canvas: 'Excalidraw drawing',
    notes_editor_slash_canvas_tooltip: 'Save note to vault to insert drawing',
    notes_editor_slash_no_matches: 'No matching commands',
    notes_editor_block_duplicate: 'Duplicate',
    notes_editor_block_delete: 'Delete',
    notes_editor_block_turn_into: 'Turn into',
    notes_editor_block_turn_h1: 'Heading 1',
    notes_editor_block_turn_h2: 'Heading 2',
    notes_editor_block_turn_h3: 'Heading 3',
    notes_editor_block_turn_quote: 'Quote',
    notes_editor_block_turn_code: 'Code block',
    notes_editor_block_handle_label: 'Block actions',
    notes_outline_title: 'Outline',
    notes_outline_empty: 'No headings in this note',
    notes_outline_toggle: 'Outline',
    notes_links_title: 'Links',
    notes_links_backlinks: 'Mentioned in',
    notes_links_no_backlinks: 'Not mentioned anywhere',
    notes_links_create_target: 'Create "{title}"',
    notes_canvas_title: 'Drawing',
    notes_canvas_click_to_open: 'Click to open canvas',
    notes_canvas_missing: 'Canvas file not found',
    notes_canvas_invalid: 'Invalid canvas path',
    notes_canvas_corrupt: 'Corrupt canvas file',
    notes_canvas_loading: 'Loading canvas...',
    // Gemini Live Voice (Slice 5)
    settingsVoiceTab: 'Voice',
    settingsMemoryTab: 'Memory & Context',
    settingsVoiceModel: 'Conversation model (Live)',
    settingsVoiceExecutorTitle: 'Executor model (screen & GUI)',
    settingsVoiceExecutorHint: 'Split roles: the Live model handles realtime voice dialogue while a cheaper cloud or free local Vision model (Ollama Qwen3-VL / Gemini Flash) grounds elements and executes screen tasks on demand — without streaming continuous video.',
    settingsVoiceExecutorMode: 'Executor mode',
    settingsVoiceExecutorModeSame: 'Same model (Gemini Live)',
    settingsVoiceExecutorModeExternal: 'Dedicated executor model (cheaper / local)',
    settingsVoiceExecutorPreset: 'Quick preset',
    settingsVoiceExecutorProvider: 'Provider protocol',
    settingsVoiceExecutorBaseUrl: 'Executor Base URL',
    settingsVoiceExecutorModel: 'Executor model',
    settingsVoiceExecutorKey: 'Executor API key (optional)',
    settingsVoiceExecutorKeyPlaceholder: 'Leave empty to reuse Google Live key or keyless local Ollama',
    settingsVoiceExecutorKeySaved: 'Executor key saved in OS credential store',
    settingsVoiceExecutorFetchModels: 'Load models',
    settingsVoiceVadSilence: 'VAD silence pause (turn-end speed)',
    settingsVoiceControlTitle: 'Computer control & optimization',
    settingsVoiceFrameDedup: 'Skip unchanged screen frames',
    settingsVoiceFrameDedupHint: 'Skips duplicate frames while idle (cuts video token cost up to 4–5×)',
    settingsVoicePostActionFrame: 'Inline post-action screenshot',
    settingsVoicePostActionFrameHint: 'Attaches a fresh screenshot directly inside toolResponse after GUI actions',
    settingsVoiceTakeoverGuard: 'Instant human takeover guard',
    settingsVoiceTakeoverGuardHint: 'Immediately pauses GUI actions on mouse drift, key press, or Esc',
    settingsVoiceSmoothMouse: 'Smooth mouse movement',
    settingsVoiceSmoothMouseHint: 'Interpolates cursor travel so you can see where the click is going',
    settingsVoiceParkWindow: 'Hide Tempo window under click',
    settingsVoiceParkWindowHint: 'Temporarily parks an unfocused Tempo window if a click targets behind it',
    settingsVoiceOcrGrounding: 'Local WinRT OCR grounding',
    settingsVoiceOcrGroundingHint: 'Offline RU/EN button coordinate lookup for $0 in <150 ms',
    settingsVoiceFastLocal: 'Zero-LLM fast local commands',
    settingsVoiceFastLocalHint: 'Runs “scroll down”, “open calc”, “press ctrl+c”, “screenshot” in <15 ms',
    settingsVoiceTransport: 'Voice transport',
    settingsVoiceTransportGemini: 'Gemini Live (realtime WebSocket)',
    settingsVoiceTransportLocal: 'Local STT + Executor ($0 idle cost)',
    settingsVoiceTransportHint: 'Local mode uses offline Whisper/Parakeet and invokes your Executor model only on spoken commands',
    settingsVoiceCoderProvider: 'Coding subagent provider (OMP/Paseo)',
    settingsVoiceCoderModel: 'Preferred coder model (optional)',
    settingsVoiceCoderHint: 'Default provider used when delegating coding tasks via dev_start_task',
    settingsVoiceSpeechGated: 'Speech-Gated Vision (frames only when speaking)',
    settingsVoiceSpeechGatedHint: 'Skips periodic frames during silence — cuts video token spend by 80–90%',
    settingsVoiceGlobalEsc: 'Global emergency Escape kill-switch',
    settingsVoiceGlobalEscHint: 'Registered only while GUI actions run so Esc stops automation anywhere',
    settingsVoiceAutoOpenHud: 'Auto-open floating Live HUD widget',
    settingsVoiceAutoOpenHudHint: 'Shows the always-on-top agent visualization widget automatically when Live starts (close via ✕ or right-click menu)',
    settingsVoiceOverlayInvisible: 'Hide widget from screenshots (Invis mode)',
    settingsVoiceOverlayInvisibleHint: 'Off: widget and overlays are visible in screenshots. On: excluded from screen capture (WDA_EXCLUDEFROMCAPTURE)',
    settingsVoiceHeadphonesMode: 'Headphones mode (instant barge-in)',
    settingsVoiceHeadphonesModeHint: 'Disables speaker echo-gate attenuation for immediate voice interruption when wearing headphones',
    settingsNotesTab: 'Notes',
    settingsNotesTitle: 'Notes Storage',
    settingsNotesSubtitle: 'Configure the local folder where Tempo stores and indexes your Markdown notes',
    settingsNotesPathLabel: 'Notes storage folder path',
    settingsNotesPathPlaceholder: 'e.g. D:\\Notes\\Tempo',
    settingsNotesBrowse: 'Choose folder…',
    settingsNotesSave: 'Save path',
    settingsNotesOpenFolder: 'Open folder',
    settingsNotesSaved: 'Path saved ({count} notes indexed)',
    settingsVoicePrivateMode: 'Private Live Mode',
    settingsVoicePrivateModeHint: 'Disables transcript saving, previous-session injection, and automatic Hindsight recall/retain',
    settingsVoiceNarrationMode: 'Continuous Narration Mode',
    settingsVoiceNarrationModeHint: 'Allows long-form storytelling and reading without 1–2 sentence truncation until you say stop',
    settingsVoiceMicroJudge: 'Two-Brain Micro-Judge',
    settingsVoiceMicroJudgeHint: 'Use a fast/cheap model for quick binary screen checks before invoking the heavy planner',
    settingsVoiceMicroJudgeModel: 'Micro-Judge Model',
    settingsVoiceCdpPort: 'Browser CDP Port (127.0.0.1)',
    settingsVoiceLocalMcpServer: 'Local TEMPO MCP Server (opt-in)',
    settingsVoiceLocalMcpServerHint: 'Exposes guarded desktop tools to Claude Code / Codex / Hermes on 127.0.0.1 only',
    settingsVoiceLocalMcpPort: 'Local MCP Port',
    settingsVoiceAmbientFilter: 'Semantic Intent Filter (Skydive-style)',
    settingsVoiceAmbientFilterHint: 'Always listens, stays silent on hesitations, mumbling, thinking aloud, or side-talk not addressed to Tempo',
    settingsVoiceAmbientFilterOff: 'Off (respond to all)',
    settingsVoiceAmbientFilterSmart: 'Smart (Skydive)',
    settingsVoiceAmbientFilterWake: 'Wake Word (Tempo)',
    settingsVoiceWakeWords: 'Wake words',
    settingsVoiceWakeWordsHint: 'Comma-separated names that always activate attention (e.g. Темпо, Tempo)',
    liveAmbientFilterSmart: 'Filter: Smart',
    liveAmbientFilterWake: 'Filter: Wake',
    liveAmbientFilterOff: 'Filter: Off',
    settingsVoiceCustomInstructions: 'Custom operator instructions',
    settingsVoiceCustomInstructionsHint: 'Appended to both the Live Agent and Vision Executor prompts',
    settingsHindsightTitle: 'Hindsight Persistent Memory',
    settingsHindsightSubtitle: 'Cross-session memory bank: auto-recall context, retain facts/decisions, and reflective synthesis',
    settingsHindsightEnabled: 'Enable Hindsight memory',
    settingsHindsightBaseUrl: 'Hindsight server URL',
    settingsHindsightBankId: 'Memory Bank ID',
    settingsHindsightKey: 'Hindsight API key (optional, stored in OS Keyring)',
    settingsHindsightKeySaved: 'Key saved in OS credential store',
    settingsHindsightTest: 'Test connection',
    settingsHindsightAutoRecall: 'Auto-recall relevant memory on start',
    settingsHindsightAutoRetain: 'Allow auto-retain of session outcomes',
    liveHudToggle: 'Detach widget',
    liveHudToggleActive: 'Widget open',
    liveMemoryTitle: 'Hindsight Memory',
    liveMemoryPlaceholder: 'Recall memories or ask reflect…',
    liveMemoryRecall: 'Recall',
    liveMemoryReflect: 'Reflect',
    liveMemorySavePlaceholder: 'Remember a fact or preference…',
    liveMemorySave: 'Retain',
    liveTelemetrySaved: 'saved',
    contextUsageLabel: 'Context',
    contextUsageExact: 'Exact from model',
    contextUsageEstimated: 'Estimated fill',
    contextUsageNearLimit: 'Context nearly full — start a new session to preserve accuracy',
    liveTakeoverNotice: 'Paused · You took control',
    liveModelsLoading: 'Loading models…',
    liveModelsError: 'Could not load Live models: {error}',
    liveModelsRetry: 'Retry',
    liveModelsEmpty: 'Gemini returned no Live models.',
    liveModelsRefresh: 'Refresh model list',
    liveModelsSaved: 'saved',
    liveModelsDesktopRequired: 'The Live model list is available in the desktop app only.',
    settingsVoiceVoice: 'Voice',
    settingsVoiceCustomVoice: 'Custom voice (e.g. for Gemini 4)',
    settingsVoiceAccess: 'Computer access',
    settingsVoiceAccessAsk: 'Ask (Hermes needs confirmation)',
    settingsVoiceAccessApps: 'Allow-listed apps only',
    settingsVoiceAccessFull: 'Full (Hermes + system, no confirmations)',
    settingsVoiceEndpointing: 'Pause before sealing the answer',
    settingsVoiceEndpointingOff: 'Immediately (no pause)',
    settingsVoiceInterruption: 'Interruption source',
    settingsVoiceInterruptionServer: 'Server (API signal)',
    settingsVoiceInterruptionLocal: 'Local (mic + server)',
    settingsVoiceLanguage: 'Language',
    settingsVoiceVisionSessionHint: 'Screen visibility is controlled only inside the Live session: the panel\u2019s Once and Continuous buttons; the user grants screen and PC control in-session.',
    settingsVoiceMcpServers: 'MCP servers',
    settingsVoiceMcpHint: 'Explicit server list for Live. Empty means no MCP; no default servers are started.',
    settingsVoiceMcpName: 'Name',
    settingsVoiceMcpProgram: 'Program',
    settingsVoiceMcpArgs: 'Args (one per line)',
    settingsVoiceMcpEnv: 'Environment KEY=VALUE (one per line)',
    settingsVoiceMcpAdd: 'Add server',
    settingsVoiceMcpRemove: 'Remove',
    settingsVoiceMcpSave: 'Save MCP servers',
    settingsVoiceMcpSaved: 'MCP servers saved',
    settingsVoiceMcpError: 'Could not save MCP servers: {error}',
    settingsVoiceGoogleKey: 'Google API key',
    settingsVoiceGoogleKeyPlaceholder: 'Paste Gemini Live API key...',
    settingsVoiceCheckKey: 'Check key',
    settingsVoiceCheckingKey: 'Checking key...',
    settingsVoiceKeyOk: 'Key is valid',
    settingsVoiceVisionOff: 'Off',
    settingsVoiceVisionOnce: 'Once',
    settingsVoiceVisionContinuous: 'Continuous (1 fps)',
    liveErrorNoKey: 'Google API key is not configured. Set the key in Settings.',
    liveErrorNoMic: 'Microphone not found or unavailable. Check your microphone.',
    liveErrorAuth: 'Google API authorization error. Check your API key.',
    liveErrorQuota: 'Google API quota exceeded. Please try again later.',
    liveErrorBusy: 'Microphone is busy with dictation or another recording.',
    liveErrorNetwork: 'Network connection error with Google Live server.',
    liveErrorProtocol: 'Protocol error communicating with Google Live.',
    liveErrorUnknown: 'An unexpected voice session error occurred.',
    liveStateIdle: 'Idle',
    liveStateConnecting: 'Connecting...',
    liveStateListening: 'Listening...',
    liveStateThinking: 'Thinking...',
    liveStateSpeaking: 'Speaking...',
    liveStateReconnecting: 'Reconnecting...',
    liveStatePaused: 'Paused',
    livePause: 'Pause',
    liveResume: 'Resume',
    liveStateError: 'Error',
    liveStop: 'Stop',
    liveVisionMode: 'Vision',
    livePcControl: 'PC Control',
    livePcControlEnabled: 'PC control allowed',
    livePcControlDisabled: 'PC control forbidden',
    liveMonitorSelectLabel: 'Display to share',
    liveMonitorAuto: 'Auto (under cursor)',
    liveMonitorPrimary: 'primary',
    liveSessionsTitle: 'Live Sessions',
    liveSessionNew: 'New chat',
    liveSessionEmpty: 'No saved sessions yet',
    liveSessionDelete: 'Delete session',
    liveSessionMemoryActive: 'Session memory active',
    liveChatPlaceholder: 'Message the operator or speak into your mic…',
    liveChatSend: 'Send',
    liveControlsToggle: 'Controls',
    liveControlsSectionVoice: 'Voice & audio',
    liveControlsSectionScreen: 'Screen',
    liveEmptyGreeting: 'How can I help?',
    sttLivePausedTitle: 'Dictation paused while Live agent is active',
    sttLivePausedHint: 'The microphone is owned by the Live voice session and idle local STT models are unloaded to prevent audio/VRAM conflicts.',
    sttLivePausedStopBtn: 'Stop Live',
    settingsVoiceMemoryTitle: 'Live Session Memory & History',
    settingsVoiceSaveSessions: 'Save Live sessions',
    settingsVoiceSaveSessionsHint: 'Persist conversation history across restarts.',
    settingsVoiceInjectContext: 'Carry context from previous session',
    settingsVoiceInjectContextHint: 'New Live calls receive recent context from your prior session.',
    settingsVoiceAutoCleanup: 'Auto-cleanup old sessions',
    settingsVoiceCleanupNever: 'Never delete',
    settingsVoiceCleanupDays: 'Older than {days} days',
    settingsVoicePruneNow: 'Prune old',
    settingsVoiceClearSessions: 'Clear all sessions',
    settingsVoiceSessionsSavedCount: 'Saved sessions: {count}',
    liveMicMutedLabel: 'Muted',
    liveMicLiveLabel: 'Mic',
    liveEmptyHint: 'Press Start Live and speak',
    liveAgentVolume: 'Agent volume',
    liveHistoryTitle: 'Conversation history',
    liveHistoryClear: 'Clear',
    assistantTabChat: 'Chat',
    assistantTabLive: 'Live',
    liveAwaitingArmPrompt: 'The model requests keyboard and mouse access. To allow it, enable PC Control below.',
    liveOpenSettings: 'Open settings',
    liveScreenPermission: 'Screen',
    liveVisionContinuousAction: 'Continuous',
    liveJobRunning: 'Running',
    liveJobCompleted: 'Done',
    liveJobFailed: 'Failed',
    liveJobCancelled: 'Cancelled',
    liveJobCancel: 'Cancel',
    liveJobCancelError: 'Could not cancel job: {error}',
    liveRetry: 'Retry',
    liveStartFailed: 'Could not start session: {error}',
    confirmOsShell: 'Execute shell command',
    confirmOsWindowClose: 'Close window',
    confirmOsRecycleFile: 'Move file to recycle bin',
    confirmOsApprove: 'Approve',
    confirmOsDecline: 'Decline',
    confirmDevTask: 'Dev Task · OMP',
    confirmDevFollowup: 'OMP Session Follow-up',
    confirmDevStop: 'Stop OMP Session',
    confirmDevApprove: 'Launch',
    confirmDevSend: 'Send',
    confirmDevPromptLabel: 'Structured prompt:',
    liveJobKindPaseo: 'OMP / Paseo',
    liveConfirmTitle: 'Confirm voice action',
  },
};

export class I18nService {
  static getLang(): Language {
    const raw = StoreService.getPreference<string>('tempo_lang', StoreService.getPreference('alarmer_lang', 'ru'));
    return (raw === 'en' ? 'en' : 'ru') as Language;
  }

  static setLang(lang: Language) {
    StoreService.setPreference('tempo_lang', lang);
    StoreService.setPreference('alarmer_lang', lang);
    this.listeners.forEach((listener) => listener());
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_tray_language', { lang }))
        .catch(() => {});
    }
  }

  private static listeners = new Set<() => void>();

  /**
   * Notifies when the language changes.
   *
   * The chrome is rendered from `t()` at the top of the tree, so switching the
   * language has to re-render it — a stored preference alone leaves the tab
   * labels in the previous language until something else happens to redraw them.
   */
  static subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  static t(): Translations {
    return TRANSLATIONS[this.getLang()];
  }
}
