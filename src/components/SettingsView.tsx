import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  ArchiveRestore,
  Check,
  Download,
  Moon,
  Pencil,
  Plus,
  RotateCcw,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  KanbanColumn,
  TAG_PALETTE,
  TagDefinition,
  Task,
  ThemeMode,
} from '../types';
import { normalizeTagLabel } from '../utils/boardOps';
import { ConfirmDialog } from './ConfirmDialog';

interface SettingsViewProps {
  boardName: string;
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
  theme: ThemeMode;
  onSetBoardName: (name: string) => void;
  onSetCompletionColumn: (columnId: string) => void;
  onSetTheme: (theme: ThemeMode) => void;
  onEnsureTag: (name: string, color?: string) => void;
  onRenameTag: (oldName: string, newName: string, newColor?: string) => void;
  onDeleteTag: (name: string) => void;
  onRestoreTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onExportJSON: () => void;
  onResetDemo: () => void;
}

export function SettingsView({
  boardName,
  columns,
  tasks,
  tags,
  theme,
  onSetBoardName,
  onSetCompletionColumn,
  onSetTheme,
  onEnsureTag,
  onRenameTag,
  onDeleteTag,
  onRestoreTask,
  onDeleteTask,
  onExportJSON,
  onResetDemo,
}: SettingsViewProps) {
  const [nameDraft, setNameDraft] = useState(boardName);
  useEffect(() => {
    setNameDraft(boardName);
  }, [boardName]);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState(TAG_PALETTE[0]);
  const [editingTagName, setEditingTagName] = useState<string | null>(null);
  const [editTagDraft, setEditTagDraft] = useState('');
  const [editTagColor, setEditTagColor] = useState(TAG_PALETTE[0]);
  const [tagToDelete, setTagToDelete] = useState<string | null>(null);
  const [archivedToDelete, setArchivedToDelete] = useState<Task | null>(null);

  const archivedTasks = useMemo(() => tasks.filter((t) => t.isArchived), [tasks]);
  const tagUsageMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) {
      const seen = new Set<string>();
      for (const raw of task.tags) {
        const key = normalizeTagLabel(raw).toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }, [tasks]);
  const completionCol = columns.find((c) => c.isCompletion);

  const handleSaveName = (e: FormEvent) => {
    e.preventDefault();
    if (nameDraft.trim()) onSetBoardName(nameDraft.trim());
  };

  const handleCreateTag = (e: FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    onEnsureTag(newTagName.trim(), newTagColor);
    setNewTagName('');
  };

  const handleStartEditTag = (tg: TagDefinition) => {
    setEditingTagName(tg.name);
    setEditTagDraft(tg.name);
    setEditTagColor(tg.color);
  };

  const handleCancelEditTag = () => {
    setEditingTagName(null);
    setEditTagDraft('');
  };

  const handleSaveEditTag = (oldName: string) => {
    const cleaned = normalizeTagLabel(editTagDraft);
    if (!cleaned) return;
    onRenameTag(oldName, cleaned, editTagColor);
    setEditingTagName(null);
    setEditTagDraft('');
  };

  return (
    <div className="h-full overflow-y-auto app-scroll bg-app-bg">
      <div className="max-w-4xl mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-6">
        <div>
          <h2 className="font-display text-2xl font-semibold text-app-fg tracking-tight">
            Configurações
          </h2>
          <p className="mt-1 text-sm text-app-muted">
            Personalize aparência, regra de conclusão, etiquetas e dados da demonstração.
          </p>
        </div>

        {/* Quadro e conclusão */}
        <section className="rounded-xl bg-app-card border border-app p-6 space-y-5">
          <h3 className="text-sm font-semibold text-app-fg">Preferências do quadro</h3>

          <form onSubmit={handleSaveName} className="space-y-1.5">
            <label htmlFor="settings-board-name" className="block text-xs font-medium text-app-muted">
              Nome do quadro principal
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="settings-board-name"
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                className="flex-1 h-10 rounded-lg border border-app bg-app-bg px-3.5 text-sm text-app-fg"
              />
              <button
                type="submit"
                className="h-10 px-4 rounded-lg bg-app-primary text-white text-sm font-medium whitespace-nowrap shrink-0"
              >
                Salvar nome
              </button>
            </div>
          </form>

          <div className="space-y-1.5 pt-2">
            <label htmlFor="settings-completion-col" className="block text-xs font-medium text-app-muted">
              Coluna que representa conclusão de tarefas
            </label>
            <select
              id="settings-completion-col"
              value={completionCol?.id ?? columns[columns.length - 1]?.id ?? ''}
              onChange={(e) => onSetCompletionColumn(e.target.value)}
              className="w-full sm:w-80 h-10 rounded-lg border border-app bg-app-bg px-3 text-sm text-app-fg"
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <p className="text-xs text-app-muted leading-relaxed">
              Toda tarefa movida para essa coluna registra automaticamente a data de conclusão.
              Mover para fora dela reabre a tarefa.
            </p>
          </div>
        </section>

        {/* Aparência */}
        <section className="rounded-xl bg-app-card border border-app p-6 space-y-4">
          <h3 className="text-sm font-semibold text-app-fg">Aparência</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onSetTheme('light')}
              className={`flex items-center gap-3 p-4 rounded-xl border text-left transition-colors ${
                theme === 'light'
                  ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                  : 'border-app hover:bg-app-subtle'
              }`}
            >
              <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-800 border border-slate-200 flex items-center justify-center shrink-0">
                <Sun className="w-4 h-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-app-fg">Tema claro</p>
                <p className="text-xs text-app-muted">Fundo suave em #F8FAFC e alto contraste</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onSetTheme('dark')}
              className={`flex items-center gap-3 p-4 rounded-xl border text-left transition-colors ${
                theme === 'dark'
                  ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                  : 'border-app hover:bg-app-subtle'
              }`}
            >
              <div className="w-9 h-9 rounded-lg bg-slate-900 text-slate-100 border border-slate-700 flex items-center justify-center shrink-0">
                <Moon className="w-4 h-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-app-fg">Tema escuro</p>
                <p className="text-xs text-app-muted">Superfícies escuras confortáveis para leitura</p>
              </div>
            </button>
          </div>
        </section>

        {/* Etiquetas */}
        <section className="rounded-xl bg-app-card border border-app p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-app-muted" />
            <h3 className="text-sm font-semibold text-app-fg">Etiquetas</h3>
          </div>

          <form onSubmit={handleCreateTag} className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="Nome da nova etiqueta..."
              className="flex-1 min-w-[180px] h-9 rounded-lg border border-app bg-app-bg px-3 text-sm text-app-fg"
            />
            <div className="flex items-center gap-1.5">
              {TAG_PALETTE.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setNewTagColor(color)}
                  className={`w-6 h-6 rounded-full transition-transform ${
                    newTagColor === color ? 'ring-2 ring-offset-2 ring-[var(--primary)] scale-110' : ''
                  }`}
                  style={{ backgroundColor: color }}
                  aria-label={`Selecionar cor ${color}`}
                />
              ))}
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1 h-9 px-3.5 rounded-lg border border-app text-xs font-medium text-app-fg hover:bg-app-subtle whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Adicionar</span>
            </button>
          </form>

          {tags.length === 0 ? (
            <p className="text-xs text-app-muted">Nenhuma etiqueta cadastrada.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {tags.map((tg) => {
                const usage = tagUsageMap.get(normalizeTagLabel(tg.name).toLowerCase()) ?? 0;
                const isEditing = editingTagName === tg.name;
                return (
                  <li
                    key={tg.name}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-sm"
                  >
                    {isEditing ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleSaveEditTag(tg.name);
                        }}
                        className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0"
                      >
                        <input
                          type="text"
                          value={editTagDraft}
                          autoFocus
                          onChange={(e) => setEditTagDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleCancelEditTag();
                            }
                          }}
                          aria-label={`Novo nome para etiqueta ${tg.name}`}
                          className="flex-1 min-w-[140px] h-8 rounded-lg border border-[var(--primary)] bg-app-bg px-2.5 text-sm text-app-fg"
                        />
                        <div className="flex items-center gap-1">
                          {TAG_PALETTE.map((color) => (
                            <button
                              key={color}
                              type="button"
                              onClick={() => setEditTagColor(color)}
                              className={`w-5 h-5 rounded-full transition-transform ${
                                editTagColor === color
                                  ? 'ring-2 ring-offset-1 ring-[var(--primary)] scale-110'
                                  : ''
                              }`}
                              style={{ backgroundColor: color }}
                              aria-label={`Selecionar cor ${color}`}
                            />
                          ))}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="submit"
                            className="p-1.5 rounded-md text-white bg-app-primary"
                            aria-label="Salvar etiqueta"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelEditTag}
                            className="p-1.5 rounded-md border border-app text-app-muted hover:text-app-fg hover:bg-app-subtle"
                            aria-label="Cancelar edição da etiqueta"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: tg.color }}
                          />
                          <span className="font-medium text-app-fg truncate">{tg.name}</span>
                          <span className="text-xs text-app-muted tabular-nums">
                            {usage} {usage === 1 ? 'tarefa' : 'tarefas'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartEditTag(tg)}
                            className="p-1.5 rounded-md text-app-muted hover:text-app-fg hover:bg-app-subtle"
                            aria-label={`Renomear etiqueta ${tg.name}`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setTagToDelete(tg.name)}
                            className="p-1.5 rounded-md text-app-muted hover:text-[var(--destructive-text)] hover:bg-app-subtle"
                            aria-label={`Excluir etiqueta ${tg.name}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Arquivadas */}
        <section className="rounded-xl bg-app-card border border-app p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-app-fg">Tarefas arquivadas</h3>
            <span className="text-xs text-app-muted tabular-nums">{archivedTasks.length}</span>
          </div>

          {archivedTasks.length === 0 ? (
            <p className="text-xs text-app-muted">Nenhuma tarefa arquivada no momento.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {archivedTasks.map((t) => (
                <li
                  key={t.id}
                  className="py-3 flex items-center justify-between gap-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-app-fg truncate">{t.title}</p>
                    {t.description && (
                      <p className="text-xs text-app-muted truncate mt-0.5">{t.description}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onRestoreTask(t.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-app text-xs font-medium text-app-fg hover:bg-app-subtle"
                    >
                      <ArchiveRestore className="w-3.5 h-3.5" />
                      <span>Restaurar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setArchivedToDelete(t)}
                      className="p-1.5 rounded-md text-app-muted hover:text-[var(--destructive-text)] hover:bg-app-subtle"
                      aria-label={`Excluir ${t.title}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Dados da demonstração */}
        <section className="rounded-xl bg-app-card border border-app p-6 space-y-4">
          <h3 className="text-sm font-semibold text-app-fg">Dados da demonstração</h3>
          <p className="text-xs text-app-muted leading-relaxed">
            Esta experiência utiliza armazenamento local isolado neste navegador, sem necessidade
            de cadastro. Você pode exportar uma cópia em JSON ou restaurar o conjunto inicial de
            exemplos.
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-app text-xs font-medium text-app-fg hover:bg-app-subtle transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar dados (JSON)</span>
            </button>
            <button
              type="button"
              onClick={onResetDemo}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium hover:bg-[var(--destructive-soft)] transition-colors"
              style={{
                borderColor: 'var(--destructive)',
                color: 'var(--destructive-text)',
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar dados iniciais</span>
            </button>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(tagToDelete)}
        title="Excluir etiqueta?"
        description={`A etiqueta "${tagToDelete}" será removida de todas as tarefas associadas.`}
        confirmLabel="Excluir etiqueta"
        onCancel={() => setTagToDelete(null)}
        onConfirm={() => {
          if (tagToDelete) onDeleteTag(tagToDelete);
          setTagToDelete(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(archivedToDelete)}
        title="Excluir tarefa arquivada?"
        description={
          archivedToDelete
            ? `A tarefa "${archivedToDelete.title}" será removida permanentemente.`
            : ''
        }
        confirmLabel="Excluir"
        onCancel={() => setArchivedToDelete(null)}
        onConfirm={() => {
          if (archivedToDelete) onDeleteTask(archivedToDelete.id);
          setArchivedToDelete(null);
        }}
      />
    </div>
  );
}
