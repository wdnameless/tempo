import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Plus,
  Trash2,
  Edit2,
  CheckCircle2,
  Circle,
  ArrowRight,
  List as ListIcon,
} from 'lucide-react';
import type { TaskItem, ListItem } from '../types';
import {
  listLists,
  createList,
  renameList,
  deleteList,
  listTasks,
  createTask,
  updateTask,
  toggleTask,
  deleteTask,
  moveListItemToTask,
} from '../services/tasks';
import { I18nService } from '../services/i18n';
import { onDataChanged, emitDataChanged } from '../services/appEvents';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Input,
  Row,
  ScreenHeader,
} from './ui';

export function ListsView() {
  const t = I18nService.t();
  const [lists, setLists] = useState<ListItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [newListDraft, setNewListDraft] = useState('');
  const [newItemDraft, setNewItemDraft] = useState('');
  const [editingListId, setEditingListId] = useState<string | null>(null);
  const [editListNameDraft, setEditListNameDraft] = useState('');
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemTitleDraft, setEditItemTitleDraft] = useState('');

  const reload = useCallback(async () => {
    try {
      const [fetchedLists, fetchedTasks] = await Promise.all([listLists(), listTasks()]);
      setLists(fetchedLists);
      setTasks(fetchedTasks);
      if (fetchedLists.length > 0) {
        setSelectedListId((prev) => (prev && fetchedLists.some((l) => l.id === prev) ? prev : fetchedLists[0].id));
      } else {
        setSelectedListId(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Subscribe to data changes
  useEffect(() => {
    const unsubscribe = onDataChanged((table) => {
      if (table === 'lists' || table === 'tasks') {
        void reload();
      }
    });
    return unsubscribe;
  }, [reload]);

  // Handle reveal event from search palette
  useEffect(() => {
    const handleReveal = (e: Event) => {
      const custom = e as CustomEvent<{ id?: string; kind?: string }>;
      if (custom.detail?.id && custom.detail?.kind === 'list') {
        setSelectedListId(custom.detail.id);
      }
    };
    window.addEventListener('tempo:reveal', handleReveal);
    return () => window.removeEventListener('tempo:reveal', handleReveal);
  }, []);

  const handleCreateList = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newListDraft.trim();
    if (!name) return;
    setNewListDraft('');
    const created = await createList(name);
    setSelectedListId(created.id);
    emitDataChanged('lists', [created.id]);
    await reload();
  };

  const handleRenameList = async (id: string) => {
    const name = editListNameDraft.trim();
    if (!name) {
      setEditingListId(null);
      return;
    }
    await renameList(id, name);
    setEditingListId(null);
    emitDataChanged('lists', [id]);
    await reload();
  };

  const handleDeleteList = async (id: string) => {
    await deleteList(id);
    emitDataChanged('lists', [id]);
    await reload();
  };

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedListId) return;
    const title = newItemDraft.trim();
    if (!title) return;
    setNewItemDraft('');
    await createTask({ title, listId: selectedListId });
    emitDataChanged('tasks');
    await reload();
  };

  const handleToggleItem = async (id: string) => {
    await toggleTask(id);
    emitDataChanged('tasks', [id]);
    await reload();
  };

  const handleDeleteItem = async (id: string) => {
    await deleteTask(id);
    emitDataChanged('tasks', [id]);
    await reload();
  };

  const handleMoveToTask = async (id: string) => {
    await moveListItemToTask(id);
    emitDataChanged('tasks', [id]);
    emitDataChanged('lists');
    await reload();
  };

  const handleRenameItem = async (id: string) => {
    const title = editItemTitleDraft.trim();
    setEditingItemId(null);
    if (!title) return;
    const current = tasks.find((t) => t.id === id);
    if (current && current.title === title) return;
    await updateTask(id, { title });
    emitDataChanged('tasks', [id]);
    await reload();
  };

  const currentList = useMemo(
    () => lists.find((l) => l.id === selectedListId),
    [lists, selectedListId]
  );

  const currentItems = useMemo(
    () => (selectedListId ? tasks.filter((t) => t.listId === selectedListId) : []),
    [tasks, selectedListId]
  );

  return (
    <div
      data-testid="lists-view-root"
      className="flex h-full w-full flex-col gap-4 overflow-hidden text-[var(--text)]"
    >
      <ScreenHeader
        title={
          <div className="flex items-center gap-2">
            <ListIcon size={18} className="text-[var(--accent)]" />
            <span>{t.titleLists || t.navLists}</span>
            <Badge className="font-mono">{lists.length}</Badge>
          </div>
        }
      />

      <Card
        variant="surface"
        padding="none"
        className="flex min-h-0 flex-1 overflow-hidden"
      >
        {/* Sidebar: Lists directory */}
        <aside className="flex w-56 shrink-0 flex-col overflow-hidden border-r border-[var(--border)] bg-[var(--surface)] lg:w-64">
          <div className="border-b border-[var(--border)] p-3">
            <form onSubmit={handleCreateList} className="flex items-center gap-2">
              <Input
                type="text"
                aria-label={t.listsNew}
                placeholder={t.listsNew}
                value={newListDraft}
                onChange={(e) => setNewListDraft(e.target.value)}
                className="min-w-0"
              />
              <Button
                type="submit"
                variant="primary"
                size="icon"
                aria-label={t.listsNew}
                title={t.listsNew}
              >
                <Plus size={15} />
              </Button>
            </form>
          </div>

          <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
            {loading ? (
              <div className="px-2 py-3 text-xs text-[var(--text-muted)]">
                {t.commonLoading}
              </div>
            ) : lists.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-[var(--text-muted)]">
                {t.listsEmpty}
              </div>
            ) : (
              lists.map((list) => {
                const isSelected = list.id === selectedListId;
                const isEditing = editingListId === list.id;
                const itemCount = tasks.filter((item) => item.listId === list.id).length;

                return (
                  <div
                    key={list.id}
                    className={`group relative flex items-center gap-1 rounded-[var(--radius-control)] px-1.5 py-1 transition-colors ${
                      isSelected
                        ? 'bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                  >
                    {isEditing ? (
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <ListIcon size={14} className="shrink-0" />
                        <Input
                          type="text"
                          autoFocus
                          aria-label={t.listsRenameList}
                          value={editListNameDraft}
                          onChange={(e) => setEditListNameDraft(e.target.value)}
                          onBlur={() => void handleRenameList(list.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRenameList(list.id);
                            if (e.key === 'Escape') setEditingListId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="h-8 min-w-0 px-2 text-xs"
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setSelectedListId(list.id)}
                        aria-current={isSelected ? 'true' : undefined}
                        className="flex min-w-0 flex-1 items-center gap-2 rounded-[6px] px-1.5 py-1.5 text-left text-body cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      >
                        <ListIcon size={14} className="shrink-0" />
                        <span className="truncate font-medium">{list.name}</span>
                      </button>
                    )}

                    <span className="shrink-0 px-1.5 py-0.5 text-meta text-[var(--text-muted)] transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                      {itemCount}
                    </span>

                    <div className="absolute right-1 flex items-center gap-0.5 rounded-[6px] bg-[var(--surface)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      {!isEditing && (
                        <IconButton
                          icon={<Edit2 size={13} />}
                          label={t.listsRenameList}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingListId(list.id);
                            setEditListNameDraft(list.name);
                          }}
                        />
                      )}
                      <IconButton
                        icon={<Trash2 size={13} />}
                        label={t.listsDelete}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteList(list.id);
                        }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Main panel: Selected List Checklist */}
        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          {currentList ? (
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-4 lg:p-6">
              <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <h1 className="truncate text-section font-semibold tracking-tight text-[var(--text)]">
                    {currentList.name}
                  </h1>
                  <Badge className="font-mono">{currentItems.length}</Badge>
                </div>

                <IconButton
                  icon={<Trash2 size={16} />}
                  label={t.listsDelete}
                  onClick={() => void handleDeleteList(currentList.id)}
                />
              </div>

              <form onSubmit={handleCreateItem} className="flex items-center gap-2">
                <Input
                  type="text"
                  aria-label={t.tasksNew}
                  placeholder={t.tasksNew}
                  value={newItemDraft}
                  onChange={(e) => setNewItemDraft(e.target.value)}
                  className="min-w-0 flex-1"
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  disabled={!newItemDraft.trim()}
                >
                  <Plus size={15} />
                  <span>{t.commonAdd}</span>
                </Button>
              </form>

              {currentItems.length === 0 ? (
                <EmptyState
                  icon={<ListIcon size={28} />}
                  title={t.listsEmpty}
                  description={t.tasksEmpty}
                />
              ) : (
                <div className="flex flex-col divide-y divide-[var(--border)] overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)]">
                  {currentItems.map((item) => {
                    const isEditingItem = editingItemId === item.id;
                    return (
                      <Row
                        key={item.id}
                        control={
                          <div className="flex items-center gap-1">
                            <IconButton
                              icon={item.done ? <CheckCircle2 size={16} /> : <Circle size={16} />}
                              label={item.done ? t.tasksCompleted : t.tasksNew}
                              onClick={() => void handleToggleItem(item.id)}
                            />
                            {!isEditingItem && (
                              <IconButton
                                icon={<Edit2 size={13} />}
                                label={t.listsRenameItem}
                                onClick={() => {
                                  setEditingItemId(item.id);
                                  setEditItemTitleDraft(item.title);
                                }}
                              />
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleMoveToTask(item.id)}
                              title={t.listsToTask}
                              className="px-2"
                            >
                              <span>{t.listsToTask}</span>
                              <ArrowRight size={13} />
                            </Button>
                            <IconButton
                              icon={<Trash2 size={14} />}
                              label={t.tasksDelete}
                              onClick={() => void handleDeleteItem(item.id)}
                            />
                          </div>
                        }
                        label={
                          isEditingItem ? (
                            <Input
                              type="text"
                              autoFocus
                              aria-label={t.listsRenameItem}
                              value={editItemTitleDraft}
                              onChange={(e) => setEditItemTitleDraft(e.target.value)}
                              onBlur={() => void handleRenameItem(item.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleRenameItem(item.id);
                                if (e.key === 'Escape') setEditingItemId(null);
                              }}
                              className="h-8 px-2 text-body"
                            />
                          ) : (
                            <span
                              onDoubleClick={() => {
                                setEditingItemId(item.id);
                                setEditItemTitleDraft(item.title);
                              }}
                              className={`cursor-pointer text-copy font-medium ${
                                item.done ? 'text-[var(--text-faint)] line-through' : 'text-[var(--text)]'
                              }`}
                            >
                              {item.title}
                            </span>
                          )
                        }
                      />
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center p-6">
              <EmptyState
                className="w-full max-w-md"
                icon={<ListIcon size={28} />}
                title={t.listsEmpty}
              />
            </div>
          )}
        </main>
      </Card>
    </div>
  );
}
