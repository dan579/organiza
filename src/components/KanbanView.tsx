import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowDownUp,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Filter,
  GripVertical,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  CompletionFilter,
  DueDateFilter,
  KanbanColumn,
  PRIORITY_META,
  PRIORITY_ORDER,
  SortOption,
  TagDefinition,
  Task,
  TaskFilters,
  TaskPriority,
} from '../types';
import {
  formatShortDate,
  isDueToday,
  isDueWithinDays,
  isTaskOverdue,
} from '../utils/date';
import {
  getColumnTaskCounts,
  hasTag,
  normalizeTagLabel,
  resolveTaskDropIndex,
} from '../utils/boardOps';
import { PriorityIndicator, TagText } from './PriorityIndicator';
import { ConfirmDialog, DeleteColumnDialog } from './ConfirmDialog';

interface KanbanViewProps {
  boardName: string;
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
  onRenameBoard: (name: string) => void;
  onOpenCreateTask: (columnId?: string) => void;
  onOpenTask: (taskId: string) => void;
  onMoveTask: (taskId: string, targetColumnId: string, targetIndex?: number) => void;
  onDuplicateTask: (taskId: string) => void;
  onArchiveTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onAddColumn: (title: string, isCompletion?: boolean) => void;
  onRenameColumn: (columnId: string, title: string) => void;
  onToggleColumnCollapse: (columnId: string) => void;
  onSetCompletionColumn: (columnId: string) => void;
  onReorderColumn: (sourceId: string, targetId: string) => void;
  onMoveColumnStep: (columnId: string, dir: -1 | 1) => void;
  onDeleteColumn: (
    columnId: string,
    strategy: { action: 'move'; targetColumnId: string } | { action: 'archive' }
  ) => void;
  onGoToSettings: () => void;
  onResetDemo: () => void;
  onExportJSON: () => void;
}

const DEFAULT_FILTERS: TaskFilters = {
  search: '',
  priorities: [],
  tags: [],
  dueDate: 'all',
  completion: 'all',
  onlyOverdue: false,
};

export function KanbanView({
  boardName,
  columns,
  tasks,
  tags,
  onRenameBoard,
  onOpenCreateTask,
  onOpenTask,
  onMoveTask,
  onDuplicateTask,
  onArchiveTask,
  onDeleteTask,
  onAddColumn,
  onRenameColumn,
  onToggleColumnCollapse,
  onSetCompletionColumn,
  onReorderColumn,
  onMoveColumnStep,
  onDeleteColumn,
  onGoToSettings,
  onResetDemo,
  onExportJSON,
}: KanbanViewProps) {
  const [filters, setFilters] = useState<TaskFilters>(DEFAULT_FILTERS);
  const [sortBy, setSortBy] = useState<SortOption>('manual');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);

  const [editingBoardName, setEditingBoardName] = useState(false);
  const [boardNameDraft, setBoardNameDraft] = useState(boardName);

  const [addingColumn, setAddingColumn] = useState(false);
  const [newColTitle, setNewColTitle] = useState('');

  const [editingColId, setEditingColId] = useState<string | null>(null);
  const [editingColTitle, setEditingColTitle] = useState('');
  const [openColMenuId, setOpenColMenuId] = useState<string | null>(null);
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);

  const [taskToDelete, setTaskToDelete] = useState<Task | null>(null);
  const [colToDelete, setColToDelete] = useState<KanbanColumn | null>(null);

  // Drag & Drop state
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [draggingColId, setDraggingColId] = useState<string | null>(null);
  const [dropColId, setDropColId] = useState<string | null>(null);
  const [dropTaskTarget, setDropTaskTarget] = useState<{
    columnId: string;
    taskId: string;
    position: 'before' | 'after';
  } | null>(null);

  const boardMenuRef = useRef<HTMLDivElement>(null);
  const boardMenuButtonRef = useRef<HTMLButtonElement>(null);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setBoardNameDraft(boardName);
  }, [boardName]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (boardMenuRef.current && !boardMenuRef.current.contains(target)) {
        setBoardMenuOpen(false);
      }
      if (!target.closest('[data-col-menu]')) {
        setOpenColMenuId(null);
      }
      if (!target.closest('[data-card-menu]')) {
        setOpenCardMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;

      if (openCardMenuId) {
        e.preventDefault();
        const cardId = openCardMenuId;
        setOpenCardMenuId(null);
        const trigger = document.querySelector<HTMLElement>(
          `[data-card-menu-trigger="${cardId}"]`
        );
        trigger?.focus();
        return;
      }
      if (openColMenuId) {
        e.preventDefault();
        const colId = openColMenuId;
        setOpenColMenuId(null);
        const trigger = document.querySelector<HTMLElement>(
          `[data-col-menu-trigger="${colId}"]`
        );
        trigger?.focus();
        return;
      }
      if (boardMenuOpen) {
        e.preventDefault();
        setBoardMenuOpen(false);
        boardMenuButtonRef.current?.focus();
        return;
      }
      if (filtersOpen) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA' && activeTag !== 'SELECT') {
          e.preventDefault();
          setFiltersOpen(false);
          filtersButtonRef.current?.focus();
        }
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openCardMenuId, openColMenuId, boardMenuOpen, filtersOpen]);

  const sortedColumns = useMemo(
    () => [...columns].sort((a, b) => a.position - b.position),
    [columns]
  );

  const columnMap = useMemo(
    () => new Map(sortedColumns.map((c) => [c.id, c])),
    [sortedColumns]
  );

  const activeTasks = useMemo(() => tasks.filter((t) => !t.isArchived), [tasks]);

  useEffect(() => {
    setFilters((prev) => {
      if (prev.tags.length === 0) return prev;
      const valid = prev.tags.filter((tg) => {
        const key = normalizeTagLabel(tg).toLowerCase();
        if (!key) return false;
        const inDefs = tags.some((def) => normalizeTagLabel(def.name).toLowerCase() === key);
        const inTasks = activeTasks.some((t) => hasTag(t.tags, tg));
        return inDefs || inTasks;
      });
      return valid.length === prev.tags.length ? prev : { ...prev, tags: valid };
    });
  }, [tags, activeTasks]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filters.priorities.length > 0) n++;
    if (filters.tags.length > 0) n++;
    if (filters.dueDate !== 'all') n++;
    if (filters.completion !== 'all') n++;
    if (filters.onlyOverdue) n++;
    return n;
  }, [filters]);

  const hasAnyFilter = activeFilterCount > 0 || filters.search.trim().length > 0;

  const filteredTasks = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return activeTasks.filter((t) => {
      const completed = Boolean(columnMap.get(t.columnId)?.isCompletion);

      if (q) {
        const hitTitle = t.title.toLowerCase().includes(q);
        const hitDesc = t.description.toLowerCase().includes(q);
        const hitTag = t.tags.some((tg) => tg.toLowerCase().includes(q));
        if (!hitTitle && !hitDesc && !hitTag) return false;
      }

      if (filters.priorities.length > 0 && !filters.priorities.includes(t.priority)) {
        return false;
      }

      if (filters.tags.length > 0 && !filters.tags.some((tg) => hasTag(t.tags, tg))) {
        return false;
      }

      if (filters.completion === 'completed' && !completed) return false;
      if (filters.completion === 'active' && completed) return false;

      if (filters.onlyOverdue && !isTaskOverdue(t.dueDate, completed)) {
        return false;
      }

      if (filters.dueDate === 'overdue' && !isTaskOverdue(t.dueDate, completed)) {
        return false;
      }
      if (filters.dueDate === 'today' && !isDueToday(t.dueDate)) {
        return false;
      }
      if (filters.dueDate === 'week' && !isDueWithinDays(t.dueDate, 7)) {
        return false;
      }
      if (filters.dueDate === 'none' && t.dueDate !== null) {
        return false;
      }

      return true;
    });
  }, [activeTasks, filters, columnMap]);

  const tasksByColumn = useMemo(() => {
    const map = new Map<string, Task[]>();
    sortedColumns.forEach((c) => map.set(c.id, []));

    filteredTasks.forEach((task) => {
      const list = map.get(task.columnId);
      if (list) list.push(task);
    });

    map.forEach((list) => {
      list.sort((a, b) => {
        if (sortBy === 'manual') return a.position - b.position;
        if (sortBy === 'priority') return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
        if (sortBy === 'dueDate') {
          if (!a.dueDate && !b.dueDate) return a.position - b.position;
          if (!a.dueDate) return 1;
          if (!b.dueDate) return -1;
          return a.dueDate.localeCompare(b.dueDate);
        }
        return b.createdAt.localeCompare(a.createdAt);
      });
    });

    return map;
  }, [sortedColumns, filteredTasks, sortBy]);

  const handleTogglePriorityFilter = (p: TaskPriority) => {
    setFilters((prev) => ({
      ...prev,
      priorities: prev.priorities.includes(p)
        ? prev.priorities.filter((x) => x !== p)
        : [...prev.priorities, p],
    }));
  };

  const handleToggleTagFilter = (tg: string) => {
    const cleaned = normalizeTagLabel(tg);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    setFilters((prev) => ({
      ...prev,
      tags: hasTag(prev.tags, cleaned)
        ? prev.tags.filter((x) => normalizeTagLabel(x).toLowerCase() !== key)
        : [...prev.tags, cleaned],
    }));
  };

  const handleCreateColumnSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!newColTitle.trim()) return;
    onAddColumn(newColTitle.trim(), false);
    setNewColTitle('');
    setAddingColumn(false);
  };

  const handleDropOnColumn = (targetColumnId: string) => {
    if (draggingColId) {
      onReorderColumn(draggingColId, targetColumnId);
      setDraggingColId(null);
      setDropColId(null);
      return;
    }

    if (!draggingTaskId) return;
    const draggedTask = activeTasks.find((t) => t.id === draggingTaskId);
    if (!draggedTask) {
      setDraggingTaskId(null);
      setDropColId(null);
      setDropTaskTarget(null);
      return;
    }

    if (sortBy !== 'manual') {
      // Com ordenação automática ativa, permite mover entre colunas sem alterar a ordem manual interna.
      if (draggedTask.columnId !== targetColumnId) {
        onMoveTask(draggingTaskId, targetColumnId);
      }
      setDraggingTaskId(null);
      setDropColId(null);
      setDropTaskTarget(null);
      return;
    }

    const insertIndex = resolveTaskDropIndex(
      activeTasks,
      targetColumnId,
      draggingTaskId,
      dropTaskTarget
    );

    onMoveTask(draggingTaskId, targetColumnId, insertIndex);
    setDraggingTaskId(null);
    setDropColId(null);
    setDropTaskTarget(null);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Board Header */}
      <div className="px-4 lg:px-6 pt-4 pb-3 border-b border-app bg-app-surface shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {editingBoardName ? (
              <input
                type="text"
                value={boardNameDraft}
                autoFocus
                onChange={(e) => setBoardNameDraft(e.target.value)}
                onBlur={() => {
                  if (boardNameDraft.trim()) onRenameBoard(boardNameDraft.trim());
                  else setBoardNameDraft(boardName);
                  setEditingBoardName(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setBoardNameDraft(boardName);
                    setEditingBoardName(false);
                  }
                }}
                className="font-display text-xl font-semibold text-app-fg bg-app-bg border border-[var(--primary)] rounded-lg px-2 py-0.5"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingBoardName(true)}
                title="Clique para renomear o quadro"
                className="font-display text-xl font-semibold text-app-fg tracking-tight hover:text-app-primary transition-colors text-left truncate"
              >
                {boardName}
              </button>
            )}

            <div className="hidden sm:flex items-center gap-2 text-xs text-app-muted whitespace-nowrap">
              <span className="inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                <span>Privado</span>
              </span>
              <span aria-hidden="true">·</span>
              <span>Modo demonstração</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onResetDemo}
              className="hidden md:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap"
              title="Restaurar dados fictícios iniciais"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar demo</span>
            </button>

            <div ref={boardMenuRef} className="relative">
              <button
                ref={boardMenuButtonRef}
                type="button"
                onClick={() => setBoardMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-app text-xs font-medium text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap"
                aria-label="Opções do quadro"
                aria-haspopup="menu"
                aria-expanded={boardMenuOpen}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Opções</span>
              </button>
              {boardMenuOpen && (
                <div
                  role="menu"
                  data-dropdown-open="true"
                  className="absolute right-0 mt-1.5 w-52 rounded-xl bg-app-card border border-app modal-shadow py-1.5 z-40"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setBoardMenuOpen(false);
                      setEditingBoardName(true);
                    }}
                    className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                  >
                    <Pencil className="w-4 h-4 text-app-muted" />
                    <span>Renomear quadro</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBoardMenuOpen(false);
                      setAddingColumn(true);
                    }}
                    className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                  >
                    <Plus className="w-4 h-4 text-app-muted" />
                    <span>Nova coluna</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBoardMenuOpen(false);
                      onGoToSettings();
                    }}
                    className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                  >
                    <Archive className="w-4 h-4 text-app-muted" />
                    <span>Gerenciar arquivadas</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBoardMenuOpen(false);
                      onExportJSON();
                    }}
                    className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                  >
                    <CheckSquare className="w-4 h-4 text-app-muted" />
                    <span>Exportar JSON</span>
                  </button>
                  <div className="my-1 border-t border-app" />
                  <button
                    type="button"
                    onClick={() => {
                      setBoardMenuOpen(false);
                      onResetDemo();
                    }}
                    className="w-full px-3.5 py-2 text-sm hover:bg-app-subtle flex items-center gap-2 text-left"
                    style={{ color: 'var(--destructive-text)' }}
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Restaurar dados iniciais</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            {/* Board search */}
            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-app-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filters.search}
                onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
                placeholder="Filtrar por título ou descrição..."
                className="w-full h-8.5 pl-8.5 pr-7 rounded-lg border border-app bg-app-bg text-xs text-app-fg placeholder:text-app-muted focus:border-[var(--primary)]"
              />
              {filters.search && (
                <button
                  type="button"
                  onClick={() => setFilters((prev) => ({ ...prev, search: '' }))}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-app-muted hover:text-app-fg"
                  aria-label="Limpar pesquisa"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filters toggle button */}
            <button
              ref={filtersButtonRef}
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              className={`inline-flex items-center gap-1.5 h-8.5 px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filtersOpen || activeFilterCount > 0
                  ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-app-primary'
                  : 'border-app bg-app-card text-app-fg hover:bg-app-subtle'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Filtros</span>
              {activeFilterCount > 0 && (
                <span className="font-mono tabular-nums">({activeFilterCount})</span>
              )}
            </button>

            {/* Quick overdue toggle */}
            <button
              type="button"
              onClick={() =>
                setFilters((prev) => ({ ...prev, onlyOverdue: !prev.onlyOverdue }))
              }
              className={`inline-flex items-center gap-1.5 h-8.5 px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filters.onlyOverdue
                  ? 'border-[var(--destructive)] bg-[var(--destructive-soft)]'
                  : 'border-app bg-app-card text-app-muted hover:text-app-fg hover:bg-app-subtle'
              }`}
              style={filters.onlyOverdue ? { color: 'var(--destructive-text)' } : undefined}
            >
              <span>Atrasadas</span>
            </button>

            {/* Sort selector */}
            <div className="relative inline-flex items-center">
              <ArrowDownUp className="w-3.5 h-3.5 text-app-muted absolute left-2.5 pointer-events-none" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                aria-label="Ordenar tarefas"
                className="h-8.5 pl-8 pr-3 rounded-lg border border-app bg-app-card text-xs font-medium text-app-fg hover:bg-app-subtle transition-colors"
              >
                <option value="manual">Ordem manual</option>
                <option value="dueDate">Data de vencimento</option>
                <option value="priority">Prioridade</option>
                <option value="createdAt">Data de criação</option>
              </select>
            </div>

            {sortBy !== 'manual' && (
              <span className="hidden xl:inline-flex items-center text-[11px] text-app-muted whitespace-nowrap">
                Reordenação manual disponível em &ldquo;Ordem manual&rdquo;
              </span>
            )}

            {hasAnyFilter && (
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_FILTERS)}
                className="inline-flex items-center gap-1 h-8.5 px-2.5 text-xs font-medium text-app-muted hover:text-app-fg whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>Limpar</span>
              </button>
            )}
          </div>

          <div className="hidden sm:flex items-center gap-2 shrink-0 text-xs text-app-muted tabular-nums">
            <span>
              {filteredTasks.length}{' '}
              {filteredTasks.length === 1 ? 'tarefa visível' : 'tarefas visíveis'}
            </span>
          </div>
        </div>

        {/* Expandable Filter Panel */}
        {filtersOpen && (
          <div className="mt-3 pt-3 border-t border-app grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            {/* Priorities */}
            <div>
              <span className="block font-medium text-app-muted mb-1.5">Prioridade</span>
              <div className="flex flex-wrap gap-1.5">
                {(['baixa', 'media', 'alta', 'urgente'] as TaskPriority[]).map((p) => {
                  const active = filters.priorities.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handleTogglePriorityFilter(p)}
                      className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
                        active
                          ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-app-primary'
                          : 'border-app bg-app-bg text-app-muted hover:text-app-fg'
                      }`}
                    >
                      {PRIORITY_META[p].label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Due date & completion */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="filter-due" className="block font-medium text-app-muted mb-1.5">
                  Prazo
                </label>
                <select
                  id="filter-due"
                  value={filters.dueDate}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      dueDate: e.target.value as DueDateFilter,
                    }))
                  }
                  className="w-full h-8 rounded-md border border-app bg-app-bg px-2 text-xs text-app-fg"
                >
                  <option value="all">Qualquer prazo</option>
                  <option value="overdue">Atrasadas</option>
                  <option value="today">Vence hoje</option>
                  <option value="week">Próximos 7 dias</option>
                  <option value="none">Sem prazo</option>
                </select>
              </div>
              <div>
                <label htmlFor="filter-comp" className="block font-medium text-app-muted mb-1.5">
                  Situação
                </label>
                <select
                  id="filter-comp"
                  value={filters.completion}
                  onChange={(e) =>
                    setFilters((prev) => ({
                      ...prev,
                      completion: e.target.value as CompletionFilter,
                    }))
                  }
                  className="w-full h-8 rounded-md border border-app bg-app-bg px-2 text-xs text-app-fg"
                >
                  <option value="all">Todas</option>
                  <option value="active">Em aberto</option>
                  <option value="completed">Concluídas</option>
                </select>
              </div>
            </div>

            {/* Tags */}
            <div>
              <span className="block font-medium text-app-muted mb-1.5">Etiquetas</span>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tg) => {
                  const active = hasTag(filters.tags, tg.name);
                  return (
                    <button
                      key={tg.name}
                      type="button"
                      onClick={() => handleToggleTagFilter(tg.name)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border font-medium transition-colors ${
                        active
                          ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-app-primary'
                          : 'border-app bg-app-bg text-app-muted hover:text-app-fg'
                      }`}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ backgroundColor: tg.color }}
                      />
                      <span>{tg.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Board Area */}
      <div className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden kanban-scroll bg-app-bg p-4 lg:p-6">
        {activeTasks.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto px-4">
            <div className="w-12 h-12 rounded-xl bg-app-subtle border border-app flex items-center justify-center mb-4">
              <CheckSquare className="w-5 h-5 text-app-primary" />
            </div>
            <h2 className="text-lg font-semibold text-app-fg">Seu quadro está vazio</h2>
            <p className="mt-1.5 text-sm text-app-muted leading-relaxed">
              Crie sua primeira tarefa para começar a organizar suas prioridades e acompanhar o
              progresso pelas colunas.
            </p>
            <button
              type="button"
              onClick={() => onOpenCreateTask(sortedColumns[0]?.id)}
              className="mt-5 inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-app-primary text-white text-sm font-medium"
            >
              <Plus className="w-4 h-4" />
              <span>Criar primeira tarefa</span>
            </button>
          </div>
        ) : hasAnyFilter && filteredTasks.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto px-4">
            <div className="w-12 h-12 rounded-xl bg-app-subtle border border-app flex items-center justify-center mb-4">
              <Search className="w-5 h-5 text-app-muted" />
            </div>
            <h2 className="text-base font-semibold text-app-fg">
              Nenhuma tarefa encontrada
            </h2>
            <p className="mt-1.5 text-sm text-app-muted">
              Ajuste os termos da pesquisa ou remova os filtros ativos para visualizar novamente seus
              cartões.
            </p>
            <button
              type="button"
              onClick={() => setFilters(DEFAULT_FILTERS)}
              className="mt-5 px-4 py-2 rounded-lg border border-app bg-app-card text-sm font-medium text-app-fg hover:bg-app-subtle transition-colors"
            >
              Limpar filtros
            </button>
          </div>
        ) : (
          <div className="flex items-start gap-4 h-full min-h-0 w-max min-w-full pb-2">
            {sortedColumns.map((col, colIdx) => {
              const colTasks = tasksByColumn.get(col.id) ?? [];
              const isDropTarget = dropColId === col.id && !draggingColId;
              const isColDropTarget = dropColId === col.id && Boolean(draggingColId) && draggingColId !== col.id;

              if (col.isCollapsed) {
                return (
                  <div
                    key={col.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropColId(col.id);
                    }}
                    onDragLeave={() => {
                      if (dropColId === col.id) setDropColId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnColumn(col.id);
                    }}
                    className={`w-12 h-full max-h-full rounded-xl border bg-app-column flex flex-col items-center py-3 gap-3 shrink-0 transition-colors ${
                      isDropTarget
                        ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                        : 'border-app'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleColumnCollapse(col.id)}
                      className="p-1.5 rounded-md text-app-muted hover:text-app-fg hover:bg-app-subtle"
                      title={`Expandir ${col.title}`}
                      aria-label={`Expandir coluna ${col.title}`}
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                    <span className="text-xs font-mono tabular-nums text-app-muted">
                      {colTasks.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => onToggleColumnCollapse(col.id)}
                      className="flex-1 flex items-center justify-center overflow-hidden"
                      title={`Expandir ${col.title}`}
                    >
                      <span
                        className="text-xs font-semibold text-app-fg whitespace-nowrap"
                        style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
                      >
                        {col.title}
                      </span>
                    </button>
                  </div>
                );
              }

              return (
                <section
                  key={col.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropColId(col.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      if (dropColId === col.id) setDropColId(null);
                      setDropTaskTarget(null);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDropOnColumn(col.id);
                  }}
                  className={`w-[292px] sm:w-[304px] max-h-full flex flex-col rounded-xl bg-app-column border shrink-0 transition-colors ${
                    isDropTarget || isColDropTarget
                      ? 'border-[var(--primary)] ring-1 ring-[var(--primary)]/30'
                      : 'border-app'
                  } ${draggingColId === col.id ? 'opacity-60' : ''}`}
                  aria-label={`Coluna ${col.title}`}
                >
                  {/* Column Header */}
                  <div className="px-3.5 pt-3 pb-2.5 flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span
                        draggable
                        onDragStart={(e) => {
                          setDraggingColId(col.id);
                          setDraggingTaskId(null);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', col.id);
                        }}
                        onDragEnd={() => {
                          setDraggingColId(null);
                          setDropColId(null);
                        }}
                        className="cursor-grab active:cursor-grabbing text-app-muted hover:text-app-fg p-0.5 -ml-1 shrink-0"
                        title="Arrastar para reordenar coluna"
                      >
                        <GripVertical className="w-3.5 h-3.5" />
                      </span>

                      {editingColId === col.id ? (
                        <input
                          type="text"
                          value={editingColTitle}
                          autoFocus
                          onChange={(e) => setEditingColTitle(e.target.value)}
                          onBlur={() => {
                            if (editingColTitle.trim()) {
                              onRenameColumn(col.id, editingColTitle.trim());
                            }
                            setEditingColId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              setEditingColId(null);
                            }
                          }}
                          className="flex-1 min-w-0 rounded border border-[var(--primary)] bg-app-card px-2 py-0.5 text-sm font-semibold text-app-fg"
                        />
                      ) : (
                        <h2
                          onDoubleClick={() => {
                            setEditingColId(col.id);
                            setEditingColTitle(col.title);
                          }}
                          className="text-sm font-semibold text-app-fg truncate cursor-text"
                          title="Duplo clique para renomear"
                        >
                          {col.title}
                        </h2>
                      )}

                      <span className="text-xs font-mono tabular-nums text-app-muted shrink-0">
                        {colTasks.length}
                      </span>

                      {col.isCompletion && (
                        <span
                          className="inline-flex items-center shrink-0"
                          title="Coluna de conclusão"
                          style={{ color: 'var(--success-text)' }}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0" data-col-menu>
                      <button
                        type="button"
                        onClick={() => onOpenCreateTask(col.id)}
                        className="p-1.5 rounded-md text-app-muted hover:text-app-fg hover:bg-app-card/80 transition-colors"
                        title={`Adicionar tarefa em ${col.title}`}
                        aria-label={`Adicionar tarefa em ${col.title}`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>

                      <div className="relative">
                        <button
                          type="button"
                          data-col-menu-trigger={col.id}
                          onClick={() =>
                            setOpenColMenuId((cur) => (cur === col.id ? null : col.id))
                          }
                          className="p-1.5 rounded-md text-app-muted hover:text-app-fg hover:bg-app-card/80 transition-colors"
                          aria-label={`Opções da coluna ${col.title}`}
                          aria-haspopup="menu"
                          aria-expanded={openColMenuId === col.id}
                        >
                          <MoreHorizontal className="w-3.5 h-3.5" />
                        </button>
                        {openColMenuId === col.id && (
                          <div
                            role="menu"
                            data-dropdown-open="true"
                            className="absolute right-0 mt-1 w-52 rounded-xl bg-app-card border border-app modal-shadow py-1.5 z-40"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenColMenuId(null);
                                onOpenCreateTask(col.id);
                              }}
                              className="w-full px-3.5 py-2 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                            >
                              <Plus className="w-3.5 h-3.5 text-app-muted" />
                              <span>Nova tarefa aqui</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenColMenuId(null);
                                setEditingColId(col.id);
                                setEditingColTitle(col.title);
                              }}
                              className="w-full px-3.5 py-2 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                            >
                              <Pencil className="w-3.5 h-3.5 text-app-muted" />
                              <span>Renomear coluna</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenColMenuId(null);
                                onToggleColumnCollapse(col.id);
                              }}
                              className="w-full px-3.5 py-2 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                            >
                              <ChevronLeft className="w-3.5 h-3.5 text-app-muted" />
                              <span>Recolher coluna</span>
                            </button>
                            {colIdx > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenColMenuId(null);
                                  onMoveColumnStep(col.id, -1);
                                }}
                                className="w-full px-3.5 py-2 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                              >
                                <ChevronLeft className="w-3.5 h-3.5 text-app-muted" />
                                <span>Mover para a esquerda</span>
                              </button>
                            )}
                            {colIdx < sortedColumns.length - 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenColMenuId(null);
                                  onMoveColumnStep(col.id, 1);
                                }}
                                className="w-full px-3.5 py-2 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                              >
                                <ChevronRight className="w-3.5 h-3.5 text-app-muted" />
                                <span>Mover para a direita</span>
                              </button>
                            )}
                            {!col.isCompletion && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenColMenuId(null);
                                  onSetCompletionColumn(col.id);
                                }}
                                className="w-full px-3.5 py-2 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                              >
                                <Check className="w-3.5 h-3.5 text-app-muted" />
                                <span>Definir como conclusão</span>
                              </button>
                            )}
                            {sortedColumns.length > 1 && (
                              <>
                                <div className="my-1 border-t border-app" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenColMenuId(null);
                                    setColToDelete(col);
                                  }}
                                  className="w-full px-3.5 py-2 text-xs hover:bg-app-subtle flex items-center gap-2 text-left"
                                  style={{ color: 'var(--destructive-text)' }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Excluir coluna</span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Cards List */}
                  <div className="flex-1 overflow-y-auto app-scroll px-2.5 pb-2.5 space-y-2.5 min-h-[72px]">
                    {colTasks.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-app-strong px-3 py-6 text-center">
                        <p className="text-xs text-app-muted">Nenhuma tarefa nesta coluna</p>
                        <button
                          type="button"
                          onClick={() => onOpenCreateTask(col.id)}
                          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-app-primary hover:underline"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Adicionar tarefa</span>
                        </button>
                      </div>
                    ) : (
                      colTasks.map((task) => {
                        const overdue = isTaskOverdue(task.dueDate, col.isCompletion);
                        const dueToday = !col.isCompletion && isDueToday(task.dueDate);
                        const doneCheck = task.checklist.filter((i) => i.completed).length;
                        const totalCheck = task.checklist.length;
                        const isDragging = draggingTaskId === task.id;
                        const showBeforeLine =
                          dropTaskTarget?.columnId === col.id &&
                          dropTaskTarget.taskId === task.id &&
                          dropTaskTarget.position === 'before' &&
                          draggingTaskId !== task.id;
                        const showAfterLine =
                          dropTaskTarget?.columnId === col.id &&
                          dropTaskTarget.taskId === task.id &&
                          dropTaskTarget.position === 'after' &&
                          draggingTaskId !== task.id;

                        return (
                          <div key={task.id} className="relative">
                            {showBeforeLine && (
                              <div
                                className="h-0.5 rounded-full mb-2"
                                style={{ backgroundColor: 'var(--primary)' }}
                              />
                            )}
                            <article
                              draggable
                              onDragStart={(e) => {
                                setDraggingTaskId(task.id);
                                setDraggingColId(null);
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', task.id);
                              }}
                              onDragEnd={() => {
                                setDraggingTaskId(null);
                                setDropColId(null);
                                setDropTaskTarget(null);
                              }}
                              onDragOver={(e) => {
                                if (draggingColId) return;
                                e.preventDefault();
                                e.stopPropagation();
                                setDropColId(col.id);
                                if (sortBy !== 'manual') {
                                  setDropTaskTarget(null);
                                  return;
                                }
                                const rect = e.currentTarget.getBoundingClientRect();
                                const pos =
                                  e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                                setDropTaskTarget({
                                  columnId: col.id,
                                  taskId: task.id,
                                  position: pos,
                                });
                              }}
                              onClick={() => onOpenTask(task.id)}
                              className={`group relative rounded-lg bg-app-card border border-app p-3.5 cursor-pointer card-shadow card-shadow-hover hover:border-app-strong transition-all select-none ${
                                isDragging ? 'opacity-40' : ''
                              }`}
                            >
                              {/* Title + context trigger */}
                              <div className="flex items-start justify-between gap-2">
                                <h3
                                  className={`text-sm font-medium leading-snug line-clamp-2 ${
                                    col.isCompletion
                                      ? 'line-through text-app-muted'
                                      : 'text-app-fg'
                                  }`}
                                >
                                  {task.title}
                                </h3>
                                <div
                                  className="relative shrink-0 -mr-1 -mt-0.5"
                                  data-card-menu
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    data-card-menu-trigger={task.id}
                                    onClick={() =>
                                      setOpenCardMenuId((cur) =>
                                        cur === task.id ? null : task.id
                                      )
                                    }
                                    className={`p-1 rounded text-app-muted hover:text-app-fg hover:bg-app-subtle focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity ${
                                      openCardMenuId === task.id
                                        ? 'opacity-100'
                                        : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
                                    }`}
                                    aria-label={`Ações para ${task.title}`}
                                    aria-haspopup="menu"
                                    aria-expanded={openCardMenuId === task.id}
                                  >
                                    <MoreHorizontal className="w-4 h-4" />
                                  </button>

                                  {openCardMenuId === task.id && (
                                    <div
                                      role="menu"
                                      data-dropdown-open="true"
                                      className="absolute right-0 mt-1 w-44 rounded-xl bg-app-card border border-app modal-shadow py-1.5 z-40"
                                    >
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenCardMenuId(null);
                                          onOpenTask(task.id);
                                        }}
                                        className="w-full px-3 py-1.5 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                                      >
                                        <Pencil className="w-3.5 h-3.5 text-app-muted" />
                                        <span>Editar</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenCardMenuId(null);
                                          onDuplicateTask(task.id);
                                        }}
                                        className="w-full px-3 py-1.5 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                                      >
                                        <Copy className="w-3.5 h-3.5 text-app-muted" />
                                        <span>Duplicar</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenCardMenuId(null);
                                          onArchiveTask(task.id);
                                        }}
                                        className="w-full px-3 py-1.5 text-xs text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                                      >
                                        <Archive className="w-3.5 h-3.5 text-app-muted" />
                                        <span>Arquivar</span>
                                      </button>
                                      <div className="my-1 border-t border-app" />
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenCardMenuId(null);
                                          setTaskToDelete(task);
                                        }}
                                        className="w-full px-3 py-1.5 text-xs hover:bg-app-subtle flex items-center gap-2 text-left"
                                        style={{ color: 'var(--destructive-text)' }}
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        <span>Excluir</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Summary description */}
                              {task.description && (
                                <p className="mt-1.5 text-xs text-app-muted leading-relaxed line-clamp-2">
                                  {task.description}
                                </p>
                              )}

                              {/* Tags (unboxed, clean typographic list) */}
                              {task.tags.length > 0 && (
                                <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                  {task.tags.slice(0, 3).map((tg) => (
                                    <TagText key={tg} name={tg} tags={tags} />
                                  ))}
                                  {task.tags.length > 3 && (
                                    <span className="text-xs text-app-muted tabular-nums">
                                      +{task.tags.length - 3}
                                    </span>
                                  )}
                                </div>
                              )}

                              {/* Metadata Footer (Priority, Due Date, Checklist, Comments) */}
                              <div className="mt-3 pt-2.5 border-t border-app flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <PriorityIndicator priority={task.priority} />

                                  {task.dueDate && (
                                    <span
                                      className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
                                      style={{
                                        color: overdue
                                          ? 'var(--destructive-text)'
                                          : dueToday
                                          ? 'var(--warning-text)'
                                          : 'var(--muted-foreground)',
                                      }}
                                      title={overdue ? 'Prazo vencido' : 'Data de vencimento'}
                                    >
                                      <Calendar className="w-3 h-3 shrink-0" />
                                      <span>{formatShortDate(task.dueDate)}</span>
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-2.5 text-app-muted tabular-nums shrink-0">
                                  {totalCheck > 0 && (
                                    <span
                                      className="inline-flex items-center gap-1"
                                      style={
                                        doneCheck === totalCheck
                                          ? { color: 'var(--success-text)' }
                                          : undefined
                                      }
                                      title="Progresso do checklist"
                                    >
                                      <CheckSquare className="w-3 h-3" />
                                      <span>
                                        {doneCheck}/{totalCheck}
                                      </span>
                                    </span>
                                  )}
                                  {task.comments.length > 0 && (
                                    <span
                                      className="inline-flex items-center gap-1"
                                      title="Comentários"
                                    >
                                      <MessageSquare className="w-3 h-3" />
                                      <span>{task.comments.length}</span>
                                    </span>
                                  )}
                                </div>
                              </div>
                            </article>
                            {showAfterLine && (
                              <div
                                className="h-0.5 rounded-full mt-2"
                                style={{ backgroundColor: 'var(--primary)' }}
                              />
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Quick footer add */}
                  <div className="p-2 pt-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenCreateTask(col.id)}
                      className="w-full h-8 rounded-lg flex items-center gap-1.5 px-2.5 text-xs font-medium text-app-muted hover:text-app-fg hover:bg-app-card/80 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nova tarefa</span>
                    </button>
                  </div>
                </section>
              );
            })}

            {/* Add new column */}
            <div className="w-[272px] shrink-0">
              {addingColumn ? (
                <form
                  onSubmit={handleCreateColumnSubmit}
                  className="p-3 rounded-xl bg-app-column border border-app space-y-2.5"
                >
                  <input
                    type="text"
                    value={newColTitle}
                    autoFocus
                    onChange={(e) => setNewColTitle(e.target.value)}
                    placeholder="Nome da coluna..."
                    className="w-full h-9 rounded-lg border border-app bg-app-card px-3 text-sm text-app-fg placeholder:text-app-muted"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-lg bg-app-primary text-white text-xs font-medium"
                    >
                      Criar coluna
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingColumn(false);
                        setNewColTitle('');
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-app-muted hover:text-app-fg"
                    >
                      Cancelar
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingColumn(true)}
                  className="w-full h-11 rounded-xl border border-dashed border-app-strong text-sm font-medium text-app-muted hover:text-app-fg hover:bg-app-column transition-colors flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Nova coluna</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Confirm delete task */}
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

      {/* Safe delete column */}
      {(() => {
        const counts = colToDelete
          ? getColumnTaskCounts(tasks, colToDelete.id)
          : { activeCount: 0, archivedCount: 0, totalCount: 0 };
        return (
          <DeleteColumnDialog
            column={colToDelete}
            taskCount={counts.activeCount}
            archivedCount={counts.archivedCount}
            otherColumns={sortedColumns.filter((c) => c.id !== colToDelete?.id)}
            onCancel={() => setColToDelete(null)}
            onConfirm={(strategy) => {
              if (colToDelete) onDeleteColumn(colToDelete.id, strategy);
              setColToDelete(null);
            }}
          />
        );
      })()}
    </div>
  );
}
