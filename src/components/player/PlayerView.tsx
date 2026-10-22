import { useCallback, useEffect, useRef, useState } from 'react';
import videojs from 'video.js';
import type Player from 'video.js/dist/types/player';
import 'video.js/dist/video-js.css';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import {
  Upload, Film, ListMusic, ListVideo, Plus, Trash2, ChevronUp, ChevronDown,
  SkipBack, SkipForward, X, Music2, Link2,
} from 'lucide-react';
import {
  parseVkLink, vkRefKey, resolveVkTrack, hasVkToken,
  VkError,
} from '../../services/vk/auth';
import { getPref } from '../../services/settings';
import { joinRoom, roomItemToTrack, type RoomHandle } from '../../services/player/room';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  createQueue, currentTrack, next, prev, addTracks, removeAt, moveTrack, jumpTo,
  type Track, type QueueState,
} from '../../services/player/queue';
import {
  loadPlaylists, savePlaylists, newPlaylist, loadQueue, saveQueue,
  loadLastPos, saveLastPos, loadLibrary, saveLibrary, type Playlist,
} from '../../services/player/playlists';

interface MediaItemDto {
  name: string;
  path: string;
  mime: string;
  bytes: number;
}

interface ImportOutcome {
  imported: MediaItemDto[];
  failed: { name: string; reason: string }[];
}

function toTrack(item: MediaItemDto): Track {
  return {
    id: `import:${item.path}`,
    name: item.name,
    src: convertFileSrc(item.path, 'tempo-media'),
    mime: item.mime,
  };
}

function localTrack(file: File, url: string): Track {
  return {
    id: `local:${file.name}-${file.size}-${file.lastModified}`,
    name: file.name,
    src: url,
    mime: file.type || 'video/mp4',
  };
}

export function PlayerView() {
  const [, setLangTick] = useState(0);
  useEffect(() => I18nService.subscribe(() => setLangTick((x) => x + 1)), []);
  const t = I18nService.t();
  const inTauri = isTauri();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerRef = useRef<Player | null>(null);
  const [queue, setQueue] = useState<QueueState>(() => {
    const saved = loadQueue();
    return saved ? createQueue(saved.items, saved.currentIndex) : createQueue();
  });
  const [playlists, setPlaylists] = useState<Playlist[]>(loadPlaylists);
  const [library, setLibrary] = useState<Track[]>(loadLibrary);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [vkConnected, setVkConnected] = useState(false);
  const [vkLink, setVkLink] = useState('');
  const [vkError, setVkError] = useState<string | null>(null);
  const [vkBusy, setVkBusy] = useState(false);
  const [roomId, setRoomId] = useState('');
  const [roomConn, setRoomConn] = useState<string | null>(null);
  const roomRef = useRef<RoomHandle | null>(null);
  const roomServer = getPref<string>('rooms.server', 'http://localhost:3101');
  useEffect(() => {
    void hasVkToken().then(setVkConnected);
  }, []);
  const queueRef = useRef(queue);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);
  const saveTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void saveQueue({ items: queue.items, currentIndex: queue.currentIndex });
    }, 500);
  }, [queue]);

  // Video.js lifecycle: StrictMode mounts twice: dispose guards re-init.
  useEffect(() => {
    if (!videoRef.current || playerRef.current) return;
    const player = videojs(videoRef.current, {
      controls: true,
      autoplay: false,
      preload: 'auto',
      fill: true,
      responsive: true,
    });
    playerRef.current = player;
    player.on('ended', () => {
      setQueue((q) => next(q));
    });
    player.on('pause', () => {
      const cur = currentTrack(queueRef.current);
      if (cur && Number.isFinite(player.currentTime())) {
        void saveLastPos(cur.id, player.currentTime() ?? 0);
      }
    });
    return () => {
      if (playerRef.current && !playerRef.current.isDisposed()) {
        playerRef.current.dispose();
      }
      playerRef.current = null;
    };
  }, []);

  // Drive the player from queue state.
  const current = currentTrack(queue);
  const currentId = current?.id;
  useEffect(() => {
    const player = playerRef.current;
    if (!player || player.isDisposed()) return;
    const track = currentTrack(queueRef.current);
    if (!track) {
      player.pause();
      player.src([]);
      return;
    }
    const lastPos = loadLastPos()[track.id] ?? 0;
    player.src({ src: track.src, type: track.mime });
    if (lastPos > 1) {
      player.one('loadedmetadata', () => player.currentTime(lastPos));
    }
    void player.play()?.catch(() => {
      // Autoplay may be restricted until user interaction.
    });
  }, [currentId]);

  const handleRoomJoin = useCallback(() => {
    const id = roomId.trim();
    if (!id) return;
    roomRef.current?.close();
    setRoomConn('connecting');
    roomRef.current = joinRoom({
      server: roomServer,
      room: id,
      client: `desktop-${Math.random().toString(36).slice(2, 8)}`,
      onState: (_pos, paused, item) => {
        if (!item) return;
        const track = roomItemToTrack(roomServer, id, item);
        if (!track) return; // vk without url: guest path skips; desktop waits
        setQueue((q) => {
          const cur = currentTrack(q);
          if (cur?.id === track.id) return q;
          return createQueue([track]);
        });
        const player = playerRef.current;
        if (player && !player.isDisposed()) {
          if (paused) player.pause();
          else void player.play()?.catch(() => {});
        }
      },
      onQueue: (items) => {
        const tracks = items
          .map((it) => roomItemToTrack(roomServer, id, it))
          .filter((x): x is NonNullable<typeof x> => x !== null);
        if (tracks.length > 0) {
          setQueue((q) => (q.items.length === 0 ? createQueue(tracks) : q));
        }
      },
      onPresence: () => {},
      onConn: (status, detail) => {
        setRoomConn(status === 'connected' ? `room:${id}` : status + (detail ? `:${detail}` : ''));
        if (status === 'closed' || status === 'kicked') roomRef.current = null;
      },
    });
  }, [roomId, roomServer]);

  const handleRoomLeave = useCallback(() => {
    roomRef.current?.close();
    roomRef.current = null;
    setRoomConn(null);
  }, []);

  // Room tick: correct playback against room clock 4x/sec while joined.
  useEffect(() => {
    if (!roomConn?.startsWith('room:')) return;
    const iv = window.setInterval(() => {
      const player = playerRef.current;
      const room = roomRef.current;
      if (!player || player.isDisposed() || !room?.isOpen()) return;
      const c = room.tick(player.currentTime() || 0);
      if (c.op === 'seek') {
        player.currentTime(c.seekTo);
        player.playbackRate(1);
      } else {
        player.playbackRate(c.rate);
      }
    }, 250);
    return () => window.clearInterval(iv);
  }, [roomConn]);

  const handleImport = useCallback(async () => {
    setImportError(null);
    try {
      const outcome = await invoke<ImportOutcome>('media_pick_files');
      const fresh = outcome.imported.map(toTrack);
      setLibrary((prevLib) => {
        const known: Record<string, true> = {};
        for (const x of prevLib) known[x.id] = true;
        const merged = [...prevLib, ...fresh.filter((x) => !known[x.id])];
        void saveLibrary(merged);
        return merged;
      });
      if (fresh.length > 0) setQueue((q) => addTracks(q, fresh));
      if (outcome.failed.length > 0) {
        setImportError(`${t.playerImportError}: ${outcome.failed.map((f) => f.name).join(', ')}`);
      }
    } catch (e) {
      setImportError(`${t.playerImportError}: ${String(e)}`);
    }
  }, [t.playerImportError]);

  const handleVkConnect = useCallback(async () => {
    setVkError(null);
    const appId = getPref<string>('vk.appId', '');
    if (!appId) {
      setVkError(t.vkAppIdMissing);
      return;
    }
    try {
      await invoke('vk_login_start', { appId });
      // Poll keyring: the login window stores the token on redirect capture.
      for (let i = 0; i < 60; i++) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 1000);
        await promise;
        if (await hasVkToken()) {
          await invoke('vk_login_close');
          setVkConnected(true);
          return;
        }
      }
      await invoke('vk_login_close');
    } catch (e) {
      setVkError(e instanceof Error ? e.message : String(e));
    }
  }, [t.vkAppIdMissing]);

  const handleVkAdd = useCallback(async () => {
    setVkError(null);
    const ref = parseVkLink(vkLink);
    if (!ref) {
      setVkError(t.vkBadLink);
      return;
    }
    setVkBusy(true);
    try {
      const token = await invoke<string | null>('vk_token_get');
      if (!token) {
        setVkError(t.vkNoToken);
        return;
      }
      const track = await resolveVkTrack(token, ref);
      const item: Track = {
        id: `vk:${vkRefKey(ref)}`,
        name: `${track.artist}: ${track.title}`,
        src: track.url,
        mime: 'audio/mpeg',
      };
      setQueue((q) => addTracks(q, [item]));
      setVkLink('');
    } catch (e) {
      if (e instanceof VkError && e.code === 'TOKEN_INVALID') setVkConnected(false);
      setVkError(e instanceof Error ? e.message : String(e));
    } finally {
      setVkBusy(false);
    }
  }, [vkLink, t.vkBadLink, t.vkNoToken]);

  const handleLocalFiles = useCallback((files: FileList | null) => {
    if (!files) return;
    const fresh = [...files].map((f) => localTrack(f, URL.createObjectURL(f)));
    // Local picks are session-only (object URLs die on reload): queue, not library.
    if (fresh.length > 0) setQueue((q) => addTracks(q, fresh));
  }, []);

  const handleCreatePlaylist = useCallback(() => {
    const pl = newPlaylist(newName || t.playerNewPlaylist);
    // New playlist snapshots the current queue's library tracks.
    pl.trackIds = queueRef.current.items.filter((x) => x.id.startsWith('import:')).map((x) => x.id);
    setPlaylists((prevLists) => {
      const lists = [...prevLists, pl];
      void savePlaylists(lists);
      return lists;
    });
    setNewName('');
  }, [newName, t.playerNewPlaylist]);

  const handleDeletePlaylist = useCallback((id: string) => {
    setPlaylists((prevLists) => {
      const lists = prevLists.filter((p) => p.id !== id);
      void savePlaylists(lists);
      return lists;
    });
    setActivePlaylistId((cur) => (cur === id ? null : cur));
  }, []);

  const handlePlayPlaylist = useCallback((pl: Playlist) => {
    setActivePlaylistId(pl.id);
    setLibrary((lib) => {
      const byId: Record<string, Track> = {};
      for (const x of lib) byId[x.id] = x;
      const tracks = pl.trackIds.map((id) => byId[id]).filter((x): x is Track => !!x);
      setQueue(createQueue(tracks));
      return lib;
    });
  }, []);

  const queueIds: Record<string, true> = {};
  for (const x of queue.items) queueIds[x.id] = true;
  const activePlaylist = playlists.find((p) => p.id === activePlaylistId) ?? null;
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1200
  );
  const [activeSideTab, setActiveSideTab] = useState<'player' | 'playlists' | 'queue'>('player');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const updateWidth = () => {
      const isDrawerOpen = typeof document !== 'undefined' && Boolean(document.querySelector('[data-testid="ai-chat-drawer"]'));
      const measured = containerRef.current?.getBoundingClientRect().width ?? (typeof window !== 'undefined' ? window.innerWidth : 1200);
      setContainerWidth(isDrawerOpen ? Math.min(measured, 1000) : measured);
    };

    updateWidth();
    window.addEventListener('resize', updateWidth);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      observer = new ResizeObserver(() => updateWidth());
      observer.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener('resize', updateWidth);
      observer?.disconnect();
    };
  }, []);

  const isNarrow = containerWidth < 1100;


  return (
    <div ref={containerRef} className="flex flex-col h-full w-full bg-[var(--bg)] text-[var(--text)] overflow-hidden">
      {isNarrow && (
        <div
          data-testid="player-responsive-tabs"
          className="flex items-center border-b border-[var(--border)] bg-[var(--surface)] text-xs shrink-0 select-none"
        >
          <button
            type="button"
            data-testid="player-tab-player"
            onClick={() => setActiveSideTab('player')}
            className={`flex-1 py-2 font-medium border-b-2 text-center transition-colors cursor-pointer ${
              activeSideTab === 'player'
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            {t.navPlayer}
          </button>
          <button
            type="button"
            data-testid="player-tab-playlists"
            onClick={() => setActiveSideTab('playlists')}
            className={`flex-1 py-2 font-medium border-b-2 text-center transition-colors cursor-pointer ${
              activeSideTab === 'playlists'
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            {t.playerPlaylists}
          </button>
          <button
            type="button"
            data-testid="player-tab-queue"
            onClick={() => setActiveSideTab('queue')}
            className={`flex-1 py-2 font-medium border-b-2 text-center transition-colors cursor-pointer ${
              activeSideTab === 'queue'
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            {t.playerQueue}
          </button>
        </div>
      )}
      <div className="flex flex-1 min-h-0 w-full overflow-hidden">
        {/* Left: import + playlists */}
        <div className={`${isNarrow ? (activeSideTab === 'playlists' ? 'flex flex-1' : 'hidden') : 'w-64 shrink-0 flex'} flex-col border-r border-[var(--border)] bg-[var(--surface)]`}>
        <div className="p-3 border-b border-[var(--border)] flex flex-col gap-2">
          {inTauri ? (
            <button
              onClick={handleImport}
              className="flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface-active,var(--surface))] hover:bg-[var(--surface-hover,var(--surface))] border border-[var(--border)] transition-colors"
            >
              <Upload size={14} className="text-[var(--accent)]" />
              <span>{t.playerAddFiles}</span>
            </button>
          ) : (
            <label className="flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer bg-[var(--surface-active,var(--surface))] hover:bg-[var(--surface-hover,var(--surface))] border border-[var(--border)] transition-colors">
              <Upload size={14} className="text-[var(--accent)]" />
              <span>{t.playerAddFiles}</span>
              <input
                type="file"
                multiple
                accept="video/*,audio/*,.mp4,.webm,.mkv,.mov,.mp3,.wav,.ogg,.m4a,.flac"
                onChange={(e) => handleLocalFiles(e.target.files)}
                className="sr-only"
              />
            </label>
          )}
          {importError && <div className="text-[11px] text-red-400 truncate" title={importError}>{importError}</div>}
        </div>

        <div className="p-3 border-b border-[var(--border)] flex flex-col gap-2">
          {vkConnected ? (
            <div className="flex items-center gap-2 text-xs text-emerald-400">
              <Music2 size={14} />
              <span>{t.vkConnected}</span>
            </div>
          ) : (
            <button
              onClick={handleVkConnect}
              className="flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface-active,var(--surface))] hover:bg-[var(--surface-hover,var(--surface))] border border-[var(--border)] transition-colors"
            >
              <Music2 size={14} className="text-[var(--accent)]" />
              <span>{t.vkConnect}</span>
            </button>
          )}
          <div className="flex gap-1.5">
            <input
              value={vkLink}
              onChange={(e) => setVkLink(e.target.value)}
              placeholder={t.vkPasteLink}
              className="flex-1 min-w-0 px-2 py-1.5 rounded-lg text-xs bg-[var(--bg)] border border-[var(--border)] outline-none focus:border-[var(--accent)]"
            />
            <button
              onClick={handleVkAdd}
              disabled={vkBusy || !vkLink.trim()}
              className="p-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-hover,var(--surface))] disabled:opacity-40"
              title={t.vkAdd}
            >
              <Link2 size={14} />
            </button>
          </div>
          {vkError && <div className="text-[11px] text-red-400 truncate" title={vkError}>{vkError}</div>}
        </div>

        {!isNarrow && (
          <div className="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wide text-[var(--text-muted)]">
            {t.playerPlaylists}
          </div>
        )}
        <div className="flex-1 overflow-y-auto px-2 pb-2 flex flex-col gap-1">
          {playlists.map((pl) => (
            <div
              key={pl.id}
              role="button"
              tabIndex={0}
              className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs cursor-pointer border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                pl.id === activePlaylistId
                  ? 'border-[var(--accent)] bg-[var(--surface-active,var(--surface))]'
                  : 'border-transparent hover:bg-[var(--surface-hover,var(--surface))]'
              }`}
              onClick={() => handlePlayPlaylist(pl)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handlePlayPlaylist(pl);
                }
              }}
            >
              <ListMusic size={14} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate flex-1">{pl.name}</span>
              <span className="text-[var(--text-muted)]">{pl.trackIds.length}</span>
              <button
                className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-red-400"
                title={t.playerRemove}
                onClick={(e) => { e.stopPropagation(); handleDeletePlaylist(pl.id); }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
        <div className="p-2 border-t border-[var(--border)] flex gap-1.5">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t.playerNewPlaylist}
            className="flex-1 min-w-0 px-2 py-1.5 rounded-lg text-xs bg-[var(--bg)] border border-[var(--border)] outline-none focus:border-[var(--accent)]"
          />
          <button
            onClick={handleCreatePlaylist}
            className="p-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-hover,var(--surface))]"
            title={t.playerNewPlaylist}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      {/* Center: player */}
        <div className={`${isNarrow ? (activeSideTab === 'player' ? 'flex flex-1' : 'hidden') : 'flex-1'} min-w-0 flex flex-col`}>
        <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--border)] text-xs text-[var(--text-muted)] shrink-0">
          <Film size={13} className="shrink-0" />
          <span className="truncate">
            {current ? `${t.playerNowPlaying}: ${current.name}` : t.playerNoFile}
          </span>
          <span className="flex-1" />
          {roomConn ? (
            <span className="flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full bg-emerald-900 text-emerald-300">{roomConn}</span>
              <button onClick={handleRoomLeave} className="p-1 rounded hover:bg-[var(--surface-hover,var(--surface))]" title="Leave">
                <X size={14} />
              </button>
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <input
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                placeholder="room id"
                className="w-28 px-2 py-1 rounded-lg text-xs bg-[var(--bg)] border border-[var(--border)] outline-none focus:border-[var(--accent)]"
              />
              <button onClick={handleRoomJoin} className="px-2 py-1 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-hover,var(--surface))]">
                Join
              </button>
            </span>
          )}
          <button onClick={() => { if (roomRef.current?.isOpen()) roomRef.current.queueOp({ op: 'skip' }); else setQueue((q) => prev(q)); }} className="p-1 rounded hover:bg-[var(--surface-hover,var(--surface))]" title={roomConn ? 'Skip (room)' : 'Prev'}>
            <SkipBack size={14} />
          </button>
          <button onClick={() => { if (roomRef.current?.isOpen()) roomRef.current.queueOp({ op: 'skip' }); else setQueue((q) => next(q)); }} className="p-1 rounded hover:bg-[var(--surface-hover,var(--surface))]" title={roomConn ? 'Skip (room)' : 'Next'}>
            <SkipForward size={14} />
          </button>
        </div>
        <div className="flex-1 min-h-0 relative bg-[var(--bg)] overflow-hidden">
          <div data-vjs-player className="w-full h-full">
            <video ref={videoRef} className="video-js vjs-big-play-centered vjs-fill" playsInline />
          </div>
        </div>
      </div>

      {/* Right: queue + library */}
        <div className={`${isNarrow ? (activeSideTab === 'queue' ? 'flex flex-1' : 'hidden') : 'w-72 shrink-0 flex'} flex-col border-l border-[var(--border)] bg-[var(--surface)]`}>
        {!isNarrow && (
          <div className="px-3 py-2 border-b border-[var(--border)] text-[11px] uppercase tracking-wide text-[var(--text-muted)] flex items-center gap-1.5">
            <ListVideo size={13} />
            {activePlaylist ? `${t.playerQueue} · ${activePlaylist.name}` : t.playerQueue}
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1">
          {queue.items.length === 0 && (
            <div className="text-xs text-[var(--text-muted)] px-2 py-4 text-center">{t.playerEmptyQueue}</div>
          )}
          {queue.items.map((track, i) => (
            <div
              key={`${track.id}-${i}`}
              role="button"
              tabIndex={0}
              className={`group flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs cursor-pointer border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                i === queue.currentIndex
                  ? 'border-[var(--accent)] bg-[var(--surface-active,var(--surface))]'
                  : 'border-transparent hover:bg-[var(--surface-hover,var(--surface))]'
              }`}
              onClick={() => setQueue((q) => jumpTo(q, i))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setQueue((q) => jumpTo(q, i));
                }
              }}
            >
              <span className="truncate flex-1">{track.name}</span>
              <span className="hidden group-hover:flex items-center">
                <button className="p-0.5 hover:text-[var(--accent)]" title="Up" onClick={(e) => { e.stopPropagation(); setQueue((q) => moveTrack(q, i, i - 1)); }}>
                  <ChevronUp size={13} />
                </button>
                <button className="p-0.5 hover:text-[var(--accent)]" title="Down" onClick={(e) => { e.stopPropagation(); setQueue((q) => moveTrack(q, i, i + 1)); }}>
                  <ChevronDown size={13} />
                </button>
                <button className="p-0.5 hover:text-red-400" title={t.playerRemove} onClick={(e) => { e.stopPropagation(); setQueue((q) => removeAt(q, i)); }}>
                  <X size={13} />
                </button>
              </span>
            </div>
          ))}
        </div>
        <div className="border-t border-[var(--border)] max-h-40 overflow-y-auto p-2 flex flex-col gap-1">
          {library.filter((x) => !queueIds[x.id]).map((track) => (
            <div
              key={track.id}
              role="button"
              tabIndex={0}
              className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover,var(--surface))] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
              onClick={() => setQueue((q) => addTracks(q, [track]))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setQueue((q) => addTracks(q, [track]));
                }
              }}
            >
              <Plus size={12} className="shrink-0" />
              <span className="truncate">{track.name}</span>
            </div>
          ))}
        </div>
      </div>
      </div>
    </div>
  );
}

export default PlayerView;
