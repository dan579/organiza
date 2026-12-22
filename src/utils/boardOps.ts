import { DEMO_USER_IDENTITY, UserActorInfo } from '../identity/userIdentity';
import {
  BoardState,
  HistoryEventType,
  KanbanColumn,
  PRIORITY_META,
  TAG_PALETTE,
  TagDefinition,
  Task,
  TaskHistoryEvent,
  TaskPriority,
} from '../types';
import { createId, formatShortDate } from './date';

export interface CreateTaskParams {
  title: string;
  description?: string;
  columnId: string;
  priority?: TaskPriority;
  dueDate?: string | null;
  tags?: string[];
}

export interface OpsRuntimeOptions {
  now?: string;
  idFactory?: (prefix: string) => string;
  actor?: UserActorInfo;
}

export type DeleteColumnStrategy =
  | { action: 'move'; targetColumnId: string }
  | { action: 'archive' };

export type MutationStatus = 'applied' | 'noop' | 'failed';

export interface MutationResult<T = undefined> {
  status: MutationStatus;
  /** True apenas quando houve alteração efetiva no estado ('applied'). */
  changed: boolean;
  /** True quando a alteração ocorreu com persistência automática ativa. */
  persisted: boolean;
  /** Motivo legível em pt-BR para no-op, falha ou modo somente memória. */
  reason: string | null;
  data?: T;
}

function makeHistoryEvent(
  type: HistoryEventType,
  message: string,
  now: string,
  idFactory: (prefix: string) => string,
  actor?: UserActorInfo
): TaskHistoryEvent {
  return {
    id: idFactory('hs'),
    type,
    message,
    actorName: actor?.name ?? DEMO_USER_IDENTITY.name,
    createdAt: now,
  };
}

export interface TaskDropTarget {
  columnId: string;
  taskId: string;
  position: 'before' | 'after';
}

export function normalizeTagLabel(name: string): string {
  return name.trim();
}

export function findTagDefinition(
  tags: TagDefinition[],
  name: string
): TagDefinition | undefined {
  const key = normalizeTagLabel(name).toLowerCase();
  if (!key) return undefined;
  return tags.find((t) => normalizeTagLabel(t.name).toLowerCase() === key);
}

export function hasTag(list: string[], name: string): boolean {
  const key = normalizeTagLabel(name).toLowerCase();
  if (!key) return false;
  return list.some((tg) => normalizeTagLabel(tg).toLowerCase() === key);
}

export function getTagColor(
  tags: TagDefinition[],
  name: string,
  fallback = '#64748B'
): string {
  return findTagDefinition(tags, name)?.color ?? fallback;
}

/**
 * Normaliza, remove vazias, deduplica sem sensibilidade a maiúsculas/minúsculas
 * e preserva o casing canônico das etiquetas já cadastradas.
 */
export function canonicalizeTagList(
  rawTags: string[],
  existingTags: TagDefinition[]
): string[] {
  const canonicalMap = new Map<string, string>();
  existingTags.forEach((tg) => {
    const cleaned = normalizeTagLabel(tg.name);
    if (cleaned) {
      const key = cleaned.toLowerCase();
      if (!canonicalMap.has(key)) canonicalMap.set(key, cleaned);
    }
  });

  const seen = new Set<string>();
  const result: string[] = [];
  rawTags.forEach((raw) => {
    const cleaned = normalizeTagLabel(raw);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(canonicalMap.get(key) ?? cleaned);
  });

  return result;
}

/**
 * Resolve o índice real de inserção dentro de todas as tarefas ativas da coluna de destino,
 * evitando que filtros ativos desloquem o cartão para o meio de tarefas ocultas.
 */
export function resolveTaskDropIndex(
  tasks: Task[],
  targetColumnId: string,
  draggingTaskId: string,
  dropTarget: TaskDropTarget | null
): number {
  const realTargetTasks = tasks
    .filter((t) => !t.isArchived && t.columnId === targetColumnId && t.id !== draggingTaskId)
    .sort((a, b) => a.position - b.position);

  if (!dropTarget || dropTarget.columnId !== targetColumnId) {
    return realTargetTasks.length;
  }

  const targetIdx = realTargetTasks.findIndex((t) => t.id === dropTarget.taskId);
  if (targetIdx === -1) {
    return realTargetTasks.length;
  }

  return dropTarget.position === 'before' ? targetIdx : targetIdx + 1;
}

function formatTagListMessage(action: 'added' | 'removed', names: string[]): string {
  if (action === 'added') {
    return names.length === 1
      ? `Etiqueta adicionada: ${names[0]}.`
      : `Etiquetas adicionadas: ${names.join(', ')}.`;
  }
  return names.length === 1
    ? `Etiqueta removida: ${names[0]}.`
    : `Etiquetas removidas: ${names.join(', ')}.`;
}

export function normalizeColumnPositions(columns: KanbanColumn[]): KanbanColumn[] {
  return [...columns]
    .sort((a, b) => a.position - b.position)
    .map((col, idx) => ({ ...col, position: idx }));
}

export function normalizeTaskPositionsForColumn(tasks: Task[], columnId: string): Task[] {
  const columnTasks = tasks
    .filter((t) => !t.isArchived && t.columnId === columnId)
    .sort((a, b) => a.position - b.position);
  const posMap = new Map<string, number>();
  columnTasks.forEach((t, idx) => posMap.set(t.id, idx));
  return tasks.map((t) => (posMap.has(t.id) ? { ...t, position: posMap.get(t.id)! } : t));
}

/**
 * Atualiza o nome do quadro ignorando valores vazios ou idênticos.
 */
export function applySetBoardName(state: BoardState, boardName: string): BoardState {
  const cleaned = boardName.trim();
  if (!cleaned || cleaned === state.boardName) return state;
  return { ...state, boardName: cleaned };
}

/**
 * Cria uma nova coluna garantindo posição normalizada e unicidade da coluna de conclusão.
 */
export function applyAddColumn(
  state: BoardState,
  title: string,
  isCompletion = false,
  options: OpsRuntimeOptions = {}
): { nextState: BoardState; column: KanbanColumn | null } {
  const cleaned = title.trim();
  if (!cleaned) {
    return { nextState: state, column: null };
  }

  const idFactory = options.idFactory ?? createId;
  const effectiveCompletion = isCompletion || state.columns.length === 0;
  const columns = state.columns.map((c) =>
    effectiveCompletion ? { ...c, isCompletion: false } : c
  );
  const nextCol: KanbanColumn = {
    id: idFactory('col'),
    title: cleaned,
    position: columns.length,
    isCompletion: effectiveCompletion,
    isCollapsed: false,
    accentColor: effectiveCompletion ? '#10B981' : '#64748B',
  };
  const normalized = normalizeColumnPositions([...columns, nextCol]);
  const createdCol = normalized.find((c) => c.id === nextCol.id) ?? nextCol;

  return {
    nextState: {
      ...state,
      columns: normalized,
    },
    column: createdCol,
  };
}

/**
 * Renomeia uma coluna existente ignorando título vazio ou idêntico.
 */
export function applyRenameColumn(
  state: BoardState,
  columnId: string,
  newTitle: string
): BoardState {
  const cleaned = newTitle.trim();
  if (!cleaned) return state;
  const target = state.columns.find((c) => c.id === columnId);
  if (!target || target.title === cleaned) return state;
  return {
    ...state,
    columns: state.columns.map((c) => (c.id === columnId ? { ...c, title: cleaned } : c)),
  };
}

/**
 * Alterna o estado recolhido/expandido de uma coluna existente.
 */
export function applyToggleColumnCollapsed(state: BoardState, columnId: string): BoardState {
  const target = state.columns.find((c) => c.id === columnId);
  if (!target) return state;
  return {
    ...state,
    columns: state.columns.map((c) =>
      c.id === columnId ? { ...c, isCollapsed: !c.isCollapsed } : c
    ),
  };
}

/**
 * Atualiza propriedades editáveis de uma coluna existente sem tocar nas demais.
 */
export function applyUpdateColumn(
  state: BoardState,
  columnId: string,
  patch: Partial<Pick<KanbanColumn, 'title' | 'isCollapsed' | 'accentColor'>>
): BoardState {
  const target = state.columns.find((c) => c.id === columnId);
  if (!target) return state;

  const nextTitle =
    patch.title !== undefined ? patch.title.trim() || target.title : target.title;
  const nextCollapsed =
    patch.isCollapsed !== undefined ? patch.isCollapsed : target.isCollapsed;
  const nextAccent =
    patch.accentColor !== undefined
      ? patch.accentColor.trim() || target.accentColor
      : target.accentColor;

  if (
    nextTitle === target.title &&
    nextCollapsed === target.isCollapsed &&
    nextAccent === target.accentColor
  ) {
    return state;
  }

  return {
    ...state,
    columns: state.columns.map((c) =>
      c.id === columnId
        ? {
            ...c,
            title: nextTitle,
            isCollapsed: nextCollapsed,
            accentColor: nextAccent,
          }
        : c
    ),
  };
}

/**
 * Reordena uma coluna para a posição de outra e normaliza os índices.
 */
export function applyReorderColumn(
  state: BoardState,
  sourceId: string,
  targetId: string
): BoardState {
  if (sourceId === targetId) return state;
  const sorted = [...state.columns].sort((a, b) => a.position - b.position);
  const fromIdx = sorted.findIndex((c) => c.id === sourceId);
  const toIdx = sorted.findIndex((c) => c.id === targetId);
  if (fromIdx === -1 || toIdx === -1) return state;
  const [moved] = sorted.splice(fromIdx, 1);
  sorted.splice(toIdx, 0, moved);
  return {
    ...state,
    columns: sorted.map((c, idx) => ({ ...c, position: idx })),
  };
}

/**
 * Move uma coluna um passo para a esquerda (-1) ou direita (+1) e normaliza posições.
 */
export function applyMoveColumnStep(
  state: BoardState,
  columnId: string,
  direction: -1 | 1
): BoardState {
  const sorted = [...state.columns].sort((a, b) => a.position - b.position);
  const idx = sorted.findIndex((c) => c.id === columnId);
  const targetIdx = idx + direction;
  if (idx === -1 || targetIdx < 0 || targetIdx >= sorted.length) return state;
  const [moved] = sorted.splice(idx, 1);
  sorted.splice(targetIdx, 0, moved);
  return {
    ...state,
    columns: sorted.map((c, i) => ({ ...c, position: i })),
  };
}

/**
 * Exclui uma tarefa existente e normaliza as posições das tarefas ativas da coluna afetada.
 */
export function applyDeleteTask(state: BoardState, taskId: string): BoardState {
  const target = state.tasks.find((t) => t.id === taskId);
  if (!target) return state;
  const remaining = state.tasks.filter((t) => t.id !== taskId);
  return {
    ...state,
    tasks: target.isArchived
      ? remaining
      : normalizeTaskPositionsForColumn(remaining, target.columnId),
  };
}

/**
 * Exclui uma coluna garantindo:
 * - Que nunca seja excluída a última coluna restante.
 * - Que a nova coluna de conclusão (caso a excluída fosse a conclusão) seja calculada ANTES
 *   de atualizar as tarefas e seus campos `completedAt`.
 * - Que tarefas arquivadas tenham apenas sua referência `columnId` ajustada quando necessário,
 *   sem deslocar posições de ativas, sem alterar timestamps e sem duplicar eventos de histórico.
 */
export interface ColumnTaskCounts {
  activeCount: number;
  archivedCount: number;
  totalCount: number;
}

/**
 * Conta tarefas ativas, arquivadas e totais vinculadas a uma coluna.
 */
export function getColumnTaskCounts(tasks: Task[], columnId: string): ColumnTaskCounts {
  let activeCount = 0;
  let archivedCount = 0;
  for (const task of tasks) {
    if (task.columnId !== columnId) continue;
    if (task.isArchived) {
      archivedCount += 1;
    } else {
      activeCount += 1;
    }
  }
  return {
    activeCount,
    archivedCount,
    totalCount: activeCount + archivedCount,
  };
}

/**
 * Retorna a coluna de fallback usada por `applyDeleteColumn` no modo `archive`
 * (prefere uma coluna não-conclusão entre as colunas finais restantes).
 */
export function getDeleteColumnFallbackColumn(
  columns: KanbanColumn[],
  deletingColumnId: string
): KanbanColumn | null {
  if (columns.length <= 1) return null;
  const remainingCols = normalizeColumnPositions(
    columns.filter((c) => c.id !== deletingColumnId)
  );
  if (remainingCols.length === 0) return null;
  const hadCompletionColumn = remainingCols.some((c) => c.isCompletion);
  const promotedCompletionColId = hadCompletionColumn
    ? null
    : remainingCols[remainingCols.length - 1].id;
  const finalCols = hadCompletionColumn
    ? remainingCols
    : remainingCols.map((c) =>
        c.id === promotedCompletionColId ? { ...c, isCompletion: true } : c
      );
  return finalCols.find((c) => !c.isCompletion) ?? finalCols[0];
}

export function applyDeleteColumn(
  state: BoardState,
  columnId: string,
  strategy: DeleteColumnStrategy,
  options: OpsRuntimeOptions = {}
): BoardState {
  if (state.columns.length <= 1) return state;
  const deletingCol = state.columns.find((c) => c.id === columnId);
  if (!deletingCol) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  const remainingCols = normalizeColumnPositions(
    state.columns.filter((c) => c.id !== columnId)
  );

  // Calcula as colunas finais ANTES de processar qualquer tarefa.
  const hadCompletionColumn = remainingCols.some((c) => c.isCompletion);
  const promotedCompletionColId = hadCompletionColumn
    ? null
    : remainingCols[remainingCols.length - 1].id;

  const finalCols = hadCompletionColumn
    ? remainingCols
    : remainingCols.map((c) =>
        c.id === promotedCompletionColId ? { ...c, isCompletion: true } : c
      );

  let nextTasks = state.tasks;

  if (strategy.action === 'move') {
    const targetCol = finalCols.find((c) => c.id === strategy.targetColumnId);
    if (!targetCol) return state;

    const existingActiveCount = state.tasks.filter(
      (t) => !t.isArchived && t.columnId === targetCol.id
    ).length;
    let activeOffset = 0;

    nextTasks = state.tasks.map((task) => {
      if (task.columnId === columnId) {
        if (task.isArchived) {
          // Atualiza apenas a referência de coluna para evitar tarefa órfã,
          // preservando posição, completedAt, updatedAt e histórico.
          return {
            ...task,
            columnId: targetCol.id,
          };
        }

        const pos = existingActiveCount + activeOffset++;
        const nextCompletedAt = targetCol.isCompletion ? task.completedAt || now : null;

        return {
          ...task,
          columnId: targetCol.id,
          position: pos,
          completedAt: nextCompletedAt,
          updatedAt: now,
          history: [
            ...task.history,
            makeHistoryEvent(
              'column_moved',
              `Realocada de "${deletingCol.title}" para "${targetCol.title}" após exclusão da coluna.`,
              now,
              idFactory,
              options.actor
            ),
          ],
        };
      }

      // Se outra coluna foi promovida a conclusão, garante completedAt nas tarefas ativas já nela.
      if (
        promotedCompletionColId &&
        !task.isArchived &&
        task.columnId === promotedCompletionColId &&
        !task.completedAt
      ) {
        return {
          ...task,
          completedAt: now,
          updatedAt: now,
        };
      }

      return task;
    });

    nextTasks = normalizeTaskPositionsForColumn(nextTasks, targetCol.id);
  } else {
    // Prefere uma coluna não-conclusão como fallback seguro para arquivadas.
    const fallbackCol = finalCols.find((c) => !c.isCompletion) ?? finalCols[0];

    nextTasks = state.tasks.map((task) => {
      if (task.columnId === columnId) {
        if (task.isArchived) {
          // Já está arquivada: corrige apenas a referência de coluna sem duplicar evento 'archived'.
          return {
            ...task,
            columnId: fallbackCol.id,
          };
        }

        return {
          ...task,
          columnId: fallbackCol.id,
          isArchived: true,
          updatedAt: now,
          history: [
            ...task.history,
            makeHistoryEvent(
              'archived',
              `Tarefa arquivada após exclusão da coluna "${deletingCol.title}".`,
              now,
              idFactory,
              options.actor
            ),
          ],
        };
      }

      if (
        promotedCompletionColId &&
        !task.isArchived &&
        task.columnId === promotedCompletionColId &&
        !task.completedAt
      ) {
        return {
          ...task,
          completedAt: now,
          updatedAt: now,
        };
      }

      return task;
    });
  }

  return {
    ...state,
    columns: finalCols,
    tasks: nextTasks,
  };
}

/**
 * Move uma tarefa ativa entre colunas ou reordena na mesma coluna.
 * Tarefas arquivadas são estritamente bloqueadas.
 */
export function applyMoveTask(
  state: BoardState,
  taskId: string,
  targetColumnId: string,
  targetIndex?: number,
  options: OpsRuntimeOptions = {}
): BoardState {
  const task = state.tasks.find((t) => t.id === taskId);
  const targetCol = state.columns.find((c) => c.id === targetColumnId);
  if (!task || !targetCol || task.isArchived) return state;

  const sourceCol = state.columns.find((c) => c.id === task.columnId);
  const sameColumn = task.columnId === targetColumnId;
  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  const activeTargetTasks = state.tasks
    .filter((t) => !t.isArchived && t.columnId === targetColumnId && t.id !== taskId)
    .sort((a, b) => a.position - b.position);

  const clampedIndex =
    targetIndex === undefined
      ? activeTargetTasks.length
      : Math.max(0, Math.min(targetIndex, activeTargetTasks.length));

  const nextCompletedAt = targetCol.isCompletion ? task.completedAt || now : null;

  if (sameColumn) {
    const currentActiveInCol = state.tasks
      .filter((t) => !t.isArchived && t.columnId === targetColumnId)
      .sort((a, b) => a.position - b.position);
    const currentIndex = currentActiveInCol.findIndex((t) => t.id === taskId);
    const positionsContiguous = currentActiveInCol.every((t, idx) => t.position === idx);
    if (
      currentIndex === clampedIndex &&
      positionsContiguous &&
      task.completedAt === nextCompletedAt
    ) {
      return state;
    }
  }

  const updatedHistory =
    sameColumn || !sourceCol
      ? task.history
      : [
          ...task.history,
          makeHistoryEvent(
            'column_moved',
            `Movida de "${sourceCol.title}" para "${targetCol.title}".`,
            now,
            idFactory,
            options.actor
          ),
        ];

  const movedTask: Task = {
    ...task,
    columnId: targetColumnId,
    completedAt: nextCompletedAt,
    updatedAt: sameColumn ? task.updatedAt : now,
    history: updatedHistory,
  };

  activeTargetTasks.splice(clampedIndex, 0, movedTask);
  const newPosMap = new Map<string, number>();
  activeTargetTasks.forEach((t, idx) => newPosMap.set(t.id, idx));

  let nextTasks = state.tasks.map((t) => {
    if (t.id === taskId) {
      return { ...movedTask, position: newPosMap.get(taskId) ?? 0 };
    }
    if (newPosMap.has(t.id)) {
      return { ...t, position: newPosMap.get(t.id)! };
    }
    return t;
  });

  if (!sameColumn && sourceCol) {
    nextTasks = normalizeTaskPositionsForColumn(nextTasks, sourceCol.id);
  }

  return {
    ...state,
    tasks: nextTasks,
  };
}

/**
 * Cria o objeto Task e as novas etiquetas de forma pura a partir do estado atual.
 * Retorna `created: null` se título vazio ou não houver colunas válidas.
 */
export function buildCreatedTask(
  state: BoardState,
  input: CreateTaskParams,
  options: OpsRuntimeOptions = {}
): Task | null {
  const title = input.title.trim();
  if (!title) return null;

  const col = state.columns.find((c) => c.id === input.columnId) || state.columns[0];
  if (!col) return null;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;
  const position = state.tasks.filter((t) => !t.isArchived && t.columnId === col.id).length;
  const tags = canonicalizeTagList(input.tags ?? [], state.tags);

  return {
    id: idFactory('task'),
    title,
    description: (input.description ?? '').trim(),
    columnId: col.id,
    position,
    priority: input.priority ?? 'media',
    tags,
    dueDate: input.dueDate || null,
    checklist: [],
    comments: [],
    history: [
      makeHistoryEvent('created', `Tarefa criada na coluna "${col.title}".`, now, idFactory, options.actor),
    ],
    createdAt: now,
    updatedAt: now,
    completedAt: col.isCompletion ? now : null,
    isArchived: false,
  };
}

/**
 * Insere uma tarefa pré-construída de forma idempotente (evita duplicação em React StrictMode).
 */
export function insertCreatedTaskIdempotent(state: BoardState, task: Task): BoardState {
  if (state.tasks.some((t) => t.id === task.id)) {
    return state;
  }

  const col = state.columns.find((c) => c.id === task.columnId) || state.columns[0];
  if (!col) return state;

  const canonicalTags = canonicalizeTagList(task.tags, state.tags);
  const nextTags = [...state.tags];
  canonicalTags.forEach((tag) => {
    if (!nextTags.some((t) => normalizeTagLabel(t.name).toLowerCase() === tag.toLowerCase())) {
      nextTags.push({
        name: tag,
        color: TAG_PALETTE[nextTags.length % TAG_PALETTE.length],
      });
    }
  });

  const position = state.tasks.filter((t) => !t.isArchived && t.columnId === col.id).length;
  const tagsChanged =
    canonicalTags.length !== task.tags.length ||
    canonicalTags.some((tg, idx) => tg !== task.tags[idx]);

  const preparedTask: Task =
    col.id === task.columnId && position === task.position && !tagsChanged
      ? task
      : {
          ...task,
          tags: canonicalTags,
          columnId: col.id,
          position,
          completedAt: col.isCompletion ? task.completedAt || task.createdAt : null,
        };

  return {
    ...state,
    tags: nextTags,
    tasks: [...state.tasks, preparedTask],
  };
}

export function applyCreateTask(
  state: BoardState,
  input: CreateTaskParams,
  options: OpsRuntimeOptions = {}
): { nextState: BoardState; created: Task | null } {
  const created = buildCreatedTask(state, input, options);
  if (!created) {
    return { nextState: state, created: null };
  }
  const nextState = insertCreatedTaskIdempotent(state, created);
  return { nextState, created: nextState.tasks.find((t) => t.id === created.id) ?? created };
}

/**
 * Constrói uma cópia pura de uma tarefa ativa existente.
 * Tarefas arquivadas ou com coluna inválida não podem ser duplicadas.
 */
export function buildDuplicatedTask(
  state: BoardState,
  taskId: string,
  options: OpsRuntimeOptions = {}
): Task | null {
  const original = state.tasks.find((t) => t.id === taskId);
  if (!original || original.isArchived) return null;

  const col = state.columns.find((c) => c.id === original.columnId);
  if (!col) return null;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;
  const position = state.tasks.filter((t) => !t.isArchived && t.columnId === col.id).length;

  return {
    ...original,
    id: idFactory('task'),
    title: `${original.title} (cópia)`,
    position,
    tags: canonicalizeTagList(original.tags, state.tags),
    checklist: original.checklist.map((item) => ({
      ...item,
      id: idFactory('ck'),
      completed: false,
      createdAt: now,
    })),
    comments: [],
    history: [
      makeHistoryEvent(
        'created',
        `Duplicada a partir de "${original.title}".`,
        now,
        idFactory,
        options.actor
      ),
    ],
    createdAt: now,
    updatedAt: now,
    completedAt: col.isCompletion ? now : null,
    isArchived: false,
  };
}

export function applyDuplicateTask(
  state: BoardState,
  taskId: string,
  options: OpsRuntimeOptions = {}
): { nextState: BoardState; duplicated: Task | null } {
  const duplicated = buildDuplicatedTask(state, taskId, options);
  if (!duplicated) {
    return { nextState: state, duplicated: null };
  }
  const nextState = insertCreatedTaskIdempotent(state, duplicated);
  return {
    nextState,
    duplicated: nextState.tasks.find((t) => t.id === duplicated.id) ?? duplicated,
  };
}

/**
 * Arquiva uma tarefa de forma idempotente.
 */
export function applyArchiveTask(
  state: BoardState,
  taskId: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const target = state.tasks.find((t) => t.id === taskId);
  if (!target || target.isArchived) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  let nextTasks = state.tasks.map((t) =>
    t.id === taskId
      ? {
          ...t,
          isArchived: true,
          updatedAt: now,
          history: [
            ...t.history,
            makeHistoryEvent('archived', 'Tarefa arquivada.', now, idFactory, options.actor),
          ],
        }
      : t
  );
  nextTasks = normalizeTaskPositionsForColumn(nextTasks, target.columnId);

  return {
    ...state,
    tasks: nextTasks,
  };
}

/**
 * Restaura uma tarefa arquivada de forma idempotente e segura.
 */
export function applyRestoreTask(
  state: BoardState,
  taskId: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const target = state.tasks.find((t) => t.id === taskId);
  if (!target || !target.isArchived || state.columns.length === 0) return state;

  const originalColExists = state.columns.some((c) => c.id === target.columnId);
  const targetCol = originalColExists
    ? state.columns.find((c) => c.id === target.columnId)!
    : state.columns[0];

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;
  const pos = state.tasks.filter((t) => !t.isArchived && t.columnId === targetCol.id).length;

  let nextTasks = state.tasks.map((t) =>
    t.id === taskId
      ? {
          ...t,
          isArchived: false,
          columnId: targetCol.id,
          position: pos,
          completedAt: targetCol.isCompletion ? t.completedAt || now : null,
          updatedAt: now,
          history: [
            ...t.history,
            makeHistoryEvent(
              'restored',
              `Tarefa restaurada na coluna "${targetCol.title}".`,
              now,
              idFactory,
              options.actor
            ),
          ],
        }
      : t
  );

  nextTasks = normalizeTaskPositionsForColumn(nextTasks, targetCol.id);
  if (originalColExists && target.columnId !== targetCol.id) {
    nextTasks = normalizeTaskPositionsForColumn(nextTasks, target.columnId);
  }

  return {
    ...state,
    tasks: nextTasks,
  };
}

/**
 * Atualiza campos de uma tarefa existente.
 * Retorna o estado anterior sem criar etiquetas globais caso `taskId` não exista.
 */
export function applyUpdateTask(
  state: BoardState,
  taskId: string,
  patch: Partial<Pick<Task, 'title' | 'description' | 'priority' | 'dueDate' | 'tags'>>,
  options: OpsRuntimeOptions = {}
): BoardState {
  const existingTask = state.tasks.find((t) => t.id === taskId);
  if (!existingTask) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  const nextTags = [...state.tags];
  const canonicalPatchTags =
    patch.tags !== undefined ? canonicalizeTagList(patch.tags, state.tags) : undefined;

  let tagsAddedToGlobal = false;
  if (canonicalPatchTags) {
    canonicalPatchTags.forEach((tag) => {
      if (!nextTags.some((t) => normalizeTagLabel(t.name).toLowerCase() === tag.toLowerCase())) {
        tagsAddedToGlobal = true;
        nextTags.push({
          name: tag,
          color: TAG_PALETTE[nextTags.length % TAG_PALETTE.length],
        });
      }
    });
  }

  let taskMutated = false;
  const nextTasks = state.tasks.map((task) => {
      if (task.id !== taskId) return task;
      const events: TaskHistoryEvent[] = [];

      if (patch.title !== undefined) {
        const cleaned = patch.title.trim();
        if (cleaned && cleaned !== task.title) {
          events.push(
            makeHistoryEvent(
              'title_changed',
              `Título alterado para "${cleaned}".`,
              now,
              idFactory,
              options.actor
            )
          );
        }
      }

      if (patch.description !== undefined && patch.description !== task.description) {
        events.push(
          makeHistoryEvent(
            'description_changed',
            'Descrição atualizada.',
            now,
            idFactory,
            options.actor
          )
        );
      }

      if (patch.priority !== undefined && patch.priority !== task.priority) {
        events.push(
          makeHistoryEvent(
            'priority_changed',
            `Prioridade alterada de "${PRIORITY_META[task.priority].label}" para "${PRIORITY_META[patch.priority].label}".`,
            now,
            idFactory,
            options.actor
          )
        );
      }

      if (patch.dueDate !== undefined && patch.dueDate !== task.dueDate) {
        if (!patch.dueDate) {
          events.push(
            makeHistoryEvent(
              'due_date_changed',
              'Data de vencimento removida.',
              now,
              idFactory,
              options.actor
            )
          );
        } else if (!task.dueDate) {
          events.push(
            makeHistoryEvent(
              'due_date_changed',
              `Prazo definido para ${formatShortDate(patch.dueDate)}.`,
              now,
              idFactory,
              options.actor
            )
          );
        } else {
          events.push(
            makeHistoryEvent(
              'due_date_changed',
              `Prazo alterado de ${formatShortDate(task.dueDate)} para ${formatShortDate(patch.dueDate)}.`,
              now,
              idFactory,
              options.actor
            )
          );
        }
      }

      if (canonicalPatchTags !== undefined) {
        const prevMap = new Map<string, string>();
        task.tags.forEach((tg) => {
          const cleaned = normalizeTagLabel(tg);
          if (cleaned && !prevMap.has(cleaned.toLowerCase())) {
            prevMap.set(cleaned.toLowerCase(), cleaned);
          }
        });
        const nextMap = new Map<string, string>();
        canonicalPatchTags.forEach((tg) => {
          nextMap.set(tg.toLowerCase(), tg);
        });

        const added: string[] = [];
        const removed: string[] = [];
        nextMap.forEach((label, key) => {
          if (!prevMap.has(key)) added.push(label);
        });
        prevMap.forEach((label, key) => {
          if (!nextMap.has(key)) removed.push(label);
        });

        if (added.length > 0 && removed.length > 0) {
          events.push(
            makeHistoryEvent(
              'tags_changed',
              `Etiquetas adicionadas: ${added.join(', ')}; removidas: ${removed.join(', ')}.`,
              now,
              idFactory,
              options.actor
            )
          );
        } else if (added.length > 0) {
          events.push(
            makeHistoryEvent(
              'tags_changed',
              formatTagListMessage('added', added),
              now,
              idFactory,
              options.actor
            )
          );
        } else if (removed.length > 0) {
          events.push(
            makeHistoryEvent(
              'tags_changed',
              formatTagListMessage('removed', removed),
              now,
              idFactory,
              options.actor
            )
          );
        }
      }

      const nextTitle =
        patch.title !== undefined ? patch.title.trim() || task.title : task.title;
      const nextTagsForTask = canonicalPatchTags ?? task.tags;
      const tagsListChanged =
        nextTagsForTask.length !== task.tags.length ||
        nextTagsForTask.some((tg, idx) => tg !== task.tags[idx]);
      const fieldChanged =
        events.length > 0 ||
        nextTitle !== task.title ||
        (patch.description !== undefined && patch.description !== task.description) ||
        (patch.priority !== undefined && patch.priority !== task.priority) ||
        (patch.dueDate !== undefined && patch.dueDate !== task.dueDate) ||
        tagsListChanged;

      if (!fieldChanged) {
        return task;
      }

      taskMutated = true;
      return {
        ...task,
        ...patch,
        tags: nextTagsForTask,
        title: nextTitle,
        updatedAt: events.length > 0 ? now : task.updatedAt,
        history: events.length > 0 ? [...task.history, ...events] : task.history,
      };
    });

  if (!taskMutated && !tagsAddedToGlobal) {
    return state;
  }

  return {
    ...state,
    tags: tagsAddedToGlobal ? nextTags : state.tags,
    tasks: nextTasks,
  };
}

/**
 * Cadastra uma nova etiqueta garantindo unicidade case-insensitive e label normalizado.
 */
export function applyEnsureTag(
  state: BoardState,
  tagName: string,
  color?: string
): BoardState {
  const cleaned = normalizeTagLabel(tagName);
  if (!cleaned) return state;
  if (findTagDefinition(state.tags, cleaned)) {
    return state;
  }
  const nextColor = color ?? TAG_PALETTE[state.tags.length % TAG_PALETTE.length];
  return {
    ...state,
    tags: [...state.tags, { name: cleaned, color: nextColor }],
  };
}

/**
 * Renomeia uma etiqueta sem sensibilidade a maiúsculas/minúsculas, deduplica etiquetas
 * nas tarefas afetadas e registra evento no histórico apenas quando houver alteração real.
 */
export function applyRenameTag(
  state: BoardState,
  oldName: string,
  newName: string,
  newColor?: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleanedOld = normalizeTagLabel(oldName);
  const cleanedNew = normalizeTagLabel(newName);
  if (!cleanedOld || !cleanedNew) return state;

  const oldKey = cleanedOld.toLowerCase();
  const newKey = cleanedNew.toLowerCase();

  const existingDef = state.tags.find((t) => normalizeTagLabel(t.name).toLowerCase() === oldKey);
  const usedInTasks = state.tasks.some((task) => hasTag(task.tags, cleanedOld));
  if (!existingDef && !usedInTasks) return state;

  const collides = state.tags.some((t) => {
    const k = normalizeTagLabel(t.name).toLowerCase();
    return k === newKey && k !== oldKey;
  });
  if (collides) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  const nextColorValue = newColor ?? existingDef?.color;
  const defChanged =
    existingDef !== undefined &&
    (existingDef.name !== cleanedNew ||
      (nextColorValue !== undefined && existingDef.color !== nextColorValue));

  let anyTaskChanged = false;
  const nextTasks = state.tasks.map((task) => {
    if (!hasTag(task.tags, cleanedOld)) return task;

    const seen = new Set<string>();
    const nextTaskTags: string[] = [];
    let replacedLabel: string | null = null;
    task.tags.forEach((tg) => {
      const cleaned = normalizeTagLabel(tg);
      if (!cleaned) return;
      const isMatch = cleaned.toLowerCase() === oldKey;
      const candidate = isMatch ? cleanedNew : cleaned;
      if (isMatch && replacedLabel === null) {
        replacedLabel = cleaned;
      }
      const key = candidate.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        nextTaskTags.push(candidate);
      }
    });

    const listChanged =
      nextTaskTags.length !== task.tags.length ||
      nextTaskTags.some((tg, idx) => tg !== task.tags[idx]);

    if (!listChanged) return task;
    anyTaskChanged = true;

    const previousLabel = replacedLabel ?? existingDef?.name ?? cleanedOld;
    const message =
      previousLabel !== cleanedNew
        ? `Etiqueta renomeada de "${previousLabel}" para "${cleanedNew}".`
        : `Etiquetas padronizadas: ${cleanedNew}.`;

    return {
      ...task,
      tags: nextTaskTags,
      updatedAt: now,
      history: [
        ...task.history,
        makeHistoryEvent('tags_changed', message, now, idFactory, options.actor),
      ],
    };
  });

  if (!defChanged && !anyTaskChanged) return state;

  return {
    ...state,
    tags: state.tags.map((t) =>
      normalizeTagLabel(t.name).toLowerCase() === oldKey
        ? { name: cleanedNew, color: newColor ?? t.color }
        : t
    ),
    tasks: nextTasks,
  };
}

/**
 * Remove uma etiqueta de forma case-insensitive e registra histórico apenas nas tarefas que a possuíam.
 */
export function applyDeleteTag(
  state: BoardState,
  tagName: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = normalizeTagLabel(tagName);
  if (!cleaned) return state;
  const targetKey = cleaned.toLowerCase();

  const existingDef = state.tags.find((t) => normalizeTagLabel(t.name).toLowerCase() === targetKey);
  const usedInTasks = state.tasks.some((task) => hasTag(task.tags, cleaned));
  if (!existingDef && !usedInTasks) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  const nextTasks = state.tasks.map((task) => {
    if (!hasTag(task.tags, cleaned)) return task;

    const removedLabel =
      task.tags.find((tg) => normalizeTagLabel(tg).toLowerCase() === targetKey) ??
      existingDef?.name ??
      cleaned;

    return {
      ...task,
      tags: task.tags.filter((tg) => normalizeTagLabel(tg).toLowerCase() !== targetKey),
      updatedAt: now,
      history: [
        ...task.history,
        makeHistoryEvent(
          'tags_changed',
          `Etiqueta removida: "${removedLabel}".`,
          now,
          idFactory,
          options.actor
        ),
      ],
    };
  });

  return {
    ...state,
    tags: state.tags.filter((t) => normalizeTagLabel(t.name).toLowerCase() !== targetKey),
    tasks: nextTasks,
  };
}

/**
 * Associa uma etiqueta a uma tarefa (criando a definição global se necessário)
 * de forma case-insensitive e idempotente.
 */
export function applyAttachTagToTask(
  state: BoardState,
  taskId: string,
  tagName: string,
  color?: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = normalizeTagLabel(tagName);
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;

  const existingDef = findTagDefinition(state.tags, cleaned);
  const canonical = existingDef?.name ?? cleaned;
  const alreadyAttached = hasTag(task.tags, canonical);
  if (alreadyAttached && existingDef) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  const nextTags = existingDef
    ? state.tags
    : [
        ...state.tags,
        {
          name: canonical,
          color: color ?? TAG_PALETTE[state.tags.length % TAG_PALETTE.length],
        },
      ];

  const nextTasks = alreadyAttached
    ? state.tasks
    : state.tasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              tags: [...t.tags, canonical],
              updatedAt: now,
              history: [
                ...t.history,
                makeHistoryEvent(
                  'tags_changed',
                  formatTagListMessage('added', [canonical]),
                  now,
                  idFactory,
                  options.actor
                ),
              ],
            }
          : t
      );

  return {
    ...state,
    tags: nextTags,
    tasks: nextTasks,
  };
}

/**
 * Remove a associação de uma etiqueta em uma tarefa específica sem excluir
 * a definição global do quadro.
 */
export function applyDetachTagFromTask(
  state: BoardState,
  taskId: string,
  tagName: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = normalizeTagLabel(tagName);
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task || !hasTag(task.tags, cleaned)) return state;

  const targetKey = cleaned.toLowerCase();
  const removedLabel =
    task.tags.find((tg) => normalizeTagLabel(tg).toLowerCase() === targetKey) ?? cleaned;
  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            tags: t.tags.filter((tg) => normalizeTagLabel(tg).toLowerCase() !== targetKey),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'tags_changed',
                formatTagListMessage('removed', [removedLabel]),
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}

/**
 * Registra um evento explícito de histórico em uma tarefa existente.
 */
export function applyAppendHistoryEvent(
  state: BoardState,
  taskId: string,
  eventType: HistoryEventType,
  message: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = message.trim();
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            history: [
              ...t.history,
              makeHistoryEvent(eventType, cleaned, now, idFactory, options.actor),
            ],
          }
        : t
    ),
  };
}

/**
 * Define a coluna de conclusão evitando no-ops e registrando histórico nas tarefas
 * ativas cujo status de conclusão realmente mudou.
 */
export function applySetCompletionColumn(
  state: BoardState,
  columnId: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const targetCol = state.columns.find((c) => c.id === columnId);
  if (!targetCol || targetCol.isCompletion) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    columns: state.columns.map((c) => ({
      ...c,
      isCompletion: c.id === columnId,
    })),
    tasks: state.tasks.map((task) => {
      if (task.isArchived) return task;
      if (task.columnId === columnId && !task.completedAt) {
        return {
          ...task,
          completedAt: now,
          updatedAt: now,
          history: [
            ...task.history,
            makeHistoryEvent(
              'completion_changed',
              `Marcada como concluída ao definir "${targetCol.title}" como coluna de conclusão.`,
              now,
              idFactory,
              options.actor
            ),
          ],
        };
      }
      if (task.columnId !== columnId && task.completedAt) {
        return {
          ...task,
          completedAt: null,
          updatedAt: now,
          history: [
            ...task.history,
            makeHistoryEvent(
              'completion_changed',
              `Reaberta após mudança da coluna de conclusão para "${targetCol.title}".`,
              now,
              idFactory,
              options.actor
            ),
          ],
        };
      }
      return task;
    }),
  };
}

// --- Checklist ---
export function applyAddChecklistItem(
  state: BoardState,
  taskId: string,
  text: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = text.trim();
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            checklist: [
              ...t.checklist,
              { id: idFactory('ck'), text: cleaned, completed: false, createdAt: now },
            ],
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'checklist_updated',
                `Item adicionado ao checklist: "${cleaned}".`,
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}

export function applyToggleChecklistItem(
  state: BoardState,
  taskId: string,
  itemId: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const task = state.tasks.find((t) => t.id === taskId);
  const item = task?.checklist.find((c) => c.id === itemId);
  if (!task || !item) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;
  const nextDone = !item.completed;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            checklist: t.checklist.map((c) =>
              c.id === itemId ? { ...c, completed: nextDone } : c
            ),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'checklist_updated',
                nextDone
                  ? `Checklist marcado como concluído: "${item.text}".`
                  : `Checklist reaberto: "${item.text}".`,
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}

export function applyUpdateChecklistItem(
  state: BoardState,
  taskId: string,
  itemId: string,
  text: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = text.trim();
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  const item = task?.checklist.find((c) => c.id === itemId);
  if (!task || !item || item.text === cleaned) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            checklist: t.checklist.map((c) => (c.id === itemId ? { ...c, text: cleaned } : c)),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'checklist_updated',
                `Item do checklist editado para "${cleaned}".`,
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}

export function applyDeleteChecklistItem(
  state: BoardState,
  taskId: string,
  itemId: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const task = state.tasks.find((t) => t.id === taskId);
  const item = task?.checklist.find((c) => c.id === itemId);
  if (!task || !item) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            checklist: t.checklist.filter((c) => c.id !== itemId),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'checklist_updated',
                `Item removido do checklist: "${item.text}".`,
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}

// --- Comments ---
export function applyAddComment(
  state: BoardState,
  taskId: string,
  content: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = content.trim();
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;
  const actor = options.actor ?? DEMO_USER_IDENTITY;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            comments: [
              ...t.comments,
              {
                id: idFactory('cm'),
                authorName: actor.name,
                authorAvatar: actor.avatar,
                content: cleaned,
                createdAt: now,
              },
            ],
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent('comment_added', 'Comentário adicionado.', now, idFactory, actor),
            ],
          }
        : t
    ),
  };
}

export function applyUpdateComment(
  state: BoardState,
  taskId: string,
  commentId: string,
  content: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const cleaned = content.trim();
  if (!cleaned) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  const comment = task?.comments.find((c) => c.id === commentId);
  if (!task || !comment || comment.content === cleaned) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            comments: t.comments.map((c) =>
              c.id === commentId ? { ...c, content: cleaned, updatedAt: now } : c
            ),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'comment_updated',
                'Comentário editado.',
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}

export function applyDeleteComment(
  state: BoardState,
  taskId: string,
  commentId: string,
  options: OpsRuntimeOptions = {}
): BoardState {
  const task = state.tasks.find((t) => t.id === taskId);
  const comment = task?.comments.find((c) => c.id === commentId);
  if (!task || !comment) return state;

  const now = options.now ?? new Date().toISOString();
  const idFactory = options.idFactory ?? createId;

  return {
    ...state,
    tasks: state.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            comments: t.comments.filter((c) => c.id !== commentId),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistoryEvent(
                'comment_deleted',
                'Comentário excluído.',
                now,
                idFactory,
                options.actor
              ),
            ],
          }
        : t
    ),
  };
}
