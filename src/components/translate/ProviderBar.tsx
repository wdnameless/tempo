import React, { useEffect, useState } from 'react';
import { Check, Globe, Key, Settings2, Sparkles, X } from 'lucide-react';
import {
  getLibreTranslateUrlPref,
  setLibreTranslateUrlPref,
  TRANSLATE_PROVIDERS,
  type TranslateProviderId,
  type TranslateProviderMeta,
} from '../../services/translate';
import {
  hasTranslatePresetKey,
  setTranslatePresetKey,
} from '../../services/translatePresets';
import { I18nService } from '../../services/i18n';
import { Button, Input } from '../ui';

interface ProviderBarProps {
  activeProvider: TranslateProviderId;
  onSelectProvider: (provider: TranslateProviderId) => void;
}

export const ProviderBar: React.FC<ProviderBarProps> = ({
  activeProvider,
  onSelectProvider,
}) => {
  const isRu = I18nService.getLang() === 'ru';
  const [configOpen, setConfigOpen] = useState(false);
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [keyInput, setKeyInput] = useState('');
  const [libreUrl, setLibreUrl] = useState(() => getLibreTranslateUrlPref());
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  const activeMeta: TranslateProviderMeta =
    TRANSLATE_PROVIDERS.find((p) => p.id === activeProvider) ?? TRANSLATE_PROVIDERS[0];

  useEffect(() => {
    let active = true;
    const keyProviders = TRANSLATE_PROVIDERS.filter((p) => p.keyId);
    void Promise.all(
      keyProviders.map(async (p) => [p.id, await hasTranslatePresetKey(p.keyId!)] as const),
    ).then((entries) => {
      if (!active) return;
      const next: Record<string, boolean> = {};
      for (const [id, present] of entries) {
        next[id] = present;
      }
      setKeyStatus(next);
    });
    return () => {
      active = false;
    };
  }, [activeProvider, configOpen]);

  const needsConfig = Boolean(activeMeta.keyId || activeMeta.supportsUrl);

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      if (activeMeta.keyId && keyInput.trim()) {
        await setTranslatePresetKey(activeMeta.keyId, keyInput.trim());
        setKeyStatus((prev) => ({ ...prev, [activeMeta.id]: true }));
        setKeyInput('');
      }
      if (activeMeta.supportsUrl) {
        await setLibreTranslateUrlPref(libreUrl);
      }
      setSavedToast(true);
      window.setTimeout(() => setSavedToast(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    if (!activeMeta.keyId) return;
    setSaving(true);
    try {
      await setTranslatePresetKey(activeMeta.keyId, '');
      setKeyStatus((prev) => ({ ...prev, [activeMeta.id]: false }));
      setKeyInput('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="translate-provider-bar"
      className="flex shrink-0 flex-col gap-2 border-b border-[var(--border)] bg-[var(--surface)]/45 px-4 py-2.5 lg:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="mr-1 flex items-center gap-1.5 text-meta font-medium text-[var(--text-muted)]">
            <Globe size={13} className="text-[var(--accent)]" />
            <span>{isRu ? 'Провайдер' : 'Engine'}</span>
          </span>
          {TRANSLATE_PROVIDERS.map((p) => {
            const isSelected = p.id === activeProvider;
            const hasKey = Boolean(keyStatus[p.id]);
            const missingRequiredKey = p.badge === 'key' && !hasKey;
            const keyLabel = hasKey
              ? isRu
                ? 'API ключ сохранён'
                : 'API key configured'
              : missingRequiredKey
                ? isRu
                  ? 'Требуется API ключ'
                  : 'API key required'
                : isRu
                  ? 'Опциональный API ключ'
                  : 'Optional API key';
            return (
              <Button
                key={p.id}
                type="button"
                data-testid={`provider-pill-${p.id}`}
                variant={isSelected ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => {
                  onSelectProvider(p.id);
                  if (p.badge === 'key' && !hasKey) {
                    setConfigOpen(true);
                  }
                }}
                title={p.description}
                className="gap-1.5"
              >
                {p.id === 'ai' && <Sparkles size={11} />}
                <span>{p.shortLabel}</span>
                {p.keyId && (
                  <span
                    aria-hidden="true"
                    title={keyLabel}
                    className={`h-1.5 w-1.5 rounded-full ${
                      hasKey
                        ? 'bg-[var(--success)]'
                        : missingRequiredKey
                          ? 'bg-[var(--warning)]'
                          : 'bg-[var(--text-faint)]'
                    }`}
                  />
                )}
              </Button>
            );
          })}
        </div>

        {needsConfig && (
          <Button
            type="button"
            data-testid="provider-config-btn"
            variant="ghost"
            size="sm"
            onClick={() => setConfigOpen((v) => !v)}
            className={configOpen ? 'text-[var(--accent)]' : undefined}
          >
            <Settings2 size={13} />
            <span>
              {activeMeta.shortLabel} {isRu ? 'настройки' : 'config'}
            </span>
          </Button>
        )}
      </div>

      {configOpen && needsConfig && (
        <div
          data-testid="provider-config-drawer"
          className="flex flex-wrap items-center gap-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-3 text-body"
        >
          <div className="flex min-w-[110px] items-center gap-1.5 font-medium text-[var(--text)]">
            <Key size={13} className="text-[var(--accent)]" />
            <span>{activeMeta.label}</span>
          </div>

          {activeMeta.supportsUrl && (
            <Input
              type="text"
              aria-label="LibreTranslate URL"
              value={libreUrl}
              onChange={(e) => setLibreUrl(e.target.value)}
              placeholder="https://libretranslate.com"
              className="min-w-[180px] flex-1 font-mono text-body"
            />
          )}

          {activeMeta.keyId && (
            <Input
              type="password"
              aria-label={activeMeta.label}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder={
                keyStatus[activeMeta.id]
                  ? isRu
                    ? '•••••••• (ключ сохранён, введите новый для замены)'
                    : '•••••••• (key saved, enter new to replace)'
                  : activeMeta.keyPlaceholder || 'API key'
              }
              className="min-w-[200px] flex-1 font-mono text-body"
            />
          )}

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => void handleSaveConfig()}
              disabled={saving}
            >
              {savedToast ? <Check size={12} /> : null}
              <span>{savedToast ? (isRu ? 'Сохранено' : 'Saved') : isRu ? 'Сохранить' : 'Save'}</span>
            </Button>
            {activeMeta.keyId && keyStatus[activeMeta.id] && (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => void handleClearKey()}
                disabled={saving}
              >
                {isRu ? 'Удалить ключ' : 'Clear key'}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setConfigOpen(false)}
              aria-label="Close"
              title="Close"
            >
              <X size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
