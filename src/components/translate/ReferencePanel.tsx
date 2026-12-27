import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { Badge, Button, EmptyState, Field, Input } from '../ui';
import {
  defineTerm,
  getGlossaryConfig,
  lookupGlossary,
  setGlossaryConfig,
  type GlossaryConfig,
  type RefImage,
} from '../../services/translateGlossary';

export type ReferenceTab = 'dict' | 'wiki' | 'images' | 'glossary';

export interface ReferencePanelProps {
  initialTerm?: string;
  sourceLang?: string;
  onClose?: () => void;
  className?: string;
}

export const ReferencePanel: React.FC<ReferencePanelProps> = ({
  initialTerm = '',
  sourceLang = 'en',
  onClose,
  className = '',
}) => {
  const [term, setTerm] = useState(initialTerm);
  const [prevInitialTerm, setPrevInitialTerm] = useState(initialTerm);
  if (initialTerm !== prevInitialTerm) {
    setPrevInitialTerm(initialTerm);
    if (initialTerm.trim()) {
      setTerm(initialTerm.trim());
    }
  }
  const [activeTab, setActiveTab] = useState<ReferenceTab>('dict');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [wiktionary, setWiktionary] = useState<string | null>(null);
  const [wikipedia, setWikipedia] = useState<string | null>(null);
  const [images, setImages] = useState<RefImage[]>([]);
  const [glossaryMeaning, setGlossaryMeaning] = useState<string | null>(null);

  const [previewImage, setPreviewImage] = useState<RefImage | null>(null);

  // Glossary configuration
  const [glossaryConfig, setConfig] = useState<GlossaryConfig>(() => getGlossaryConfig());
  const glossaryConfigRef = useRef(glossaryConfig);
  useEffect(() => {
    glossaryConfigRef.current = glossaryConfig;
  }, [glossaryConfig]);

  const [showGlossarySettings, setShowGlossarySettings] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);

  const t = I18nService.t();

  const handleLookup = useCallback(
    async (searchTerm: string) => {
      const clean = searchTerm.trim();
      if (!clean) return;

      setLoading(true);
      setError(null);
      setPreviewImage(null);

      try {
        const [defResp, glossMeaning] = await Promise.all([
          defineTerm(clean, sourceLang).catch((err) => {
            console.warn('defineTerm error:', err);
            return { wiktionary: null, wikipedia: null, images: [] };
          }),
          lookupGlossary(clean, glossaryConfigRef.current).catch(() => null),
        ]);

        setWiktionary(defResp.wiktionary ?? null);
        setWikipedia(defResp.wikipedia ?? null);
        setImages(defResp.images ?? []);
        setGlossaryMeaning(glossMeaning);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [sourceLang],
  );

  const lastLookupRef = useRef('');
  useEffect(() => {
    const clean = initialTerm.trim();
    if (clean && clean !== lastLookupRef.current) {
      lastLookupRef.current = clean;
      void handleLookup(clean);
    }
  }, [initialTerm, handleLookup]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleLookup(term);
  };

  const handleSaveGlossary = async (e: React.FormEvent) => {
    e.preventDefault();
    await setGlossaryConfig(glossaryConfig);
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
    // Re-run glossary lookup with new settings if term exists
    if (term.trim()) {
      const meaning = await lookupGlossary(term.trim(), glossaryConfig);
      setGlossaryMeaning(meaning);
    }
  };

  const tabs: Array<{ id: ReferenceTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'dict', label: t.tempo_translate_ref_tab_dict, icon: <BookOpen size={13} /> },
    { id: 'wiki', label: t.tempo_translate_ref_tab_wiki, icon: <Globe size={13} /> },
    {
      id: 'images',
      label: t.tempo_translate_ref_tab_images,
      icon: <ImageIcon size={13} />,
      badge: images.length > 0 ? images.length : undefined,
    },
    { id: 'glossary', label: t.tempo_translate_ref_tab_glossary, icon: <FileSpreadsheet size={13} /> },
  ];

  return (
    <div
      data-testid="reference-panel"
      className={`flex h-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)] ${className}`}
    >
      {/* Panel Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpen size={15} className="shrink-0 text-[var(--accent)]" />
          <h2 className="truncate text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
            {t.tempo_translate_ref_title}
          </h2>
        </div>
        {onClose && (
          <Button
            type="button"
            data-testid="reference-close-btn"
            variant="ghost"
            size="icon"
            onClick={onClose}
            title={t.tempo_translate_close}
            aria-label={t.tempo_translate_close}
          >
            <X size={14} />
          </Button>
        )}
      </div>

      {/* Search Input Bar */}
      <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] p-3">
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <Input
              type="text"
              data-testid="reference-term-input"
              aria-label={t.tempo_translate_ref_term_placeholder}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={t.tempo_translate_ref_term_placeholder}
              className="pl-8 pr-8"
            />
            {term && (
              <button
                type="button"
                onClick={() => setTerm('')}
                aria-label={t.tempo_translate_close}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <Button
            type="submit"
            data-testid="reference-lookup-btn"
            variant="primary"
            size="md"
            disabled={!term.trim() || loading}
          >
            {loading ? <RefreshCw size={13} className="animate-spin" /> : <Search size={13} />}
            <span>{t.tempo_translate_ref_lookup}</span>
          </Button>
        </form>
      </div>

      {/* Tabs */}
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface)]/60 px-2">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`reference-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            onClick={() => {
              setActiveTab(tab.id);
              setPreviewImage(null);
            }}
            className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
              activeTab === tab.id
                ? 'border-[var(--accent)] text-[var(--text)]'
                : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <Badge className="px-1.5 py-0 text-micro">{tab.badge}</Badge>
            )}
          </button>
        ))}
      </div>

      {/* Tab Content Area */}
      <div className="flex-1 overflow-y-auto p-4 select-text">
        {loading ? (
          <div className="flex h-48 flex-col items-center justify-center gap-2 text-[var(--text-muted)]">
            <RefreshCw size={20} className="animate-spin text-[var(--accent)]" />
            <span className="text-xs">{t.tempo_translate_ref_loading}</span>
          </div>
        ) : error ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-body text-[var(--danger-text)]">
            <span className="font-semibold">{t.tempo_translate_ref_error}: </span>
            {error}
          </div>
        ) : !term.trim() ? (
          <EmptyState
            className="w-full border-0"
            icon={<BookOpen size={28} />}
            title={t.tempo_translate_ref_empty_prompt}
          />
        ) : (
          <>
            {/* Tab: Wiktionary */}
            {activeTab === 'dict' && (
              <div data-testid="reference-content-dict" className="space-y-3">
                {wiktionary ? (
                  <div className="whitespace-pre-wrap rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-body leading-relaxed">
                    {wiktionary}
                  </div>
                ) : (
                  <EmptyState className="w-full border-0" icon={<BookOpen size={24} />} title={t.tempo_translate_ref_empty} />
                )}
              </div>
            )}

            {/* Tab: Wikipedia */}
            {activeTab === 'wiki' && (
              <div data-testid="reference-content-wiki" className="space-y-3">
                {wikipedia ? (
                  <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-body leading-relaxed">
                    <p className="whitespace-pre-wrap">{wikipedia}</p>
                  </div>
                ) : (
                  <EmptyState className="w-full border-0" icon={<Globe size={24} />} title={t.tempo_translate_ref_empty} />
                )}
              </div>
            )}

            {/* Tab: Commons Images */}
            {activeTab === 'images' && (
              <div data-testid="reference-content-images" className="space-y-3">
                {/* Image Preview Overlay / Expanded card on place */}
                {previewImage ? (
                  <div
                    data-testid="reference-image-preview"
                    className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="max-w-[220px] truncate text-body font-semibold text-[var(--text)]" title={previewImage.title}>
                        {previewImage.title}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setPreviewImage(null)}
                      >
                        <X size={13} />
                        <span>{t.tempo_translate_ref_close_preview}</span>
                      </Button>
                    </div>

                    <div className="flex max-h-60 justify-center overflow-hidden rounded-[var(--radius-control)] bg-[var(--bg)]">
                      <img
                        src={previewImage.thumb_url}
                        alt={previewImage.title}
                        className="max-h-60 max-w-full object-contain"
                      />
                    </div>

                    <div className="space-y-1.5 text-meta text-[var(--text-muted)]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[var(--text)]">{t.tempo_translate_ref_license}:</span>
                        <Badge className="font-mono">{previewImage.license}</Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-1.5">
                        <span>{t.tempo_translate_ref_source}:</span>
                        <a
                          href={previewImage.page_url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="flex items-center gap-1 text-[var(--accent)] hover:underline"
                        >
                          <span>Wikimedia Commons</span>
                          <ExternalLink size={10} />
                        </a>
                      </div>
                    </div>
                  </div>
                ) : images.length > 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {images.map((img, idx) => (
                      <button
                        key={`${img.page_url}-${idx}`}
                        type="button"
                        data-testid={`reference-image-card-${idx}`}
                        onClick={() => setPreviewImage(img)}
                        className="group flex flex-col overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] text-left transition-colors hover:border-[var(--border-strong)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <div className="relative aspect-square w-full overflow-hidden bg-[var(--bg)]">
                          <img
                            src={img.thumb_url}
                            alt={img.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                            loading="lazy"
                          />
                        </div>
                        <div className="p-1.5 flex flex-col justify-between flex-1 gap-1">
                          <p className="text-[10px] text-[var(--text)] line-clamp-1 font-medium" title={img.title}>
                            {img.title}
                          </p>
                          <span className="text-[9px] text-[var(--text-muted)] truncate">
                            {img.license}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <EmptyState className="w-full border-0" icon={<ImageIcon size={24} />} title={t.tempo_translate_ref_empty} />
                )}
              </div>
            )}

            {/* Tab: Glossary */}
            {activeTab === 'glossary' && (
              <div data-testid="reference-content-glossary" className="space-y-4">
                {/* Result Section */}
                {glossaryMeaning ? (
                  <div className="space-y-1.5 rounded-[var(--radius-control)] border border-[var(--success-border)] bg-[var(--success-soft)] p-3.5 text-body">
                    <div className="text-meta font-semibold uppercase tracking-wider text-[var(--success)]">
                      {term}
                    </div>
                    <p className="whitespace-pre-wrap text-copy font-medium leading-relaxed text-[var(--text)]">
                      {glossaryMeaning}
                    </p>
                  </div>
                ) : glossaryConfig.path ? (
                  <EmptyState className="w-full border-0" icon={<BookOpen size={24} />} title={t.tempo_translate_ref_empty} />
                ) : (
                  <div className="rounded-[var(--radius-control)] border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3.5 text-body text-[var(--warning)]">
                    {t.tempo_translate_ref_glossary_not_configured}
                  </div>
                )}

                {/* Settings Toggle Button */}
                <div className="border-t border-[var(--border)] pt-2">
                  <Button
                    type="button"
                    data-testid="glossary-toggle-settings"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowGlossarySettings((prev) => !prev)}
                  >
                    <Settings size={13} />
                    <span>{t.settingsTitle || 'Настройки'}</span>
                  </Button>
                </div>

                {/* Glossary Settings Form */}
                {showGlossarySettings && (
                  <form
                    onSubmit={handleSaveGlossary}
                    data-testid="glossary-settings-form"
                    className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5 text-body"
                  >
                    <Field label={t.tempo_translate_ref_glossary_file}>
                      <Input
                        type="text"
                        data-testid="glossary-path-input"
                        value={glossaryConfig.path}
                        onChange={(e) => setConfig((prev) => ({ ...prev, path: e.target.value }))}
                        placeholder="C:\path\to\glossary.csv"
                        className="font-mono"
                      />
                    </Field>

                    <div className="grid grid-cols-2 gap-2">
                      <Field label={t.tempo_translate_ref_glossary_term_col}>
                        <Input
                          type="number"
                          data-testid="glossary-term-col-input"
                          min={0}
                          value={glossaryConfig.term_col}
                          onChange={(e) =>
                            setConfig((prev) => ({ ...prev, term_col: Math.max(0, parseInt(e.target.value, 10) || 0) }))
                          }
                        />
                      </Field>
                      <Field label={t.tempo_translate_ref_glossary_def_col}>
                        <Input
                          type="number"
                          data-testid="glossary-def-col-input"
                          min={0}
                          value={glossaryConfig.def_col}
                          onChange={(e) =>
                            setConfig((prev) => ({ ...prev, def_col: Math.max(0, parseInt(e.target.value, 10) || 0) }))
                          }
                        />
                      </Field>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1">
                      <Button
                        type="submit"
                        data-testid="glossary-save-btn"
                        variant="primary"
                        size="sm"
                      >
                        <Check size={13} />
                        <span>{t.tempo_translate_ref_glossary_save}</span>
                      </Button>
                      {savedSuccess && (
                        <span className="text-meta font-medium text-[var(--success)]">
                          {t.tempo_translate_ref_glossary_saved}
                        </span>
                      )}
                    </div>
                  </form>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
