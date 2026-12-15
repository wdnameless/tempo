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
      className="flex flex-col gap-2 px-5 py-2 border-b border-[var(--border)] bg-[var(--surface)]/45 shrink-0"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-medium text-[var(--text-muted)] mr-1 flex items-center gap-1">
            <Globe size={12} className="text-[var(--accent)]" />
            <span>{isRu ? 'Провайдер:' : 'Engine:'}</span>
          </span>
          {TRANSLATE_PROVIDERS.map((p) => {
            const isSelected = p.id === activeProvider;
            const hasKey = Boolean(keyStatus[p.id]);
            const missingRequiredKey = p.badge === 'key' && !hasKey;
            return (
              <button
                key={p.id}
                type="button"
                data-testid={`provider-pill-${p.id}`}
                onClick={() => {
                  onSelectProvider(p.id);
                  if (p.badge === 'key' && !hasKey) {
                    setConfigOpen(true);
                  }
                }}
                title={p.description}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer border ${
                  isSelected
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent shadow-sm'
                    : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                {p.id === 'ai' && <Sparkles size={11} />}
                <span>{p.shortLabel}</span>
                {p.keyId && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      hasKey
                        ? isSelected
                          ? 'bg-emerald-200'
                          : 'bg-emerald-400'
                        : missingRequiredKey
                          ? isSelected
                            ? 'bg-amber-200'
                            : 'bg-amber-400'
                          : 'bg-white/20'
                    }`}
                    title={
                      hasKey
                        ? isRu
                          ? 'API ключ сохранён'
                          : 'API key configured'
                        : missingRequiredKey
                          ? isRu
                            ? 'Требуется API ключ'
                            : 'API key required'
                          : isRu
                            ? 'Опциональный API ключ'
                            : 'Optional API key'
                    }
                  />
                )}
              </button>
            );
          })}
        </div>

        {needsConfig && (
          <button
            type="button"
            data-testid="provider-config-btn"
            onClick={() => setConfigOpen((v) => !v)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
              configOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <Settings2 size={12} />
            <span>
              {activeMeta.shortLabel} {isRu ? 'настройки' : 'config'}
            </span>
          </button>
        )}
      </div>

      {configOpen && needsConfig && (
        <div
          data-testid="provider-config-drawer"
          className="flex flex-wrap items-center gap-2.5 p-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs"
        >
          <div className="flex items-center gap-1.5 text-[var(--text)] font-medium min-w-[110px]">
            <Key size={13} className="text-[var(--accent)]" />
            <span>{activeMeta.label}</span>
          </div>

          {activeMeta.supportsUrl && (
            <input
              type="text"
              value={libreUrl}
              onChange={(e) => setLibreUrl(e.target.value)}
              placeholder="https://libretranslate.com"
              className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-xs text-[var(--text)] font-mono focus:outline-none focus:border-[var(--accent)]"
            />
          )}

          {activeMeta.keyId && (
            <input
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder={
                keyStatus[activeMeta.id]
                  ? isRu
                    ? '•••••••• (ключ сохранён, введите новый для замены)'
                    : '•••••••• (key saved, enter new to replace)'
                  : activeMeta.keyPlaceholder || 'API key'
              }
              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-xs text-[var(--text)] font-mono focus:outline-none focus:border-[var(--accent)]"
            />
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              disabled={saving}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {savedToast ? <Check size={12} /> : null}
              <span>{savedToast ? (isRu ? 'Сохранено' : 'Saved') : isRu ? 'Сохранить' : 'Save'}</span>
            </button>
            {activeMeta.keyId && keyStatus[activeMeta.id] && (
              <button
                type="button"
                onClick={() => void handleClearKey()}
                disabled={saving}
                className="px-2.5 py-1.5 rounded-lg bg-red-500/10 text-red-400 hover:bg-red-500/20 font-medium cursor-pointer"
              >
                {isRu ? 'Удалить ключ' : 'Clear key'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setConfigOpen(false)}
              aria-label="Close"
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] cursor-pointer"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
