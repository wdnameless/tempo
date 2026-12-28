import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { deleteProvider, getAIProvider, initializeProviders, listProviderModels, saveProvider, setAIProvider } from '../providers';
import { coachHint, coachPreference, coachRoute } from '../interview/coach';

vi.mock('../platform', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }));
const profile = { id: 'one', name: 'Local', baseUrl: 'http://localhost:9000/v1', model: 'auto:chat' };
const call = vi.mocked(invoke);

afterEach(() => {
  setAIProvider('');
  localStorage.removeItem(coachPreference);
  call.mockReset();
});

it('separates chat selection from interview choice and never stores the profile key in browser storage', async () => {
  call.mockResolvedValueOnce([profile]);
  await initializeProviders();
  localStorage.setItem(coachPreference, 'profile:two:vendor/model:free');
  setAIProvider(profile.id);
  expect(getAIProvider()).toEqual(profile);
  call.mockResolvedValueOnce({ ...profile, model: 'new-model' });
  await saveProvider({ ...profile, model: 'new-model' }, 'test-private-credential');
  expect(getAIProvider()?.model).toBe('new-model');
  expect(JSON.stringify(localStorage)).not.toContain('test-private-credential');
  const choice = localStorage.getItem(coachPreference) ?? '';
  expect(coachRoute(choice)).toEqual({ providerId: 'two', model: 'vendor/model:free' });
  call.mockResolvedValueOnce('response');
  await coachHint(choice, 'ru', '', 'Вопрос', '', vi.fn());
  expect(call).toHaveBeenLastCalledWith('interview_coach_hint', expect.objectContaining({ providerId: 'two', model: 'vendor/model:free' }));
  call.mockResolvedValueOnce(['new-model']);
  expect(await listProviderModels('one')).toEqual(['new-model']);
  expect(call).toHaveBeenLastCalledWith('ai_list_models', { baseUrl: '', providerId: 'one' });
  await deleteProvider('one');
  expect(getAIProvider()).toBeUndefined();
  expect(localStorage.getItem(coachPreference)).toBe(choice);
});

it('refuses to fall back to another credential when profile storage is unavailable', async () => {
  call.mockResolvedValueOnce([profile]);
  await initializeProviders();
  setAIProvider('one');
  call.mockRejectedValueOnce('storage unavailable');
  await initializeProviders();
  expect(() => getAIProvider()).toThrow('provider_not_found');
});

it('does not call an ambiguous or incomplete route', async () => {
  for (const route of ['profile:one:auto', 'profile:one:', 'profile::auto:chat']) {
    await expect(coachHint(route, 'ru', '', 'question', '', vi.fn())).rejects.toThrow('provider_invalid');
  }
  expect(call).not.toHaveBeenCalled();
});
