import { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Calendar,
  CheckSquare,
  MessageSquare,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  KanbanColumn,
  PRIORITY_META,
  PRIORITY_ORDER,
  TagDefinition,
  Task,
  TaskPriority,
} from '../types';
import { hasTag, normalizeTagLabel } from '../utils/boardOps';
import { formatShortDate, isTaskOverdue } from '../utils/date';
import { TagText } from './PriorityIndicator';
import { ConfirmDialog } from './ConfirmDialog';

interface TaskListViewProps {
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
  onOpenTask: (taskId: string) => void;
  onOpenCreateTask: () => void;
  onMoveTask: (taskId: string, columnId: string) => void;
  onUpdateTask: (taskId: string, patch: { priority: TaskPriority }) => void;
  onArchiveTask: (taskId: string) => void;
  onRestoreTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
}

type ListTab = 'active' | 'overdue' | 'completed' | 'archived';
type ListSort = 'dueDate' | 'priority' | 'title' | 'updatedAt';

export function TaskListView({
  columns,
  tasks,
  tags,
  onOpenTask,
  onOpenCreateTask,
  onMoveTask,
  onUpdateTask,
  onArchiveTask,
  onRestoreTask,
  onDeleteTask,
}: TaskListViewProps) {
  const [tab, setTab] = useState<ListTab>('active');
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | 'all'>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<ListSort>('dueDate');
  const [taskToDelete, setTaskToDelete] = useState<Task | null>(null);

  const sortedColumns = useMemo(
    () => [...columns].sort((a, b) => a.position - b.position),
    [columns]
  );
  const columnMap = useMemo(
    () => new Map(sortedColumns.map((c) => [c.id, c])),
    [sortedColumns]
  );

  const counts = useMemo(() => {
    const active = tasks.filter(
      (t) => !t.isArchived && !columnMap.get(t.columnId)?.isCompletion
    ).length;
    const overdue = tasks.filter(
      (t) =>
        !t.isArchived &&
        !columnMap.get(t.columnId)?.isCompletion &&
        isTaskOverdue(t.dueDate, false)
    ).length;
    const completed = tasks.filter(
      (t) => !t.isArchived && Boolean(columnMap.get(t.columnId)?.isCompletion)
    ).length;
    const archived = tasks.filter((t) => t.isArchived).length;
    return { active, overdue, completed, archived };
  }, [tasks, columnMap]);

  const availableTags = useMemo(() => {
    const map = new Map<string, string>();
    for (const def of tags) {
      const cleaned = normalizeTagLabel(def.name);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!map.has(key)) map.set(key, cleaned);
    }
    for (const task of tasks) {
      for (const raw of task.tags) {
        const cleaned = normalizeTagLabel(raw);
        if (!cleaned) continue;
        const key = cleaned.toLowerCase();
        if (!map.has(key)) map.set(key, cleaned);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [tags, tasks]);

  const hasFilters = Boolean(search.trim()) || priorityFilter !== 'all' || tagFilter !== 'all';

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = tasks.filter((t) => {
      const isDone = Boolean(columnMap.get(t.columnId)?.isCompletion);
      if (tab === 'archived') {
        if (!t.isArchived) return false;
      } else {
        if (t.isArchived) return false;
        if (tab === 'active' && isDone) return false;
        if (tab === 'completed' && !isDone) return false;
        if (tab === 'overdue' && (isDone || !isTaskOverdue(t.dueDate, false))) return false;
      }
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) {
        return false;
      }
      if (tagFilter !== 'all' && !hasTag(t.tags, tagFilter)) {
        return false;
      }
      if (q) {
        return (
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.tags.some((tg) => tg.toLowerCase().includes(q))
        );
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'priority') return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
      if (sortBy === 'title') return a.title.localeCompare(b.title, 'pt-BR');
      if (sortBy === 'updatedAt') return b.updatedAt.localeCompare(a.updatedAt);
      if (!a.dueDate && !b.dueDate) return a.position - b.position;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.localeCompare(b.dueDate);
    });

    return list;
  }, [tasks, tab, search, priorityFilter, tagFilter, sortBy, columnMap]);

  const tabs: { id: ListTab; label: string; count: number }[] = [
    { id: 'active', label: 'Em aberto', count: counts.active },
    { id: 'overdue', label: 'Atrasadas', count: counts.overdue },
    { id: 'completed', label: 'Concluídas', count: counts.completed },
    { id: 'archived', label: 'Arquivadas', count: counts.archived },
  ];

  return (
    <div className="h-full overflow-y-auto app-scroll bg-app-bg">
      <div className="max-w-6xl mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-semibold text-app-fg tracking-tight">
              Minhas tarefas
            </h2>
            <p className="mt-1 text-sm text-app-muted">
              Visão em lista com alteração rápida de coluna, prioridade e status.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCreateTask}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-app-primary text-white text-sm font-medium whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Nova tarefa</span>
          </button>
        </div>

        {/* Filter bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-app-column border border-app overflow-x-auto max-w-full">
            {tabs.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors tabular-nums ${
                    active
                      ? 'bg-app-card text-app-fg card-shadow'
                      : 'text-app-muted hover:text-app-fg'
                  }`}
                >
                  {item.label} ({item.count})
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px] sm:w-56">
              <Search className="w-3.5 h-3.5 text-app-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar na lista..."
                className="w-full h-9 pl-8.5 pr-7 rounded-lg border border-app bg-app-card text-xs text-app-fg placeholder:text-app-muted"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-app-muted hover:text-app-fg"
                  aria-label="Limpar busca"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as TaskPriority | 'all')}
              aria-label="Filtrar por prioridade"
              className="h-9 px-3 rounded-lg border border-app bg-app-card text-xs font-medium text-app-fg"
            >
              <option value="all">Todas prioridades</option>
              {(['urgente', 'alta', 'media', 'baixa'] as TaskPriority[]).map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_META[p].label}
                </option>
              ))}
            </select>

            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              aria-label="Filtrar por etiqueta"
              className="h-9 px-3 rounded-lg border border-app bg-app-card text-xs font-medium text-app-fg max-w-[160px]"
            >
              <option value="all">Todas etiquetas</option>
              {availableTags.map((tg) => (
                <option key={tg} value={tg}>
                  {tg}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ListSort)}
              aria-label="Ordenar lista"
              className="h-9 px-3 rounded-lg border border-app bg-app-card text-xs font-medium text-app-fg"
            >
              <option value="dueDate">Por prazo</option>
              <option value="priority">Por prioridade</option>
              <option value="title">Por título</option>
              <option value="updatedAt">Mais recentes</option>
            </select>

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPriorityFilter('all');
                  setTagFilter('all');
                }}
                className="inline-flex items-center gap-1 h-9 px-2.5 text-xs font-medium text-app-muted hover:text-app-fg whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>Limpar</span>
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="rounded-xl bg-app-card border border-app overflow-hidden">
          {rows.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-app-fg">Nenhuma tarefa nesta visão</p>
              <p className="mt-1 text-xs text-app-muted">
                {hasFilters
                  ? 'Tente ajustar ou limpar os filtros e a busca aplicados.'
                  : 'Crie uma nova tarefa ou alterne para outra categoria.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-app text-xs font-medium text-app-muted bg-app-subtle/50">
                    <th className="py-3 px-4 font-medium">Tarefa</th>
                    <th className="py-3 px-3 font-medium">Coluna</th>
                    <th className="py-3 px-3 font-medium">Prioridade</th>
                    <th className="py-3 px-3 font-medium">Prazo</th>
                    <th className="py-3 px-3 font-medium text-right">Itens</th>
                    <th className="py-3 px-4 font-medium text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] text-sm">
                  {rows.map((task) => {
                    const col = columnMap.get(task.columnId);
                    const overdue = isTaskOverdue(task.dueDate, Boolean(col?.isCompletion));
                    const doneCheck = task.checklist.filter((i) => i.completed).length;

                    return (
                      <tr
                        key={task.id}
                        className="hover:bg-app-subtle/50 transition-colors"
                      >
                        <td className="py-3 px-4 max-w-md">
                          <button
                            type="button"
                            onClick={() => onOpenTask(task.id)}
                            className="text-left group w-full"
                          >
                            <p
                              className={`font-medium leading-snug group-hover:text-app-primary transition-colors line-clamp-1 ${
                                col?.isCompletion && !task.isArchived
                                  ? 'line-through text-app-muted'
                                  : 'text-app-fg'
                              }`}
                            >
                              {task.title}
                            </p>
                            {task.tags.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                                {task.tags.slice(0, 3).map((tg) => (
                                  <TagText key={tg} name={tg} tags={tags} />
                                ))}
                              </div>
                            )}
                          </button>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <select
                            value={task.columnId}
                            disabled={task.isArchived}
                            onChange={(e) => onMoveTask(task.id, e.target.value)}
                            aria-label={`Coluna de ${task.title}`}
                            className="h-8 rounded-md border border-app bg-app-bg px-2 text-xs text-app-fg disabled:opacity-60"
                          >
                            {sortedColumns.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.title}
                              </option>
                            ))}
                          </select>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <select
                            value={task.priority}
                            onChange={(e) =>
                              onUpdateTask(task.id, {
                                priority: e.target.value as TaskPriority,
                              })
                            }
                            aria-label={`Prioridade de ${task.title}`}
                            className="h-8 rounded-md border border-app bg-app-bg px-2 text-xs font-medium"
                            style={{ color: PRIORITY_META[task.priority].textColor }}
                          >
                            {(['baixa', 'media', 'alta', 'urgente'] as TaskPriority[]).map((p) => (
                              <option key={p} value={p}>
                                {PRIORITY_META[p].label}
                              </option>
                            ))}
                          </select>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap text-xs tabular-nums">
                          {task.dueDate ? (
                            <span
                              className="inline-flex items-center gap-1"
                              style={{
                                color: overdue
                                  ? 'var(--destructive-text)'
                                  : 'var(--muted-foreground)',
                              }}
                            >
                              <Calendar className="w-3 h-3" />
                              <span>{formatShortDate(task.dueDate)}</span>
                            </span>
                          ) : (
                            <span className="text-app-muted">—</span>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap text-right text-xs text-app-muted tabular-nums">
                          <div className="inline-flex items-center justify-end gap-2.5">
                            {task.checklist.length > 0 && (
                              <span className="inline-flex items-center gap-1">
                                <CheckSquare className="w-3 h-3" />
                                {doneCheck}/{task.checklist.length}
                              </span>
                            )}
                            {task.comments.length > 0 && (
                              <span className="inline-flex items-center gap-1">
                                <MessageSquare className="w-3 h-3" />
                                {task.comments.length}
                              </span>
                            )}
                            {task.checklist.length === 0 && task.comments.length === 0 && (
                              <span>—</span>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-4 whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {task.isArchived ? (
                              <button
                                type="button"
                                onClick={() => onRestoreTask(task.id)}
                                title="Restaurar tarefa"
                                className="p-1.5 rounded-md text-app-muted hover:text-app-fg hover:bg-app-subtle"
                              >
                                <ArchiveRestore className="w-4 h-4" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onArchiveTask(task.id)}
                                title="Arquivar tarefa"
                                className="p-1.5 rounded-md text-app-muted hover:text-app-fg hover:bg-app-subtle"
                              >
                                <Archive className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setTaskToDelete(task)}
                              title="Excluir tarefa"
                              className="p-1.5 rounded-md text-app-muted hover:text-[var(--destructive-text)] hover:bg-app-subtle"
                            >
                              <Trash2 className="w-4 h-4" />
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
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(taskToDelete)}
        title="Excluir tarefa?"
        description={
          taskToDelete
            ? `Tem certeza de que deseja excluir "${taskToDelete.title}"? Essa ação não pode ser desfeita.`
            : ''
        }
        confirmLabel="Excluir"
        onCancel={() => setTaskToDelete(null)}
        onConfirm={() => {
          if (taskToDelete) onDeleteTask(taskToDelete.id);
          setTaskToDelete(null);
        }}
      />
    </div>
  );
}
