import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOrganizaStore } from './hooks/useOrganizaStore';
import { NavPage, ToastMessage } from './types';
import { activeDialogStack, hasOpenMenuInDocument, shouldIgnoreGlobalShortcut } from './utils/a11y';
import { MutationResult } from './utils/boardOps';
import { createId, isTaskOverdue } from './utils/date';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { StorageNoticeBar } from './components/StorageNoticeBar';
import { KanbanView } from './components/KanbanView';
import { OverviewView } from './components/OverviewView';
import { TaskListView } from './components/TaskListView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { TaskCreateModal } from './components/TaskCreateModal';
import { TaskDetailModal } from './components/TaskDetailModal';
import { HelpModal } from './components/HelpModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ToastContainer } from './components/ToastContainer';

export default function App() {
  const {
    state,
    currentUser,
    preferences,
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
  } = useOrganizaStore();

  const [activePage, setActivePage] = useState<NavPage>('board');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createDefaultColId, setCreateDefaultColId] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [restoreBackupConfirmOpen, setRestoreBackupConfirmOpen] = useState(false);
  const [keepLocalConfirmOpen, setKeepLocalConfirmOpen] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const globalSearchRef = useRef<HTMLInputElement | null>(null);

  const pushToast = useCallback((type: ToastMessage['type'], message: string) => {
    const id = createId('toast');
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notifyMutation = useCallback(
    <T,>(
      result: MutationResult<T>,
      successMessage: string,
      options: { successType?: ToastMessage['type']; notifyNoop?: boolean } = {}
    ) => {
      const { successType = 'success', notifyNoop = false } = options;
      if (result.status === 'failed') {
        pushToast('error', result.reason ?? 'Não foi possível concluir a operação.');
        return;
      }
      if (result.status === 'noop') {
        if (notifyNoop && result.reason) {
          pushToast('info', result.reason);
        }
        return;
      }
      if (!result.persisted) {
        pushToast('info', `${successMessage} Alteração mantida apenas em memória.`);
        return;
      }
      pushToast(successType, successMessage);
    },
    [pushToast]
  );

  const openCreateTask = useCallback(
    (columnId?: string) => {
      setCreateDefaultColId(columnId || state.columns[0]?.id || '');
      setCreateModalOpen(true);
    },
    [state.columns]
  );

  // Keyboard shortcuts ('n' new task, '/' global search)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const hasOpenModalOrDrawer =
        mobileMenuOpen ||
        createModalOpen ||
        Boolean(selectedTaskId) ||
        helpOpen ||
        resetConfirmOpen ||
        restoreBackupConfirmOpen ||
        keepLocalConfirmOpen ||
        activeDialogStack.size() > 0 ||
        Boolean(document.querySelector('[aria-modal="true"]'));

      if (
        shouldIgnoreGlobalShortcut({
          key: e.key,
          targetTagName: target?.tagName ?? null,
          isContentEditable: Boolean(target?.isContentEditable),
          defaultPrevented: e.defaultPrevented,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          hasOpenModalOrDrawer,
          hasOpenMenu: hasOpenMenuInDocument(),
        })
      ) {
        return;
      }

      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openCreateTask();
      } else if (e.key === '/') {
        e.preventDefault();
        globalSearchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    mobileMenuOpen,
    createModalOpen,
    selectedTaskId,
    helpOpen,
    resetConfirmOpen,
    restoreBackupConfirmOpen,
    keepLocalConfirmOpen,
    openCreateTask,
  ]);

  const selectedTask = useMemo(
    () => (selectedTaskId ? state.tasks.find((t) => t.id === selectedTaskId) ?? null : null),
    [selectedTaskId, state.tasks]
  );

  const overdueCount = useMemo(() => {
    const colMap = new Map(state.columns.map((c) => [c.id, c]));
    return state.tasks.filter(
      (t) =>
        !t.isArchived &&
        !colMap.get(t.columnId)?.isCompletion &&
        isTaskOverdue(t.dueDate, false)
    ).length;
  }, [state.tasks, state.columns]);

  const handleExportJSON = useCallback(() => {
    try {
      const payload = exportPayload(state);
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'organiza-dados-demo.json';
      a.click();
      URL.revokeObjectURL(url);
      pushToast('success', 'Dados exportados em formato JSON.');
    } catch {
      pushToast('error', 'Não foi possível exportar os dados.');
    }
  }, [exportPayload, state, pushToast]);

  const handleCreateTask = useCallback(
    (input: Parameters<typeof createTask>[0]) => {
      const result = createTask(input);
      notifyMutation(result, 'Tarefa criada com sucesso.');
    },
    [createTask, notifyMutation]
  );

  const handleDeleteTask = useCallback(
    (taskId: string) => {
      const result = deleteTask(taskId);
      if (result.changed && selectedTaskId === taskId) {
        setSelectedTaskId(null);
      }
      notifyMutation(result, 'Tarefa excluída.', { successType: 'info' });
    },
    [deleteTask, selectedTaskId, notifyMutation]
  );

  const handleArchiveTask = useCallback(
    (taskId: string) => {
      const result = archiveTask(taskId);
      notifyMutation(result, 'Tarefa arquivada.', { successType: 'info', notifyNoop: true });
    },
    [archiveTask, notifyMutation]
  );

  const handleRestoreTask = useCallback(
    (taskId: string) => {
      const result = restoreTask(taskId);
      notifyMutation(result, 'Tarefa restaurada para o quadro.', { notifyNoop: true });
    },
    [restoreTask, notifyMutation]
  );

  const handleDuplicateTask = useCallback(
    (taskId: string) => {
      const result = duplicateTask(taskId);
      notifyMutation(result, 'Tarefa duplicada.');
    },
    [duplicateTask, notifyMutation]
  );

  const handleMoveTask = useCallback(
    (taskId: string, targetColumnId: string, targetIndex?: number) => {
      const result = moveTask(taskId, targetColumnId, targetIndex);
      if (result.status === 'failed') {
        pushToast('error', result.reason ?? 'Não foi possível mover a tarefa.');
      }
    },
    [moveTask, pushToast]
  );

  const handleResetDemo = useCallback(async () => {
    setResetConfirmOpen(false);
    const result = await resetDemoData();
    if (result.status === 'applied' && result.persisted) {
      setSelectedTaskId(null);
      if (result.backupError) {
        pushToast(
          'info',
          'Dados iniciais restaurados, mas não foi possível criar o backup anterior.'
        );
      } else {
        pushToast('success', 'Dados iniciais de demonstração restaurados.');
      }
    } else {
      pushToast(
        'error',
        result.reason ?? 'Não foi possível restaurar os dados iniciais de demonstração.'
      );
    }
  }, [resetDemoData, pushToast]);

  const handleConfirmRestoreBackup = useCallback(async () => {
    setRestoreBackupConfirmOpen(false);
    const result = await restoreFromBackup();
    if (result.ok) {
      setSelectedTaskId(null);
      pushToast(
        'success',
        result.warnings.length > 0
          ? 'Backup restaurado com ajustes automáticos de integridade.'
          : 'Backup restaurado com sucesso.'
      );
    } else {
      pushToast('error', result.error ?? 'Não foi possível restaurar o backup.');
    }
  }, [restoreFromBackup, pushToast]);

  const handleAcceptExternalChanges = useCallback(async () => {
    const result = await acceptExternalChanges();
    if (result.ok) {
      setSelectedTaskId(null);
      pushToast('info', 'Quadro atualizado com a versão da outra aba.');
    } else {
      pushToast('error', result.error ?? 'Não foi possível aplicar os dados da outra aba.');
    }
  }, [acceptExternalChanges, pushToast]);

  const handleConfirmKeepLocalChanges = useCallback(async () => {
    setKeepLocalConfirmOpen(false);
    const result = await keepLocalChanges();
    if (result.ok) {
      pushToast('success', 'Alterações desta aba salvas. Uma cópia anterior foi preservada.');
    } else {
      pushToast('error', result.error ?? 'Não foi possível salvar as alterações desta aba.');
    }
  }, [keepLocalChanges, pushToast]);

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-app-bg text-app-fg">
      <Sidebar
        currentUser={currentUser}
        activePage={activePage}
        onSelectPage={setActivePage}
        collapsed={preferences.sidebarCollapsed}
        onToggleCollapse={toggleSidebar}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        theme={preferences.theme}
        onToggleTheme={toggleTheme}
        onOpenHelp={() => setHelpOpen(true)}
        overdueCount={overdueCount}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        <TopBar
          currentUser={currentUser}
          activePage={activePage}
          tasks={state.tasks}
          columns={state.columns}
          theme={preferences.theme}
          globalSearchRef={globalSearchRef}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenCreateTask={() => openCreateTask()}
          onOpenTask={(id) => setSelectedTaskId(id)}
          onNavigate={setActivePage}
          onToggleTheme={toggleTheme}
          onResetDemo={() => setResetConfirmOpen(true)}
        />

        <StorageNoticeBar
          storageStatus={storageStatus}
          storageWarnings={storageWarnings}
          storageError={storageError}
          canPersist={canPersist}
          saveFailed={saveFailed}
          backupAvailable={backupAvailable}
          externalConflict={externalConflict}
          onRequestRestoreBackup={() => setRestoreBackupConfirmOpen(true)}
          onAcceptExternalChanges={handleAcceptExternalChanges}
          onRequestKeepLocalChanges={() => setKeepLocalConfirmOpen(true)}
          onExportJSON={handleExportJSON}
          onRequestResetDemo={() => setResetConfirmOpen(true)}
          onDismissError={dismissStorageError}
          onDismissWarnings={dismissStorageWarnings}
        />

        <main className="flex-1 min-h-0 overflow-hidden">
          {activePage === 'board' ? (
            <KanbanView
              boardName={state.boardName}
              columns={state.columns}
              tasks={state.tasks}
              tags={state.tags}
              onRenameBoard={(name) => {
                const result = setBoardName(name);
                notifyMutation(result, 'Nome do quadro atualizado.');
              }}
              onOpenCreateTask={openCreateTask}
              onOpenTask={(id) => setSelectedTaskId(id)}
              onMoveTask={handleMoveTask}
              onDuplicateTask={handleDuplicateTask}
              onArchiveTask={handleArchiveTask}
              onDeleteTask={handleDeleteTask}
              onAddColumn={(title, isComp) => {
                const result = addColumn(title, isComp);
                notifyMutation(result, `Coluna "${result.data?.title ?? title.trim()}" criada.`);
              }}
              onRenameColumn={(id, newTitle) => {
                const result = renameColumn(id, newTitle);
                if (result.status === 'failed') {
                  pushToast('error', result.reason ?? 'Não foi possível renomear a coluna.');
                }
              }}
              onToggleColumnCollapse={(id) => {
                const result = toggleColumnCollapsed(id);
                if (result.status === 'failed') {
                  pushToast('error', result.reason ?? 'Não foi possível recolher a coluna.');
                }
              }}
              onSetCompletionColumn={(id) => {
                const result = setCompletionColumn(id);
                notifyMutation(result, 'Coluna de conclusão atualizada.', {
                  successType: 'info',
                  notifyNoop: true,
                });
              }}
              onReorderColumn={(sourceId, targetId) => {
                const result = reorderColumn(sourceId, targetId);
                if (result.status === 'failed') {
                  pushToast('error', result.reason ?? 'Não foi possível reordenar as colunas.');
                }
              }}
              onMoveColumnStep={(colId, dir) => {
                const result = moveColumnStep(colId, dir);
                if (result.status === 'failed') {
                  pushToast('error', result.reason ?? 'Não foi possível mover a coluna.');
                }
              }}
              onDeleteColumn={(id, strategy) => {
                const result = deleteColumn(id, strategy);
                notifyMutation(
                  result,
                  strategy.action === 'move'
                    ? 'Coluna excluída e tarefas realocadas.'
                    : 'Coluna excluída e tarefas arquivadas.',
                  { successType: 'info' }
                );
              }}
              onGoToSettings={() => setActivePage('settings')}
              onResetDemo={() => setResetConfirmOpen(true)}
              onExportJSON={handleExportJSON}
            />
          ) : activePage === 'overview' ? (
            <OverviewView
              boardName={state.boardName}
              columns={state.columns}
              tasks={state.tasks}
              tags={state.tags}
              onNavigate={setActivePage}
              onOpenTask={(id) => setSelectedTaskId(id)}
              onOpenCreateTask={() => openCreateTask()}
            />
          ) : activePage === 'tasks' ? (
            <TaskListView
              columns={state.columns}
              tasks={state.tasks}
              tags={state.tags}
              onOpenTask={(id) => setSelectedTaskId(id)}
              onOpenCreateTask={() => openCreateTask()}
              onMoveTask={(id, colId) => handleMoveTask(id, colId)}
              onUpdateTask={(id, patch) => {
                const result = updateTask(id, patch);
                if (result.status === 'failed') {
                  pushToast('error', result.reason ?? 'Não foi possível atualizar a tarefa.');
                }
              }}
              onArchiveTask={handleArchiveTask}
              onRestoreTask={handleRestoreTask}
              onDeleteTask={handleDeleteTask}
            />
          ) : activePage === 'reports' ? (
            <ReportsView
              columns={state.columns}
              tasks={state.tasks}
              tags={state.tags}
            />
          ) : (
            <SettingsView
              boardName={state.boardName}
              columns={state.columns}
              tasks={state.tasks}
              tags={state.tags}
              theme={preferences.theme}
              onSetBoardName={(name) => {
                const result = setBoardName(name);
                notifyMutation(result, 'Nome do quadro atualizado.');
              }}
              onSetCompletionColumn={(id) => {
                const result = setCompletionColumn(id);
                notifyMutation(result, 'Coluna de conclusão atualizada.', { notifyNoop: true });
              }}
              onSetTheme={setTheme}
              onEnsureTag={(name, color) => {
                const result = ensureTag(name, color);
                notifyMutation(result, `Etiqueta "${result.data ?? name.trim()}" adicionada.`, {
                  notifyNoop: true,
                });
              }}
              onRenameTag={(oldName, newName, newColor) => {
                const result = renameTag(oldName, newName, newColor);
                notifyMutation(result, `Etiqueta atualizada para "${result.data ?? newName.trim()}".`, {
                  notifyNoop: true,
                });
              }}
              onDeleteTag={(name) => {
                const result = deleteTag(name);
                notifyMutation(result, `Etiqueta "${result.data ?? name.trim()}" removida.`, {
                  successType: 'info',
                });
              }}
              onRestoreTask={handleRestoreTask}
              onDeleteTask={handleDeleteTask}
              onExportJSON={handleExportJSON}
              onResetDemo={() => setResetConfirmOpen(true)}
            />
          )}
        </main>
      </div>

      <TaskCreateModal
        open={createModalOpen}
        defaultColumnId={createDefaultColId}
        columns={state.columns}
        tags={state.tags}
        onClose={() => setCreateModalOpen(false)}
        onCreate={handleCreateTask}
      />

      <TaskDetailModal
        currentUser={currentUser}
        task={selectedTask}
        columns={state.columns}
        tags={state.tags}
        onClose={() => setSelectedTaskId(null)}
        onUpdateTask={(id, patch) => {
          const result = updateTask(id, patch);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível atualizar a tarefa.');
          }
        }}
        onMoveTask={(id, colId) => handleMoveTask(id, colId)}
        onDuplicateTask={handleDuplicateTask}
        onArchiveTask={handleArchiveTask}
        onRestoreTask={handleRestoreTask}
        onDeleteTask={handleDeleteTask}
        onAddChecklistItem={(taskId, text) => {
          const result = addChecklistItem(taskId, text);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível adicionar o item.');
          }
        }}
        onToggleChecklistItem={(taskId, itemId) => {
          const result = toggleChecklistItem(taskId, itemId);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível atualizar o item.');
          }
        }}
        onUpdateChecklistItem={(taskId, itemId, text) => {
          const result = updateChecklistItem(taskId, itemId, text);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível editar o item.');
          }
        }}
        onDeleteChecklistItem={(taskId, itemId) => {
          const result = deleteChecklistItem(taskId, itemId);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível remover o item.');
          }
        }}
        onAddComment={(taskId, content) => {
          const result = addComment(taskId, content);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível adicionar o comentário.');
          }
        }}
        onUpdateComment={(taskId, commentId, content) => {
          const result = updateComment(taskId, commentId, content);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível editar o comentário.');
          }
        }}
        onDeleteComment={(taskId, commentId) => {
          const result = deleteComment(taskId, commentId);
          if (result.status === 'failed') {
            pushToast('error', result.reason ?? 'Não foi possível excluir o comentário.');
          }
        }}
      />

      <HelpModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        onResetDemo={() => setResetConfirmOpen(true)}
      />

      <ConfirmDialog
        open={resetConfirmOpen}
        title="Restaurar dados iniciais da demonstração?"
        description="Todas as tarefas, colunas e alterações feitas neste navegador serão substituídas pelos dados fictícios originais do Organiza."
        confirmLabel="Restaurar dados"
        onCancel={() => setResetConfirmOpen(false)}
        onConfirm={handleResetDemo}
      />

      <ConfirmDialog
        open={restoreBackupConfirmOpen}
        title="Restaurar backup salvo?"
        description="O backup será validado antes de qualquer alteração. O estado atual salvo será preservado em uma cópia separada antes da substituição."
        confirmLabel="Restaurar backup"
        destructive={false}
        onCancel={() => setRestoreBackupConfirmOpen(false)}
        onConfirm={handleConfirmRestoreBackup}
      />

      <ConfirmDialog
        open={keepLocalConfirmOpen}
        title="Manter os dados desta aba?"
        description="Os dados desta aba passarão a ser a versão salva neste navegador. Se houver um estado válido gravado pela outra aba, uma cópia de backup será salva antes da substituição."
        confirmLabel="Salvar esta aba"
        destructive={false}
        onCancel={() => setKeepLocalConfirmOpen(false)}
        onConfirm={handleConfirmKeepLocalChanges}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
