import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const mockCatalog = vi.hoisted(() => ({
  listModels: vi.fn(),
  listVoices: vi.fn(),
}));

vi.mock('../liveVoice', () => ({
  LiveVoice: {
    listModels: mockCatalog.listModels,
    listVoices: mockCatalog.listVoices,
  },
}));

import {
  useLiveModels,
  useLiveVoices,
  useLiveCatalog,
  voicesForModel,
  staticVoicesForModel,
  voiceCatalogKindForModel,
  findVoiceInCatalog,
  isSavedVoiceValid,
  normalizeLiveModelId,
  DEFAULT_DUPLEX_VOICE,
  type LiveVoiceOption,
} from '../liveCatalog';

const liveVoice = (id: string, displayName = id): LiveVoiceOption => ({ id, displayName });

describe('voice catalog classification', () => {
  it('maps documented model families to their voice library and strips models/ prefix', () => {
    expect(normalizeLiveModelId(' models/gemini-4-live ')).toBe('gemini-4-live');
    expect(voiceCatalogKindForModel('gemini-live-1')).toBe('extended');
    expect(voiceCatalogKindForModel('models/gemini-live-1')).toBe('extended');
    expect(voiceCatalogKindForModel('gemini-live-2')).toBe('extended');
    expect(voiceCatalogKindForModel('gemini-4-live')).toBe('extended');
    expect(voiceCatalogKindForModel('gemini-4-live-translate')).toBe('extended');
    // Duplex wins over the generic gemini-live-N extended rule.
    expect(voiceCatalogKindForModel('gemini-live-duplex-1')).toBe('duplex');
    expect(voiceCatalogKindForModel('gemini-3.8-live')).toBe('standard');
    expect(voiceCatalogKindForModel('gemini-3.8-live-extended-thinking')).toBe('standard');
    expect(voiceCatalogKindForModel('gemini-3.1-flash-live-preview')).toBe('standard');
    expect(voiceCatalogKindForModel('gemini-2.5-flash-native-audio-preview-12-2025')).toBe('standard');
    expect(voiceCatalogKindForModel('gemini-4')).toBe('standard');
    expect(voiceCatalogKindForModel('')).toBe('standard');
  });
});

describe('staticVoicesForModel', () => {
  it('returns the official 30 prebuilt voices for standard and extended models', () => {
    for (const model of ['gemini-3.1-flash-live-preview', 'gemini-live-1', 'gemini-4-live']) {
      const voices = staticVoicesForModel(model);
      expect(voices).toHaveLength(30);
      for (const name of ['Zephyr', 'Autonoe', 'Enceladus', 'Puck', 'Kore']) {
        expect(voices.some((v) => v.id === name)).toBe(true);
      }
      expect(new Set(voices.map((v) => v.id)).size).toBe(30);
    }
  });

  it('returns only the documented default voice for Duplex fallback', () => {
    const voices = staticVoicesForModel('gemini-live-duplex-1');
    expect(voices).toEqual([{ id: DEFAULT_DUPLEX_VOICE, displayName: DEFAULT_DUPLEX_VOICE }]);
    expect(DEFAULT_DUPLEX_VOICE).toBe('Fola');
  });
});

describe('voicesForModel', () => {
  it('standard models use the authoritative static list and ignore live voices', () => {
    const res = voicesForModel('gemini-3.8-live', [liveVoice('SomeExtendedVoice')], false);
    expect(res.source).toBe('static');
    expect(res.fallback).toBe(false);
    expect(res.voices).toHaveLength(30);
    expect(res.voices.some((v) => v.id === 'SomeExtendedVoice')).toBe(false);
  });

  it('extended models use fetched prebuilt voices and sanitize/dedupe them', () => {
    const res = voicesForModel(
      'gemini-4-live',
      [
        liveVoice('Puck', ''), // empty displayName falls back to id
        liveVoice('Puck', 'Duplicate'),
        { id: '  ', displayName: 'Empty' },
        { id: 'Kore', displayName: 'Kore' },
      ],
      false,
    );
    expect(res.source).toBe('live');
    expect(res.fallback).toBe(false);
    expect(res.voices).toEqual([
      { id: 'Puck', displayName: 'Puck' },
      { id: 'Kore', displayName: 'Kore' },
    ]);
  });

  it('returns empty pending resolution before any live result', () => {
    expect(voicesForModel('gemini-live-1', null, false)).toEqual({
      voices: [],
      source: null,
      fallback: false,
    });
    expect(voicesForModel('gemini-live-duplex-1', null, false)).toEqual({
      voices: [],
      source: null,
      fallback: false,
    });
  });

  it('identifies static fallback when the live catalog fails or returns empty', () => {
    const failed = voicesForModel('gemini-live-1', null, true);
    expect(failed.source).toBe('static');
    expect(failed.fallback).toBe(true);
    expect(failed.voices).toHaveLength(30);

    const empty = voicesForModel('gemini-4-live', [], false);
    expect(empty.source).toBe('static');
    expect(empty.fallback).toBe(true);
    expect(empty.voices).toHaveLength(30);
  });

  it('duplex failure falls back only to the documented default voice', () => {
    const res = voicesForModel('gemini-live-duplex-1', null, true);
    expect(res).toEqual({
      voices: [{ id: 'Fola', displayName: 'Fola' }],
      source: 'static',
      fallback: true,
    });
  });

  it('duplex uses the fetched voice catalog when available', () => {
    const res = voicesForModel('gemini-live-duplex-1', [liveVoice('Fola'), liveVoice('Puck')], false);
    expect(res.source).toBe('live');
    expect(res.fallback).toBe(false);
    expect(res.voices.map((v) => v.id)).toEqual(['Fola', 'Puck']);
  });
});

describe('isSavedVoiceValid', () => {
  const staticVoices = staticVoicesForModel('gemini-3.1-flash-live-preview');

  it('validates against the model-specific list', () => {
    expect(isSavedVoiceValid('gemini-3.1-flash-live-preview', 'Puck', staticVoices)).toBe(true);
    expect(isSavedVoiceValid('gemini-3.1-flash-live-preview', 'Fola', staticVoices)).toBe(false);
    expect(isSavedVoiceValid('gemini-3.1-flash-live-preview', 'CustomName', staticVoices)).toBe(false);
    expect(isSavedVoiceValid('gemini-3.1-flash-live-preview', '  ', staticVoices)).toBe(false);
    expect(
      isSavedVoiceValid('gemini-4-live', 'VoiceOfTheFuture', [liveVoice('VoiceOfTheFuture')]),
    ).toBe(true);
    expect(isSavedVoiceValid('gemini-live-duplex-1', 'Fola', [liveVoice('Fola')])).toBe(true);
  });

  it('matches lowercase live catalog voice ids case-insensitively against Title Case defaults', () => {
    const live = [liveVoice('puck', 'Puck'), liveVoice('fola', 'Fola')];
    expect(findVoiceInCatalog(live, 'Puck')?.id).toBe('puck');
    expect(findVoiceInCatalog(live, 'Fola')?.id).toBe('fola');
    expect(isSavedVoiceValid('gemini-4-live', 'Puck', live)).toBe(true);
    expect(isSavedVoiceValid('gemini-live-duplex-1', 'Fola', live)).toBe(true);
  });

  it('uses the static standard list when voices are still loading', () => {
    expect(isSavedVoiceValid('gemini-3.1-flash-live-preview', 'Kore', [])).toBe(true);
  });
});

describe('useLiveModels', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads, caches via LiveVoice, and refreshes with force', async () => {
    mockCatalog.listModels.mockResolvedValue([
      { id: 'gemini-3.1-flash-live-preview', displayName: 'Gemini 3.1 Flash Live' },
      { id: 'gemini-live-1', displayName: 'Gemini Live 1' },
    ]);
    const { result } = renderHook(() => useLiveModels());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.models.map((m) => m.id)).toEqual([
      'gemini-3.1-flash-live-preview',
      'gemini-live-1',
    ]);
    expect(result.current.source).toBe('live');
    expect(result.current.error).toBeNull();
    expect(mockCatalog.listModels).toHaveBeenCalledWith(false);

    act(() => result.current.refresh());
    await waitFor(() => expect(mockCatalog.listModels).toHaveBeenLastCalledWith(true));
  });

  it('passes through documented candidates flagged unconfirmed from the catalog', async () => {
    mockCatalog.listModels.mockResolvedValue([
      { id: 'gemini-4-live', displayName: 'Gemini 4 Live' },
      {
        id: 'gemini-live-1',
        displayName: 'Gemini Live 1 (documented candidate, unconfirmed)',
        unconfirmed: true,
      },
      {
        id: 'gemini-live-duplex-1',
        displayName: 'Gemini Live Duplex 1 (documented candidate, unconfirmed)',
        unconfirmed: true,
      },
    ]);
    const { result } = renderHook(() => useLiveModels());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.models.map((m) => m.id)).toEqual([
      'gemini-4-live',
      'gemini-live-1',
      'gemini-live-duplex-1',
    ]);
    const live1 = result.current.models.find((m) => m.id === 'gemini-live-1');
    expect(live1?.unconfirmed).toBe(true);
    expect(live1?.displayName).toContain('unconfirmed');
  });

  it('surfaces errors without inventing a static model fallback', async () => {
    mockCatalog.listModels.mockRejectedValue(new Error('no_key'));
    const { result } = renderHook(() => useLiveModels());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('no_key');
    expect(result.current.models).toEqual([]);
    expect(result.current.source).toBeNull();
  });
});

describe('useLiveVoices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('standard models never fetch and return the authoritative static list', () => {
    const { result } = renderHook(() => useLiveVoices('gemini-3.1-flash-live-preview'));
    expect(mockCatalog.listVoices).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    expect(result.current.source).toBe('static');
    expect(result.current.fallback).toBe(false);
    expect(result.current.voices).toHaveLength(30);
    expect(result.current.voices.some((v) => v.id === 'Puck')).toBe(true);
  });

  it('extended models fetch prebuilt voices and expose live source', async () => {
    mockCatalog.listVoices.mockResolvedValue([liveVoice('Kore'), liveVoice('Puck')]);
    const { result } = renderHook(() => useLiveVoices('gemini-4-live'));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mockCatalog.listVoices).toHaveBeenCalledWith(false);
    expect(result.current.source).toBe('live');
    expect(result.current.fallback).toBe(false);
    expect(result.current.voices.map((v) => v.id)).toEqual(['Kore', 'Puck']);
  });

  it('identifies static fallback on fetch failure and recovers on retry', async () => {
    mockCatalog.listVoices.mockRejectedValueOnce(new Error('http_404'));
    const { result } = renderHook(() => useLiveVoices('gemini-live-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('http_404');
    expect(result.current.source).toBe('static');
    expect(result.current.fallback).toBe(true);
    expect(result.current.voices).toHaveLength(30);

    mockCatalog.listVoices.mockResolvedValueOnce([liveVoice('LiveCatalogVoice')]);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(mockCatalog.listVoices).toHaveBeenLastCalledWith(true);
    expect(result.current.error).toBeNull();
    expect(result.current.source).toBe('live');
    expect(result.current.fallback).toBe(false);
    expect(result.current.voices.map((v) => v.id)).toEqual(['LiveCatalogVoice']);
  });

  it('duplex failure falls back to Fola only', async () => {
    mockCatalog.listVoices.mockRejectedValue(new Error('no_key'));
    const { result } = renderHook(() => useLiveVoices('gemini-live-duplex-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.fallback).toBe(true);
    expect(result.current.voices.map((v) => v.id)).toEqual(['Fola']);
  });

  it('switching to a standard model drops live state without refetching', async () => {
    mockCatalog.listVoices.mockResolvedValue([liveVoice('Kore')]);
    const { result, rerender } = renderHook(({ model }) => useLiveVoices(model), {
      initialProps: { model: 'gemini-4-live' },
    });
    await waitFor(() => expect(result.current.source).toBe('live'));
    expect(mockCatalog.listVoices).toHaveBeenCalledTimes(1);

    rerender({ model: 'gemini-3.8-live' });
    await waitFor(() => expect(result.current.source).toBe('static'));
    expect(result.current.fallback).toBe(false);
    expect(result.current.voices).toHaveLength(30);
    expect(mockCatalog.listVoices).toHaveBeenCalledTimes(1);
  });

  it('empty live result is identified as a fallback', async () => {
    mockCatalog.listVoices.mockResolvedValue([]);
    const { result } = renderHook(() => useLiveVoices('gemini-live-1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.fallback).toBe(true);
    expect(result.current.source).toBe('static');
    expect(result.current.voices).toHaveLength(30);
  });
});

describe('useLiveCatalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('combines models and model-specific voices', async () => {
    mockCatalog.listModels.mockResolvedValue([{ id: 'gemini-live-1', displayName: 'Gemini Live 1' }]);
    mockCatalog.listVoices.mockResolvedValue([liveVoice('Kore'), liveVoice('Fola')]);
    const { result } = renderHook(() => useLiveCatalog('gemini-live-1'));
    await waitFor(() => expect(result.current.modelsLoading).toBe(false));
    await waitFor(() => expect(result.current.voicesLoading).toBe(false));
    expect(result.current.models.map((m) => m.id)).toEqual(['gemini-live-1']);
    expect(result.current.modelsSource).toBe('live');
    expect(result.current.voicesSource).toBe('live');
    expect(result.current.voicesFallback).toBe(false);
    expect(result.current.voices.map((v) => v.id)).toEqual(['Kore', 'Fola']);
    expect(result.current.voicesError).toBeNull();
  });
});
