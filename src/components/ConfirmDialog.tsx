import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, ArrowRightLeft, X } from 'lucide-react';
import { KanbanColumn } from '../types';
import { useDialogFocus } from '../utils/a11y';
import { getDeleteColumnFallbackColumn } from '../utils/boardOps';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  destructive = true,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useDialogFocus(open, panelRef, {
    initialFocusRef: cancelBtnRef,
    onEscape: onCancel,
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px] animate-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      onClick={onCancel}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="w-full max-w-md rounded-xl bg-app-card border border-app modal-shadow p-6 animate-modal-panel outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
            style={{
              backgroundColor: destructive ? 'var(--destructive-soft)' : 'var(--warning-soft)',
              color: destructive ? 'var(--destructive-text)' : 'var(--warning-text)',
            }}
          >
            <AlertTriangle className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3
              id="confirm-dialog-title"
              className="text-base font-semibold text-app-fg leading-snug"
            >
              {title}
            </h3>
            <p className="mt-1.5 text-sm text-app-muted leading-relaxed">{description}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors shrink-0"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-app text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap shrink-0"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-4 py-2 text-sm font-medium rounded-lg text-white transition-opacity hover:opacity-90 whitespace-nowrap shrink-0"
            style={{
              backgroundColor: destructive ? 'var(--destructive)' : 'var(--primary)',
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface DeleteColumnDialogProps {
  column: KanbanColumn | null;
  taskCount: number;
  archivedCount?: number;
  otherColumns: KanbanColumn[];
  onCancel: () => void;
  onConfirm: (strategy: { action: 'move'; targetColumnId: string } | { action: 'archive' }) => void;
}

export function DeleteColumnDialog({
  column,
  taskCount,
  archivedCount = 0,
  otherColumns,
  onCancel,
  onConfirm,
}: DeleteColumnDialogProps) {
  const [mode, setMode] = useState<'move' | 'archive'>('move');
  const [targetId, setTargetId] = useState<string>('');
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (column) {
      setMode('move');
      setTargetId(otherColumns[0]?.id ?? '');
    }
  }, [column, otherColumns]);

  useDialogFocus(Boolean(column), panelRef, {
    initialFocusRef: cancelBtnRef,
    onEscape: onCancel,
  });

  const fallbackColumn = useMemo(() => {
    if (!column) return null;
    return getDeleteColumnFallbackColumn([column, ...otherColumns], column.id);
  }, [column, otherColumns]);

  if (!column) return null;

  const selectedTarget = otherColumns.find((c) => c.id === targetId) ?? null;
  const activeLabel = taskCount === 1 ? '1 tarefa ativa' : `${taskCount} tarefas ativas`;
  const archivedLabel =
    archivedCount === 1 ? '1 tarefa arquivada' : `${archivedCount} tarefas arquivadas`;
  const totalCount = taskCount + archivedCount;

  const descriptionText = (() => {
    if (totalCount === 0) {
      return 'Esta coluna não possui tarefas ativas nem arquivadas. Deseja removê-la do quadro?';
    }
    if (taskCount === 0 && archivedCount > 0) {
      return fallbackColumn
        ? `Esta coluna não possui tarefas ativas, mas possui ${archivedLabel}. Ao excluir, ${
            archivedCount === 1 ? 'ela será vinculada' : 'elas serão vinculadas'
          } à coluna "${fallbackColumn.title}" e permanecerão arquivadas — nenhuma tarefa será excluída.`
        : `Esta coluna não possui tarefas ativas, mas possui ${archivedLabel}. Nenhuma tarefa será excluída.`;
    }
    if (archivedCount > 0) {
      return `Esta coluna possui ${activeLabel} e ${archivedLabel}. Escolha o destino das tarefas antes de concluir — nenhuma tarefa será excluída.`;
    }
    return `Esta coluna possui ${activeLabel}. Escolha o destino delas antes de concluir — nenhuma tarefa será excluída.`;
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px] animate-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-col-title"
      onClick={onCancel}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="w-full max-w-lg rounded-xl bg-app-card border border-app modal-shadow p-6 animate-modal-panel outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="delete-col-title" className="text-base font-semibold text-app-fg">
              Excluir coluna &ldquo;{column.title}&rdquo;
            </h3>
            <p className="mt-1 text-sm text-app-muted leading-relaxed">{descriptionText}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors shrink-0"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {taskCount > 0 && (
          <div className="mt-5 space-y-3">
            <label
              className={`flex items-start gap-3 p-3.5 rounded-lg border cursor-pointer transition-colors ${
                mode === 'move'
                  ? 'border-[var(--primary)] bg-app-subtle'
                  : 'border-app hover:bg-app-subtle'
              }`}
            >
              <input
                type="radio"
                name="col-delete-strategy"
                checked={mode === 'move'}
                onChange={() => setMode('move')}
                className="mt-1 accent-[var(--primary)]"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-app-fg">
                  <ArrowRightLeft className="w-4 h-4 text-app-muted" />
                  <span>Mover tarefas para outra coluna</span>
                </div>
                {mode === 'move' && (
                  <>
                    <select
                      value={targetId}
                      onChange={(e) => setTargetId(e.target.value)}
                      className="mt-2.5 w-full rounded-lg border border-app bg-app-card px-3 py-2 text-sm text-app-fg"
                    >
                      {otherColumns.map((col) => (
                        <option key={col.id} value={col.id}>
                          {col.title}
                          {col.isCompletion ? ' (conclusão)' : ''}
                        </option>
                      ))}
                    </select>
                    {archivedCount > 0 && selectedTarget && (
                      <p className="mt-2 text-xs text-app-muted">
                        As {archivedLabel} também serão vinculadas a &ldquo;{selectedTarget.title}&rdquo;,
                        permanecendo arquivadas.
                      </p>
                    )}
                  </>
                )}
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3.5 rounded-lg border cursor-pointer transition-colors ${
                mode === 'archive'
                  ? 'border-[var(--primary)] bg-app-subtle'
                  : 'border-app hover:bg-app-subtle'
              }`}
            >
              <input
                type="radio"
                name="col-delete-strategy"
                checked={mode === 'archive'}
                onChange={() => setMode('archive')}
                className="mt-1 accent-[var(--primary)]"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-app-fg">
                  <Archive className="w-4 h-4 text-app-muted" />
                  <span>Arquivar todas as tarefas desta coluna</span>
                </div>
                <p className="mt-1 text-xs text-app-muted">
                  As tarefas sairão do Kanban e poderão ser restauradas em Configurações.
                  {archivedCount > 0 && fallbackColumn
                    ? ` As ${archivedLabel} já existentes também serão vinculadas a "${fallbackColumn.title}".`
                    : ''}
                </p>
              </div>
            </label>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-app text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap shrink-0"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={taskCount > 0 && mode === 'move' && !targetId}
            onClick={() => {
              if (taskCount === 0 || mode === 'archive') {
                onConfirm({ action: 'archive' });
              } else {
                onConfirm({ action: 'move', targetColumnId: targetId });
              }
            }}
            className="px-4 py-2 text-sm font-medium rounded-lg text-white transition-opacity hover:opacity-90 disabled:opacity-50 whitespace-nowrap shrink-0"
            style={{ backgroundColor: 'var(--destructive)' }}
          >
            {taskCount === 0
              ? 'Excluir coluna'
              : mode === 'move'
              ? 'Mover e excluir'
              : 'Arquivar e excluir'}
          </button>
        </div>
      </div>
    </div>
  );
}
