import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CloudByokSettings } from '../CloudByokSettings';
import { DEFAULT_SPEECH_CONFIG } from '../../../services/speechSettings';
import * as stt from '../../../services/stt';

vi.mock('../../../services/stt', async () => {
  const actual = await vi.importActual<typeof import('../../../services/stt')>('../../../services/stt');
  return {
    ...actual,
    hasCloudSttKey: vi.fn().mockResolvedValue(false),
    setCloudSttKey: vi.fn().mockResolvedValue(undefined),
    testCloudStt: vi.fn().mockResolvedValue('OK (200)'),
  };
});

describe('CloudByokSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('switches provider preset to Groq and emits cloudProvider, baseUrl, and defaultModel', () => {
    const onChange = vi.fn();
    render(<CloudByokSettings config={DEFAULT_SPEECH_CONFIG} onChange={onChange} />);

    fireEvent.click(screen.getByTestId('stt-cloud-preset-groq'));
    expect(onChange).toHaveBeenCalledWith({
      cloudProvider: 'groq',
      cloudBaseUrl: 'https://api.groq.com/openai/v1',
      cloudModel: 'whisper-large-v3-turbo',
    });
  });

  it('saves API key to OS Keyring and tests connection', async () => {
    render(<CloudByokSettings config={DEFAULT_SPEECH_CONFIG} onChange={vi.fn()} />);

    const keyInput = screen.getByTestId('stt-cloud-api-key-input');
    fireEvent.change(keyInput, { target: { value: 'sk-test-byok-key' } });
    fireEvent.click(screen.getByTestId('stt-cloud-save-key-btn'));

    await waitFor(() => {
      expect(stt.setCloudSttKey).toHaveBeenCalledWith('sk-test-byok-key');
      expect(screen.getByTestId('stt-cloud-key-saved')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('stt-cloud-test-btn'));
    await waitFor(() => {
      expect(stt.testCloudStt).toHaveBeenCalled();
      expect(screen.getByTestId('stt-cloud-test-result').textContent).toContain('OK (200)');
    });
  });
});
