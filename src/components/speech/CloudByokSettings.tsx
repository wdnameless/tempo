import React, { useEffect, useState } from 'react';
import { Cloud, KeyRound, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import {
  CLOUD_STT_PRESETS,
  type SpeechConfig,
} from '../../services/speechSettings';
import {
  hasCloudSttKey,
  setCloudSttKey,
  testCloudStt,
} from '../../services/stt';
import { I18nService } from '../../services/i18n';

export interface CloudByokSettingsProps {
  config: SpeechConfig;
  onChange: (patch: Partial<SpeechConfig>) => void;
  disabled?: boolean;
}

export const CloudByokSettings: React.FC<CloudByokSettingsProps> = ({
  config,
  onChange,
  disabled = false,
}) => {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';

  const activeProvider = config.cloudProvider || 'openai';
  const baseUrl = config.cloudBaseUrl || 'https://api.openai.com/v1';
  const model = config.cloudModel || 'whisper-1';

  const [keyInput, setKeyInput] = useState('');
  const [keySaved, setKeySaved] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    let active = true;
    void hasCloudSttKey().then((has) => {
      if (active) setKeySaved(has);
    });
    return () => {
      active = false;
    };
  }, []);

  const currentPreset =
    CLOUD_STT_PRESETS.find((p) => p.id === activeProvider) ?? CLOUD_STT_PRESETS[CLOUD_STT_PRESETS.length - 1];

  const handleSelectPreset = (presetId: string) => {
    const preset = CLOUD_STT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setTestResult(null);
    onChange({
      cloudProvider: preset.id,
      cloudBaseUrl: preset.baseUrl,
      cloudModel: preset.defaultModel,
    });
  };

  const handleSaveKey = async () => {
    if (savingKey) return;
    setSavingKey(true);
    try {
      const trimmed = keyInput.trim();
      await setCloudSttKey(trimmed);
      setKeySaved(trimmed.length > 0);
      setKeyInput('');
      setTestResult(null);
    } finally {
      setSavingKey(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const msg = await testCloudStt(baseUrl, keyInput.trim() || undefined);
      setTestResult({ ok: true, msg });
    } catch (err) {
      setTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      data-testid="speech-cloud-byok-panel"
      className="p-5 rounded-xl border space-y-4"
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-start gap-2.5">
        <Cloud className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
            {isRu ? 'Облачное распознавание (BYOK)' : 'Cloud Transcription (BYOK)'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            {isRu
              ? 'Выберите провайдера или введите любой OpenAI-совместимый URL (`/v1/audio/transcriptions`). Ключ хранится в системном Keyring.'
              : 'Pick a provider preset or enter any OpenAI-compatible `/v1/audio/transcriptions` endpoint. Your API key is stored in the OS Keyring.'}
          </p>
        </div>
      </div>

      {/* Provider Presets */}
      <div className="space-y-1.5">
        <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
          {isRu ? 'Провайдер' : 'Provider'}
        </label>
        <div className="flex flex-wrap gap-1.5">
          {CLOUD_STT_PRESETS.map((preset) => {
            const selected = activeProvider === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`stt-cloud-preset-${preset.id}`}
                disabled={disabled}
                onClick={() => handleSelectPreset(preset.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer"
                style={{
                  backgroundColor: selected ? 'var(--accent)' : 'var(--elevated)',
                  borderColor: selected ? 'var(--accent)' : 'var(--border)',
                  color: selected ? 'var(--bg)' : 'var(--text)',
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Base URL & Model */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Base URL
          </label>
          <input
            data-testid="stt-cloud-base-url-input"
            type="text"
            disabled={disabled}
            value={baseUrl}
            onChange={(e) => onChange({ cloudBaseUrl: e.target.value })}
            placeholder="https://api.openai.com/v1"
            className="w-full px-3 py-2 rounded-lg border text-xs font-mono focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{
              backgroundColor: 'var(--elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          />
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            {isRu ? 'Модель распознавания' : 'Transcription Model'}
          </label>
          <input
            data-testid="stt-cloud-model-input"
            type="text"
            disabled={disabled}
            value={model}
            onChange={(e) => onChange({ cloudModel: e.target.value })}
            placeholder="whisper-1 / whisper-large-v3-turbo"
            className="w-full px-3 py-2 rounded-lg border text-xs font-mono focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{
              backgroundColor: 'var(--elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          />
          {currentPreset.models.length > 1 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {currentPreset.models.map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange({ cloudModel: m })}
                  className="px-2 py-0.5 rounded text-[10px] font-mono border hover:border-[var(--accent)] cursor-pointer"
                  style={{
                    backgroundColor: model === m ? 'var(--accent-soft)' : 'var(--bg)',
                    borderColor: model === m ? 'var(--accent)' : 'var(--border)',
                    color: model === m ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* API Key (OS Keyring) + Test */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
          <KeyRound className="w-3.5 h-3.5" />
          <span>{isRu ? 'API-ключ (хранится в OS Keyring)' : 'API Key (stored in OS Keyring)'}</span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            data-testid="stt-cloud-api-key-input"
            type="password"
            disabled={disabled}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder={
              keySaved
                ? isRu
                  ? 'Ключ сохранён (введите новый для замены или пусто для очистки)'
                  : 'Key saved (enter new key to replace or empty to clear)'
                : currentPreset.keyHint
            }
            className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border text-xs font-mono focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{
              backgroundColor: 'var(--elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          />
          <button
            type="button"
            data-testid="stt-cloud-save-key-btn"
            disabled={disabled || savingKey}
            onClick={() => void handleSaveKey()}
            className="px-3 py-2 rounded-lg border text-xs font-medium hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            {t.settingsSaveKey}
          </button>
          <button
            type="button"
            data-testid="stt-cloud-test-btn"
            disabled={disabled || testing}
            onClick={() => void handleTest()}
            className="px-3 py-2 rounded-lg border text-xs font-medium hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer shrink-0 inline-flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--elevated)',
              borderColor: 'var(--border)',
              color: 'var(--text)',
            }}
          >
            {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{isRu ? 'Проверить' : 'Test'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11px]">
          {keySaved && (
            <span data-testid="stt-cloud-key-saved" className="inline-flex items-center gap-1 text-emerald-500">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isRu ? 'Ключ сохранён в системном хранилище' : 'API key saved in OS Keyring'}
            </span>
          )}
          {testResult && (
            <span
              data-testid="stt-cloud-test-result"
              className={`inline-flex items-center gap-1 font-mono ${
                testResult.ok ? 'text-emerald-500' : 'text-red-400'
              }`}
            >
              {testResult.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
              {testResult.msg}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
