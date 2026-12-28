import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProviderEditor } from '../ProviderEditor';
import type { ProviderProfile } from '../../services/providers';

const state = vi.hoisted(() => ({
  profiles: [] as ProviderProfile[],
  error: '',
  loading: false,
  saveProvider: vi.fn(),
  deleteProvider: vi.fn(),
  listProviderModels: vi.fn(),
}));

vi.mock('../../services/providers', () => ({
  useProviders: () => ({
    profiles: state.profiles,
    error: state.error,
    loading: state.loading,
  }),
  saveProvider: (profile: ProviderProfile, key: string) =>
    state.saveProvider(profile, key),
  deleteProvider: (id: string) => state.deleteProvider(id),
  listProviderModels: (id: string) => state.listProviderModels(id),
}));

const P1: ProviderProfile = {
  id: 'p1',
  name: 'Local',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

const field = (label: RegExp): HTMLInputElement =>
  screen.getByLabelText(label) as HTMLInputElement;

const datalistValues = (): string[] => {
  const modelInput = field(/^Default model/);
  const listId = modelInput.getAttribute('list');
  const list = listId ? document.getElementById(listId) : null;
  return Array.from(list?.querySelectorAll('option') ?? []).map((option) => option.value);
};

function fillCreateForm(values: {
  name?: string;
  baseUrl?: string;
  key?: string;
  model?: string;
}) {
  if (values.name !== undefined) {
    fireEvent.change(field(/^Name/), { target: { value: values.name } });
  }
  if (values.baseUrl !== undefined) {
    fireEvent.change(field(/^Base URL/), { target: { value: values.baseUrl } });
  }
  if (values.key !== undefined) {
    fireEvent.change(field(/^API key/), { target: { value: values.key } });
  }
  if (values.model !== undefined) {
    fireEvent.change(field(/^Default model/), { target: { value: values.model } });
  }
}

describe('ProviderEditor', () => {
  beforeEach(() => {
    state.profiles = [];
    state.error = '';
    state.loading = false;
    state.saveProvider.mockReset();
    state.deleteProvider.mockReset();
    state.listProviderModels.mockReset();
  });

  it('creates a provider, calls onSelect, clears the key, then tests GET /models on demand', async () => {
    const onSelect = vi.fn();
    const created: ProviderProfile = {
      id: 'p-new',
      name: 'My OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };
    state.saveProvider.mockResolvedValueOnce(created);

    render(<ProviderEditor ru={false} selectedId="" onSelect={onSelect} />);

    expect(
      screen.getByRole('button', { name: 'Edit selected' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(state.listProviderModels).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));

    const keyInput = field(/^API key/);
    expect(keyInput.type).toBe('password');
    expect(keyInput.value).toBe('');
    expect(screen.getByText('Save the provider before testing the connection.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Test connection' }).hasAttribute('disabled'),
    ).toBe(true);

    fillCreateForm({
      name: 'My OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      key: 'sk-test-secret-value',
      model: 'gpt-4o-mini',
    });
    expect(document.body.textContent).not.toContain('sk-test-secret-value');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(created));

    expect(state.saveProvider).toHaveBeenCalledTimes(1);
    expect(state.saveProvider).toHaveBeenCalledWith(
      {
        id: '',
        name: 'My OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
      },
      'sk-test-secret-value',
    );
    expect(field(/^API key/).value).toBe('');
    expect(document.body.textContent).not.toContain('sk-test-secret-value');
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(state.listProviderModels).not.toHaveBeenCalled();

    const testButton = screen.getByRole('button', { name: 'Test connection' });
    expect(testButton.hasAttribute('disabled')).toBe(false);

    state.listProviderModels.mockResolvedValueOnce(['gpt-4o-mini', 'gpt-4o', ' gpt-4o-mini ']);
    fireEvent.click(testButton);
    await waitFor(() => expect(state.listProviderModels).toHaveBeenCalledWith('p-new'));
    expect(await screen.findByText('Connection works. 2 models available.')).toBeTruthy();
    expect(datalistValues()).toEqual(['gpt-4o-mini', 'gpt-4o']);
    expect(screen.getByText(/2 models loaded/)).toBeTruthy();

    fireEvent.change(field(/^Default model/), { target: { value: 'gpt-4o' } });
    expect(
      screen.getByRole('button', { name: 'Test connection' }).hasAttribute('disabled'),
    ).toBe(true);

    const updated: ProviderProfile = { ...created, model: 'gpt-4o' };
    state.saveProvider.mockResolvedValueOnce(updated);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(updated));

    expect(state.saveProvider).toHaveBeenLastCalledWith(
      { id: 'p-new', name: 'My OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
      '',
    );
    expect(datalistValues()).toEqual([]);
  });

  it('edits the selected profile without echoing the key and requires a new key after a URL change', async () => {
    const onSelect = vi.fn();
    state.profiles = [P1];
    state.saveProvider.mockResolvedValueOnce({
      ...P1,
      baseUrl: 'https://proxy.example.com/v1',
    });

    render(<ProviderEditor ru={false} selectedId="p1" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit selected' }));

    expect(field(/^Name/).value).toBe('Local');
    expect(field(/^Base URL/).value).toBe('https://api.openai.com/v1');
    expect(field(/^Default model/).value).toBe('gpt-4o-mini');
    expect(field(/^API key/).value).toBe('');
    expect(field(/^API key/).type).toBe('password');
    expect(state.listProviderModels).not.toHaveBeenCalled();

    fireEvent.change(field(/^Base URL/), { target: { value: 'https://proxy.example.com/v1' } });
    expect(
      screen.getByRole('button', { name: 'Test connection' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByText('Save your changes before testing the connection.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      screen.getByRole('alert').textContent,
    ).toContain('Changing the Base URL requires re-entering the API key.');
    expect(state.saveProvider).not.toHaveBeenCalled();

    fireEvent.change(field(/^API key/), { target: { value: 'sk-new-secret-value' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(onSelect).toHaveBeenCalledWith({
        ...P1,
        baseUrl: 'https://proxy.example.com/v1',
      }),
    );
    expect(state.saveProvider).toHaveBeenCalledWith(
      { id: 'p1', name: 'Local', baseUrl: 'https://proxy.example.com/v1', model: 'gpt-4o-mini' },
      'sk-new-secret-value',
    );
    expect(field(/^API key/).value).toBe('');
    expect(document.body.textContent).not.toContain('sk-new-secret-value');
    expect(state.listProviderModels).not.toHaveBeenCalled();
  });

  it('warns only for HTTP endpoints that are not literal loopback', () => {
    state.profiles = [P1];
    render(<ProviderEditor ru={false} selectedId="p1" onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit selected' }));

    const warn = /Insecure connection/;
    fireEvent.change(field(/^Base URL/), { target: { value: 'http://example.com/v1' } });
    expect(screen.getByText(warn)).toBeTruthy();

    fireEvent.change(field(/^Base URL/), { target: { value: 'https://example.com/v1' } });
    expect(screen.queryByText(warn)).toBeNull();

    fireEvent.change(field(/^Base URL/), { target: { value: 'http://localhost:11434/v1' } });
    expect(screen.queryByText(warn)).toBeNull();

    fireEvent.change(field(/^Base URL/), { target: { value: 'http://127.0.0.1:11434/v1' } });
    expect(screen.queryByText(warn)).toBeNull();

    fireEvent.change(field(/^Base URL/), { target: { value: 'http://[::1]:11434/v1' } });
    expect(screen.queryByText(warn)).toBeNull();

    fireEvent.change(field(/^Base URL/), { target: { value: 'http://192.168.1.10:8000/v1' } });
    expect(screen.getByText(warn)).toBeTruthy();
  });

  it('validates required fields and rejects the bare "auto" model id while allowing custom ids', async () => {
    const onSelect = vi.fn();
    const created: ProviderProfile = {
      id: 'p2',
      name: 'Custom',
      baseUrl: 'https://example.com/v1',
      model: 'org/custom-model',
    };
    state.saveProvider.mockResolvedValueOnce(created);

    render(<ProviderEditor ru={false} selectedId="" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain('Enter a provider name.');

    fillCreateForm({ name: 'Custom' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain('Enter a Base URL.');

    fillCreateForm({ baseUrl: 'https://example.com/v1' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain('Enter an API key.');

    fillCreateForm({ key: 'sk-valid', model: ' Auto ' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toContain(
      'auto is not a model id. Enter an explicit model id.',
    );
    expect(state.saveProvider).not.toHaveBeenCalled();

    fillCreateForm({ model: 'org/custom-model' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(created));
    expect(state.saveProvider).toHaveBeenCalledWith(
      {
        id: '',
        name: 'Custom',
        baseUrl: 'https://example.com/v1',
        model: 'org/custom-model',
      },
      'sk-valid',
    );
  });

  it('maps backend error codes to safe friendly messages without echoing details', async () => {
    const onSelect = vi.fn();
    render(<ProviderEditor ru={false} selectedId="" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
    fillCreateForm({
      name: 'Broken',
      baseUrl: 'https://example.com/v1',
      key: 'sk-super-secret-value',
      model: 'gpt-4o-mini',
    });

    const cases: Array<[unknown, RegExp]> = [
      ['provider_url_invalid', /Base URL must use HTTPS/],
      [new Error('provider_key_required sk-super-secret-value'), /API key is required/],
      ['provider_invalid', /Provider settings are invalid/],
      ['provider_not_found', /no longer exists/],
      ['provider_storage', /Could not save the provider/],
      ['provider_limit', /provider limit/],
      ['unexpected failure sk-super-secret-value', /API key is required/],
      ['completely unknown', /Could not save the provider\. Check the Base URL and API key\./],
    ];

    for (const [error, expected] of cases) {
      state.saveProvider.mockRejectedValueOnce(error);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(expected));
      const alertText = screen.getByRole('alert').textContent ?? '';
      expect(alertText).not.toContain('sk-super-secret-value');
      expect(alertText).not.toContain('provider_');
    }

    expect(onSelect).not.toHaveBeenCalled();
    expect(state.saveProvider).toHaveBeenCalledTimes(cases.length);
  });

  it('tests a saved profile on demand, loads searchable models, and reports friendly test failures', async () => {
    state.profiles = [P1];
    render(<ProviderEditor ru={false} selectedId="p1" onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit selected' }));

    expect(state.listProviderModels).not.toHaveBeenCalled();
    const testButton = screen.getByRole('button', { name: 'Test connection' });
    expect(testButton.hasAttribute('disabled')).toBe(false);
    expect(screen.getByText('The test requests GET /models with the saved settings.')).toBeTruthy();

    state.listProviderModels.mockResolvedValueOnce([' model-a ', 'model-b', 'model-a']);
    fireEvent.click(testButton);
    await waitFor(() => expect(state.listProviderModels).toHaveBeenCalledWith('p1'));
    expect(await screen.findByText('Connection works. 2 models available.')).toBeTruthy();
    expect(datalistValues()).toEqual(['model-a', 'model-b']);

    state.listProviderModels.mockRejectedValueOnce(
      new Error('401 Unauthorized: bad key sk-secret-test-key'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('The provider rejected the API key.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('sk-secret-test-key');
    expect(datalistValues()).toEqual([]);

    state.listProviderModels.mockRejectedValueOnce(new Error('request timed out'));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('The provider did not respond in time.')).toBeTruthy();

    state.listProviderModels.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(
      await screen.findByText('Connection test failed. Check the Base URL and API key.'),
    ).toBeTruthy();

    fireEvent.change(field(/^Base URL/), { target: { value: 'https://other.example.com/v1' } });
    expect(
      screen.getByRole('button', { name: 'Test connection' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByText('Save your changes before testing the connection.')).toBeTruthy();
  });

  it('deletes only after confirmation, calls onSelect(null), and keeps the form on delete failure', async () => {
    const onSelect = vi.fn();
    state.profiles = [P1];
    state.deleteProvider.mockResolvedValueOnce(undefined);

    render(<ProviderEditor ru={false} selectedId="p1" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit selected' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText(/Delete "Local"\?/)).toBeTruthy();
    expect(state.deleteProvider).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByText(/Delete "Local"\?/)).toBeNull();
    expect(state.deleteProvider).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(null));
    expect(state.deleteProvider).toHaveBeenCalledWith('p1');
    expect(screen.queryByLabelText(/^Name/)).toBeNull();

    state.deleteProvider.mockRejectedValueOnce('provider_storage');
    fireEvent.click(screen.getByRole('button', { name: 'Edit selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Could not delete the provider. Try again.')).toBeTruthy();
    expect(state.deleteProvider).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText(/^Name/)).toBeTruthy();
  });

  it('shows RU copy, maps RU errors, and disables actions while providers load or fail', () => {
    state.profiles = [P1];
    state.error = 'provider_storage';
    const view = render(<ProviderEditor ru selectedId="p1" onSelect={vi.fn()} />);

    expect(screen.getByRole('alert').textContent).toContain(
      'Не удалось сохранить провайдера',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Добавить провайдера' }));
    expect(field(/^Название/)).toBeTruthy();
    expect(field(/^Base URL/)).toBeTruthy();
    expect(field(/^API-ключ/).type).toBe('password');
    expect(field(/^Модель по умолчанию/)).toBeTruthy();

    fireEvent.change(field(/^Base URL/), { target: { value: 'http://example.com/v1' } });
    expect(screen.getByText(/Небезопасное соединение/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(screen.getByText('Введите название провайдера.')).toBeTruthy();
    expect(
      screen
        .getAllByRole('alert')
        .some((node) => node.textContent?.includes('Не удалось сохранить провайдера')),
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Проверить подключение' }).hasAttribute('disabled'),
    ).toBe(true);

    view.unmount();
    state.profiles = [];
    state.error = '';
    state.loading = true;
    render(<ProviderEditor ru selectedId="" onSelect={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: 'Добавить провайдера' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Изменить выбранного' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByText('Загрузка провайдеров...')).toBeTruthy();
  });
});
