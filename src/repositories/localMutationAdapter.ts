import { BoardState } from '../types';
import {
  OpsRuntimeOptions,
  applyAddChecklistItem,
  applyAddColumn,
  applyAddComment,
  applyAppendHistoryEvent,
  applyArchiveTask,
  applyAttachTagToTask,
  applyDeleteChecklistItem,
  applyDeleteColumn,
  applyDeleteComment,
  applyDeleteTag,
  applyDeleteTask,
  applyDetachTagFromTask,
  applyEnsureTag,
  applyMoveColumnStep,
  applyMoveTask,
  applyRenameTag,
  applyReorderColumn,
  applyRestoreTask,
  applySetBoardName,
  applySetCompletionColumn,
  applyToggleChecklistItem,
  applyUpdateChecklistItem,
  applyUpdateColumn,
  applyUpdateComment,
  applyUpdateTask,
  buildCreatedTask,
  buildDuplicatedTask,
  findTagDefinition,
  hasTag,
  insertCreatedTaskIdempotent,
  normalizeTagLabel,
} from '../utils/boardOps';
import { createEntityId } from '../utils/id';
import {
  BoardMutationAffectedIds,
  BoardMutationCommand,
  BoardMutationEnvelope,
  BoardMutationError,
  BoardVersionState,
  checkMutationConcurrency,
  cloneBoardVersionState,
  validateBoardMutationEnvelope,
} from './BoardMutations';

export interface LocalMutationExecutionOptions {
  /** Quando informado, exige que `context.actor.id` coincida para isolar dados entre usuários. */
  ownerUserId?: string | null;
}

export interface LocalMutationExecutionResult {
  ok: boolean;
  status: 'applied' | 'noop' | 'failed';
  nextState: BoardState;
  nextVersions: BoardVersionState;
  affectedIds: BoardMutationAffectedIds;
  error: BoardMutationError | null;
}

function makeFailedResult(
  state: BoardState,
  versions: BoardVersionState,
  error: BoardMutationError
): LocalMutationExecutionResult {
  return {
    ok: false,
    status: 'failed',
    nextState: state,
    nextVersions: cloneBoardVersionState(versions),
    affectedIds: { columns: [], tasks: [] },
    error,
  };
}

function makeNoopResult(
  state: BoardState,
  versions: BoardVersionState
): LocalMutationExecutionResult {
  return {
    ok: true,
    status: 'noop',
    nextState: state,
    nextVersions: cloneBoardVersionState(versions),
    affectedIds: { columns: [], tasks: [] },
    error: null,
  };
}

function computeAffectedIds(prev: BoardState, next: BoardState): BoardMutationAffectedIds {
  const prevCols = new Map(prev.columns.map((c) => [c.id, c]));
  const nextCols = new Map(next.columns.map((c) => [c.id, c]));
  const colSet = new Set<string>();

  for (const [id, col] of prevCols) {
    if (nextCols.get(id) !== col) colSet.add(id);
  }
  for (const [id] of nextCols) {
    if (!prevCols.has(id)) colSet.add(id);
  }

  const prevTasks = new Map(prev.tasks.map((t) => [t.id, t]));
  const nextTasks = new Map(next.tasks.map((t) => [t.id, t]));
  const taskSet = new Set<string>();

  for (const [id, task] of prevTasks) {
    if (nextTasks.get(id) !== task) taskSet.add(id);
  }
  for (const [id] of nextTasks) {
    if (!prevTasks.has(id)) taskSet.add(id);
  }

  return {
    columns: Array.from(colSet),
    tasks: Array.from(taskSet),
  };
}

function bumpVersions(
  command: BoardMutationCommand,
  prevState: BoardState,
  nextState: BoardState,
  prevVersions: BoardVersionState,
  affectedIds: BoardMutationAffectedIds
): BoardVersionState {
  const nextVersions = cloneBoardVersionState(prevVersions);

  const structuralCommand =
    command.type === 'board.update_name' ||
    command.type === 'board.update_properties' ||
    command.type === 'column.create' ||
    command.type === 'column.set_completion' ||
    command.type === 'column.reorder' ||
    command.type === 'column.move_step' ||
    command.type === 'column.delete' ||
    command.type === 'tag.create' ||
    command.type === 'tag.update' ||
    command.type === 'tag.delete' ||
    prevState.tags !== nextState.tags;

  if (structuralCommand) {
    nextVersions.boardVersion += 1;
  }

  const nextColIds = new Set(nextState.columns.map((c) => c.id));
  for (const colId of affectedIds.columns) {
    if (nextColIds.has(colId)) {
      nextVersions.columnVersions[colId] = (nextVersions.columnVersions[colId] ?? 0) + 1;
    } else {
      delete nextVersions.columnVersions[colId];
    }
  }

  // Em task.create / archive / restore / delete / move / reorder, também avança a versão da(s) coluna(s) afetada(s)
  if (
    command.type === 'task.create' ||
    command.type === 'task.duplicate' ||
    command.type === 'task.archive' ||
    command.type === 'task.restore' ||
    command.type === 'task.delete' ||
    command.type === 'task.move' ||
    command.type === 'task.reorder'
  ) {
    const colTouches = new Set<string>();
    for (const taskId of affectedIds.tasks) {
      const prevTask = prevState.tasks.find((t) => t.id === taskId);
      const nextTask = nextState.tasks.find((t) => t.id === taskId);
      if (prevTask && nextColIds.has(prevTask.columnId)) colTouches.add(prevTask.columnId);
      if (nextTask && nextColIds.has(nextTask.columnId)) colTouches.add(nextTask.columnId);
    }
    for (const colId of colTouches) {
      if (!affectedIds.columns.includes(colId)) {
        nextVersions.columnVersions[colId] = (nextVersions.columnVersions[colId] ?? 0) + 1;
      }
    }
  }

  const nextTaskIds = new Set(nextState.tasks.map((t) => t.id));
  for (const taskId of affectedIds.tasks) {
    if (nextTaskIds.has(taskId)) {
      nextVersions.taskVersions[taskId] = (nextVersions.taskVersions[taskId] ?? 0) + 1;
    } else {
      delete nextVersions.taskVersions[taskId];
    }
  }

  return nextVersions;
}

function makeFixedIdFactory(fixedByPrefix: Record<string, string | string[]>) {
  const counters = new Map<string, number>();
  return (prefix: string): string => {
    const entry = fixedByPrefix[prefix];
    if (typeof entry === 'string') {
      const count = counters.get(prefix) ?? 0;
      if (count === 0) {
        counters.set(prefix, 1);
        return entry;
      }
    } else if (Array.isArray(entry)) {
      const count = counters.get(prefix) ?? 0;
      if (count < entry.length) {
        counters.set(prefix, count + 1);
        return entry[count];
      }
    }
    return createEntityId(prefix);
  };
}

/**
 * Executa de forma pura um comando granular sobre `BoardState` reutilizando
 * exclusivamente as regras de negócio de `src/utils/boardOps.ts`.
 */
export function applyGranularMutationToState(
  state: BoardState,
  versions: BoardVersionState,
  envelope: BoardMutationEnvelope,
  options: LocalMutationExecutionOptions = {}
): LocalMutationExecutionResult {
  const validation = validateBoardMutationEnvelope(envelope);
  if (!validation.ok) {
    return makeFailedResult(state, versions, validation.error);
  }

  const { command, context, concurrency } = envelope;

  // Isolamento opcional de quadro/usuário (prepara validação equivalente ao RLS remoto).
  if (state.id && context.boardId !== state.id) {
    return makeFailedResult(state, versions, {
      code: 'not_found',
      message: 'O quadro informado não corresponde ao quadro carregado.',
      entity: 'board',
      entityId: context.boardId,
    });
  }

  if (options.ownerUserId && context.actor.id !== options.ownerUserId) {
    return makeFailedResult(state, versions, {
      code: 'unauthorized',
      message: 'Usuário sem permissão para alterar este quadro.',
      entity: 'board',
      entityId: context.boardId,
    });
  }

  const concurrencyError = checkMutationConcurrency(state, command, versions, concurrency);
  if (concurrencyError) {
    return makeFailedResult(state, versions, concurrencyError);
  }

  const now = context.timestamp ?? new Date().toISOString();
  const baseOps: OpsRuntimeOptions = {
    now,
    actor: context.actor,
    idFactory: createEntityId,
  };

  let nextState = state;

  switch (command.type) {
    case 'board.update_name':
      nextState = applySetBoardName(state, command.boardName);
      break;

    case 'board.update_properties':
      if (command.patch.boardName !== undefined) {
        nextState = applySetBoardName(nextState, command.patch.boardName);
      }
      break;

    case 'column.create': {
      if (state.columns.some((c) => c.id === command.columnId)) {
        return makeNoopResult(state, versions);
      }
      const created = applyAddColumn(state, command.title, Boolean(command.isCompletion), {
        ...baseOps,
        idFactory: makeFixedIdFactory({ col: command.columnId }),
      });
      nextState = created.nextState;
      if (command.accentColor !== undefined && created.column) {
        nextState = applyUpdateColumn(nextState, created.column.id, {
          accentColor: command.accentColor,
        });
      }
      break;
    }

    case 'column.update': {
      if (!state.columns.some((c) => c.id === command.columnId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna não encontrada.',
          entity: 'column',
          entityId: command.columnId,
        });
      }
      nextState = applyUpdateColumn(state, command.columnId, command.patch);
      break;
    }

    case 'column.set_completion': {
      if (!state.columns.some((c) => c.id === command.columnId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna não encontrada.',
          entity: 'column',
          entityId: command.columnId,
        });
      }
      nextState = applySetCompletionColumn(state, command.columnId, baseOps);
      break;
    }

    case 'column.reorder': {
      if (
        !state.columns.some((c) => c.id === command.sourceColumnId) ||
        !state.columns.some((c) => c.id === command.targetColumnId)
      ) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna de origem ou destino não encontrada.',
          entity: 'column',
        });
      }
      nextState = applyReorderColumn(state, command.sourceColumnId, command.targetColumnId);
      break;
    }

    case 'column.move_step': {
      if (!state.columns.some((c) => c.id === command.columnId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna não encontrada.',
          entity: 'column',
          entityId: command.columnId,
        });
      }
      nextState = applyMoveColumnStep(state, command.columnId, command.direction);
      break;
    }

    case 'column.delete': {
      if (state.columns.length <= 1) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Não é possível excluir a única coluna do quadro.',
          entity: 'column',
          entityId: command.columnId,
        });
      }
      if (!state.columns.some((c) => c.id === command.columnId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna não encontrada.',
          entity: 'column',
          entityId: command.columnId,
        });
      }
      if (command.strategy.action === 'move') {
        const targetColumnId = command.strategy.targetColumnId;
        if (
          targetColumnId === command.columnId ||
          !state.columns.some((c) => c.id === targetColumnId)
        ) {
          return makeFailedResult(state, versions, {
            code: 'validation_failed',
            message: 'Coluna de destino inválida para realocação.',
            entity: 'column',
            entityId: targetColumnId,
          });
        }
      }
      nextState = applyDeleteColumn(state, command.columnId, command.strategy, baseOps);
      break;
    }

    case 'tag.create':
      nextState = applyEnsureTag(state, command.name, command.color);
      break;

    case 'tag.update': {
      const oldKey = normalizeTagLabel(command.currentName).toLowerCase();
      const newKey = normalizeTagLabel(command.nextName).toLowerCase();
      const exists =
        state.tags.some((t) => normalizeTagLabel(t.name).toLowerCase() === oldKey) ||
        state.tasks.some((t) => hasTag(t.tags, command.currentName));
      if (!exists) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: `Etiqueta "${command.currentName}" não encontrada.`,
          entity: 'tag',
        });
      }
      const collides = state.tags.some((t) => {
        const key = normalizeTagLabel(t.name).toLowerCase();
        return key === newKey && key !== oldKey;
      });
      if (collides) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: `Já existe uma etiqueta chamada "${command.nextName}".`,
          entity: 'tag',
        });
      }
      nextState = applyRenameTag(
        state,
        command.currentName,
        command.nextName,
        command.color,
        baseOps
      );
      break;
    }

    case 'tag.delete': {
      const exists =
        Boolean(findTagDefinition(state.tags, command.name)) ||
        state.tasks.some((t) => hasTag(t.tags, command.name));
      if (!exists) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: `Etiqueta "${command.name}" não encontrada.`,
          entity: 'tag',
        });
      }
      nextState = applyDeleteTag(state, command.name, baseOps);
      break;
    }

    case 'tag.attach_to_task': {
      if (!state.tasks.some((t) => t.id === command.taskId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyAttachTagToTask(
        state,
        command.taskId,
        command.tagName,
        command.color,
        baseOps
      );
      break;
    }

    case 'tag.detach_from_task': {
      if (!state.tasks.some((t) => t.id === command.taskId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyDetachTagFromTask(state, command.taskId, command.tagName, baseOps);
      break;
    }

    case 'task.create': {
      if (state.tasks.some((t) => t.id === command.taskId)) {
        return makeNoopResult(state, versions);
      }
      if (!state.columns.some((c) => c.id === command.columnId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna de destino não encontrada.',
          entity: 'column',
          entityId: command.columnId,
        });
      }
      const created = buildCreatedTask(
        state,
        {
          title: command.title,
          description: command.description,
          columnId: command.columnId,
          priority: command.priority,
          dueDate: command.dueDate,
          tags: command.tags,
        },
        {
          ...baseOps,
          idFactory: makeFixedIdFactory({ task: command.taskId }),
        }
      );
      if (!created) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Verifique o título da tarefa e tente novamente.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = insertCreatedTaskIdempotent(state, created);
      break;
    }

    case 'task.update': {
      if (!state.tasks.some((t) => t.id === command.taskId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyUpdateTask(state, command.taskId, command.patch, baseOps);
      break;
    }

    case 'task.move': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.isArchived) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Restaure a tarefa arquivada antes de movê-la.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (!state.columns.some((c) => c.id === command.targetColumnId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Coluna de destino não encontrada.',
          entity: 'column',
          entityId: command.targetColumnId,
        });
      }
      nextState = applyMoveTask(
        state,
        command.taskId,
        command.targetColumnId,
        command.targetIndex,
        baseOps
      );
      break;
    }

    case 'task.reorder': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.isArchived) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Restaure a tarefa arquivada antes de reordená-la.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.columnId !== command.columnId) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Use task.move para mover uma tarefa entre colunas diferentes.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyMoveTask(
        state,
        command.taskId,
        command.columnId,
        command.targetIndex,
        baseOps
      );
      break;
    }

    case 'task.duplicate': {
      if (state.tasks.some((t) => t.id === command.newTaskId)) {
        return makeNoopResult(state, versions);
      }
      const source = state.tasks.find((t) => t.id === command.sourceTaskId);
      if (!source) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa de origem não encontrada.',
          entity: 'task',
          entityId: command.sourceTaskId,
        });
      }
      if (source.isArchived) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Restaure a tarefa arquivada antes de duplicá-la.',
          entity: 'task',
          entityId: command.sourceTaskId,
        });
      }
      const duplicated = buildDuplicatedTask(state, command.sourceTaskId, {
        ...baseOps,
        idFactory: makeFixedIdFactory({
          task: command.newTaskId,
          ...(command.checklistItemIds ? { ck: command.checklistItemIds } : {}),
        }),
      });
      if (!duplicated) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Não foi possível duplicar a tarefa.',
          entity: 'task',
          entityId: command.sourceTaskId,
        });
      }
      nextState = insertCreatedTaskIdempotent(state, duplicated);
      break;
    }

    case 'task.archive': {
      if (!state.tasks.some((t) => t.id === command.taskId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyArchiveTask(state, command.taskId, baseOps);
      break;
    }

    case 'task.restore': {
      if (!state.tasks.some((t) => t.id === command.taskId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyRestoreTask(state, command.taskId, baseOps);
      break;
    }

    case 'task.delete': {
      if (!state.tasks.some((t) => t.id === command.taskId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      nextState = applyDeleteTask(state, command.taskId);
      break;
    }

    case 'checklist.create': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.checklist.some((i) => i.id === command.itemId)) {
        return makeNoopResult(state, versions);
      }
      nextState = applyAddChecklistItem(state, command.taskId, command.text, {
        ...baseOps,
        idFactory: makeFixedIdFactory({ ck: command.itemId }),
      });
      break;
    }

    case 'checklist.update': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      const item = task?.checklist.find((i) => i.id === command.itemId);
      if (!task || !item) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Item do checklist não encontrado.',
          entity: 'checklist',
          entityId: command.itemId,
        });
      }
      nextState = state;
      if (command.patch.text !== undefined) {
        nextState = applyUpdateChecklistItem(
          nextState,
          command.taskId,
          command.itemId,
          command.patch.text,
          baseOps
        );
      }
      if (
        command.patch.completed !== undefined &&
        command.patch.completed !== item.completed
      ) {
        nextState = applyToggleChecklistItem(
          nextState,
          command.taskId,
          command.itemId,
          baseOps
        );
      }
      break;
    }

    case 'checklist.delete': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task || !task.checklist.some((i) => i.id === command.itemId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Item do checklist não encontrado.',
          entity: 'checklist',
          entityId: command.itemId,
        });
      }
      nextState = applyDeleteChecklistItem(state, command.taskId, command.itemId, baseOps);
      break;
    }

    case 'checklist.reorder': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.isArchived) {
        return makeFailedResult(state, versions, {
          code: 'validation_failed',
          message: 'Restaure a tarefa arquivada antes de reordenar o checklist.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      const currentIdx = task.checklist.findIndex((i) => i.id === command.itemId);
      if (currentIdx === -1) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Item do checklist não encontrado.',
          entity: 'checklist',
          entityId: command.itemId,
        });
      }
      const clampedIdx = Math.max(0, Math.min(command.targetIndex, task.checklist.length - 1));
      if (clampedIdx === currentIdx) {
        return makeNoopResult(state, versions);
      }
      const reordered = [...task.checklist];
      const [moved] = reordered.splice(currentIdx, 1);
      reordered.splice(clampedIdx, 0, moved);
      const updatedItems = reordered.map((item, idx) => ({ ...item, position: idx }));
      const nextTs = baseOps.now ?? new Date().toISOString();
      nextState = {
        ...state,
        tasks: state.tasks.map((t) =>
          t.id === command.taskId
            ? { ...t, checklist: updatedItems, updatedAt: nextTs }
            : t
        ),
      };
      break;
    }

    case 'comment.create': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.comments.some((c) => c.id === command.commentId)) {
        return makeNoopResult(state, versions);
      }
      nextState = applyAddComment(state, command.taskId, command.content, {
        ...baseOps,
        idFactory: makeFixedIdFactory({ cm: command.commentId }),
      });
      break;
    }

    case 'comment.update': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task || !task.comments.some((c) => c.id === command.commentId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Comentário não encontrado.',
          entity: 'comment',
          entityId: command.commentId,
        });
      }
      nextState = applyUpdateComment(
        state,
        command.taskId,
        command.commentId,
        command.content,
        baseOps
      );
      break;
    }

    case 'comment.delete': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task || !task.comments.some((c) => c.id === command.commentId)) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Comentário não encontrado.',
          entity: 'comment',
          entityId: command.commentId,
        });
      }
      nextState = applyDeleteComment(state, command.taskId, command.commentId, baseOps);
      break;
    }

    case 'history.append': {
      const task = state.tasks.find((t) => t.id === command.taskId);
      if (!task) {
        return makeFailedResult(state, versions, {
          code: 'not_found',
          message: 'Tarefa não encontrada.',
          entity: 'task',
          entityId: command.taskId,
        });
      }
      if (task.history.some((ev) => ev.id === command.eventId)) {
        return makeNoopResult(state, versions);
      }
      nextState = applyAppendHistoryEvent(
        state,
        command.taskId,
        command.eventType,
        command.message,
        {
          ...baseOps,
          idFactory: makeFixedIdFactory({ hs: command.eventId }),
        }
      );
      break;
    }
  }

  if (Object.is(nextState, state)) {
    return makeNoopResult(state, versions);
  }

  const affectedIds = computeAffectedIds(state, nextState);
  const nextVersions = bumpVersions(command, state, nextState, versions, affectedIds);

  return {
    ok: true,
    status: 'applied',
    nextState,
    nextVersions,
    affectedIds,
    error: null,
  };
}
