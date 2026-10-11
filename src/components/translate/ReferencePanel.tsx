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
      className={`flex flex-col h-full bg-[var(--bg,#070709)] text-[var(--text)] overflow-hidden ${className}`}
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between p-3 border-b border-white/10 shrink-0">
        <div className="flex items-center gap-2">
          <BookOpen size={15} className="text-[var(--accent)]" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
            {t.tempo_translate_ref_title}
          </h2>
        </div>
        {onClose && (
          <button
            type="button"
            data-testid="reference-close-btn"
            onClick={onClose}
            title={t.tempo_translate_close}
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-white hover:bg-white/10 transition-colors"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Search Input Bar */}
      <div className="p-3 border-b border-white/10 shrink-0">
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              data-testid="reference-term-input"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={t.tempo_translate_ref_term_placeholder}
              className="w-full pl-8 pr-7 py-1.5 text-xs rounded-xl bg-[var(--surface,#121216)] border border-white/10 text-[var(--text)] focus:outline-none focus:border-[var(--accent)] placeholder:text-[var(--text-muted)]/50"
            />
            <Search size={13} className="absolute left-2.5 top-2.5 text-[var(--text-muted)]" />
            {term && (
              <button
                type="button"
                onClick={() => setTerm('')}
                className="absolute right-2 top-2 text-[var(--text-muted)] hover:text-white"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="submit"
            data-testid="reference-lookup-btn"
            disabled={!term.trim() || loading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg,#ffffff)] hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            {loading ? <RefreshCw size={13} className="animate-spin" /> : <Search size={13} />}
            <span>{t.tempo_translate_ref_lookup}</span>
          </button>
        </form>
      </div>

      {/* Tabs */}
      <div className="flex items-center border-b border-white/10 px-2 shrink-0 bg-white/[0.02]">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`reference-tab-${tab.id}`}
            onClick={() => {
              setActiveTab(tab.id);
              setPreviewImage(null);
            }}
            className={`flex items-center gap-1.5 py-2 px-3 text-xs font-medium border-b-2 transition-colors ${
              activeTab === tab.id
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-muted)] hover:text-white'
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/10 text-[var(--text-muted)]">
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Tab Content Area */}
      <div className="flex-1 overflow-y-auto p-4 select-text">
        {loading ? (
          <div className="flex flex-col items-center justify-center h-48 gap-2 text-[var(--text-muted)]">
            <RefreshCw size={20} className="animate-spin text-[var(--accent)]" />
            <span className="text-xs">{t.tempo_translate_ref_loading}</span>
          </div>
        ) : error ? (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
            <span className="font-semibold">{t.tempo_translate_ref_error}: </span>
            {error}
          </div>
        ) : !term.trim() ? (
          <div className="flex flex-col items-center justify-center h-48 text-[var(--text-muted)] text-center p-4">
            <BookOpen size={28} className="opacity-30 mb-2" />
            <p className="text-xs">{t.tempo_translate_ref_empty_prompt}</p>
          </div>
        ) : (
          <>
            {/* Tab: Wiktionary */}
            {activeTab === 'dict' && (
              <div data-testid="reference-content-dict" className="space-y-3">
                {wiktionary ? (
                  <div className="p-3.5 rounded-xl bg-[var(--surface,#121216)] border border-white/10 text-xs leading-relaxed whitespace-pre-wrap">
                    {wiktionary}
                  </div>
                ) : (
                  <div className="text-center py-10 text-[var(--text-muted)] text-xs">
                    {t.tempo_translate_ref_empty}
                  </div>
                )}
              </div>
            )}

            {/* Tab: Wikipedia */}
            {activeTab === 'wiki' && (
              <div data-testid="reference-content-wiki" className="space-y-3">
                {wikipedia ? (
                  <div className="p-3.5 rounded-xl bg-[var(--surface,#121216)] border border-white/10 text-xs leading-relaxed">
                    <p className="whitespace-pre-wrap">{wikipedia}</p>
                  </div>
                ) : (
                  <div className="text-center py-10 text-[var(--text-muted)] text-xs">
                    {t.tempo_translate_ref_empty}
                  </div>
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
                    className="p-3 rounded-xl bg-[var(--surface,#121216)] border border-white/15 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--text)] truncate max-w-[200px]" title={previewImage.title}>
                        {previewImage.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPreviewImage(null)}
                        className="text-xs text-[var(--text-muted)] hover:text-white flex items-center gap-1"
                      >
                        <X size={13} />
                        <span>{t.tempo_translate_ref_close_preview}</span>
                      </button>
                    </div>

                    <div className="flex justify-center bg-black/40 rounded-lg overflow-hidden max-h-60">
                      <img
                        src={previewImage.thumb_url}
                        alt={previewImage.title}
                        className="object-contain max-h-60 max-w-full"
                      />
                    </div>

                    <div className="space-y-1.5 text-[11px] text-[var(--text-muted)]">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text)]">{t.tempo_translate_ref_license}:</span>
                        <span className="px-1.5 py-0.5 rounded bg-white/10 text-white font-mono text-[10px]">
                          {previewImage.license}
                        </span>
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-white/10">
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
                        className="group flex flex-col rounded-lg bg-[var(--surface,#121216)] border border-white/5 hover:border-[var(--accent)] overflow-hidden transition-all text-left"
                      >
                        <div className="aspect-square w-full bg-black/30 overflow-hidden relative">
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
                  <div className="text-center py-10 text-[var(--text-muted)] text-xs">
                    {t.tempo_translate_ref_empty}
                  </div>
                )}
              </div>
            )}

            {/* Tab: Glossary */}
            {activeTab === 'glossary' && (
              <div data-testid="reference-content-glossary" className="space-y-4">
                {/* Result Section */}
                {glossaryMeaning ? (
                  <div className="p-3.5 rounded-xl bg-[var(--surface,#121216)] border border-emerald-500/30 text-xs space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      {term}
                    </div>
                    <p className="text-[var(--text)] text-sm font-medium leading-relaxed whitespace-pre-wrap">
                      {glossaryMeaning}
                    </p>
                  </div>
                ) : glossaryConfig.path ? (
                  <div className="p-3.5 rounded-xl bg-[var(--surface,#121216)] border border-white/10 text-center text-xs text-[var(--text-muted)]">
                    {t.tempo_translate_ref_empty}
                  </div>
                ) : (
                  <div className="p-3.5 rounded-xl bg-[var(--surface,#121216)] border border-amber-500/20 text-xs text-amber-300">
                    {t.tempo_translate_ref_glossary_not_configured}
                  </div>
                )}

                {/* Settings Toggle Button */}
                <div className="pt-2 border-t border-white/10">
                  <button
                    type="button"
                    data-testid="glossary-toggle-settings"
                    onClick={() => setShowGlossarySettings((prev) => !prev)}
                    className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] hover:text-white transition-colors"
                  >
                    <Settings size={13} />
                    <span>{t.settingsTitle || 'Настройки'}</span>
                  </button>
                </div>

                {/* Glossary Settings Form */}
                {showGlossarySettings && (
                  <form
                    onSubmit={handleSaveGlossary}
                    data-testid="glossary-settings-form"
                    className="p-3.5 rounded-xl bg-[var(--surface,#121216)] border border-white/10 space-y-3 text-xs"
                  >
                    <div>
                      <label className="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
                        {t.tempo_translate_ref_glossary_file}
                      </label>
                      <input
                        type="text"
                        data-testid="glossary-path-input"
                        value={glossaryConfig.path}
                        onChange={(e) => setConfig((prev) => ({ ...prev, path: e.target.value }))}
                        placeholder="C:\path\to\glossary.csv"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
                          {t.tempo_translate_ref_glossary_term_col}
                        </label>
                        <input
                          type="number"
                          data-testid="glossary-term-col-input"
                          min={0}
                          value={glossaryConfig.term_col}
                          onChange={(e) =>
                            setConfig((prev) => ({ ...prev, term_col: Math.max(0, parseInt(e.target.value, 10) || 0) }))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
                          {t.tempo_translate_ref_glossary_def_col}
                        </label>
                        <input
                          type="number"
                          data-testid="glossary-def-col-input"
                          min={0}
                          value={glossaryConfig.def_col}
                          onChange={(e) =>
                            setConfig((prev) => ({ ...prev, def_col: Math.max(0, parseInt(e.target.value, 10) || 0) }))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="submit"
                        data-testid="glossary-save-btn"
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg,#ffffff)] hover:opacity-90 transition-opacity"
                      >
                        <Check size={13} />
                        <span>{t.tempo_translate_ref_glossary_save}</span>
                      </button>
                      {savedSuccess && (
                        <span className="text-[11px] text-emerald-400 font-medium">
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
