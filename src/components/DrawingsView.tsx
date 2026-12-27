import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Plus, Trash2, PenLine, Loader2, AlertTriangle, X } from 'lucide-react';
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
import { Badge, Button, Card, EmptyState, IconButton, ScreenHeader } from './ui';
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
    <div className="flex h-full w-full flex-col gap-2 overflow-hidden p-6 select-none text-[var(--text)]" data-testid="drawings-view">
      <ScreenHeader
        title={
          <div className="flex items-center gap-2">
            <PenLine size={18} className="text-[var(--accent)]" />
            <span>{t.navDrawings}</span>
            <Badge className="font-mono">{drawings.length}</Badge>
          </div>
        }
        action={
          <Button
            type="button"
            variant="primary"
            size="md"
            disabled={creating}
            onClick={() => void handleCreateNew()}
            aria-label={t.drawingsNew}
            title={t.drawingsNew}
          >
            {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            <span>{t.drawingsNew}</span>
          </Button>
        }
      />

      <Card variant="surface" padding="none" className="flex min-h-0 flex-1 overflow-hidden">
        {/* Drawings sidebar */}
        {drawings.length > 0 && (
        <aside aria-label={t.navDrawings} className="flex w-48 lg:w-60 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)]">

          <div className="flex-1 space-y-1 overflow-y-auto p-2">
            {drawings.map((drawing) => {
              const isActive = drawing.id === activeDrawingId;
              return (
                <div
                  key={drawing.id}
                  className={`group flex items-center gap-0.5 rounded-[var(--radius-control)] pr-1 transition-colors ${
                    isActive ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <button
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => setActiveDrawingId(drawing.id)}
                    className={`flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-body transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                      isActive ? 'font-medium text-[var(--text)]' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {drawing.preview_path && (
                      <img
                        src={convertFileSrc(drawing.preview_path, 'tempo-media')}
                        alt={drawing.title}
                        className="h-5 w-5 shrink-0 rounded border border-[var(--border)] object-cover"
                      />
                    )}
                    <span className="truncate">{drawing.title}</span>
                  </button>
                  <span className="shrink-0 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    <IconButton
                      icon={<Trash2 size={14} />}
                      label={t.drawingsDelete}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteDrawing(drawing.id);
                      }}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        </aside>
        )}

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg)]">
          {errorMsg && (
            <div
              data-testid="drawings-error-banner"
              className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--text)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--danger-text)]" />
                <span className="truncate" title={errorMsg}>{errorMsg}</span>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={() => setErrorMsg(null)}
                aria-label={t.tempo_translate_close}
                title={t.tempo_translate_close}
              >
                <X size={14} />
              </Button>
            </div>
          )}
          {loading ? (
            <div className="flex h-full flex-1 items-center justify-center gap-2 text-[var(--text-muted)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
              <span className="text-xs">{t.commonLoading}</span>
            </div>
          ) : sceneData ? (
            <div className="relative h-full min-h-0 w-full flex-1">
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
            <div className="flex h-full flex-1 flex-col items-center justify-center p-6">
              <EmptyState
                className="w-full max-w-md"
                icon={<PenLine className="h-8 w-8 text-[var(--text-faint)]" />}
                title={t.navDrawings}
                description={t.drawingsEmpty}
                action={
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    disabled={creating}
                    onClick={() => void handleCreateNew()}
                  >
                    {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                    <span>{t.drawingsNew}</span>
                  </Button>
                }
              />
            </div>
          )}
        </main>
      </Card>
    </div>
  );
}
