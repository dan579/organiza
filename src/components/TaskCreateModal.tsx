import { FormEvent, useEffect, useRef, useState } from 'react';
import { Calendar, Plus, Tag, X } from 'lucide-react';
import {
  KanbanColumn,
  PRIORITY_META,
  TagDefinition,
  TaskPriority,
} from '../types';
import { CreateTaskInput } from '../hooks/useOrganizaStore';
import { useDialogFocus } from '../utils/a11y';
import { findTagDefinition, hasTag, normalizeTagLabel } from '../utils/boardOps';

interface TaskCreateModalProps {
  open: boolean;
  defaultColumnId: string;
  columns: KanbanColumn[];
  tags: TagDefinition[];
  onClose: () => void;
  onCreate: (input: CreateTaskInput) => void;
}

const PRIORITIES: TaskPriority[] = ['baixa', 'media', 'alta', 'urgente'];

export function TaskCreateModal({
  open,
  defaultColumnId,
  columns,
  tags,
  onClose,
  onCreate,
}: TaskCreateModalProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [columnId, setColumnId] = useState(defaultColumnId);
  const [priority, setPriority] = useState<TaskPriority>('media');
  const [dueDate, setDueDate] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState('');
  const [error, setError] = useState('');

  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTitle('');
      setDescription('');
      setColumnId(defaultColumnId || columns[0]?.id || '');
      setPriority('media');
      setDueDate('');
      setSelectedTags([]);
      setNewTagInput('');
      setError('');
    }
  }, [open, defaultColumnId, columns]);

  useDialogFocus(open, formRef, {
    initialFocusRef: titleRef,
    onEscape: onClose,
  });

  if (!open) return null;

  const toggleTag = (name: string) => {
    const canonical = findTagDefinition(tags, name)?.name ?? normalizeTagLabel(name);
    if (!canonical) return;
    const key = canonical.toLowerCase();
    setSelectedTags((prev) =>
      hasTag(prev, canonical)
        ? prev.filter((t) => normalizeTagLabel(t).toLowerCase() !== key)
        : [...prev, canonical]
    );
  };

  const handleAddNewTag = () => {
    const cleaned = normalizeTagLabel(newTagInput);
    if (!cleaned) return;
    const canonical = findTagDefinition(tags, cleaned)?.name ?? cleaned;
    if (!hasTag(selectedTags, canonical)) {
      setSelectedTags((prev) => [...prev, canonical]);
    }
    setNewTagInput('');
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Informe um título para a tarefa.');
      titleRef.current?.focus();
      return;
    }
    onCreate({
      title: title.trim(),
      description: description.trim(),
      columnId: columnId || columns[0].id,
      priority,
      dueDate: dueDate || null,
      tags: selectedTags,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/50 backdrop-blur-[2px] animate-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-task-title"
      onClick={onClose}
    >
      <form
        ref={formRef}
        tabIndex={-1}
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-xl max-h-[95vh] sm:max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-app-card border border-app modal-shadow animate-modal-panel overflow-hidden outline-none"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-app shrink-0">
          <h2 id="create-task-title" className="text-base font-semibold text-app-fg">
            Nova tarefa
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
            aria-label="Fechar modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto app-scroll space-y-5 flex-1">
          {/* Título */}
          <div>
            <label htmlFor="task-title-input" className="block text-xs font-medium text-app-muted mb-1.5">
              Título <span style={{ color: 'var(--destructive-text)' }}>*</span>
            </label>
            <input
              ref={titleRef}
              id="task-title-input"
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError('');
              }}
              placeholder="Ex.: Finalizar revisão do planejamento mensal"
              className="w-full rounded-lg border border-app bg-app-bg px-3.5 py-2.5 text-sm text-app-fg placeholder:text-app-muted focus:border-[var(--primary)] transition-colors"
            />
            {error && (
              <p className="mt-1.5 text-xs font-medium" style={{ color: 'var(--destructive-text)' }}>
                {error}
              </p>
            )}
          </div>

          {/* Descrição */}
          <div>
            <label htmlFor="task-desc-input" className="block text-xs font-medium text-app-muted mb-1.5">
              Descrição
            </label>
            <textarea
              id="task-desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              placeholder="Adicione contexto, observações ou próximos passos..."
              className="w-full rounded-lg border border-app bg-app-bg px-3.5 py-2.5 text-sm text-app-fg placeholder:text-app-muted focus:border-[var(--primary)] transition-colors resize-none"
            />
          </div>

          {/* Coluna, Prioridade e Prazo */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="task-column-select" className="block text-xs font-medium text-app-muted mb-1.5">
                Coluna
              </label>
              <select
                id="task-column-select"
                value={columnId}
                onChange={(e) => setColumnId(e.target.value)}
                className="w-full h-10 rounded-lg border border-app bg-app-bg px-3 text-sm text-app-fg focus:border-[var(--primary)]"
              >
                {columns.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-priority-select" className="block text-xs font-medium text-app-muted mb-1.5">
                Prioridade
              </label>
              <select
                id="task-priority-select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="w-full h-10 rounded-lg border border-app bg-app-bg px-3 text-sm text-app-fg focus:border-[var(--primary)]"
              >
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_META[p].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-due-input" className="flex items-center gap-1 text-xs font-medium text-app-muted mb-1.5">
                <Calendar className="w-3 h-3" />
                <span>Data de vencimento</span>
              </label>
              <input
                id="task-due-input"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full h-10 rounded-lg border border-app bg-app-bg px-3 text-sm text-app-fg tabular-nums focus:border-[var(--primary)]"
              />
            </div>
          </div>

          {/* Etiquetas */}
          <div>
            <span className="flex items-center gap-1 text-xs font-medium text-app-muted mb-2">
              <Tag className="w-3 h-3" />
              <span>Etiquetas</span>
            </span>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tg) => {
                const active = hasTag(selectedTags, tg.name);
                return (
                  <button
                    key={tg.name}
                    type="button"
                    onClick={() => toggleTag(tg.name)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                      active
                        ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-app-primary'
                        : 'border-app bg-app-bg text-app-muted hover:text-app-fg'
                    }`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: tg.color }}
                    />
                    <span>{tg.name}</span>
                  </button>
                );
              })}
              {selectedTags
                .filter((name) => !findTagDefinition(tags, name))
                .map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => toggleTag(name)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-[var(--primary)] bg-[var(--primary)]/10 text-app-primary"
                  >
                    <span>{name}</span>
                    <X className="w-3 h-3" />
                  </button>
                ))}
            </div>

            <div className="mt-2.5 flex items-center gap-2">
              <input
                type="text"
                value={newTagInput}
                onChange={(e) => setNewTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddNewTag();
                  }
                }}
                placeholder="Criar nova etiqueta..."
                className="flex-1 h-9 rounded-lg border border-app bg-app-bg px-3 text-xs text-app-fg placeholder:text-app-muted"
              />
              <button
                type="button"
                onClick={handleAddNewTag}
                className="inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-app text-xs font-medium text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Adicionar</span>
              </button>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-app bg-app-subtle/60 flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-app bg-app-card text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap shrink-0"
          >
            Cancelar
          </button>
          <button
            type="submit"
            className="px-4 py-2 text-sm font-medium rounded-lg bg-app-primary text-white transition-colors whitespace-nowrap shrink-0"
          >
            Criar tarefa
          </button>
        </div>
      </form>
    </div>
  );
}
