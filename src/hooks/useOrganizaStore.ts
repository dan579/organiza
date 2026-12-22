import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { buildSeedState } from '../data/seed';
import { DEMO_USER_IDENTITY, UserIdentity } from '../identity/userIdentity';
import {
  BoardRepository,
  ExportedBoardSnapshot,
} from '../repositories/BoardRepository';
import { createLocalStoragePreferencesRepository } from '../repositories/LocalStoragePreferencesRepository';
import { createLocalStorageRepository } from '../repositories/LocalStorageRepository';
import { UserPreferencesRepository } from '../repositories/UserPreferencesRepository';
import {
  BoardState,
  KanbanColumn,
  Task,
  ThemeMode,
  UserPreferences,
} from '../types';
import {
  CreateTaskParams,
  DeleteColumnStrategy,
  MutationResult,
  applyAddChecklistItem,
  applyAddColumn,
  applyAddComment,
  applyArchiveTask,
  applyDeleteChecklistItem,
  applyDeleteColumn,
  applyDeleteComment,
  applyDeleteTag,
  applyDeleteTask,
  applyEnsureTag,
  applyMoveColumnStep,
  applyMoveTask,
  applyRenameColumn,
  applyRenameTag,
  applyReorderColumn,
  applyRestoreTask,
  applySetBoardName,
  applySetCompletionColumn,
  applyToggleChecklistItem,
  applyToggleColumnCollapsed,
  applyUpdateChecklistItem,
  applyUpdateComment,
  applyUpdateTask,
  buildCreatedTask,
  buildDuplicatedTask,
  findTagDefinition,
  hasTag,
  insertCreatedTaskIdempotent,
  normalizeTagLabel,
} from '../utils/boardOps';
import {
  BoardPersistenceController,
  ConflictActionResult,
  ExternalStorageConflict,
  PersistenceSnapshot,
  ResetDemoActionResult,
  RestoreBackupActionResult,
  buildMutationResult,
  createBoardPersistenceController,
} from './boardPersistenceController';

import {
  PreferencesController,
  PreferencesSnapshot,
  createPreferencesController,
} from './preferencesController';

export type CreateTaskInput = CreateTaskParams;
export type {
  ConflictActionResult,
  ExternalStorageConflict,
  ResetDemoActionResult,
  RestoreBackupActionResult,
  UserPreferences,
};
export { buildMutationResult };

export interface UseOrganizaStoreOptions {
  /** Permite injetar um repositório alternativo (ex.: testes ou backend remoto futuro). */
  repository?: BoardRepository;
  /** Permite injetar um repositório independente de preferências. */
  preferencesRepository?: UserPreferencesRepository;
  /** Permite injetar factory de seed em testes. */
  seedFactory?: () => BoardState;
  /** Permite injetar a identidade do usuário atual (futuro provedor de autenticação). */
  currentUser?: UserIdentity;
}

export interface SyncStateDispatcher<T> {
  getCurrent(): T;
  /** Substitui o estado de forma síncrona na referência e agenda atualização React. */
  replace(next: T): T;
  /** Calcula o próximo estado a partir da referência mais recente, sem efeitos colaterais em updater funcional. */
  update(updater: (prev: T) => T): T;
}

export function createSyncStateDispatcher<T>(
  stateRef: { current: T },
  setState: (next: T) => void
): SyncStateDispatcher<T> {
  return {
    getCurrent: () => stateRef.current,
    replace: (next: T) => {
      if (Object.is(next, stateRef.current)) return stateRef.current;
      stateRef.current = next;
      setState(next);
      return next;
    },
    update: (updater: (prev: T) => T) => {
      const next = updater(stateRef.current);
      if (Object.is(next, stateRef.current)) return stateRef.current;
      stateRef.current = next;
      setState(next);
      return next;
    },
  };
}

let defaultRepositoryInstance: BoardRepository | null = null;
let defaultPreferencesRepositoryInstance: UserPreferencesRepository | null = null;

function getDefaultRepository(): BoardRepository {
  if (!defaultRepositoryInstance) {
    defaultRepositoryInstance = createLocalStorageRepository();
  }
  return defaultRepositoryInstance;
}

function getDefaultPreferencesRepository(): UserPreferencesRepository {
  if (!defaultPreferencesRepositoryInstance) {
    defaultPreferencesRepositoryInstance = createLocalStoragePreferencesRepository();
  }
  return defaultPreferencesRepositoryInstance;
}

export function useOrganizaStore(options: UseOrganizaStoreOptions = {}) {
  const repository = options.repository ?? getDefaultRepository();
  const preferencesRepository =
    options.preferencesRepository ?? getDefaultPreferencesRepository();
  const currentUser = options.currentUser ?? DEMO_USER_IDENTITY;
  const seedFactory =
    options.seedFactory ??
    (options.currentUser ? () => buildSeedState({ actor: currentUser }) : undefined);

  const controllerRef = useRef<BoardPersistenceController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createBoardPersistenceController({
      repository,
      seedFactory,
    });
  }
  const controller = controllerRef.current;

  const preferencesControllerRef = useRef<PreferencesController | null>(null);
  if (preferencesControllerRef.current === null) {
    preferencesControllerRef.current = createPreferencesController({
      repository: preferencesRepository,
    });
  }
  const preferencesController = preferencesControllerRef.current;

  const [snapshot, setSnapshot] = useState<PersistenceSnapshot>(() =>
    controller.getSnapshot()
  );
  const [preferencesSnapshot, setPreferencesSnapshot] = useState<PreferencesSnapshot>(() =>
    preferencesController.getSnapshot()
  );

  useEffect(() => {
    return controller.mount(setSnapshot);
  }, [controller]);

  useEffect(() => {
    return preferencesController.mount(setPreferencesSnapshot);
  }, [preferencesController]);

  const {
    state,
    isHydrated,
    isSaving,
    storageError,
    storageStatus,
    storageWarnings,
    canPersist,
    backupAvailable,
    saveFailed,
    externalConflict,
  } = snapshot;

  const {
    preferences,
    isHydrated: preferencesHydrated,
    error: preferencesError,
  } = preferencesSnapshot;

  // Aplica o tema antes da pintura para evitar flash visual incorreto na inicialização.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (preferences.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [preferences.theme]);

  const dismissStorageError = useCallback(
    () => controller.dismissStorageError(),
    [controller]
  );
  const dismissStorageWarnings = useCallback(
    () => controller.dismissStorageWarnings(),
    [controller]
  );

  const exportPayload = useCallback(
    (targetState?: BoardState): ExportedBoardSnapshot =>
      controller.exportPayload(targetState),
    [controller]
  );

  const restoreFromBackup = useCallback(
    (): Promise<RestoreBackupActionResult> => controller.restoreFromBackup(),
    [controller]
  );

  const acceptExternalChanges = useCallback(
    (): Promise<ConflictActionResult> => controller.acceptExternalChanges(),
    [controller]
  );

  const keepLocalChanges = useCallback(
    (): Promise<ConflictActionResult> => controller.keepLocalChanges(),
    [controller]
  );

  const resetDemoData = useCallback(
    (): Promise<ResetDemoActionResult> => controller.resetDemoData(),
    [controller]
  );

  const isPersistenceActive = useCallback(
    () => controller.isPersistenceActive(),
    [controller]
  );

  const setTheme = useCallback(
    (theme: ThemeMode): MutationResult<ThemeMode> =>
      preferencesController.setTheme(theme),
    [preferencesController]
  );

  const toggleTheme = useCallback(
    (): MutationResult<ThemeMode> => preferencesController.toggleTheme(),
    [preferencesController]
  );

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean): MutationResult<boolean> =>
      preferencesController.setSidebarCollapsed(collapsed),
    [preferencesController]
  );

  const toggleSidebar = useCallback(
    (): MutationResult<boolean> => preferencesController.toggleSidebar(),
    [preferencesController]
  );

  const setBoardName = useCallback(
    (boardName: string): MutationResult<string> => {
      const cleaned = boardName.trim();
      if (!cleaned) {
        return buildMutationResult('failed', false, 'Informe um nome válido para o quadro.');
      }
      const prev = controller.getState();
      if (prev.boardName === cleaned) {
        return buildMutationResult('noop', false, 'O quadro já possui este nome.', cleaned);
      }
      const next = controller.updateLocalState((current) => applySetBoardName(current, cleaned));
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.', cleaned);
      }
      return buildMutationResult('applied', isPersistenceActive(), null, cleaned);
    },
    [controller, isPersistenceActive]
  );

  // --- Tags ---
  const ensureTag = useCallback(
    (tagName: string, color?: string): MutationResult<string> => {
      const cleaned = normalizeTagLabel(tagName);
      if (!cleaned) {
        return buildMutationResult('failed', false, 'Informe um nome válido para a etiqueta.');
      }
      const prev = controller.getState();
      if (findTagDefinition(prev.tags, cleaned)) {
        return buildMutationResult('noop', false, `A etiqueta "${cleaned}" já existe.`);
      }
      const next = controller.updateLocalState((current) => applyEnsureTag(current, cleaned, color));
      if (next === prev) {
        return buildMutationResult('noop', false, `A etiqueta "${cleaned}" já existe.`);
      }
      return buildMutationResult('applied', isPersistenceActive(), null, cleaned);
    },
    [controller, isPersistenceActive]
  );

  const renameTag = useCallback(
    (oldName: string, newName: string, newColor?: string): MutationResult<string> => {
      const cleanedOld = normalizeTagLabel(oldName);
      const cleanedNew = normalizeTagLabel(newName);
      if (!cleanedOld || !cleanedNew) {
        return buildMutationResult('failed', false, 'Informe nomes válidos para a etiqueta.');
      }
      const prev = controller.getState();
      const oldKey = cleanedOld.toLowerCase();
      const newKey = cleanedNew.toLowerCase();
      const exists =
        prev.tags.some((t) => normalizeTagLabel(t.name).toLowerCase() === oldKey) ||
        prev.tasks.some((task) => hasTag(task.tags, cleanedOld));
      if (!exists) {
        return buildMutationResult('failed', false, `Etiqueta "${cleanedOld}" não encontrada.`);
      }
      const collides = prev.tags.some((t) => {
        const key = normalizeTagLabel(t.name).toLowerCase();
        return key === newKey && key !== oldKey;
      });
      if (collides) {
        return buildMutationResult('failed', false, `Já existe uma etiqueta chamada "${cleanedNew}".`);
      }
      const next = controller.updateLocalState((current) =>
        applyRenameTag(current, cleanedOld, cleanedNew, newColor, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada na etiqueta.', cleanedNew);
      }
      return buildMutationResult('applied', isPersistenceActive(), null, cleanedNew);
    },
    [controller, currentUser, isPersistenceActive]
  );

  const deleteTag = useCallback(
    (tagName: string): MutationResult<string> => {
      const cleaned = normalizeTagLabel(tagName);
      if (!cleaned) {
        return buildMutationResult('failed', false, 'Informe uma etiqueta válida para remover.');
      }
      const prev = controller.getState();
      const targetKey = cleaned.toLowerCase();
      const exists =
        prev.tags.some((t) => normalizeTagLabel(t.name).toLowerCase() === targetKey) ||
        prev.tasks.some((task) => hasTag(task.tags, cleaned));
      if (!exists) {
        return buildMutationResult('failed', false, `Etiqueta "${cleaned}" não encontrada.`);
      }
      const next = controller.updateLocalState((current) =>
        applyDeleteTag(current, cleaned, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive(), null, cleaned);
    },
    [controller, currentUser, isPersistenceActive]
  );

  // --- Columns ---
  const addColumn = useCallback(
    (title: string, isCompletion = false): MutationResult<KanbanColumn> => {
      const cleaned = title.trim();
      if (!cleaned) {
        return buildMutationResult('failed', false, 'Informe um nome válido para a coluna.');
      }
      const prev = controller.getState();
      const { nextState, column } = applyAddColumn(prev, cleaned, isCompletion, {
        actor: currentUser,
      });
      if (!column || nextState === prev) {
        return buildMutationResult('failed', false, 'Não foi possível criar a coluna.');
      }
      controller.commitLocalState(nextState);
      return buildMutationResult('applied', isPersistenceActive(), null, column);
    },
    [controller, currentUser, isPersistenceActive]
  );

  const renameColumn = useCallback(
    (columnId: string, newTitle: string): MutationResult<string> => {
      const cleaned = newTitle.trim();
      if (!cleaned) {
        return buildMutationResult('failed', false, 'Informe um nome válido para a coluna.');
      }
      const prev = controller.getState();
      const target = prev.columns.find((c) => c.id === columnId);
      if (!target) {
        return buildMutationResult('failed', false, 'Coluna não encontrada.');
      }
      if (target.title === cleaned) {
        return buildMutationResult('noop', false, 'A coluna já possui este nome.', cleaned);
      }
      const next = controller.updateLocalState((current) => applyRenameColumn(current, columnId, cleaned));
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada na coluna.', cleaned);
      }
      return buildMutationResult('applied', isPersistenceActive(), null, cleaned);
    },
    [controller, isPersistenceActive]
  );

  const toggleColumnCollapsed = useCallback(
    (columnId: string): MutationResult<boolean> => {
      const prev = controller.getState();
      const target = prev.columns.find((c) => c.id === columnId);
      if (!target) {
        return buildMutationResult('failed', false, 'Coluna não encontrada.');
      }
      const next = controller.updateLocalState((current) => applyToggleColumnCollapsed(current, columnId));
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      const updated = next.columns.find((c) => c.id === columnId);
      return buildMutationResult('applied', isPersistenceActive(), null, updated?.isCollapsed);
    },
    [controller, isPersistenceActive]
  );

  const setCompletionColumn = useCallback(
    (columnId: string): MutationResult<string> => {
      const prev = controller.getState();
      const target = prev.columns.find((c) => c.id === columnId);
      if (!target) {
        return buildMutationResult('failed', false, 'Coluna não encontrada.');
      }
      if (target.isCompletion) {
        return buildMutationResult(
          'noop',
          false,
          `A coluna "${target.title}" já está definida como conclusão.`,
          columnId
        );
      }
      const next = controller.updateLocalState((current) =>
        applySetCompletionColumn(current, columnId, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.', columnId);
      }
      return buildMutationResult('applied', isPersistenceActive(), null, columnId);
    },
    [controller, currentUser, isPersistenceActive]
  );

  const reorderColumn = useCallback(
    (sourceId: string, targetId: string): MutationResult => {
      if (sourceId === targetId) {
        return buildMutationResult('noop', false, 'A coluna já está nessa posição.');
      }
      const prev = controller.getState();
      if (
        !prev.columns.some((c) => c.id === sourceId) ||
        !prev.columns.some((c) => c.id === targetId)
      ) {
        return buildMutationResult('failed', false, 'Coluna de origem ou destino não encontrada.');
      }
      const next = controller.updateLocalState((current) => applyReorderColumn(current, sourceId, targetId));
      if (next === prev) {
        return buildMutationResult('noop', false, 'A ordem das colunas não foi alterada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, isPersistenceActive]
  );

  const moveColumnStep = useCallback(
    (columnId: string, direction: -1 | 1): MutationResult => {
      const prev = controller.getState();
      const sorted = [...prev.columns].sort((a, b) => a.position - b.position);
      const idx = sorted.findIndex((c) => c.id === columnId);
      if (idx === -1) {
        return buildMutationResult('failed', false, 'Coluna não encontrada.');
      }
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= sorted.length) {
        return buildMutationResult('noop', false, 'A coluna já está no limite do quadro.');
      }
      const next = controller.updateLocalState((current) => applyMoveColumnStep(current, columnId, direction));
      if (next === prev) {
        return buildMutationResult('noop', false, 'A ordem das colunas não foi alterada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, isPersistenceActive]
  );

  const deleteColumn = useCallback(
    (columnId: string, strategy: DeleteColumnStrategy): MutationResult => {
      const prev = controller.getState();
      if (prev.columns.length <= 1) {
        return buildMutationResult('failed', false, 'Não é possível excluir a única coluna do quadro.');
      }
      if (!prev.columns.some((c) => c.id === columnId)) {
        return buildMutationResult('failed', false, 'Coluna não encontrada.');
      }
      if (
        strategy.action === 'move' &&
        (strategy.targetColumnId === columnId ||
          !prev.columns.some((c) => c.id === strategy.targetColumnId))
      ) {
        return buildMutationResult('failed', false, 'Coluna de destino inválida para realocação.');
      }
      const next = controller.updateLocalState((current) =>
        applyDeleteColumn(current, columnId, strategy, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  // --- Tasks ---
  const createTask = useCallback(
    (input: CreateTaskInput): MutationResult<Task> => {
      const prev = controller.getState();
      if (!input.title.trim()) {
        return buildMutationResult('failed', false, 'Verifique o título da tarefa e tente novamente.');
      }
      if (prev.columns.length === 0) {
        return buildMutationResult('failed', false, 'Não há colunas disponíveis para criar a tarefa.');
      }
      const created = buildCreatedTask(prev, input, { actor: currentUser });
      if (!created) {
        return buildMutationResult('failed', false, 'Verifique o título da tarefa e tente novamente.');
      }
      const next = controller.updateLocalState((current) => insertCreatedTaskIdempotent(current, created));
      if (next === prev) {
        return buildMutationResult('noop', false, 'A tarefa já existe no quadro.', created);
      }
      const savedTask = next.tasks.find((t) => t.id === created.id) ?? created;
      return buildMutationResult('applied', isPersistenceActive(), null, savedTask);
    },
    [controller, currentUser, isPersistenceActive]
  );

  const updateTask = useCallback(
    (
      taskId: string,
      patch: Partial<Pick<Task, 'title' | 'description' | 'priority' | 'dueDate' | 'tags'>>
    ): MutationResult => {
      const prev = controller.getState();
      if (!prev.tasks.some((t) => t.id === taskId)) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      const next = controller.updateLocalState((current) =>
        applyUpdateTask(current, taskId, patch, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada na tarefa.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const moveTask = useCallback(
    (taskId: string, targetColumnId: string, targetIndex?: number): MutationResult => {
      const prev = controller.getState();
      const task = prev.tasks.find((t) => t.id === taskId);
      if (!task) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      if (task.isArchived) {
        return buildMutationResult('failed', false, 'Restaure a tarefa arquivada antes de movê-la.');
      }
      if (!prev.columns.some((c) => c.id === targetColumnId)) {
        return buildMutationResult('failed', false, 'Coluna de destino não encontrada.');
      }
      const next = controller.updateLocalState((current) =>
        applyMoveTask(current, taskId, targetColumnId, targetIndex, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'A tarefa já está nessa posição.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const duplicateTask = useCallback(
    (taskId: string): MutationResult<Task> => {
      const prev = controller.getState();
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      if (target.isArchived) {
        return buildMutationResult('failed', false, 'Restaure a tarefa arquivada antes de duplicá-la.');
      }
      const duplicated = buildDuplicatedTask(prev, taskId, { actor: currentUser });
      if (!duplicated) {
        return buildMutationResult('failed', false, 'Não foi possível duplicar a tarefa.');
      }
      const next = controller.updateLocalState((current) => insertCreatedTaskIdempotent(current, duplicated));
      if (next === prev) {
        return buildMutationResult('noop', false, 'A cópia desta tarefa já existe no quadro.', duplicated);
      }
      const savedDup = next.tasks.find((t) => t.id === duplicated.id) ?? duplicated;
      return buildMutationResult('applied', isPersistenceActive(), null, savedDup);
    },
    [controller, currentUser, isPersistenceActive]
  );

  const archiveTask = useCallback(
    (taskId: string): MutationResult => {
      const prev = controller.getState();
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      if (target.isArchived) {
        return buildMutationResult('noop', false, 'Esta tarefa já está arquivada.');
      }
      const next = controller.updateLocalState((current) =>
        applyArchiveTask(current, taskId, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const restoreTask = useCallback(
    (taskId: string): MutationResult => {
      const prev = controller.getState();
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      if (!target.isArchived) {
        return buildMutationResult('noop', false, 'Esta tarefa já está ativa no quadro.');
      }
      if (prev.columns.length === 0) {
        return buildMutationResult('failed', false, 'Não há colunas disponíveis para restaurar a tarefa.');
      }
      const next = controller.updateLocalState((current) =>
        applyRestoreTask(current, taskId, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const deleteTask = useCallback(
    (taskId: string): MutationResult => {
      const prev = controller.getState();
      if (!prev.tasks.some((t) => t.id === taskId)) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      const next = controller.updateLocalState((current) => applyDeleteTask(current, taskId));
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, isPersistenceActive]
  );

  // --- Checklist ---
  const addChecklistItem = useCallback(
    (taskId: string, text: string): MutationResult => {
      if (!text.trim()) {
        return buildMutationResult('failed', false, 'Informe o texto do item do checklist.');
      }
      const prev = controller.getState();
      if (!prev.tasks.some((t) => t.id === taskId)) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      const next = controller.updateLocalState((current) =>
        applyAddChecklistItem(current, taskId, text, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const toggleChecklistItem = useCallback(
    (taskId: string, itemId: string): MutationResult => {
      const prev = controller.getState();
      const task = prev.tasks.find((t) => t.id === taskId);
      if (!task || !task.checklist.some((c) => c.id === itemId)) {
        return buildMutationResult('failed', false, 'Item do checklist não encontrado.');
      }
      const next = controller.updateLocalState((current) =>
        applyToggleChecklistItem(current, taskId, itemId, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const updateChecklistItem = useCallback(
    (taskId: string, itemId: string, text: string): MutationResult => {
      const cleaned = text.trim();
      if (!cleaned) {
        return buildMutationResult('failed', false, 'Informe o texto do item do checklist.');
      }
      const prev = controller.getState();
      const task = prev.tasks.find((t) => t.id === taskId);
      const item = task?.checklist.find((c) => c.id === itemId);
      if (!task || !item) {
        return buildMutationResult('failed', false, 'Item do checklist não encontrado.');
      }
      if (item.text === cleaned) {
        return buildMutationResult('noop', false, 'O texto do item não foi alterado.');
      }
      const next = controller.updateLocalState((current) =>
        applyUpdateChecklistItem(current, taskId, itemId, cleaned, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const deleteChecklistItem = useCallback(
    (taskId: string, itemId: string): MutationResult => {
      const prev = controller.getState();
      const task = prev.tasks.find((t) => t.id === taskId);
      if (!task || !task.checklist.some((c) => c.id === itemId)) {
        return buildMutationResult('failed', false, 'Item do checklist não encontrado.');
      }
      const next = controller.updateLocalState((current) =>
        applyDeleteChecklistItem(current, taskId, itemId, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  // --- Comments ---
  const addComment = useCallback(
    (taskId: string, content: string): MutationResult => {
      if (!content.trim()) {
        return buildMutationResult('failed', false, 'Escreva uma mensagem antes de comentar.');
      }
      const prev = controller.getState();
      if (!prev.tasks.some((t) => t.id === taskId)) {
        return buildMutationResult('failed', false, 'Tarefa não encontrada.');
      }
      const next = controller.updateLocalState((current) =>
        applyAddComment(current, taskId, content, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const updateComment = useCallback(
    (taskId: string, commentId: string, content: string): MutationResult => {
      const cleaned = content.trim();
      if (!cleaned) {
        return buildMutationResult('failed', false, 'O comentário não pode ficar vazio.');
      }
      const prev = controller.getState();
      const task = prev.tasks.find((t) => t.id === taskId);
      const comment = task?.comments.find((c) => c.id === commentId);
      if (!task || !comment) {
        return buildMutationResult('failed', false, 'Comentário não encontrado.');
      }
      if (comment.content === cleaned) {
        return buildMutationResult('noop', false, 'O comentário não foi alterado.');
      }
      const next = controller.updateLocalState((current) =>
        applyUpdateComment(current, taskId, commentId, cleaned, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  const deleteComment = useCallback(
    (taskId: string, commentId: string): MutationResult => {
      const prev = controller.getState();
      const task = prev.tasks.find((t) => t.id === taskId);
      if (!task || !task.comments.some((c) => c.id === commentId)) {
        return buildMutationResult('failed', false, 'Comentário não encontrado.');
      }
      const next = controller.updateLocalState((current) =>
        applyDeleteComment(current, taskId, commentId, { actor: currentUser })
      );
      if (next === prev) {
        return buildMutationResult('noop', false, 'Nenhuma alteração realizada.');
      }
      return buildMutationResult('applied', isPersistenceActive());
    },
    [controller, currentUser, isPersistenceActive]
  );

  return {
    state,
    currentUser,
    preferences,
    preferencesHydrated,
    preferencesError,
    isHydrated,
    isSaving,
    storageError,
    storageStatus,
    storageWarnings,
    canPersist,
    backupAvailable,
    saveFailed,
    externalConflict,
    dismissStorageError,
    dismissStorageWarnings,
    exportPayload,
    restoreFromBackup,
    acceptExternalChanges,
    keepLocalChanges,
    setTheme,
    toggleTheme,
    setSidebarCollapsed,
    toggleSidebar,
    setBoardName,
    resetDemoData,
    ensureTag,
    renameTag,
    deleteTag,
    addColumn,
    renameColumn,
    toggleColumnCollapsed,
    setCompletionColumn,
    reorderColumn,
    moveColumnStep,
    deleteColumn,
    createTask,
    updateTask,
    moveTask,
    duplicateTask,
    archiveTask,
    restoreTask,
    deleteTask,
    addChecklistItem,
    toggleChecklistItem,
    updateChecklistItem,
    deleteChecklistItem,
    addComment,
    updateComment,
    deleteComment,
  };
}
