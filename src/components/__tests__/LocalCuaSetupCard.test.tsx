import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LocalCuaSetupCard } from '../LocalCuaSetupCard';
import { LiveVoice, type LocalCuaProbeReport } from '../../services/liveVoice';
import { DEFAULT_LIVE_SETTINGS } from '../../services/liveSettings';

vi.mock('../../services/liveVoice', async () => {
  const actual = await vi.importActual<typeof import('../../services/liveVoice')>('../../services/liveVoice');
  return {
    ...actual,
    isLiveDesktop: vi.fn(() => true),
    LiveVoice: {
      ...actual.LiveVoice,
      localCuaProbe: vi.fn(),
      localCuaInstallRuntime: vi.fn(),
      localCuaPullModel: vi.fn(),
      localCuaCancelPull: vi.fn(),
      localCuaDeleteModel: vi.fn(),
      localCuaSearchHf: vi.fn(),
      localCuaApplyProfile: vi.fn(),
      subscribeLocalCuaProgress: vi.fn(() => () => {}),
    },
  };
});

function makeReport(overrides?: Partial<LocalCuaProbeReport>): LocalCuaProbeReport {
  return {
    hardware: {
      os: 'windows',
      arch: 'x86_64',
      cpuCores: 12,
      ramTotalMb: 32768,
      ramAvailableMb: 20480,
      diskFreeMb: 81920,
      gpus: [
        {
          name: 'Sample Discrete GPU 12GB',
          vendor: 'nvidia',
          backend: 'cuda',
          vramTotalMb: 12288,
          vramFreeMb: 11000,
          isDiscrete: true,
        },
      ],
      bestGpuName: 'Sample Discrete GPU 12GB',
      bestBackend: 'cuda',
      effectiveVramMb: 12288,
      capabilityTier: 'high_gpu',
    },
    runtime: {
      ollamaInstalled: true,
      ollamaRunning: true,
      ollamaBinaryPath: 'C:\\Ollama\\ollama.exe',
      ollamaInstalledModels: [],
      lmstudioRunning: false,
      llamaServerRunning: false,
      activeEndpoint: 'http://127.0.0.1:11434/v1',
      ollamaDownloadUrl: 'https://ollama.com/download/OllamaSetup.exe',
    },
    models: [
      {
        id: 'qwen3-vl:8b',
        ollamaTag: 'qwen3-vl:8b',
        name: 'Qwen3-VL 8B (Pro Local CUA)',
        parameters: '8B · Q4',
        descriptionRu: 'Максимальная точность.',
        minVramMb: 7800,
        recommendedVramMb: 10500,
        minRamMb: 15000,
        diskMb: 6100,
        supportsVision: true,
        supportsNoThink: true,
        isVirtualOsNative: false,
        installed: false,
        verdict: 'recommended',
        verdictReasonRu: 'Оптимально для вашего GPU',
        estimatedLatencyMs: 360,
      },
      {
        id: 'os-native-zero-gpu',
        ollamaTag: '',
        name: 'OS-Native + SkyCUA-lite',
        parameters: '0 МБ · CPU',
        descriptionRu: 'Без скачивания.',
        minVramMb: 0,
        recommendedVramMb: 0,
        minRamMb: 2000,
        diskMb: 0,
        supportsVision: false,
        supportsNoThink: true,
        isVirtualOsNative: true,
        installed: true,
        verdict: 'compatible',
        verdictReasonRu: 'Работает на любом ПК',
        estimatedLatencyMs: 60,
      },
    ],
    recommendedModelId: 'qwen3-vl:8b',
    recommendedRole: 'tier1_fast',
    summaryRu: 'Обнаружен Sample Discrete GPU 12GB (12.0 ГБ VRAM). Рекомендуем Qwen3-VL 8B.',
    ...overrides,
  };
}

describe('LocalCuaSetupCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders dynamic GPU diagnostics and runs 1-click pull + apply profile', async () => {
    const report = makeReport();
    vi.mocked(LiveVoice.localCuaProbe).mockResolvedValue(report);
    vi.mocked(LiveVoice.localCuaPullModel).mockResolvedValue(undefined);
    vi.mocked(LiveVoice.localCuaApplyProfile).mockResolvedValue(undefined);
    const onApplyPatch = vi.fn();

    render(<LocalCuaSetupCard liveSettings={DEFAULT_LIVE_SETTINGS} onApplyPatch={onApplyPatch} />);

    await waitFor(() => {
      expect(screen.getByTestId('local-cua-gpu-label').textContent).toContain('Sample Discrete GPU 12GB');
    });

    fireEvent.click(screen.getByTestId('local-cua-auto-setup'));

    await waitFor(() => {
      expect(LiveVoice.localCuaPullModel).toHaveBeenCalledWith('qwen3-vl:8b');
      expect(LiveVoice.localCuaApplyProfile).toHaveBeenCalledWith('qwen3-vl:8b', 'tier1_fast');
      expect(onApplyPatch).toHaveBeenCalledWith(
        expect.objectContaining({
          executorMode: 'external',
          executorProvider: 'openai_compatible',
          executorBaseUrl: 'http://127.0.0.1:11434/v1',
          executorModel: 'qwen3-vl:8b',
          ocrGrounding: true,
          fastLocalCommands: true,
        }),
      );
    });
  });

  it('recommends zero-download OS-Native profile on CPU-only laptops without pulling weights', async () => {
    const cpuReport = makeReport({
      hardware: {
        os: 'windows',
        arch: 'x86_64',
        cpuCores: 4,
        ramTotalMb: 8192,
        ramAvailableMb: 4096,
        diskFreeMb: 20480,
        gpus: [],
        bestGpuName: null,
        bestBackend: 'cpu',
        effectiveVramMb: 0,
        capabilityTier: 'cpu_only',
      },
      recommendedModelId: 'os-native-zero-gpu',
      recommendedRole: 'os_native_only',
      summaryRu: 'Дискретный GPU не обнаружен. Рекомендуем OS-Native + SkyCUA-lite.',
    });
    vi.mocked(LiveVoice.localCuaProbe).mockResolvedValue(cpuReport);
    vi.mocked(LiveVoice.localCuaApplyProfile).mockResolvedValue(undefined);
    const onApplyPatch = vi.fn();

    render(<LocalCuaSetupCard liveSettings={DEFAULT_LIVE_SETTINGS} onApplyPatch={onApplyPatch} />);

    await waitFor(() => {
      expect(screen.getByTestId('local-cua-gpu-label').textContent).toContain('Без дискретной GPU');
    });

    fireEvent.click(screen.getByTestId('local-cua-auto-setup'));

    await waitFor(() => {
      expect(LiveVoice.localCuaPullModel).not.toHaveBeenCalled();
      expect(LiveVoice.localCuaApplyProfile).toHaveBeenCalledWith('os-native-zero-gpu', 'os_native_only');
      expect(onApplyPatch).toHaveBeenCalledWith({
        ocrGrounding: true,
        fastLocalCommands: true,
      });
    });
  });

  it('disables download button in catalog when free disk space is insufficient', async () => {
    const tightDiskReport = makeReport({
      models: [
        {
          ...makeReport().models[0],
          verdict: 'insufficient_disk',
          verdictReasonRu: 'Нужно ~7.0 ГБ свободно на диске',
        },
      ],
    });
    vi.mocked(LiveVoice.localCuaProbe).mockResolvedValue(tightDiskReport);

    render(<LocalCuaSetupCard liveSettings={DEFAULT_LIVE_SETTINGS} onApplyPatch={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('local-cua-toggle-catalog')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('local-cua-toggle-catalog'));
    expect((screen.getByTestId('local-cua-select-qwen3-vl:8b') as HTMLButtonElement).disabled).toBe(true);
  });

  it('fetches HuggingFace GGUF list, lets user pick quant, and installs via hf.co ref', async () => {
    vi.mocked(LiveVoice.localCuaProbe).mockResolvedValue(makeReport());
    vi.mocked(LiveVoice.localCuaSearchHf).mockResolvedValue([
      {
        repoId: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
        ollamaPullRef: 'hf.co/Qwen/Qwen3-VL-4B-Instruct-GGUF:Q4_K_M',
        quant: 'Q4_K_M',
        availableQuants: ['Q4_K_M', 'Q8_0'],
        hasMmproj: true,
        downloads: 1250000,
        likes: 106,
        estimatedParamsB: 4,
        estimatedVramMb: 4400,
        estimatedDiskMb: 3200,
        installed: false,
        verdict: 'compatible',
        verdictReasonRu: 'Поместится в VRAM',
      },
    ]);
    vi.mocked(LiveVoice.localCuaPullModel).mockResolvedValue(undefined);
    vi.mocked(LiveVoice.localCuaApplyProfile).mockResolvedValue(undefined);
    const onApplyPatch = vi.fn();

    render(<LocalCuaSetupCard liveSettings={DEFAULT_LIVE_SETTINGS} onApplyPatch={onApplyPatch} />);

    await waitFor(() => {
      expect(screen.getByTestId('local-cua-toggle-hf')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('local-cua-toggle-hf'));

    await waitFor(() => {
      expect(screen.getByTestId('local-cua-hf-item-Qwen/Qwen3-VL-4B-Instruct-GGUF')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('local-cua-hf-quant-Qwen/Qwen3-VL-4B-Instruct-GGUF'), {
      target: { value: 'Q8_0' },
    });
    fireEvent.click(screen.getByTestId('local-cua-hf-install-Qwen/Qwen3-VL-4B-Instruct-GGUF'));

    await waitFor(() => {
      expect(LiveVoice.localCuaPullModel).toHaveBeenCalledWith(
        'hf.co/Qwen/Qwen3-VL-4B-Instruct-GGUF:Q8_0',
      );
      expect(LiveVoice.localCuaApplyProfile).toHaveBeenCalledWith(
        'hf.co/Qwen/Qwen3-VL-4B-Instruct-GGUF:Q8_0',
        'tier1_fast',
      );
      expect(onApplyPatch).toHaveBeenCalledWith(
        expect.objectContaining({
          executorModel: 'hf.co/Qwen/Qwen3-VL-4B-Instruct-GGUF:Q8_0',
        }),
      );
    });
  });
});
