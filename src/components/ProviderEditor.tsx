import React, { useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { Badge, Button, Card, Field, Input } from './ui';
import { ModelPicker } from './ModelPicker';
import {
  buildModelLatencies,
  mergeModelLatencies,
  pickBenchmarkModels,
  probeProviderModels,
  type ModelLatency,
} from '../services/modelSpeed';
import {
  deleteProvider,
  listProviderModels,
  saveProvider,
  useProviders,
  type ProviderProfile,
} from '../services/providers';

export interface ProviderEditorProps {
  ru: boolean;
  selectedId: string;
  onSelect: (profile: ProviderProfile | null) => void;
}

interface Copy {
  add: string;
  editSelected: string;
  createTitle: string;
  editTitle: string;
  close: string;
  name: string;
  namePlaceholder: string;
  baseUrl: string;
  baseUrlPlaceholder: string;
  key: string;
  keyPlaceholderNew: string;
  keyPlaceholderEdit: string;
  keyHintNew: string;
  keyHintEdit: string;
  model: string;
  modelPlaceholder: string;
  modelHint: string;
  save: string;
  saving: string;
  test: string;
  testing: string;
  cancel: string;
  delete: string;
  deleting: string;
  keep: string;
  deleteConfirm: (name: string) => string;
  savedNotice: string;
  httpWarning: string;
  testNeedsSave: string;
  testNeedsSaveChanges: string;
  testHint: string;
  validationName: string;
  validationUrl: string;
  validationKeyNew: string;
  validationKeyChangedUrl: string;
  validationAutoModel: string;
  testOk: (count: number) => string;
  modelsEmpty: string;
  modelsLoaded: (count: number) => string;
  loadingProviders: string;
  errUrl: string;
  errKey: string;
  errInvalid: string;
  errNotFound: string;
  errStorage: string;
  errDelete: string;
  errLimit: string;
  errTestAuth: string;
  errTestNotFound: string;
  errTestTimeout: string;
  errTestNetwork: string;
  errTestGeneric: string;
  errGeneric: string;
}

const EN: Copy = {
  add: 'Add provider',
  editSelected: 'Edit selected',
  createTitle: 'New provider',
  editTitle: 'Edit provider',
  close: 'Close',
  name: 'Name',
  namePlaceholder: 'My OpenAI',
  baseUrl: 'Base URL',
  baseUrlPlaceholder: 'https://api.openai.com/v1',
  key: 'API key',
  keyPlaceholderNew: 'sk-...',
  keyPlaceholderEdit: 'Leave blank to keep the saved key',
  keyHintNew: 'Stored in the system keyring and never shown again.',
  keyHintEdit: 'The saved key is never shown. Enter a new one only to replace it.',
  model: 'Default model',
  modelPlaceholder: 'gpt-4o-mini',
  modelHint: 'Type to search loaded models or enter any model id.',
  save: 'Save',
  saving: 'Saving...',
  test: 'Test connection',
  testing: 'Testing...',
  cancel: 'Cancel',
  delete: 'Delete',
  deleting: 'Deleting...',
  keep: 'Keep',
  deleteConfirm: (name) => `Delete "${name}"? The saved key and settings will be removed.`,
  savedNotice: 'Saved.',
  httpWarning:
    'Insecure connection: HTTP sends your API key unencrypted. Use HTTPS, or HTTP only for localhost, 127.0.0.1, or ::1.',
  testNeedsSave: 'Save the provider before testing the connection.',
  testNeedsSaveChanges: 'Save your changes before testing the connection.',
  testHint: 'The test requests GET /models with the saved settings.',
  validationName: 'Enter a provider name.',
  validationUrl: 'Enter a Base URL.',
  validationKeyNew: 'Enter an API key.',
  validationKeyChangedUrl: 'Changing the Base URL requires re-entering the API key.',
  validationAutoModel: 'auto is not a model id. Enter an explicit model id.',
  testOk: (count) => `Connection works. ${count} model${count === 1 ? '' : 's'} available.`,
  modelsEmpty: 'Connected, but the provider returned no models. Enter the model id manually.',
  modelsLoaded: (count) =>
    `${count} model${count === 1 ? '' : 's'} loaded. Search them in Default model or keep typing.`,
  loadingProviders: 'Loading providers...',
  errUrl: 'Base URL must use HTTPS. HTTP is allowed only for localhost, 127.0.0.1, or ::1.',
  errKey: 'API key is required. Changing the Base URL requires re-entering the key.',
  errInvalid: 'Provider settings are invalid. Check the name, Base URL, and model id.',
  errNotFound: 'That provider no longer exists.',
  errStorage: 'Could not save the provider. Check disk access and try again.',
  errDelete: 'Could not delete the provider. Try again.',
  errLimit: 'You reached the provider limit. Delete one before adding another.',
  errTestAuth: 'The provider rejected the API key.',
  errTestNotFound: 'The provider or /models endpoint was not found.',
  errTestTimeout: 'The provider did not respond in time.',
  errTestNetwork: 'Could not reach the provider. Check the Base URL and connection.',
  errTestGeneric: 'Connection test failed. Check the Base URL and API key.',
  errGeneric: 'Could not save the provider. Check the Base URL and API key.',
};

const RU: Copy = {
  add: 'Добавить провайдера',
  editSelected: 'Изменить выбранного',
  createTitle: 'Новый провайдер',
  editTitle: 'Изменить провайдера',
  close: 'Закрыть',
  name: 'Название',
  namePlaceholder: 'Мой OpenAI',
  baseUrl: 'Base URL',
  baseUrlPlaceholder: 'https://api.openai.com/v1',
  key: 'API-ключ',
  keyPlaceholderNew: 'sk-...',
  keyPlaceholderEdit: 'Оставьте пустым, чтобы сохранить текущий ключ',
  keyHintNew: 'Хранится в системном хранилище ключей и больше не показывается.',
  keyHintEdit: 'Сохранённый ключ не отображается. Введите новый, только чтобы заменить его.',
  model: 'Модель по умолчанию',
  modelPlaceholder: 'gpt-4o-mini',
  modelHint: 'Начните вводить, чтобы найти загруженные модели, или укажите id вручную.',
  save: 'Сохранить',
  saving: 'Сохранение...',
  test: 'Проверить подключение',
  testing: 'Проверка...',
  cancel: 'Отмена',
  delete: 'Удалить',
  deleting: 'Удаление...',
  keep: 'Оставить',
  deleteConfirm: (name) => `Удалить «${name}»? Сохранённый ключ и настройки будут удалены.`,
  savedNotice: 'Сохранено.',
  httpWarning:
    'Небезопасное соединение: по HTTP API-ключ передаётся без шифрования. Используйте HTTPS, а HTTP - только для localhost, 127.0.0.1 или ::1.',
  testNeedsSave: 'Сохраните провайдера, чтобы проверить подключение.',
  testNeedsSaveChanges: 'Сохраните изменения, чтобы проверить подключение.',
  testHint: 'Проверка запрашивает GET /models с сохранёнными настройками.',
  validationName: 'Введите название провайдера.',
  validationUrl: 'Введите Base URL.',
  validationKeyNew: 'Введите API-ключ.',
  validationKeyChangedUrl: 'При смене Base URL нужно заново ввести API-ключ.',
  validationAutoModel: 'auto не является id модели. Укажите конкретный id модели.',
  testOk: (count) => `Подключение работает. Доступно моделей: ${count}.`,
  modelsEmpty: 'Подключение установлено, но провайдер не вернул моделей. Укажите id модели вручную.',
  modelsLoaded: (count) =>
    `Загружено моделей: ${count}. Найдите нужную в поле «Модель по умолчанию» или введите id вручную.`,
  loadingProviders: 'Загрузка провайдеров...',
  errUrl: 'Base URL должен использовать HTTPS. HTTP допустим только для localhost, 127.0.0.1 или ::1.',
  errKey: 'Нужен API-ключ. При смене Base URL введите ключ заново.',
  errInvalid: 'Настройки провайдера некорректны. Проверьте название, Base URL и id модели.',
  errNotFound: 'Провайдер больше не существует.',
  errStorage: 'Не удалось сохранить провайдера. Проверьте доступ к диску и повторите.',
  errDelete: 'Не удалось удалить провайдера. Повторите попытку.',
  errLimit: 'Достигнут лимит провайдеров. Удалите одного, чтобы добавить нового.',
  errTestAuth: 'Провайдер отклонил API-ключ.',
  errTestNotFound: 'Провайдер или endpoint /models не найден.',
  errTestTimeout: 'Провайдер не ответил вовремя.',
  errTestNetwork: 'Не удалось подключиться к провайдеру. Проверьте Base URL и соединение.',
  errTestGeneric: 'Проверка подключения не удалась. Проверьте Base URL и API-ключ.',
  errGeneric: 'Не удалось сохранить провайдера. Проверьте Base URL и API-ключ.',
};

interface SavedSnapshot {
  name: string;
  baseUrl: string;
  model: string;
}

type ErrorContext = 'save' | 'delete' | 'test' | 'load';

function rawErrorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return '';
}

function mapError(err: unknown, copy: Copy, context: ErrorContext): string {
  const raw = rawErrorMessage(err);
  const lower = raw.toLowerCase();

  if (raw.includes('provider_url_invalid')) return copy.errUrl;
  if (raw.includes('provider_key_required')) return copy.errKey;
  if (raw.includes('provider_not_found')) return copy.errNotFound;
  if (raw.includes('provider_limit')) return copy.errLimit;
  if (raw.includes('provider_storage')) {
    return context === 'delete' ? copy.errDelete : copy.errStorage;
  }
  if (raw.includes('provider_invalid')) return copy.errInvalid;

  if (/401|403|unauthor|forbidden|incorrect.*key|invalid.*key|key.*invalid/.test(lower)) {
    return copy.errTestAuth;
  }
  if (/404|not found|no such|endpoint/.test(lower)) return copy.errTestNotFound;
  if (/timeout|timed out|deadline/.test(lower)) return copy.errTestTimeout;
  if (/key|credential|secret|token/.test(lower)) return copy.errKey;
  if (/url|scheme|https|loopback|unsafe/.test(lower)) return copy.errUrl;
  if (/model|auto/.test(lower)) return copy.errInvalid;
  if (/network|fetch|connect|dns|unreachable|offline/.test(lower)) return copy.errTestNetwork;

  if (context === 'test') return copy.errTestGeneric;
  if (context === 'delete') return copy.errDelete;
  if (context === 'load') return copy.errStorage;
  return copy.errGeneric;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(host);
}

function isInsecureBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:') return false;
    return !isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function ProviderEditor({
  ru,
  selectedId,
  onSelect,
}: ProviderEditorProps): React.ReactElement {
  const copy = ru ? RU : EN;
  const modelListId = useId();
  const modelInputId = `${modelListId}-input`;
  const { profiles, error, loading } = useProviders();
  const selected = profiles.find((profile) => profile.id === selectedId);

  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [saved, setSaved] = useState<SavedSnapshot | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelLatencies, setModelLatencies] = useState<ModelLatency[]>([]);
  const [probingModels, setProbingModels] = useState(false);
  const probeRequest = useRef(0);
  const [testResult, setTestResult] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const resetFields = () => {
    setEditingId('');
    setName('');
    setBaseUrl('');
    setKey('');
    setModel('');
    setSaved(null);
    setSavedNotice(false);
    setFormError(null);
    setModels([]);
    setModelLatencies([]);
    setProbingModels(false);
    probeRequest.current += 1;
    setTestResult(null);
    setConfirmDelete(false);
  };

  const closeForm = () => {
    resetFields();
    setOpen(false);
  };

  const openCreate = () => {
    resetFields();
    setOpen(true);
  };

  const openEditSelected = () => {
    if (!selected) return;
    resetFields();
    setEditingId(selected.id);
    setName(selected.name);
    setBaseUrl(selected.baseUrl);
    setModel(selected.model);
    setSaved({ name: selected.name, baseUrl: selected.baseUrl, model: selected.model });
    setOpen(true);
  };

  const dirty =
    saved === null ||
    name.trim() !== saved.name ||
    baseUrl.trim() !== saved.baseUrl ||
    model.trim() !== saved.model ||
    key.trim().length > 0;

  const canTest =
    Boolean(editingId) &&
    saved !== null &&
    !dirty &&
    !saving &&
    !testing &&
    !deleting;

  const persist = async () => {
    if (saving || deleting) return;
    const trimmedName = name.trim();
    const trimmedUrl = baseUrl.trim();
    const trimmedModel = model.trim();
    const trimmedKey = key.trim();

    if (!trimmedName) {
      setFormError(copy.validationName);
      return;
    }
    if (!trimmedUrl) {
      setFormError(copy.validationUrl);
      return;
    }
    if (saved) {
      if (trimmedUrl !== saved.baseUrl && trimmedKey.length === 0) {
        setFormError(copy.validationKeyChangedUrl);
        return;
      }
    } else if (trimmedKey.length === 0) {
      setFormError(copy.validationKeyNew);
      return;
    }
    if (trimmedModel.toLowerCase() === 'auto') {
      setFormError(copy.validationAutoModel);
      return;
    }

    setFormError(null);
    setSavedNotice(false);
    setSaving(true);
    try {
      const profile = await saveProvider(
        { id: editingId, name: trimmedName, baseUrl: trimmedUrl, model: trimmedModel },
        trimmedKey,
      );
      setEditingId(profile.id);
      setSaved({ name: profile.name, baseUrl: profile.baseUrl, model: profile.model });
      setName(profile.name);
      setBaseUrl(profile.baseUrl);
      setModel(profile.model);
      setKey('');
      setModels([]);
      setModelLatencies([]);
      setProbingModels(false);
      probeRequest.current += 1;
      setTestResult(null);
      setConfirmDelete(false);
      setSavedNotice(true);
      onSelect(profile);
    } catch (err) {
      setFormError(mapError(err, copy, 'save'));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void persist();
  };

  const handleTest = async () => {
    if (!canTest || !editingId) return;
    setTesting(true);
    setTestResult(null);
    try {
      const fetched = await listProviderModels(editingId);
      const ids = Array.from(
        new Set(
          (Array.isArray(fetched) ? fetched : [])
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => item.length > 0),
        ),
      );
      setModels(ids);
      setModelLatencies(buildModelLatencies(ids));
      setTestResult({
        tone: 'success',
        text: ids.length > 0 ? copy.testOk(ids.length) : copy.modelsEmpty,
      });
      const requestId = ++probeRequest.current;
      const candidates = pickBenchmarkModels(ids, model);
      if (candidates.length > 0) {
        setProbingModels(true);
        void probeProviderModels(editingId, candidates)
          .then((measured) => {
            if (probeRequest.current !== requestId) return;
            setModelLatencies((previous) =>
              mergeModelLatencies(
                previous.length > 0 ? previous : buildModelLatencies(ids),
                measured,
              ),
            );
          })
          .catch(() => {})
          .finally(() => {
            if (probeRequest.current === requestId) setProbingModels(false);
          });
      }
    } catch (err) {
      setModels([]);
      setModelLatencies([]);
      setProbingModels(false);
      probeRequest.current += 1;
      setTestResult({ tone: 'danger', text: mapError(err, copy, 'test') });
    } finally {
      setTesting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingId || deleting) return;
    setDeleting(true);
    setFormError(null);
    try {
      await deleteProvider(editingId);
      onSelect(null);
      closeForm();
    } catch (err) {
      setFormError(mapError(err, copy, 'delete'));
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const insecureUrl = isInsecureBaseUrl(baseUrl);
  const deleteTargetName = saved?.name ?? name.trim();
  const testHint = testing
    ? null
    : saved === null
      ? copy.testNeedsSave
      : dirty
        ? copy.testNeedsSaveChanges
        : copy.testHint;

  return (
    <div className="flex w-full flex-col gap-2" data-testid="provider-editor">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={openCreate} disabled={loading}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {copy.add}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={openEditSelected}
          disabled={loading || !selected}
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          {copy.editSelected}
        </Button>
        {loading && (
          <span className="text-meta text-[var(--text-muted)]" role="status">
            {copy.loadingProviders}
          </span>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-meta text-[var(--danger-text)]"
        >
          {mapError(error, copy, 'load')}
        </div>
      )}

      {open && (
        <Card variant="surface" padding="sm" className="w-full">
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <KeyRound
                  className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
                <h4 className="truncate text-copy font-medium text-[var(--text)]">
                  {saved === null ? copy.createTitle : copy.editTitle}
                </h4>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={closeForm}
                aria-label={copy.close}
                disabled={saving || deleting}
                className="px-2"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={copy.name} required>
                <Input
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    setSavedNotice(false);
                    setFormError(null);
                  }}
                  placeholder={copy.namePlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving || deleting}
                />
              </Field>
              <Field label={copy.baseUrl} required>
                <Input
                  value={baseUrl}
                  onChange={(event) => {
                    setBaseUrl(event.target.value);
                    setSavedNotice(false);
                    setFormError(null);
                    setTestResult(null);
                  }}
                  placeholder={copy.baseUrlPlaceholder}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving || deleting}
                />
              </Field>
              <Field
                label={copy.key}
                required={saved === null}
                description={saved === null ? copy.keyHintNew : copy.keyHintEdit}
              >
                <Input
                  type="password"
                  value={key}
                  onChange={(event) => {
                    setKey(event.target.value);
                    setSavedNotice(false);
                    setFormError(null);
                    setTestResult(null);
                  }}
                  placeholder={
                    saved === null ? copy.keyPlaceholderNew : copy.keyPlaceholderEdit
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={saving || deleting}
                />
              </Field>
              <Field
                id={modelInputId}
                label={copy.model}
                description={models.length > 0 ? copy.modelsLoaded(models.length) : copy.modelHint}
              >
                <Input
                  id={modelInputId}
                  value={model}
                  onChange={(event) => {
                    setModel(event.target.value);
                    setSavedNotice(false);
                    setFormError(null);
                  }}
                  list={modelListId}
                  placeholder={copy.modelPlaceholder}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving || deleting}
                />
                <datalist id={modelListId}>
                  {models.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </Field>
            </div>

            {modelLatencies.length > 0 && (
              <ModelPicker
                ru={ru}
                models={modelLatencies}
                value={model}
                probing={probingModels}
                testIdSelect="provider-model-select"
                label={ru ? 'Найденные модели' : 'Discovered models'}
                onChange={(id) => {
                  setModel(id);
                  setSavedNotice(false);
                  setFormError(null);
                }}
              />
            )}

            {insecureUrl && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3 py-2 text-meta text-[var(--warning)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{copy.httpWarning}</span>
              </div>
            )}

            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-meta text-[var(--danger-text)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}

            {testResult && (
              <div
                role="status"
                className={`flex items-start gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-meta ${
                  testResult.tone === 'success'
                    ? 'border-[var(--success-border)] bg-[var(--success-soft)] text-[var(--success)]'
                    : 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger-text)]'
                }`}
              >
                {testResult.tone === 'success' ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{testResult.text}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" variant="primary" disabled={saving || deleting}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {saving ? copy.saving : copy.save}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleTest()}
                  disabled={!canTest}
                >
                  {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {testing ? copy.testing : copy.test}
                </Button>
                {savedNotice && <Badge tone="success">{copy.savedNotice}</Badge>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={closeForm}
                  disabled={saving || deleting}
                >
                  {copy.cancel}
                </Button>
                {saved !== null && !confirmDelete && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => setConfirmDelete(true)}
                    disabled={saving || testing || deleting}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {copy.delete}
                  </Button>
                )}
              </div>
            </div>

            {testHint && (
              <p className="text-meta leading-normal text-[var(--text-muted)]">{testHint}</p>
            )}

            {confirmDelete && saved !== null && (
              <div
                role="group"
                aria-label={copy.delete}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2"
              >
                <span className="text-meta text-[var(--danger-text)]">
                  {copy.deleteConfirm(deleteTargetName)}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setConfirmDelete(false)}
                    disabled={deleting}
                  >
                    {copy.keep}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void handleDelete()}
                    disabled={deleting}
                  >
                    {deleting && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    {deleting ? copy.deleting : copy.delete}
                  </Button>
                </div>
              </div>
            )}
          </form>
        </Card>
      )}
    </div>
  );
}
