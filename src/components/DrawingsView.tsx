import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Plus, Trash2, FileText, Loader2, AlertTriangle } from 'lucide-react';
import { Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';

// Prevent Excalidraw from fetching fonts/assets over external CDNs blocked by Tauri's strict CSP.
if (typeof window !== 'undefined' && !(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH) {
  (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = './';
}
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  listDrawings,
  createDrawing,
  deleteDrawing,
  updateDrawing,
  getDrawingRaw,
  loadScene,
  type DrawingItem,
} from '../services/drawings';
import { I18nService } from '../services/i18n';
import { EmptyState } from './ui';
import { listVault, readNoteFile, writeNoteFile } from '../services/vault';

type ExcalidrawOnChange = NonNullable<React.ComponentProps<typeof Excalidraw>['onChange']>;
type ExcalidrawElements = Parameters<ExcalidrawOnChange>[0];

interface LoadedSceneState {
  id: string;
  elements: ExcalidrawElements;
  appState: Record<string, unknown>;
}

export function DrawingsView(): React.JSX.Element {
  const t = I18nService.t();

  const [drawings, setDrawings] = useState<DrawingItem[]>([]);
  const [activeDrawingId, setActiveDrawingId] = useState<string | null>(null);
  const [sceneData, setSceneData] = useState<LoadedSceneState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [creating, setCreating] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const saveTimerRef = useRef<number | undefined>(undefined);
  const pendingSaveRef = useRef<{ drawingId: string; payload: string; vaultPath?: string } | null>(null);
  const activeVaultPathRef = useRef<string | null>(null);

  const flushSave = useCallback(() => {
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = undefined;
    if (pendingSaveRef.current) {
      const { drawingId, payload, vaultPath } = pendingSaveRef.current;
      pendingSaveRef.current = null;
      if (vaultPath) {
        void writeNoteFile(vaultPath, payload);
      } else {
        void updateDrawing(drawingId, { scene_json: payload });
      }
    }
  }, []);
  // Initial load: fetch drawings
  useEffect(() => {
    let isMounted = true;
    void listDrawings()
      .then((items) => {
        if (!isMounted) return;
        setDrawings(items);
        if (items.length > 0) {
          setActiveDrawingId(items[0].id);
        }
        setErrorMsg(null);
      })
      .catch((err) => {
        if (isMounted) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
      flushSave();
    };
  }, [flushSave]);
  // Listen for 'tempo:open-canvas' event dispatched from note embeds
  useEffect(() => {
    const handleOpenCanvas = (event: Event) => {
      const customEvent = event as CustomEvent;
      const canvasId =
        typeof customEvent.detail === 'string'
          ? customEvent.detail
          : customEvent.detail?.canvasId;

      if (typeof canvasId === 'string' && canvasId.trim()) {
        const id = canvasId.trim();
        setDrawings((prev) => {
          if (prev.some((d) => d.id === id)) return prev;
          return [
            {
              id,
              title: `Canvas ${id.slice(0, 8)}`,
              preview_path: null,
              updated_at: new Date().toISOString(),
            },
            ...prev,
          ];
        });
        setActiveDrawingId(id);
      }
    };

    window.addEventListener('tempo:open-canvas', handleOpenCanvas);
    return () => {
      window.removeEventListener('tempo:open-canvas', handleOpenCanvas);
    };
  }, []);


  // Load drawing scene when selection changes
  useEffect(() => {
    if (!activeDrawingId) return;

    let isMounted = true;
    void loadScene(activeDrawingId).catch(() => {});
    void getDrawingRaw(activeDrawingId)
      .then(async (meta) => {
        if (!isMounted) return;
        activeVaultPathRef.current = null;
        if (meta) {
          try {
            const parsed = JSON.parse(meta.scene_json);
            if (parsed && Array.isArray(parsed.elements)) {
              setSceneData({
                id: activeDrawingId,
                elements: parsed.elements,
                appState: { theme: 'dark', ...parsed.appState },
              });
              return;
            }
          } catch {
            // Fallback for legacy format or unparseable JSON
          }
        } else {
          // Check if there is an excalidraw file in vault
          try {
            const entries = await listVault();
            const target = entries.find(
              (e) =>
                !e.isDir &&
                (e.path.endsWith(`/${activeDrawingId}.excalidraw.json`) ||
                  e.path === `assets/${activeDrawingId}.excalidraw.json`),
            );
            if (target) {
              activeVaultPathRef.current = target.path;
              const content = await readNoteFile(target.path);
              const parsed = JSON.parse(content);
              if (parsed && Array.isArray(parsed.elements)) {
                setSceneData({
                  id: activeDrawingId,
                  elements: parsed.elements,
                  appState: { theme: 'dark', ...parsed.appState },
                });
                return;
              }
            }
          } catch {
            // Vault lookup fallback
          }
        }
        if (isMounted) {
          setSceneData({ id: activeDrawingId, elements: [], appState: { theme: 'dark' } });
        }
      })
      .catch((err) => {
        if (isMounted) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
          setSceneData({ id: activeDrawingId, elements: [], appState: { theme: 'dark' } });
        }
      });

    return () => {
      isMounted = false;
      flushSave();
    };
  }, [activeDrawingId, flushSave]);

  // Debounced auto-save on Excalidraw changes
  const handleExcalidrawChange = useCallback(
    (...[elements, appState]: Parameters<ExcalidrawOnChange>) => {
      if (!activeDrawingId) return;

      clearTimeout(saveTimerRef.current);

      const payload = JSON.stringify({
        version: 2,
        elements,
        appState: {
          viewBackgroundColor: appState?.viewBackgroundColor,
          currentItemFontFamily: appState?.currentItemFontFamily,
        },
      });
      const currentVaultPath = activeVaultPathRef.current;
      pendingSaveRef.current = { drawingId: activeDrawingId, payload, vaultPath: currentVaultPath || undefined };

      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = undefined;
        if (pendingSaveRef.current?.drawingId === activeDrawingId) {
          pendingSaveRef.current = null;
        }
        if (currentVaultPath) {
          void writeNoteFile(currentVaultPath, payload);
        } else {
          void updateDrawing(activeDrawingId, { scene_json: payload });
        }
      }, 800);
    },
    [activeDrawingId]
  );

  // Create new drawing
  const handleCreateNew = async () => {
    if (creating) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      const nextNum = drawings.length + 1;
      const created = await createDrawing({ title: `${t.navDrawings} ${nextNum}` });
      setDrawings((prev) => [created, ...prev]);
      setActiveDrawingId(created.id);
      setSceneData({ id: created.id, elements: [], appState: { theme: 'dark' } });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  // Delete drawing
  const handleDeleteDrawing = async (id: string) => {
    const drawing = drawings.find((d) => d.id === id);
    const title = drawing?.title || t.navDrawings;
    const msg = t.vaultConfirmDelete ? t.vaultConfirmDelete.replace('{name}', title) : `Delete "${title}"?`;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(msg)) {
      return;
    }
    try {
      await deleteDrawing(id);
      const remaining = drawings.filter((d) => d.id !== id);
      setDrawings(remaining);
      if (activeDrawingId === id) {
        setActiveDrawingId(remaining.length > 0 ? remaining[0].id : null);
      }
    } catch {
      // Ignore
    }
  };

  return (
    <div className="flex flex-1 h-full w-full overflow-hidden select-none bg-black text-white" data-testid="drawings-view">
      {/* Drawings sidebar */}
      <aside className="w-56 border-r border-white/10 bg-[#060608] flex flex-col shrink-0">
        <div className="flex items-center justify-between px-3 py-3 border-b border-white/10">
          <span className="text-xs font-bold uppercase tracking-wider text-white/60">{t.navDrawings}</span>
          <button
            type="button"
            onClick={handleCreateNew}
            title={t.drawingsNew}
            aria-label={t.drawingsNew}
            className="p-1 rounded-lg hover:bg-white/10 text-white/70 hover:text-white transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {drawings.map((drawing) => {
            const isActive = drawing.id === activeDrawingId;
            return (
              <div
                key={drawing.id}
                role="button"
                tabIndex={0}
                onClick={() => setActiveDrawingId(drawing.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    setActiveDrawingId(drawing.id);
                  }
                }}
                className={`group flex items-center justify-between px-3 py-2 rounded-xl text-xs cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-[#222226] text-white font-semibold'
                    : 'text-white/60 hover:text-white hover:bg-white/5'
                }`}
              >
                <div className="flex items-center gap-2 truncate flex-1 min-w-0">
                  {drawing.preview_path && (
                    <img
                      src={convertFileSrc(drawing.preview_path, 'tempo-media')}
                      alt={drawing.title}
                      className="w-4 h-4 rounded object-cover shrink-0 border border-white/10"
                    />
                  )}
                  <span className="truncate">{drawing.title}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteDrawing(drawing.id);
                  }}
                  title={t.drawingsDelete}
                  aria-label={t.drawingsDelete}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:text-red-400 hover:bg-white/10 transition-opacity"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Main Excalidraw editor area */}
      <main className="flex-1 h-full min-h-[420px] w-full relative overflow-hidden bg-[#121212] flex flex-col">
        {errorMsg && (
          <div
            data-testid="drawings-error-banner"
            className="mx-4 mt-3 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-red-500/15 border border-red-500/35 text-xs text-red-200 shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              <span className="truncate">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-xs cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}
        {loading ? (
          <div className="flex items-center justify-center flex-1 h-full text-white/50 gap-2">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs">{t.commonLoading}</span>
          </div>
        ) : sceneData ? (
          <div className="flex-1 w-full h-full min-h-[400px] relative" style={{ height: '100%', width: '100%' }}>
            <Excalidraw
              key={sceneData.id}
              theme="dark"
              initialData={{
                elements: sceneData.elements,
                appState: { theme: 'dark', ...sceneData.appState },
              }}
              onChange={handleExcalidrawChange}
            />
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center flex-1 h-full p-6">
            <EmptyState
              icon={<FileText className="w-8 h-8" />}
              title={t.navDrawings}
              description={t.drawingsEmpty}
              action={
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreateNew()}
                  className="px-4 py-2 rounded-xl bg-white text-black text-xs font-semibold hover:bg-white/90 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {t.drawingsNew}
                </button>
              }
            />
          </div>
        )}
      </main>
    </div>
  );
}
