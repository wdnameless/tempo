import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';

export interface ProviderProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
}

const activeKey = 'tempo_chat_provider_id';
const listeners = new Set<() => void>();
let state = { profiles: [] as ProviderProfile[], error: '', loading: false };
let revision = 0;

function publish(profiles: ProviderProfile[], error = '', loading = false) {
  state = { profiles, error, loading };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export async function initializeProviders() {
  if (!isTauri()) return;
  const request = ++revision;
  publish(state.profiles, '', true);
  try {
    const profiles = await invoke<ProviderProfile[]>('providers_list');
    if (revision === request) publish(profiles);
  } catch {
    if (revision === request) publish([], 'provider_storage');
  }
}

export function useProviders() {
  return useSyncExternalStore(subscribe, () => state);
}

function selected() {
  const id = localStorage.getItem(activeKey);
  return id ? state.profiles.find((item) => item.id === id) : undefined;
}

export function useAIProvider() {
  return useSyncExternalStore(subscribe, selected);
}

export function getAIProvider() {
  const profile = selected();
  if (!profile && localStorage.getItem(activeKey)) throw new Error('provider_not_found');
  return profile;
}

export function setAIProvider(id: string) {
  if (id && !state.profiles.some((item) => item.id === id)) throw new Error('provider_not_found');
  if (id) localStorage.setItem(activeKey, id);
  else localStorage.removeItem(activeKey);
  publish(state.profiles);
}

export async function saveProvider(profile: ProviderProfile, key: string) {
  if (!isTauri()) throw new Error('desktop_required');
  const saved = await invoke<ProviderProfile>('provider_save', { profile, key });
  revision++;
  const profiles = state.profiles.filter((entry) => entry.id !== saved.id);
  publish([...profiles, saved]);
  return saved;
}

export async function deleteProvider(id: string) {
  await invoke('provider_delete', { id });
  revision++;
  if (localStorage.getItem(activeKey) === id) localStorage.removeItem(activeKey);
  publish(state.profiles.filter((item) => item.id !== id));
}

export function listProviderModels(id: string) {
  return invoke<string[]>('ai_list_models', { baseUrl: '', providerId: id });
}
