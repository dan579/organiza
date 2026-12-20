import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOrganizaStore } from './hooks/useOrganizaStore';
import { NavPage, ToastMessage } from './types';
import { createId, isTaskOverdue } from './utils/date';
import { buildExportPayload } from './utils/storage';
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

function BoardSkeleton() {
  return (
    <div className="p-6 flex gap-4 h-full overflow-hidden bg-app-bg" aria-busy="true" aria-label="Carregando quadro">
      {[0, 1, 2, 3].map((col) => (
        <div
          key={col}
          className="w-[300px] shrink-0 rounded-xl bg-app-column border border-app p-3.5 space-y-3"
        >
          <div className="h-4 w-28 rounded bg-app-subtle animate-pulse" />
          {[0, 1, 2].map((card) => (
            <div
              key={card}
              className="rounded-lg bg-app-card border border-app p-4 space-y-2.5"
            >
              <div className="h-3.5 w-4/5 rounded bg-app-subtle animate-pulse" />
              <div className="h-3 w-full rounded bg-app-subtle animate-pulse" />
              <div className="h-3 w-1/2 rounded bg-app-subtle animate-pulse" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const store = useOrganizaStore();
  const { state } = store;

  const [activePage, setActivePage] = useState<NavPage>('board');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createDefaultColId, setCreateDefaultColId] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [restoreBackupConfirmOpen, setRestoreBackupConfirmOpen] = useState(false);
  const [keepLocalConfirmOpen, setKeepLocalConfirmOpen] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const globalSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setIsLoading(false), 220);
    return () => window.clearTimeout(timer);
  }, []);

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
      const target = e.target as HTMLElement;
      const isTyping =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable;
      if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'n' || e.key === 'N') {
        if (
          !createModalOpen &&
          !selectedTaskId &&
          !helpOpen &&
          !resetConfirmOpen &&
          !restoreBackupConfirmOpen &&
          !keepLocalConfirmOpen
        ) {
          e.preventDefault();
          openCreateTask();
        }
      } else if (e.key === '/') {
        e.preventDefault();
        globalSearchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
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
      const payload = buildExportPayload(state);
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
  }, [state, pushToast]);

  const handleCreateTask = useCallback(
    (input: Parameters<typeof store.createTask>[0]) => {
      const created = store.createTask(input);
      if (created) {
        pushToast('success', 'Tarefa criada com sucesso.');
      } else {
        pushToast('error', 'Verifique o título da tarefa e tente novamente.');
      }
    },
    [store, pushToast]
  );

  const handleDeleteTask = useCallback(
    (taskId: string) => {
      store.deleteTask(taskId);
      if (selectedTaskId === taskId) setSelectedTaskId(null);
      pushToast('info', 'Tarefa excluída.');
    },
    [store, selectedTaskId, pushToast]
  );

  const handleArchiveTask = useCallback(
    (taskId: string) => {
      store.archiveTask(taskId);
      pushToast('info', 'Tarefa arquivada.');
    },
    [store, pushToast]
  );

  const handleRestoreTask = useCallback(
    (taskId: string) => {
      store.restoreTask(taskId);
      pushToast('success', 'Tarefa restaurada para o quadro.');
    },
    [store, pushToast]
  );

  const handleDuplicateTask = useCallback(
    (taskId: string) => {
      store.duplicateTask(taskId);
      pushToast('success', 'Tarefa duplicada.');
    },
    [store, pushToast]
  );

  const handleResetDemo = useCallback(() => {
    store.resetDemoData();
    setSelectedTaskId(null);
    setResetConfirmOpen(false);
    pushToast('success', 'Dados iniciais de demonstração restaurados.');
  }, [store, pushToast]);

  const handleConfirmRestoreBackup = useCallback(() => {
    setRestoreBackupConfirmOpen(false);
    const result = store.restoreFromBackup();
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
  }, [store, pushToast]);

  const handleAcceptExternalChanges = useCallback(() => {
    const ok = store.acceptExternalChanges();
    if (ok) {
      setSelectedTaskId(null);
      pushToast('info', 'Quadro atualizado com a versão da outra aba.');
    } else {
      pushToast('error', 'Não foi possível aplicar os dados da outra aba.');
    }
  }, [store, pushToast]);

  const handleConfirmKeepLocalChanges = useCallback(() => {
    setKeepLocalConfirmOpen(false);
    const ok = store.keepLocalChanges();
    if (ok) {
      pushToast('success', 'Alterações desta aba salvas. Uma cópia anterior foi preservada.');
    } else {
      pushToast('error', 'Não foi possível salvar as alterações desta aba.');
    }
  }, [store, pushToast]);

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-app-bg text-app-fg">
      <Sidebar
        activePage={activePage}
        onSelectPage={setActivePage}
        collapsed={state.sidebarCollapsed}
        onToggleCollapse={store.toggleSidebar}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        theme={state.theme}
        onToggleTheme={store.toggleTheme}
        onOpenHelp={() => setHelpOpen(true)}
        overdueCount={overdueCount}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        <TopBar
          activePage={activePage}
          tasks={state.tasks}
          columns={state.columns}
          theme={state.theme}
          globalSearchRef={globalSearchRef}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenCreateTask={() => openCreateTask()}
          onOpenTask={(id) => setSelectedTaskId(id)}
          onNavigate={setActivePage}
          onToggleTheme={store.toggleTheme}
          onResetDemo={() => setResetConfirmOpen(true)}
        />

        <StorageNoticeBar
          storageStatus={store.storageStatus}
          storageWarnings={store.storageWarnings}
          storageError={store.storageError}
          canPersist={store.canPersist}
          saveFailed={store.saveFailed}
          backupAvailable={store.backupAvailable}
          externalConflict={store.externalConflict}
          onRequestRestoreBackup={() => setRestoreBackupConfirmOpen(true)}
          onAcceptExternalChanges={handleAcceptExternalChanges}
          onRequestKeepLocalChanges={() => setKeepLocalConfirmOpen(true)}
          onExportJSON={handleExportJSON}
          onRequestResetDemo={() => setResetConfirmOpen(true)}
          onDismissError={store.dismissStorageError}
          onDismissWarnings={store.dismissStorageWarnings}
        />

        <main className="flex-1 min-h-0 overflow-hidden">
          {isLoading ? (
            <BoardSkeleton />
          ) : activePage === 'board' ? (
            <KanbanView
              boardName={state.boardName}
              columns={state.columns}
              tasks={state.tasks}
              tags={state.tags}
              onRenameBoard={(name) => {
                store.setBoardName(name);
                pushToast('success', 'Nome do quadro atualizado.');
              }}
              onOpenCreateTask={openCreateTask}
              onOpenTask={(id) => setSelectedTaskId(id)}
              onMoveTask={store.moveTask}
              onDuplicateTask={handleDuplicateTask}
              onArchiveTask={handleArchiveTask}
              onDeleteTask={handleDeleteTask}
              onAddColumn={(title, isComp) => {
                store.addColumn(title, isComp);
                pushToast('success', `Coluna "${title}" criada.`);
              }}
              onRenameColumn={store.renameColumn}
              onToggleColumnCollapse={store.toggleColumnCollapsed}
              onSetCompletionColumn={(id) => {
                store.setCompletionColumn(id);
                pushToast('info', 'Coluna de conclusão atualizada.');
              }}
              onReorderColumn={store.reorderColumn}
              onMoveColumnStep={store.moveColumnStep}
              onDeleteColumn={(id, strategy) => {
                store.deleteColumn(id, strategy);
                pushToast(
                  'info',
                  strategy.action === 'move'
                    ? 'Coluna excluída e tarefas realocadas.'
                    : 'Coluna excluída e tarefas arquivadas.'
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
              onMoveTask={(id, colId) => store.moveTask(id, colId)}
              onUpdateTask={(id, patch) => store.updateTask(id, patch)}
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
              theme={state.theme}
              onSetBoardName={(name) => {
                store.setBoardName(name);
                pushToast('success', 'Nome do quadro atualizado.');
              }}
              onSetCompletionColumn={(id) => {
                store.setCompletionColumn(id);
                pushToast('success', 'Coluna de conclusão atualizada.');
              }}
              onSetTheme={store.setTheme}
              onEnsureTag={(name, color) => {
                store.ensureTag(name, color);
                pushToast('success', `Etiqueta "${name}" adicionada.`);
              }}
              onDeleteTag={(name) => {
                store.deleteTag(name);
                pushToast('info', `Etiqueta "${name}" removida.`);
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
        task={selectedTask}
        columns={state.columns}
        tags={state.tags}
        onClose={() => setSelectedTaskId(null)}
        onUpdateTask={store.updateTask}
        onMoveTask={(id, colId) => store.moveTask(id, colId)}
        onDuplicateTask={handleDuplicateTask}
        onArchiveTask={handleArchiveTask}
        onRestoreTask={handleRestoreTask}
        onDeleteTask={handleDeleteTask}
        onAddChecklistItem={store.addChecklistItem}
        onToggleChecklistItem={store.toggleChecklistItem}
        onUpdateChecklistItem={store.updateChecklistItem}
        onDeleteChecklistItem={store.deleteChecklistItem}
        onAddComment={store.addComment}
        onUpdateComment={store.updateComment}
        onDeleteComment={store.deleteComment}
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
