// src/components/interview/SetupPanel.tsx
// Configuration sub-tab for interview responses presets, audio devices, screenshots, and TEMPO links.

import React, { useState, useEffect, useCallback } from 'react';
import {
  SlidersHorizontal,
  Mic,
  Camera,
  ExternalLink,
  RefreshCw,
  Sliders,
  Sparkles,
  Layers,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';
import { inputDevices, type AudioDeviceInfo } from '../../services/stt';
import { listDevices, type DeviceInfo } from '../../services/recorder';
import type { LengthPreset } from '../../services/interview/answers';

export function SetupPanel(): React.ReactElement {
  const t = I18nService.t();
  const hasBackend = isTauri();

  // (a) Responses presets state
  const [lengthPreset, setLengthPreset] = useState<LengthPreset>(() => {
    if (typeof localStorage === 'undefined') return 'auto';
    return (localStorage.getItem('tempo_interview_resp_len') as LengthPreset) || 'auto';
  });

  const [outputLang, setOutputLang] = useState<string>(() => {
    if (typeof localStorage === 'undefined') return 'auto';
    return localStorage.getItem('tempo_interview_output_lang') || 'auto';
  });

  const [autoScroll, setAutoScroll] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem('tempo_interview_autoscroll') !== 'false';
  });

  // (b) Audio devices state
  const [micDevices, setMicDevices] = useState<AudioDeviceInfo[]>(() =>
    !hasBackend ? [{ name: 'Default Microphone (Browser)', isDefault: true, channels: 1 }] : [],
  );
  const [loopbackDevices, setLoopbackDevices] = useState<DeviceInfo[]>(() =>
    !hasBackend ? [{ id: 'default-loopback', name: 'Default System Audio', is_default: true }] : [],
  );
  const [selectedMic, setSelectedMic] = useState<string>(() => {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem('tempo_interview_mic_device') || '';
  });
  const [selectedLoopback, setSelectedLoopback] = useState<string>(() => {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem('tempo_interview_loopback_device') || '';
  });
  const [refreshingDevices, setRefreshingDevices] = useState<boolean>(false);

  // (c) Screenshot configs state
  const [screenshotMethod, setScreenshotMethod] = useState<'fullscreen' | 'region'>(() => {
    if (typeof localStorage === 'undefined') return 'region';
    return (localStorage.getItem('tempo_interview_screenshot_method') as 'fullscreen' | 'region') || 'region';
  });

  const [screenshotMode, setScreenshotMode] = useState<'manual-attach' | 'auto-submit'>(() => {
    if (typeof localStorage === 'undefined') return 'manual-attach';
    return (localStorage.getItem('tempo_interview_screenshot_mode') as 'manual-attach' | 'auto-submit') || 'manual-attach';
  });

  // (d) Provider / model badge state
  const [aiBaseUrl] = useState<string>(() =>
    StoreService.getPreference<string>('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl),
  );
  const [aiModel] = useState<string>(() =>
    StoreService.getPreference<string>('tempo_ai_model', DEFAULT_AI_SETTINGS.model),
  );

  // Fetch audio devices (mic + loopback)
  const refreshAudioDevices = useCallback(async () => {
    setRefreshingDevices(true);
    try {
      if (isTauri()) {
        const [inputs, rec] = await Promise.all([
          inputDevices().catch(() => []),
          listDevices().catch(() => ({ inputs: [], loopback: [] })),
        ]);
        setMicDevices(inputs);
        setLoopbackDevices(rec.loopback ?? []);
      } else {
        setMicDevices([
          { name: 'Default Microphone (Browser)', isDefault: true, channels: 1 },
        ]);
        setLoopbackDevices([
          { id: 'default-loopback', name: 'Default System Audio', is_default: true },
        ]);
      }
    } finally {
      setRefreshingDevices(false);
    }
  }, []);

  useEffect(() => {
    if (!hasBackend) {
      return;
    }
    void Promise.resolve().then(refreshAudioDevices);
  }, [hasBackend, refreshAudioDevices]);

  // Handlers for responses presets
  const handleLengthPresetChange = (preset: LengthPreset) => {
    setLengthPreset(preset);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_resp_len', preset);
    }
  };

  const handleOutputLangChange = (lang: string) => {
    setOutputLang(lang);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_output_lang', lang);
    }
  };

  const handleAutoScrollToggle = () => {
    const next = !autoScroll;
    setAutoScroll(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_autoscroll', String(next));
    }
  };

  // Handlers for audio device changes
  const handleMicChange = (val: string) => {
    setSelectedMic(val);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_mic_device', val);
    }
  };

  const handleLoopbackChange = (val: string) => {
    setSelectedLoopback(val);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_loopback_device', val);
    }
  };

  // Handlers for screenshot configs
  const handleScreenshotMethodChange = (method: 'fullscreen' | 'region') => {
    setScreenshotMethod(method);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_screenshot_method', method);
    }
  };

  const handleScreenshotModeChange = (mode: 'manual-attach' | 'auto-submit') => {
    setScreenshotMode(mode);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_screenshot_mode', mode);
    }
  };

  // Navigation link dispatchers
  const handleNavigateStt = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'stt' }));
    }
  };

  const handleNavigateAi = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'settings' }));
      window.dispatchEvent(new CustomEvent('tempo:settings-section', { detail: 'ai' }));
    }
  };

  // Derive friendly provider name from baseUrl
  const providerLabel = (() => {
    try {
      const parsed = new URL(aiBaseUrl);
      if (parsed.hostname.includes('openrouter')) return 'OpenRouter';
      if (parsed.hostname.includes('openai')) return 'OpenAI';
      if (parsed.hostname.includes('anthropic')) return 'Anthropic';
      if (parsed.hostname.includes('groq')) return 'Groq';
      if (parsed.hostname.includes('localhost') || parsed.hostname.includes('127.0.0.1')) return 'Local';
      return parsed.hostname;
    } catch {
      return 'AI Provider';
    }
  })();

  return (
    <div
      data-testid="interview-setup"
      className="flex flex-col h-full w-full overflow-y-auto bg-[var(--bg)] text-[var(--text)] select-text p-6 max-w-4xl mx-auto space-y-6"
    >
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
        <div className="flex items-center gap-2">
          <SlidersHorizontal size={18} className="text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">{t.setup_title || 'Настройки интервью'}</h2>
        </div>
      </div>

      {/* (a) Responses presets */}
      <section className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Sliders size={16} className="text-[var(--accent)]" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
            {t.responses_title || 'Параметры ответов'}
          </h3>
        </div>

        {/* Length preset segmented buttons */}
        <div>
          <label className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]">
            {t.responses_lenLabel || 'Длина ответов'}
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { id: 'auto', label: t.responses_lenAuto || 'Авто' },
                { id: 'short', label: t.responses_lenShort || 'Короткие (~200)' },
                { id: 'medium', label: t.responses_lenMedium || 'Средние (~600)' },
                { id: 'long', label: t.responses_lenLong || 'Развернутые (~1200)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleLengthPresetChange(opt.id)}
                aria-pressed={lengthPreset === opt.id}
                className={`px-3 py-2 rounded-xl text-xs font-medium transition-colors border text-center ${
                  lengthPreset === opt.id
                    ? 'bg-[var(--accent)] text-white border-[var(--accent)] shadow-sm'
                    : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Output language select */}
        <div>
          <label
            htmlFor="setup-output-lang"
            className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]"
          >
            {t.responses_langLabel || 'Язык ответов'}
          </label>
          <select
            id="setup-output-lang"
            value={outputLang}
            onChange={(e) => handleOutputLangChange(e.target.value)}
            aria-label={t.responses_langLabel || 'Язык ответов'}
            className="w-full sm:w-64 bg-[var(--surface)] text-xs text-[var(--text)] px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          >
            <option value="auto">{t.responses_langAuto || 'Авто (язык системы)'}</option>
            <option value="ru">{t.responses_langRu || 'Русский'}</option>
            <option value="en">{t.responses_langEn || 'English'}</option>
          </select>
        </div>

        {/* Auto-scroll toggle */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]/50">
          <div>
            <span className="text-xs font-medium text-[var(--text)] block">
              {t.responses_autoscroll || 'Автопрокрутка ленты'}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {t.responses_autoscrollDesc || 'Автоматически прокручивать к новым репликам'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoScroll}
            aria-label={t.responses_autoscroll || 'Автопрокрутка ленты'}
            onClick={handleAutoScrollToggle}
            className={`w-10 h-5 rounded-full transition-colors relative cursor-pointer ${
              autoScroll ? 'bg-[var(--accent)]' : 'bg-[var(--surface)] border border-[var(--border)]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                autoScroll ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </section>

      {/* (b) Audio devices */}
      <section className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Mic size={16} className="text-[var(--accent)]" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
              {t.audio_title || 'Аудиоустройства'}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void refreshAudioDevices()}
            disabled={refreshingDevices}
            aria-label={t.audio_refresh || 'Обновить устройства'}
            title={t.audio_refresh || 'Обновить устройства'}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 disabled:opacity-50 transition-colors"
          >
            <RefreshCw size={12} className={refreshingDevices ? 'animate-spin' : ''} />
            <span>{t.audio_refresh || 'Обновить'}</span>
          </button>
        </div>

        {/* Mic selector */}
        <div>
          <label
            htmlFor="setup-mic-device"
            className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]"
          >
            {t.audio_micLabel || 'Микрофон (я)'}
          </label>
          <select
            id="setup-mic-device"
            value={selectedMic}
            onChange={(e) => handleMicChange(e.target.value)}
            aria-label={t.audio_micLabel || 'Микрофон (я)'}
            className="w-full bg-[var(--surface)] text-xs text-[var(--text)] px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          >
            <option value="">{t.audio_defaultDevice || 'Системное устройство по умолчанию'}</option>
            {micDevices.map((dev) => (
              <option key={dev.name} value={dev.name}>
                {dev.name} {dev.isDefault ? `(${t.audio_defaultDevice || 'По умолчанию'})` : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Loopback selector */}
        <div>
          <label
            htmlFor="setup-loopback-device"
            className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]"
          >
            {t.audio_loopbackLabel || 'Захват системы (собеседник)'}
          </label>
          <select
            id="setup-loopback-device"
            value={selectedLoopback}
            onChange={(e) => handleLoopbackChange(e.target.value)}
            aria-label={t.audio_loopbackLabel || 'Захват системы (собеседник)'}
            className="w-full bg-[var(--surface)] text-xs text-[var(--text)] px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          >
            <option value="">{t.audio_defaultDevice || 'Системное устройство по умолчанию'}</option>
            {loopbackDevices.map((dev) => (
              <option key={dev.id} value={dev.id}>
                {dev.name} {dev.is_default ? `(${t.audio_defaultDevice || 'По умолчанию'})` : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Level meter note */}
        <p className="text-[11px] text-[var(--text-muted)] italic">
          * Аудиопоток собеседника распознается напрямую через WASAPI loopback без передачи промежуточных PCM-событий в интерфейс.
        </p>
      </section>

      {/* (c) Screenshot configs */}
      <section className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Camera size={16} className="text-[var(--accent)]" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
            {t.screenshotCfg_title || 'Конфигурация скриншотов'}
          </h3>
        </div>

        {/* Capture method radio */}
        <div>
          <span className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]">
            {t.screenshotCfg_methodLabel || 'Метод захвата'}
          </span>
          <div className="flex items-center gap-4 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="screenshot-method"
                value="region"
                checked={screenshotMethod === 'region'}
                onChange={() => handleScreenshotMethodChange('region')}
                className="text-[var(--accent)] focus:ring-[var(--accent)]"
              />
              <span>{t.screenshotCfg_region || 'Выделенная область'}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="screenshot-method"
                value="fullscreen"
                checked={screenshotMethod === 'fullscreen'}
                onChange={() => handleScreenshotMethodChange('fullscreen')}
                className="text-[var(--accent)] focus:ring-[var(--accent)]"
              />
              <span>{t.screenshotCfg_fullscreen || 'Весь экран'}</span>
            </label>
          </div>
        </div>

        {/* Processing mode radio */}
        <div>
          <span className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]">
            {t.screenshotCfg_modeLabel || 'Режим обработки'}
          </span>
          <div className="flex items-center gap-4 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="screenshot-mode"
                value="manual-attach"
                checked={screenshotMode === 'manual-attach'}
                onChange={() => handleScreenshotModeChange('manual-attach')}
                className="text-[var(--accent)] focus:ring-[var(--accent)]"
              />
              <span>{t.screenshotCfg_manual || 'Ручное прикрепление'}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="screenshot-mode"
                value="auto-submit"
                checked={screenshotMode === 'auto-submit'}
                onChange={() => handleScreenshotModeChange('auto-submit')}
                className="text-[var(--accent)] focus:ring-[var(--accent)]"
              />
              <span>{t.screenshotCfg_auto || 'Автоматическая отправка'}</span>
            </label>
          </div>
        </div>
      </section>

      {/* (d) Links row & provider/model badge */}
      <section className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
          <div className="flex items-center gap-2">
            <Layers size={16} className="text-[var(--accent)]" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
              {t.setup_linksTitle || 'Службы и настройки'}
            </h3>
          </div>

          {/* Current provider/model badge */}
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider">
              {t.setup_currentBadge || 'Провайдер'}:
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-mono font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)]">
              <Sparkles size={11} />
              <span>
                {providerLabel} · {aiModel || 'default'}
              </span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap pt-2 border-t border-[var(--border)]/50">
          <button
            type="button"
            onClick={handleNavigateStt}
            aria-label={t.setup_linkStt || 'Каталог моделей STT'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors shadow-sm"
          >
            <Layers size={14} className="text-[var(--accent)]" />
            <span>{t.setup_linkStt || 'Каталог моделей STT'}</span>
            <ExternalLink size={12} className="text-[var(--text-muted)]" />
          </button>

          <button
            type="button"
            onClick={handleNavigateAi}
            aria-label={t.setup_linkAi || 'Провайдеры AI'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors shadow-sm"
          >
            <Sparkles size={14} className="text-[var(--accent)]" />
            <span>{t.setup_linkAi || 'Провайдеры AI'}</span>
            <ExternalLink size={12} className="text-[var(--text-muted)]" />
          </button>
        </div>
      </section>
    </div>
  );
}
