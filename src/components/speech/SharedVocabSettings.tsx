import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Plus, X, Pencil, ArrowRight } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { listVocab, saveVocab, deleteVocab, type VocabRecord } from '../../services/interview/history';

export interface SharedVocabSettingsProps {
  disabled?: boolean;
}

const inputClass =
  'flex-1 min-w-0 px-3 py-2 rounded-[8px] border text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed';

export const SharedVocabSettings: React.FC<SharedVocabSettingsProps> = ({ disabled = false }) => {
  const t = I18nService.t();
  const [records, setRecords] = useState<VocabRecord[]>([]);
  const [failed, setFailed] = useState(false);
  const [wrong, setWrong] = useState('');
  const [right, setRight] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  const reload = useCallback(() => {
    if (!isTauri()) return;
    return listVocab(invoke).then((entries) => {
      setRecords(Array.isArray(entries) ? entries : []);
      setFailed(false);
    }, () => setFailed(true));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const commit = async () => {
    const nextWrong = wrong.trim();
    const nextRight = right.trim();
    if (!nextWrong || !nextRight || !isTauri()) return;
    try {
      await saveVocab(invoke, nextWrong, nextRight, editingId);
    } catch {
      setFailed(true);
      return;
    }
    setWrong('');
    setRight('');
    setEditingId(null);
    await reload();
  };

  const commitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    }
  };

  const edit = (record: VocabRecord) => {
    setEditingId(record.id);
    setWrong(record.wrong);
    setRight(record.right);
  };

  const remove = async (record: VocabRecord) => {
    if (!isTauri()) return;
    try {
      await deleteVocab(invoke, record.id);
    } catch {
      setFailed(true);
      return;
    }
    if (editingId === record.id) {
      setEditingId(null);
      setWrong('');
      setRight('');
    }
    await reload();
  };

  return (
    <div data-testid="shared-vocab-settings" className="space-y-3">
      {failed && <div role="alert">{I18nService.getLang() === 'ru' ? 'Не удалось обновить словарь' : 'Could not update dictionary'}</div>}
      <div className="flex flex-col gap-0.5">
        <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
          {t.settingsSpeechSharedVocab}
        </div>
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.settingsSpeechSharedVocabHint}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          data-testid="shared-vocab-wrong-input"
          aria-label={t.settingsSpeechVocabWrong}
          value={wrong}
          onChange={(e) => setWrong(e.target.value)}
          onKeyDown={commitOnEnter}
          placeholder={t.settingsSpeechVocabWrong}
          disabled={disabled}
          className={inputClass}
          style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
        />
        <ArrowRight className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <input
          type="text"
          data-testid="shared-vocab-right-input"
          aria-label={t.settingsSpeechVocabRight}
          value={right}
          onChange={(e) => setRight(e.target.value)}
          onKeyDown={commitOnEnter}
          placeholder={t.settingsSpeechVocabRight}
          disabled={disabled}
          className={inputClass}
          style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
        />
        <button
          type="button"
          data-testid="shared-vocab-add"
          onClick={() => void commit()}
          disabled={disabled || !wrong.trim() || !right.trim()}
          className="flex items-center gap-1.5 px-3 py-2 rounded-[8px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t.speechAdd}</span>
        </button>
      </div>

      {records.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="shared-vocab-list">
          {records.map((record) => (
            <span
              key={record.id}
              data-testid={`shared-vocab-row-${record.id}`}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs border"
              style={{
                backgroundColor: 'var(--elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <span>{record.wrong}</span>
              <ArrowRight className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />
              <span>{record.right}</span>
              <button
                type="button"
                aria-label={`${t.settingsSpeechSharedVocab}: ${record.wrong}`}
                data-testid={`shared-vocab-edit-${record.id}`}
                disabled={disabled}
                onClick={() => edit(record)}
                className="hover:text-[var(--accent)] transition-colors cursor-pointer disabled:opacity-40"
              >
                <Pencil className="w-3 h-3" />
              </button>
              <button
                type="button"
                aria-label={`${t.speechClear}: ${record.wrong}`}
                data-testid={`shared-vocab-remove-${record.id}`}
                disabled={disabled}
                onClick={() => void remove(record)}
                className="hover:text-red-400 transition-colors cursor-pointer disabled:opacity-40"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export default SharedVocabSettings;
