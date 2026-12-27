import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { subscribePrefs } from '../../services/settings';
import {
  isGlobalHotkeysEnabled,
  loadSelectionConfig,
  saveSelectionConfig,
  syncSelectionConfig,
  validateSelectionConfig,
  type SelectionConfig,
  type SelectionPrompt,
} from '../../services/selectionActions';
import { COMMON_TRANSLATE_LANGUAGES } from '../../services/translate';
import { HotkeyRecorder } from '../speech/HotkeyRecorder';
import { Toggle } from '../ui/Toggle';

const LABELS = {
  title: {
    ru: 'Действия с выделенным текстом',
    en: 'Selection actions',
  },
  description: {
    ru: 'Windows · Выделите текст в редакторе и нажмите назначенные клавиши. Регистр меняется локально. Перевод и ИИ отправляют выделение провайдеру. Действия используют буфер обмена.',
    en: 'Windows · Select text in an editor and press your shortcut. Case changes run locally. Translation and AI send the selection to your provider. Actions use the clipboard.',
  },
  enable: { ru: 'Включить действия с выделенным текстом', en: 'Enable selection actions' },
  enableHint: {
    ru: 'После изменения настроек нажмите «Применить».',
    en: 'Click Apply after changing your shortcuts.',
  },
  killSwitchOff: {
    ru: 'Глобальные сочетания отключены в меню трея.',
    en: 'Global hotkeys are off (kill switch) — action hotkeys will not be registered.',
  },
  prompts: { ru: 'Свои промпты', en: 'Your prompts' },
  promptsHint: {
    ru: 'Промпт применяется к выделенному тексту; модель возвращает только изменённый текст.',
    en: 'The prompt is applied to the selected text; the model returns only the transformed text.',
  },
  addPrompt: { ru: 'Добавить промпт', en: 'Add prompt' },
  promptLabel: { ru: 'Название', en: 'Name' },
  promptText: { ru: 'Промпт', en: 'Prompt' },
  promptPlaceholder: {
    ru: 'Например: Исправь грамматику и пунктуацию',
    en: 'E.g. Fix grammar and punctuation',
  },
  hotkey: { ru: 'Горячая клавиша', en: 'Hotkey' },
  noHotkey: { ru: 'не назначена', en: 'not assigned' },
  translate: { ru: 'Перевести выделенное', en: 'Translate selection' },
  translateHint: {
    ru: 'Существующий сервис перевода: результат заменяет выделение.',
    en: 'Existing translation service: the result replaces the selection.',
  },
  source: { ru: 'Исходный язык', en: 'Source language' },
  target: { ru: 'Язык перевода', en: 'Target language' },
  auto: { ru: 'Автоопределение', en: 'Auto-detect' },
  upper: { ru: 'ВЕРХНИЙ РЕГИСТР', en: 'UPPERCASE' },
  lower: { ru: 'нижний регистр', en: 'lowercase' },
  clearHotkey: { ru: 'Сбросить горячую клавишу', en: 'Clear hotkey' },
  deletePrompt: { ru: 'Удалить промпт', en: 'Delete prompt' },
} as const;

type LabelKey = keyof typeof LABELS;

export interface SelectionActionsSettingsProps {
  disabled?: boolean;
}

export const SelectionActionsSettings: React.FC<SelectionActionsSettingsProps> = ({ disabled = false }) => {
  const lang = I18nService.getLang();
  const t = useCallback((key: LabelKey) => LABELS[key][lang], [lang]);
  const [config, setConfig] = useState<SelectionConfig>(() => loadSelectionConfig());
  const [killSwitchOn, setKillSwitchOn] = useState<boolean>(() => isGlobalHotkeysEnabled());

  useEffect(() => {
    const unsubscribe = subscribePrefs((key, value) => {
      if (key === 'tempo_global_hotkeys_enabled') {
        setKillSwitchOn(
          typeof value === 'boolean'
            ? value
            : !['false', '0', 'off', 'no'].includes(String(value).toLowerCase())
        );
      }
    });
    return unsubscribe;
  }, []);

  const error = useMemo(() => validateSelectionConfig(config), [config]);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [dirty, setDirty] = useState(false);
  const update = useCallback((next: SelectionConfig) => {
    setConfig(next);
    setSaveError('');
    setDirty(true);
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await syncSelectionConfig(config);
      setConfig(await saveSelectionConfig(config));
      setDirty(false);
    } catch (reason) {
      setSaveError(String(reason));
    } finally {
      setSaving(false);
    }
  };

  const patch = useCallback(
    (partial: Partial<SelectionConfig>) => update({ ...config, ...partial }),
    [config, update]
  );

  const patchPrompt = useCallback(
    (id: string, partial: Partial<SelectionPrompt>) =>
      update({
        ...config,
        prompts: config.prompts.map((prompt) => (prompt.id === id ? { ...prompt, ...partial } : prompt)),
      }),
    [config, update]
  );

  const addPrompt = useCallback(() => {
    let suffix = Date.now().toString(36);
    let id = `p-${suffix}`;
    let counter = 0;
    while (config.prompts.some((prompt) => prompt.id === id)) {
      counter += 1;
      suffix = `${Date.now().toString(36)}-${counter}`;
      id = `p-${suffix}`;
    }
    update({
      ...config,
      prompts: [...config.prompts, { id, label: '', prompt: '', hotkey: '' }],
    });
  }, [config, update]);

  const removePrompt = useCallback(
    (id: string) => update({ ...config, prompts: config.prompts.filter((prompt) => prompt.id !== id) }),
    [config, update]
  );

  const fieldsDisabled = disabled || saving || !config.enabled;
  const inputClass =
    'w-full rounded-md px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-[var(--accent)]';

  const renderHotkey = (value: string, onChange: (hotkey: string) => void, testId: string) => (
    <div className="flex items-center gap-1.5" data-testid={testId}>
      <HotkeyRecorder value={value} onChange={onChange} disabled={fieldsDisabled} field="transcribe" />
      {value.trim() ? (
        <button
          type="button"
          onClick={() => onChange('')}
          disabled={fieldsDisabled}
          title={t('clearHotkey')}
          aria-label={t('clearHotkey')}
          className="shrink-0 cursor-pointer rounded-md border p-1.5 hover:bg-[var(--elevated)] disabled:cursor-not-allowed disabled:opacity-40"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          <X size={14} />
        </button>
      ) : (
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {t('noHotkey')}
        </span>
      )}
    </div>
  );

  return (
    <div className="space-y-4" data-testid="selection-actions-settings">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-1.5 text-sm font-medium" style={{ color: 'var(--text)' }}>
          <Sparkles size={16} style={{ color: 'var(--accent)' }} />
          <span>{t('title')}</span>
        </div>
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t('description')}
        </div>
      </div>

      <div
        className="rounded-[10px] border space-y-2 p-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t('enable')}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('enableHint')}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Toggle
              checked={config.enabled}
              onChange={(enabled) => patch({ enabled })}
              disabled={disabled || saving}
            />
            <button
              type="button"
              disabled={!dirty || !!error || saving || disabled}
              onClick={() => void save()}
              data-testid="selection-save"
              className="text-xs px-3 py-2 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40"
            >
              {lang === 'ru' ? 'Применить' : 'Apply'}
            </button>
          </div>
        </div>
        {!killSwitchOn ? (
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            <AlertCircle size={13} />
            <span>{t('killSwitchOff')}</span>
          </div>
        ) : null}
        {error || saveError ? (
          <div
            className="flex items-center gap-1.5 text-xs"
            role="alert"
            style={{ color: 'var(--danger, #e5534b)' }}
          >
            <AlertCircle size={13} />
            <span>{error || saveError}</span>
          </div>
        ) : null}
      </div>

      <div
        className="rounded-[10px] border space-y-3 p-4"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--border)',
          opacity: fieldsDisabled ? 0.6 : 1,
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t('prompts')}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('promptsHint')}
            </div>
          </div>
          <button
            type="button"
            onClick={addPrompt}
            disabled={fieldsDisabled}
            data-testid="selection-add-prompt"
            className="flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--elevated)] disabled:cursor-not-allowed disabled:opacity-40"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            <Plus size={14} />
            <span>{t('addPrompt')}</span>
          </button>
        </div>

        {config.prompts.map((prompt) => (
          <div
            key={prompt.id}
            className="space-y-2 rounded-md border p-3"
            style={{ borderColor: 'var(--border)' }}
            data-testid={`selection-prompt-${prompt.id}`}
          >
            <div className="flex items-start gap-2">
              <div className="flex-1 space-y-2">
                <input
                  type="text"
                  value={prompt.label}
                  disabled={fieldsDisabled}
                  onChange={(e) => patchPrompt(prompt.id, { label: e.target.value })}
                  placeholder={t('promptLabel')}
                  aria-label={t('promptLabel')}
                  className={inputClass}
                  style={{
                    backgroundColor: 'var(--bg)',
                    color: 'var(--text)',
                    border: '1px solid var(--border)',
                  }}
                />
                <textarea
                  value={prompt.prompt}
                  disabled={fieldsDisabled}
                  onChange={(e) => patchPrompt(prompt.id, { prompt: e.target.value })}
                  placeholder={t('promptPlaceholder')}
                  aria-label={t('promptText')}
                  rows={2}
                  className={`${inputClass} resize-y`}
                  style={{
                    backgroundColor: 'var(--bg)',
                    color: 'var(--text)',
                    border: '1px solid var(--border)',
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => removePrompt(prompt.id)}
                disabled={fieldsDisabled}
                title={t('deletePrompt')}
                aria-label={t('deletePrompt')}
                data-testid={`selection-delete-prompt-${prompt.id}`}
                className="shrink-0 cursor-pointer rounded-md border p-1.5 hover:bg-[var(--elevated)] disabled:cursor-not-allowed disabled:opacity-40"
                style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                <Trash2 size={14} />
              </button>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('hotkey')}
              </span>
              {renderHotkey(
                prompt.hotkey,
                (hotkey) => patchPrompt(prompt.id, { hotkey }),
                `selection-prompt-hotkey-${prompt.id}`
              )}
            </div>
          </div>
        ))}

        <div className="space-y-2 rounded-md border p-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-col gap-0.5">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t('translate')}
            </div>
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('translateHint')}
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('source')}
              <select
                value={config.translateSource}
                disabled={fieldsDisabled}
                onChange={(e) => patch({ translateSource: e.target.value })}
                className="rounded-md px-2 py-1.5 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg)',
                  color: 'var(--text)',
                  border: '1px solid var(--border)',
                }}
              >
                <option value="auto">{t('auto')}</option>
                {COMMON_TRANSLATE_LANGUAGES.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('target')}
              <select
                value={config.translateTarget}
                disabled={fieldsDisabled}
                onChange={(e) => patch({ translateTarget: e.target.value })}
                className="rounded-md px-2 py-1.5 text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg)',
                  color: 'var(--text)',
                  border: '1px solid var(--border)',
                }}
              >
                {COMMON_TRANSLATE_LANGUAGES.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-col gap-1">
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('hotkey')}
              </span>
              {renderHotkey(
                config.translateHotkey,
                (hotkey) => patch({ translateHotkey: hotkey }),
                'selection-translate-hotkey'
              )}
            </div>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-md border p-3" style={{ borderColor: 'var(--border)' }}>
            <div className="mb-1.5 text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t('upper')}
            </div>
            {renderHotkey(
              config.upperHotkey,
              (hotkey) => patch({ upperHotkey: hotkey }),
              'selection-upper-hotkey'
            )}
          </div>
          <div className="rounded-md border p-3" style={{ borderColor: 'var(--border)' }}>
            <div className="mb-1.5 text-sm font-medium" style={{ color: 'var(--text)' }}>
              {t('lower')}
            </div>
            {renderHotkey(
              config.lowerHotkey,
              (hotkey) => patch({ lowerHotkey: hotkey }),
              'selection-lower-hotkey'
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
