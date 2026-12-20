import { useCallback, useEffect, useRef, useState } from 'react';
import { buildSeedState } from '../data/seed';
import {
  BoardState,
  CURRENT_USER,
  HistoryEventType,
  KanbanColumn,
  PRIORITY_META,
  TAG_PALETTE,
  Task,
  TaskHistoryEvent,
  TaskPriority,
  ThemeMode,
} from '../types';
import { createId, formatShortDate } from '../utils/date';
import {
  CURRENT_SCHEMA_VERSION,
  PRE_RESTORE_STORAGE_KEY,
  STORAGE_KEY,
  createStateBackup,
  detectExternalStorageChange,
  executeBackupRestore,
  hasBackupAvailable,
  loadBoardState,
  preserveCorruptPayload,
  readRawState,
  saveBoardState,
} from '../utils/storage';

function makeHistory(type: HistoryEventType, message: string): TaskHistoryEvent {
  return {
    id: createId('hs'),
    type,
    message,
    actorName: CURRENT_USER.name,
    createdAt: new Date().toISOString(),
  };
}

function normalizeColumnPositions(columns: KanbanColumn[]): KanbanColumn[] {
  return [...columns]
    .sort((a, b) => a.position - b.position)
    .map((col, idx) => ({ ...col, position: idx }));
}

function normalizeTaskPositionsForColumn(tasks: Task[], columnId: string): Task[] {
  const columnTasks = tasks
    .filter((t) => !t.isArchived && t.columnId === columnId)
    .sort((a, b) => a.position - b.position);
  const posMap = new Map<string, number>();
  columnTasks.forEach((t, idx) => posMap.set(t.id, idx));
  return tasks.map((t) => (posMap.has(t.id) ? { ...t, position: posMap.get(t.id)! } : t));
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  columnId: string;
  priority?: TaskPriority;
  dueDate?: string | null;
  tags?: string[];
}

export interface ExternalStorageConflict {
  externalRaw: string;
  externalState: BoardState | null;
  warnings: string[];
  reason: string;
  detectedAt: string;
}

export interface RestoreBackupActionResult {
  ok: boolean;
  error: string | null;
  warnings: string[];
}

function serializeBoardState(state: BoardState): string {
  return JSON.stringify({
    ...state,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
}

function preserveInMemoryStatePreRestore(state: BoardState): void {
  try {
    window.localStorage.setItem(
      PRE_RESTORE_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        sourceKey: STORAGE_KEY,
        reason: 'pre-accept-external',
        savedAt: new Date().toISOString(),
        raw: serializeBoardState(state),
      })
    );
  } catch {
    // Falha silenciosa apenas ao salvar cópia auxiliar em memória
  }
}

export function useOrganizaStore() {
  const [initResult] = useState(() => loadBoardState());
  const [state, setState] = useState<BoardState>(initResult.state);
  const [isHydrated] = useState<boolean>(initResult.isHydrated);
  const [canPersist, setCanPersist] = useState<boolean>(initResult.canPersist);
  const [storageStatus, setStorageStatus] = useState(initResult.status);
  const [storageWarnings, setStorageWarnings] = useState<string[]>(initResult.warnings);
  const [backupAvailable, setBackupAvailable] = useState<boolean>(initResult.backupAvailable);
  const [storageError, setStorageError] = useState<string | null>(initResult.error);
  const [saveFailed, setSaveFailed] = useState<boolean>(false);
  const [externalConflict, setExternalConflict] = useState<ExternalStorageConflict | null>(null);

  const isFirstPersistEffect = useRef(true);
  const skipNextPersistRef = useRef(false);
  const saveFailedRef = useRef(false);
  const stateRef = useRef(state);
  const canPersistRef = useRef(canPersist);
  const initialSerializedRef = useRef<string | null>(null);
  const lastSavedRawRef = useRef<string | null>(null);

  if (initialSerializedRef.current === null) {
    initialSerializedRef.current = serializeBoardState(initResult.state);
    if (initResult.status === 'ok') {
      const currentRead = readRawState();
      lastSavedRawRef.current = currentRead.status === 'ok' ? currentRead.raw : null;
    } else if (initResult.preservedRaw !== null) {
      lastSavedRawRef.current = initResult.preservedRaw;
    } else {
      lastSavedRawRef.current = null;
    }
  }

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    canPersistRef.current = canPersist;
  }, [canPersist]);

  useEffect(() => {
    if (!isHydrated || !canPersist) return;

    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }

    if (isFirstPersistEffect.current) {
      isFirstPersistEffect.current = false;
      if (!initResult.shouldPersistAfterHydration) {
        return;
      }
    }

    const result = saveBoardState(state);
    if (result.ok) {
      lastSavedRawRef.current = result.serialized ?? serializeBoardState(state);
      if (saveFailedRef.current) {
        saveFailedRef.current = false;
        setSaveFailed(false);
        setStorageError(null);
      }
    } else {
      saveFailedRef.current = true;
      setSaveFailed(true);
      setStorageError(
        result.error ?? 'Não foi possível salvar as alterações localmente neste navegador.'
      );
    }
  }, [state, isHydrated, canPersist, initResult.shouldPersistAfterHydration]);

  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY && e.key !== null) return;

      const incomingRaw = e.key === null ? null : e.newValue;
      const currentSerialized = serializeBoardState(stateRef.current);
      const hasLocalChanges =
        saveFailedRef.current ||
        (lastSavedRawRef.current !== null
          ? currentSerialized !== lastSavedRawRef.current
          : currentSerialized !== initialSerializedRef.current);

      const detection = detectExternalStorageChange({
        newRaw: incomingRaw,
        lastKnownSavedRaw: lastSavedRawRef.current,
        hasLocalChanges,
        canPersist: canPersistRef.current,
      });

      if (detection.type === 'none') return;

      if (detection.type === 'updated') {
        skipNextPersistRef.current = true;
        isFirstPersistEffect.current = false;
        lastSavedRawRef.current = detection.raw;
        initialSerializedRef.current = serializeBoardState(detection.state);
        saveFailedRef.current = false;
        setSaveFailed(false);
        setState(detection.state);
        setStorageWarnings(detection.warnings);
        setStorageStatus(detection.warnings.length > 0 ? 'recovered' : 'ok');
        setStorageError(null);
        setExternalConflict(null);
        return;
      }

      // Conflito detectado: pausa auto-save para evitar sobrescrita silenciosa
      setCanPersist(false);
      setExternalConflict({
        externalRaw: detection.externalRaw,
        externalState: detection.externalState,
        warnings: detection.warnings,
        reason: detection.reason,
        detectedAt: new Date().toISOString(),
      });
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (state.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [state.theme]);

  const dismissStorageError = useCallback(() => setStorageError(null), []);
  const dismissStorageWarnings = useCallback(() => setStorageWarnings([]), []);

  const restoreFromBackup = useCallback((): RestoreBackupActionResult => {
    const result = executeBackupRestore();
    if (!result.ok || !result.state) {
      const message = result.error ?? 'Não foi possível restaurar o backup.';
      setStorageError(message);
      setBackupAvailable(hasBackupAvailable());
      return { ok: false, error: message, warnings: [] };
    }
    skipNextPersistRef.current = true;
    isFirstPersistEffect.current = false;
    lastSavedRawRef.current = result.savedRaw ?? serializeBoardState(result.state);
    initialSerializedRef.current = serializeBoardState(result.state);
    saveFailedRef.current = false;
    setState(result.state);
    setCanPersist(true);
    setSaveFailed(false);
    setExternalConflict(null);
    setStorageStatus('recovered');
    setStorageWarnings(result.warnings);
    setStorageError(null);
    setBackupAvailable(hasBackupAvailable());
    return { ok: true, error: null, warnings: result.warnings };
  }, []);

  const acceptExternalChanges = useCallback((): boolean => {
    if (!externalConflict?.externalState) return false;
    preserveInMemoryStatePreRestore(stateRef.current);
    const nextState = externalConflict.externalState;
    skipNextPersistRef.current = true;
    isFirstPersistEffect.current = false;
    lastSavedRawRef.current = externalConflict.externalRaw;
    initialSerializedRef.current = serializeBoardState(nextState);
    saveFailedRef.current = false;
    setState(nextState);
    setCanPersist(true);
    setSaveFailed(false);
    setStorageStatus(externalConflict.warnings.length > 0 ? 'recovered' : 'ok');
    setStorageWarnings(externalConflict.warnings);
    setStorageError(null);
    setExternalConflict(null);
    return true;
  }, [externalConflict]);

  const keepLocalChanges = useCallback((): boolean => {
    if (externalConflict?.externalRaw && externalConflict.externalRaw.trim()) {
      const backedUp = createStateBackup(externalConflict.externalRaw, 'pre-reset');
      if (backedUp) {
        setBackupAvailable(true);
      }
    }
    const saveResult = saveBoardState(stateRef.current);
    if (!saveResult.ok) {
      saveFailedRef.current = true;
      setSaveFailed(true);
      setStorageError(
        saveResult.error ?? 'Não foi possível salvar as alterações locais neste navegador.'
      );
      return false;
    }
    lastSavedRawRef.current = saveResult.serialized ?? serializeBoardState(stateRef.current);
    initialSerializedRef.current = lastSavedRawRef.current;
    saveFailedRef.current = false;
    setSaveFailed(false);
    setCanPersist(true);
    setExternalConflict(null);
    setStorageStatus('ok');
    setStorageError(null);
    return true;
  }, [externalConflict]);

  const setTheme = useCallback((theme: ThemeMode) => {
    setState((prev) => ({ ...prev, theme }));
  }, []);

  const toggleTheme = useCallback(() => {
    setState((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'light' : 'dark' }));
  }, []);

  const toggleSidebar = useCallback(() => {
    setState((prev) => ({ ...prev, sidebarCollapsed: !prev.sidebarCollapsed }));
  }, []);

  const setBoardName = useCallback((boardName: string) => {
    const cleaned = boardName.trim();
    if (!cleaned) return;
    setState((prev) => ({ ...prev, boardName: cleaned }));
  }, []);

  const resetDemoData = useCallback(() => {
    const existing = readRawState();
    if (existing.status === 'ok' && existing.raw) {
      const backedUp = createStateBackup(existing.raw, 'pre-reset');
      setBackupAvailable(backedUp);
    }
    const next: BoardState = {
      ...buildSeedState(),
      schemaVersion: CURRENT_SCHEMA_VERSION,
      theme: state.theme,
      sidebarCollapsed: state.sidebarCollapsed,
    };
    isFirstPersistEffect.current = false;
    skipNextPersistRef.current = true;
    const saveResult = saveBoardState(next);
    if (saveResult.ok) {
      lastSavedRawRef.current = saveResult.serialized ?? serializeBoardState(next);
      initialSerializedRef.current = lastSavedRawRef.current;
      saveFailedRef.current = false;
      setSaveFailed(false);
      setCanPersist(true);
      setStorageStatus('ok');
      setStorageError(null);
    } else {
      saveFailedRef.current = true;
      setSaveFailed(true);
      setStorageError(saveResult.error);
    }
    setExternalConflict(null);
    setStorageWarnings([]);
    setState(next);
  }, [state.theme, state.sidebarCollapsed]);

  // --- Tags ---
  const ensureTag = useCallback((tagName: string, color?: string) => {
    const cleaned = tagName.trim();
    if (!cleaned) return;
    setState((prev) => {
      if (prev.tags.some((t) => t.name.toLowerCase() === cleaned.toLowerCase())) {
        return prev;
      }
      const nextColor = color ?? TAG_PALETTE[prev.tags.length % TAG_PALETTE.length];
      return {
        ...prev,
        tags: [...prev.tags, { name: cleaned, color: nextColor }],
      };
    });
  }, []);

  const renameTag = useCallback((oldName: string, newName: string, newColor?: string) => {
    const cleaned = newName.trim();
    if (!cleaned) return;
    setState((prev) => {
      const exists = prev.tags.some(
        (t) => t.name.toLowerCase() === cleaned.toLowerCase() && t.name !== oldName
      );
      if (exists) return prev;
      return {
        ...prev,
        tags: prev.tags.map((t) =>
          t.name === oldName ? { name: cleaned, color: newColor ?? t.color } : t
        ),
        tasks: prev.tasks.map((task) => ({
          ...task,
          tags: task.tags.map((tg) => (tg === oldName ? cleaned : tg)),
        })),
      };
    });
  }, []);

  const deleteTag = useCallback((tagName: string) => {
    setState((prev) => ({
      ...prev,
      tags: prev.tags.filter((t) => t.name !== tagName),
      tasks: prev.tasks.map((task) => ({
        ...task,
        tags: task.tags.filter((tg) => tg !== tagName),
      })),
    }));
  }, []);

  // --- Columns ---
  const addColumn = useCallback((title: string, isCompletion = false) => {
    const cleaned = title.trim();
    if (!cleaned) return null;
    const newColId = createId('col');
    setState((prev) => {
      const columns = prev.columns.map((c) =>
        isCompletion ? { ...c, isCompletion: false } : c
      );
      const nextCol: KanbanColumn = {
        id: newColId,
        title: cleaned,
        position: columns.length,
        isCompletion,
        isCollapsed: false,
        accentColor: isCompletion ? '#10B981' : '#64748B',
      };
      return {
        ...prev,
        columns: normalizeColumnPositions([...columns, nextCol]),
      };
    });
    return newColId;
  }, []);

  const renameColumn = useCallback((columnId: string, newTitle: string) => {
    const cleaned = newTitle.trim();
    if (!cleaned) return;
    setState((prev) => ({
      ...prev,
      columns: prev.columns.map((c) => (c.id === columnId ? { ...c, title: cleaned } : c)),
    }));
  }, []);

  const toggleColumnCollapsed = useCallback((columnId: string) => {
    setState((prev) => ({
      ...prev,
      columns: prev.columns.map((c) =>
        c.id === columnId ? { ...c, isCollapsed: !c.isCollapsed } : c
      ),
    }));
  }, []);

  const setCompletionColumn = useCallback((columnId: string) => {
    setState((prev) => {
      const now = new Date().toISOString();
      const targetCol = prev.columns.find((c) => c.id === columnId);
      if (!targetCol) return prev;
      return {
        ...prev,
        columns: prev.columns.map((c) => ({
          ...c,
          isCompletion: c.id === columnId,
        })),
        tasks: prev.tasks.map((task) => {
          if (task.isArchived) return task;
          if (task.columnId === columnId && !task.completedAt) {
            return { ...task, completedAt: now, updatedAt: now };
          }
          if (task.columnId !== columnId && task.completedAt) {
            return { ...task, completedAt: null, updatedAt: now };
          }
          return task;
        }),
      };
    });
  }, []);

  const reorderColumn = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    setState((prev) => {
      const sorted = [...prev.columns].sort((a, b) => a.position - b.position);
      const fromIdx = sorted.findIndex((c) => c.id === sourceId);
      const toIdx = sorted.findIndex((c) => c.id === targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const [moved] = sorted.splice(fromIdx, 1);
      sorted.splice(toIdx, 0, moved);
      return {
        ...prev,
        columns: sorted.map((c, idx) => ({ ...c, position: idx })),
      };
    });
  }, []);

  const moveColumnStep = useCallback((columnId: string, direction: -1 | 1) => {
    setState((prev) => {
      const sorted = [...prev.columns].sort((a, b) => a.position - b.position);
      const idx = sorted.findIndex((c) => c.id === columnId);
      const targetIdx = idx + direction;
      if (idx === -1 || targetIdx < 0 || targetIdx >= sorted.length) return prev;
      const [moved] = sorted.splice(idx, 1);
      sorted.splice(targetIdx, 0, moved);
      return {
        ...prev,
        columns: sorted.map((c, i) => ({ ...c, position: i })),
      };
    });
  }, []);

  const deleteColumn = useCallback(
    (columnId: string, strategy: { action: 'move'; targetColumnId: string } | { action: 'archive' }) => {
      setState((prev) => {
        if (prev.columns.length <= 1) return prev;
        const deletingCol = prev.columns.find((c) => c.id === columnId);
        if (!deletingCol) return prev;

        const remainingCols = normalizeColumnPositions(
          prev.columns.filter((c) => c.id !== columnId)
        );
        const now = new Date().toISOString();

        let nextTasks = prev.tasks;
        if (strategy.action === 'move') {
          const targetCol = remainingCols.find((c) => c.id === strategy.targetColumnId);
          if (!targetCol) return prev;
          const existingCount = prev.tasks.filter(
            (t) => !t.isArchived && t.columnId === targetCol.id
          ).length;
          let offset = 0;
          nextTasks = prev.tasks.map((task) => {
            if (task.columnId !== columnId) return task;
            const pos = existingCount + offset++;
            const nextCompletedAt = targetCol.isCompletion
              ? task.completedAt || now
              : null;
            return {
              ...task,
              columnId: targetCol.id,
              position: pos,
              completedAt: task.isArchived ? task.completedAt : nextCompletedAt,
              updatedAt: now,
              history: [
                ...task.history,
                makeHistory(
                  'column_moved',
                  `Realocada de "${deletingCol.title}" para "${targetCol.title}" após exclusão da coluna.`
                ),
              ],
            };
          });
          nextTasks = normalizeTaskPositionsForColumn(nextTasks, targetCol.id);
        } else {
          const fallbackColId = remainingCols[0].id;
          nextTasks = prev.tasks.map((task) => {
            if (task.columnId !== columnId) return task;
            return {
              ...task,
              columnId: fallbackColId,
              isArchived: true,
              updatedAt: now,
              history: [
                ...task.history,
                makeHistory(
                  'archived',
                  `Tarefa arquivada após exclusão da coluna "${deletingCol.title}".`
                ),
              ],
            };
          });
        }

        // Preserve at least one completion column if deleted one was completion
        const finalCols = remainingCols.some((c) => c.isCompletion)
          ? remainingCols
          : remainingCols.map((c, idx) =>
              idx === remainingCols.length - 1 ? { ...c, isCompletion: true } : c
            );

        return {
          ...prev,
          columns: finalCols,
          tasks: nextTasks,
        };
      });
    },
    []
  );

  // --- Tasks ---
  const createTask = useCallback((input: CreateTaskInput): Task | null => {
    const title = input.title.trim();
    if (!title) return null;
    const newTaskId = createId('task');
    const now = new Date().toISOString();
    let created: Task | null = null;

    setState((prev) => {
      const col = prev.columns.find((c) => c.id === input.columnId) || prev.columns[0];
      if (!col) return prev;

      const position = prev.tasks.filter((t) => !t.isArchived && t.columnId === col.id).length;
      const tags = (input.tags ?? []).filter(Boolean);

      const newTags = [...prev.tags];
      tags.forEach((tag) => {
        if (!newTags.some((t) => t.name.toLowerCase() === tag.toLowerCase())) {
          newTags.push({
            name: tag,
            color: TAG_PALETTE[newTags.length % TAG_PALETTE.length],
          });
        }
      });

      const task: Task = {
        id: newTaskId,
        title,
        description: (input.description ?? '').trim(),
        columnId: col.id,
        position,
        priority: input.priority ?? 'media',
        tags,
        dueDate: input.dueDate || null,
        checklist: [],
        comments: [],
        history: [makeHistory('created', `Tarefa criada na coluna "${col.title}".`)],
        createdAt: now,
        updatedAt: now,
        completedAt: col.isCompletion ? now : null,
        isArchived: false,
      };
      created = task;

      return {
        ...prev,
        tags: newTags,
        tasks: [...prev.tasks, task],
      };
    });

    return created;
  }, []);

  const updateTask = useCallback(
    (
      taskId: string,
      patch: Partial<Pick<Task, 'title' | 'description' | 'priority' | 'dueDate' | 'tags'>>
    ) => {
      setState((prev) => {
        const now = new Date().toISOString();
        const nextTags = [...prev.tags];
        if (patch.tags) {
          patch.tags.forEach((tag) => {
            if (!nextTags.some((t) => t.name.toLowerCase() === tag.toLowerCase())) {
              nextTags.push({
                name: tag,
                color: TAG_PALETTE[nextTags.length % TAG_PALETTE.length],
              });
            }
          });
        }

        return {
          ...prev,
          tags: nextTags,
          tasks: prev.tasks.map((task) => {
            if (task.id !== taskId) return task;
            const events: TaskHistoryEvent[] = [];

            if (patch.title !== undefined) {
              const cleaned = patch.title.trim();
              if (cleaned && cleaned !== task.title) {
                events.push(
                  makeHistory('title_changed', `Título alterado para "${cleaned}".`)
                );
              }
            }

            if (patch.description !== undefined && patch.description !== task.description) {
              events.push(makeHistory('description_changed', 'Descrição atualizada.'));
            }

            if (patch.priority !== undefined && patch.priority !== task.priority) {
              events.push(
                makeHistory(
                  'priority_changed',
                  `Prioridade alterada de "${PRIORITY_META[task.priority].label}" para "${PRIORITY_META[patch.priority].label}".`
                )
              );
            }

            if (patch.dueDate !== undefined && patch.dueDate !== task.dueDate) {
              if (!patch.dueDate) {
                events.push(makeHistory('due_date_changed', 'Data de vencimento removida.'));
              } else if (!task.dueDate) {
                events.push(
                  makeHistory(
                    'due_date_changed',
                    `Prazo definido para ${formatShortDate(patch.dueDate)}.`
                  )
                );
              } else {
                events.push(
                  makeHistory(
                    'due_date_changed',
                    `Prazo alterado de ${formatShortDate(task.dueDate)} para ${formatShortDate(patch.dueDate)}.`
                  )
                );
              }
            }

            if (patch.tags !== undefined) {
              const prevSorted = [...task.tags].sort().join('|');
              const nextSorted = [...patch.tags].sort().join('|');
              if (prevSorted !== nextSorted) {
                events.push(
                  makeHistory(
                    'tags_changed',
                    patch.tags.length > 0
                      ? `Etiquetas atualizadas: ${patch.tags.join(', ')}.`
                      : 'Todas as etiquetas foram removidas.'
                  )
                );
              }
            }

            return {
              ...task,
              ...patch,
              title: patch.title !== undefined ? patch.title.trim() || task.title : task.title,
              updatedAt: events.length > 0 ? now : task.updatedAt,
              history: events.length > 0 ? [...task.history, ...events] : task.history,
            };
          }),
        };
      });
    },
    []
  );

  const moveTask = useCallback(
    (taskId: string, targetColumnId: string, targetIndex?: number) => {
      setState((prev) => {
        const task = prev.tasks.find((t) => t.id === taskId);
        const targetCol = prev.columns.find((c) => c.id === targetColumnId);
        if (!task || !targetCol) return prev;
        const sourceCol = prev.columns.find((c) => c.id === task.columnId);
        const sameColumn = task.columnId === targetColumnId;
        const now = new Date().toISOString();

        const activeTargetTasks = prev.tasks
          .filter((t) => !t.isArchived && t.columnId === targetColumnId && t.id !== taskId)
          .sort((a, b) => a.position - b.position);

        const clampedIndex =
          targetIndex === undefined
            ? activeTargetTasks.length
            : Math.max(0, Math.min(targetIndex, activeTargetTasks.length));

        const updatedHistory =
          sameColumn || !sourceCol
            ? task.history
            : [
                ...task.history,
                makeHistory(
                  'column_moved',
                  `Movida de "${sourceCol.title}" para "${targetCol.title}".`
                ),
              ];

        const nextCompletedAt = targetCol.isCompletion
          ? task.completedAt || now
          : null;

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

        let nextTasks = prev.tasks.map((t) => {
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
          ...prev,
          tasks: nextTasks,
        };
      });
    },
    []
  );

  const duplicateTask = useCallback((taskId: string) => {
    let duplicatedId: string | null = null;
    setState((prev) => {
      const original = prev.tasks.find((t) => t.id === taskId);
      if (!original) return prev;
      const now = new Date().toISOString();
      const colTasks = prev.tasks.filter(
        (t) => !t.isArchived && t.columnId === original.columnId
      );
      duplicatedId = createId('task');
      const copy: Task = {
        ...original,
        id: duplicatedId,
        title: `${original.title} (cópia)`,
        position: colTasks.length,
        checklist: original.checklist.map((item) => ({
          ...item,
          id: createId('ck'),
          completed: false,
          createdAt: now,
        })),
        comments: [],
        history: [makeHistory('created', `Duplicada a partir de "${original.title}".`)],
        createdAt: now,
        updatedAt: now,
        completedAt: prev.columns.find((c) => c.id === original.columnId)?.isCompletion ? now : null,
        isArchived: false,
      };
      return {
        ...prev,
        tasks: [...prev.tasks, copy],
      };
    });
    return duplicatedId;
  }, []);

  const archiveTask = useCallback((taskId: string) => {
    setState((prev) => {
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) return prev;
      const now = new Date().toISOString();
      let nextTasks = prev.tasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              isArchived: true,
              updatedAt: now,
              history: [...t.history, makeHistory('archived', 'Tarefa arquivada.')],
            }
          : t
      );
      nextTasks = normalizeTaskPositionsForColumn(nextTasks, target.columnId);
      return { ...prev, tasks: nextTasks };
    });
  }, []);

  const restoreTask = useCallback((taskId: string) => {
    setState((prev) => {
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) return prev;
      const colExists = prev.columns.some((c) => c.id === target.columnId);
      const targetColId = colExists ? target.columnId : prev.columns[0].id;
      const targetCol = prev.columns.find((c) => c.id === targetColId)!;
      const now = new Date().toISOString();
      const pos = prev.tasks.filter((t) => !t.isArchived && t.columnId === targetColId).length;
      return {
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                isArchived: false,
                columnId: targetColId,
                position: pos,
                completedAt: targetCol.isCompletion ? t.completedAt || now : null,
                updatedAt: now,
                history: [
                  ...t.history,
                  makeHistory('restored', `Tarefa restaurada na coluna "${targetCol.title}".`),
                ],
              }
            : t
        ),
      };
    });
  }, []);

  const deleteTask = useCallback((taskId: string) => {
    setState((prev) => {
      const target = prev.tasks.find((t) => t.id === taskId);
      if (!target) return prev;
      const remaining = prev.tasks.filter((t) => t.id !== taskId);
      return {
        ...prev,
        tasks: normalizeTaskPositionsForColumn(remaining, target.columnId),
      };
    });
  }, []);

  // --- Checklist ---
  const addChecklistItem = useCallback((taskId: string, text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    setState((prev) => {
      const now = new Date().toISOString();
      return {
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                checklist: [
                  ...t.checklist,
                  { id: createId('ck'), text: cleaned, completed: false, createdAt: now },
                ],
                updatedAt: now,
                history: [
                  ...t.history,
                  makeHistory('checklist_updated', `Item adicionado ao checklist: "${cleaned}".`),
                ],
              }
            : t
        ),
      };
    });
  }, []);

  const toggleChecklistItem = useCallback((taskId: string, itemId: string) => {
    setState((prev) => {
      const now = new Date().toISOString();
      return {
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== taskId) return t;
          const item = t.checklist.find((c) => c.id === itemId);
          if (!item) return t;
          const nextDone = !item.completed;
          return {
            ...t,
            checklist: t.checklist.map((c) =>
              c.id === itemId ? { ...c, completed: nextDone } : c
            ),
            updatedAt: now,
            history: [
              ...t.history,
              makeHistory(
                'checklist_updated',
                nextDone
                  ? `Checklist marcado como concluído: "${item.text}".`
                  : `Checklist reaberto: "${item.text}".`
              ),
            ],
          };
        }),
      };
    });
  }, []);

  const updateChecklistItem = useCallback((taskId: string, itemId: string, text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    setState((prev) => {
      const now = new Date().toISOString();
      return {
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                checklist: t.checklist.map((c) =>
                  c.id === itemId ? { ...c, text: cleaned } : c
                ),
                updatedAt: now,
                history: [
                  ...t.history,
                  makeHistory('checklist_updated', `Item do checklist editado para "${cleaned}".`),
                ],
              }
            : t
        ),
      };
    });
  }, []);

  const deleteChecklistItem = useCallback((taskId: string, itemId: string) => {
    setState((prev) => {
      const now = new Date().toISOString();
      return {
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== taskId) return t;
          const item = t.checklist.find((c) => c.id === itemId);
          return {
            ...t,
            checklist: t.checklist.filter((c) => c.id !== itemId),
            updatedAt: now,
            history: item
              ? [
                  ...t.history,
                  makeHistory('checklist_updated', `Item removido do checklist: "${item.text}".`),
                ]
              : t.history,
          };
        }),
      };
    });
  }, []);

  // --- Comments ---
  const addComment = useCallback((taskId: string, content: string) => {
    const cleaned = content.trim();
    if (!cleaned) return;
    setState((prev) => {
      const now = new Date().toISOString();
      return {
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                comments: [
                  ...t.comments,
                  {
                    id: createId('cm'),
                    authorName: CURRENT_USER.name,
                    authorAvatar: CURRENT_USER.avatar,
                    content: cleaned,
                    createdAt: now,
                  },
                ],
                updatedAt: now,
              }
            : t
        ),
      };
    });
  }, []);

  const updateComment = useCallback((taskId: string, commentId: string, content: string) => {
    const cleaned = content.trim();
    if (!cleaned) return;
    setState((prev) => {
      const now = new Date().toISOString();
      return {
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === taskId
            ? {
                ...t,
                comments: t.comments.map((c) =>
                  c.id === commentId ? { ...c, content: cleaned, updatedAt: now } : c
                ),
                updatedAt: now,
              }
            : t
        ),
      };
    });
  }, []);

  const deleteComment = useCallback((taskId: string, commentId: string) => {
    setState((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              comments: t.comments.filter((c) => c.id !== commentId),
            }
          : t
      ),
    }));
  }, []);

  return {
    state,
    storageError,
    storageStatus,
    storageWarnings,
    canPersist,
    backupAvailable,
    saveFailed,
    externalConflict,
    dismissStorageError,
    dismissStorageWarnings,
    restoreFromBackup,
    acceptExternalChanges,
    keepLocalChanges,
    setTheme,
    toggleTheme,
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
