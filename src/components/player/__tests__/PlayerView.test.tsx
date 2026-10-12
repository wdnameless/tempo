import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { PlayerView } from '../PlayerView';
import { resetSettingsCacheForTesting } from '../../../services/settings';

const handlers: Record<string, () => void> = {};
const mockPlayer = {
  src: vi.fn(),
  play: vi.fn().mockReturnValue(Promise.resolve()),
  pause: vi.fn(),
  dispose: vi.fn(),
  isDisposed: vi.fn().mockReturnValue(false),
  on: vi.fn((ev: string, cb: () => void) => { handlers[ev] = cb; }),
  one: vi.fn(),
  currentTime: vi.fn().mockReturnValue(0),
};

vi.mock('video.js', () => ({ default: vi.fn(() => mockPlayer) }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));

// jsdom stubs __TAURI_INTERNALS__ (setup.ts) and locale defaults to ru:
// tests exercise the Tauri import branch with Russian strings.
const T = {
  add: 'Добавить файлы',
  playlists: 'Плейлисты',
  queue: 'Очередь',
  newPl: 'Новый плейлист',
  empty: 'Очередь пуста — добавьте файлы',
};

function mockImport(names: string[]) {
  vi.mocked(invoke).mockImplementation((async (cmd: string) => {
    if (cmd === 'media_pick_files') {
      return {
        imported: names.map((n) => ({ name: n, path: `C:\\assets\\player\\${n}`, mime: 'audio/mpeg', bytes: 10 })),
        failed: [],
      };
    }
    if (cmd === 'vk_token_has') return false;
    return null;
  }) as never);
}

describe('PlayerView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSettingsCacheForTesting();
    for (const k of Object.keys(handlers)) delete handlers[k];
    vi.mocked(invoke).mockImplementation((async (cmd: string) => {
      if (cmd === 'vk_token_has') return false;
      return null;
    }) as never);
  });

  it('renders three panels with empty queue hint', () => {
    const { container } = render(<PlayerView />);
    expect(screen.getByText(T.add)).toBeDefined();
    expect(screen.getByText(T.playlists)).toBeDefined();
    expect(screen.getByText(T.queue)).toBeDefined();
    expect(container.querySelector('video')).toBeDefined();
    expect(screen.getByText(T.empty)).toBeDefined();
  });

  it('imports via Tauri command and drives the player', async () => {
    mockImport(['track.mp3']);
    render(<PlayerView />);
    await act(async () => { fireEvent.click(screen.getByText(T.add)); });
    expect(invoke).toHaveBeenCalledWith('media_pick_files');
    expect(mockPlayer.src).toHaveBeenCalledWith({
      src: 'asset://localhost/C:\\assets\\player\\track.mp3',
      type: 'audio/mpeg',
    });
    expect(mockPlayer.play).toHaveBeenCalled();
    expect(screen.getByText('track.mp3')).toBeDefined();
  });

  it('auto-advances on ended across two tracks', async () => {
    mockImport(['a.mp3']);
    render(<PlayerView />);
    await act(async () => { fireEvent.click(screen.getByText(T.add)); });
    mockImport(['b.mp3']);
    await act(async () => { fireEvent.click(screen.getByText(T.add)); });
    mockPlayer.src.mockClear();
    act(() => { handlers.ended(); });
    expect(mockPlayer.src).toHaveBeenCalledWith({
      src: 'asset://localhost/C:\\assets\\player\\b.mp3',
      type: 'audio/mpeg',
    });
  });

  it('creates a playlist snapshot and replays it', async () => {
    mockImport(['s.mp3']);
    render(<PlayerView />);
    await act(async () => { fireEvent.click(screen.getByText(T.add)); });
    const name = screen.getByPlaceholderText(T.newPl) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Mix' } });
    fireEvent.click(screen.getByTitle(T.newPl));
    mockPlayer.src.mockClear();
    // Import a second track and switch to it, so replay visibly changes current.
    mockImport(['other.mp3']);
    await act(async () => { fireEvent.click(screen.getByText(T.add)); });
    fireEvent.click(screen.getByText('other.mp3'));
    expect(mockPlayer.src).toHaveBeenCalledWith({
      src: 'asset://localhost/C:\\assets\\player\\other.mp3',
      type: 'audio/mpeg',
    });
    mockPlayer.src.mockClear();
    fireEvent.click(screen.getByText('Mix'));
    // Snapshot holds only s.mp3 → current returns to s.mp3.
    expect(mockPlayer.src).toHaveBeenCalledWith({
      src: 'asset://localhost/C:\\assets\\player\\s.mp3',
      type: 'audio/mpeg',
    });
  });

  it('disposes player on unmount', () => {
    const { unmount } = render(<PlayerView />);
    unmount();
    expect(mockPlayer.dispose).toHaveBeenCalled();
  });
});
