import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { FolderKanban, Plus, Trash2, Edit2, Check } from 'lucide-react';
import { I18nService } from '../services/i18n';
import { Card, Field } from './ui';
import {
  type ProjectRow,
  type ClientRow,
  listProjects,
  addProject,
  updateProject,
  deleteProject,
  listClients,
  addClient,
} from '../services/billing';

export interface BillingProjectsProps {
  className?: string;
  onProjectChange?: () => void;
}

export const BillingProjects: React.FC<BillingProjectsProps> = ({
  className = '',
  onProjectChange,
}) => {
  const t = I18nService.t();
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Form states
  const [name, setName] = useState('');
  const [clientName, setClientName] = useState('');
  const [rate, setRate] = useState('');
  const [currency, setCurrency] = useState('EUR');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadData = useCallback(async () => {
    try {
      const [projList, clientList] = await Promise.all([listProjects(), listClients()]);
      setProjects(projList || []);
      setClients(clientList || []);
    } catch (err) {
      console.error('Failed to load projects/clients:', err);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const fetchItems = async () => {
      try {
        const [projList, clientList] = await Promise.all([listProjects(), listClients()]);
        if (active) {
          setProjects(projList || []);
          setClients(clientList || []);
        }
      } catch (err) {
        console.error('Failed to load projects/clients:', err);
      }
    };
    void fetchItems();
    return () => {
      active = false;
    };
  }, []);

  const clientMap = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  const handleStartCreate = () => {
    setEditingId('new');
    setName('');
    setClientName('');
    setRate('');
    setCurrency('EUR');
    setError(null);
  };

  const handleStartEdit = (p: ProjectRow) => {
    setEditingId(p.id);
    setName(p.name);
    const existingClient = p.client_id ? clientMap.get(p.client_id) : null;
    setClientName(existingClient?.name || '');
    setRate((p.rate_cents / 100).toString());
    setCurrency(p.currency || 'EUR');
    setError(null);
  };

  const handleCancel = () => {
    setEditingId(null);
    setError(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(t.billingProjectPlaceholder);
      return;
    }

    setSaving(true);
    setError(null);

    try {
      let resolvedClientId: string | null = null;
      if (clientName.trim()) {
        const existingClient = clients.find(
          (c) => c.name.toLowerCase() === clientName.trim().toLowerCase()
        );
        if (existingClient) {
          resolvedClientId = existingClient.id;
        } else {
          const created = await addClient({ name: clientName.trim() });
          resolvedClientId = created.id;
        }
      }

      const rateVal = parseFloat(rate);
      const rateCents = isNaN(rateVal) ? 0 : Math.max(0, Math.round(rateVal * 100));
      const curr = (currency || 'EUR').trim().toUpperCase() || 'EUR';

      if (editingId === 'new') {
        await addProject({
          name: name.trim(),
          clientId: resolvedClientId,
          rateCents,
          currency: curr,
        });
      } else if (editingId) {
        await updateProject(editingId, {
          name: name.trim(),
          clientId: resolvedClientId,
          rateCents,
          currency: curr,
        });
      }

      await loadData();
      setEditingId(null);
      if (onProjectChange) {
        onProjectChange();
      }
    } catch (err) {
      console.error('Failed to save project:', err);
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm(t.billingConfirmDeleteProject)) return;
    try {
      await deleteProject(id);
      await loadData();
      if (onProjectChange) {
        onProjectChange();
      }
    } catch (err) {
      console.error('Failed to delete project:', err);
    }
  };

  return (
    <div data-testid="billing-projects-card" className={className}>
      <Card variant="surface" padding="md" className="space-y-3.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FolderKanban size={15} className="text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text)]">
            {t.billingProjectsTitle}
          </span>
        </div>

        {editingId === null && (
          <button
            type="button"
            data-testid="billing-add-project-button"
            onClick={handleStartCreate}
            className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--surface)] transition-colors"
          >
            <Plus size={13} className="text-[var(--accent)]" />
            <span>{t.billingAddProject}</span>
          </button>
        )}
      </div>

      {editingId !== null && (
        <form
          data-testid="billing-project-form"
          onSubmit={handleSave}
          className="space-y-3 p-3 bg-[var(--elevated)] rounded-lg border border-[var(--border)]"
        >
          {error && (
            <div className="p-2 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
              {error}
            </div>
          )}

          <Field label={t.billingProjectName} required className="text-xs">
            <input
              type="text"
              data-testid="project-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.billingProjectPlaceholder}
              className="w-full px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
              autoFocus
            />
          </Field>

          <Field label={t.billingClient} className="text-xs">
            <input
              type="text"
              data-testid="project-client-input"
              list="billing-clients-datalist"
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              placeholder={t.billingClientPlaceholder}
              className="w-full px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
            />
            <datalist id="billing-clients-datalist">
              {clients.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t.billingRatePerHour} className="text-xs">
              <input
                type="number"
                step="any"
                min="0"
                data-testid="project-rate-input"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                placeholder="100"
                className="w-full px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
              />
            </Field>

            <Field label={t.billingCurrency} className="text-xs">
              <select
                data-testid="project-currency-input"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-[var(--surface)] border border-[var(--border)] rounded text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="EUR">EUR</option>
                <option value="USD">USD</option>
                <option value="RUB">RUB</option>
                <option value="GBP">GBP</option>
              </select>
            </Field>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              data-testid="project-cancel-button"
              onClick={handleCancel}
              className="px-2.5 py-1 text-xs rounded border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] transition-colors"
            >
              {t.billingCancel}
            </button>
            <button
              type="submit"
              data-testid="project-save-button"
              disabled={saving}
              className="flex items-center gap-1 px-3 py-1 text-xs font-medium rounded bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)] hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              <Check size={13} />
              <span>{t.billingSave}</span>
            </button>
          </div>
        </form>
      )}

      {editingId === null && projects.length === 0 && (
        <div
          data-testid="billing-no-projects"
          className="text-center py-4 text-xs text-[var(--text-muted)]"
        >
          {t.billingNoProjects}
        </div>
      )}

      {projects.length > 0 && (
        <div data-testid="billing-projects-list" className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border)] text-[var(--text-muted)] text-[11px]">
                <th className="py-1.5 px-2 font-medium">{t.billingProject}</th>
                <th className="py-1.5 px-2 font-medium">{t.billingClient}</th>
                <th className="py-1.5 px-2 font-medium text-right">{t.billingRate}</th>
                <th className="py-1.5 px-2 font-medium">{t.billingCurrency}</th>
                <th className="py-1.5 px-2 font-medium text-right">{t.billingActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]/40">
              {projects.map((p) => {
                const client = p.client_id ? clientMap.get(p.client_id) : null;
                const rateDisplay = (p.rate_cents / 100).toFixed(2);
                return (
                  <tr
                    key={p.id}
                    data-testid={`project-row-${p.id}`}
                    className="hover:bg-[var(--elevated)]/50 transition-colors"
                  >
                    <td className="py-2 px-2 font-medium text-[var(--text)]">{p.name}</td>
                    <td className="py-2 px-2 text-[var(--text-muted)]">{client?.name || '-'}</td>
                    <td className="py-2 px-2 text-right font-mono text-[var(--text)]">
                      {rateDisplay}
                    </td>
                    <td className="py-2 px-2 font-mono text-[11px] text-[var(--text-muted)]">
                      {p.currency}
                    </td>
                    <td className="py-2 px-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-testid={`project-edit-${p.id}`}
                          onClick={() => handleStartEdit(p)}
                          className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
                          aria-label={t.billingEditProject}
                        >
                          <Edit2 size={13} />
                        </button>
                        <button
                          type="button"
                          data-testid={`project-delete-${p.id}`}
                          onClick={() => handleDelete(p.id)}
                          className="p-1 rounded text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
                          aria-label={t.billingDeleteProject}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </Card>
    </div>
  );
};
