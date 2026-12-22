import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Calendar,
  Check,
  CheckSquare,
  Clock,
  Copy,
  History,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Plus,
  Send,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { UserIdentity } from '../identity/userIdentity';
import {
  KanbanColumn,
  PRIORITY_META,
  TagDefinition,
  Task,
  TaskPriority,
} from '../types';
import { resolveTitleDraftUpdate, useDialogFocus } from '../utils/a11y';
import { findTagDefinition, getTagColor, hasTag, normalizeTagLabel } from '../utils/boardOps';
import { formatDateTime, formatFullDate, isTaskOverdue } from '../utils/date';
import { UserAvatar } from './PriorityIndicator';
import { ConfirmDialog } from './ConfirmDialog';

interface TaskDetailModalProps {
  currentUser: UserIdentity;
  task: Task | null;
  columns: KanbanColumn[];
  tags: TagDefinition[];
  onClose: () => void;
  onUpdateTask: (
    taskId: string,
    patch: Partial<Pick<Task, 'title' | 'description' | 'priority' | 'dueDate' | 'tags'>>
  ) => void;
  onMoveTask: (taskId: string, columnId: string) => void;
  onDuplicateTask: (taskId: string) => void;
  onArchiveTask: (taskId: string) => void;
  onRestoreTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onAddChecklistItem: (taskId: string, text: string) => void;
  onToggleChecklistItem: (taskId: string, itemId: string) => void;
  onUpdateChecklistItem: (taskId: string, itemId: string, text: string) => void;
  onDeleteChecklistItem: (taskId: string, itemId: string) => void;
  onAddComment: (taskId: string, content: string) => void;
  onUpdateComment: (taskId: string, commentId: string, content: string) => void;
  onDeleteComment: (taskId: string, commentId: string) => void;
}

const PRIORITIES: TaskPriority[] = ['baixa', 'media', 'alta', 'urgente'];

export function TaskDetailModal({
  currentUser,
  task,
  columns,
  tags,
  onClose,
  onUpdateTask,
  onMoveTask,
  onDuplicateTask,
  onArchiveTask,
  onRestoreTask,
  onDeleteTask,
  onAddChecklistItem,
  onToggleChecklistItem,
  onUpdateChecklistItem,
  onDeleteChecklistItem,
  onAddComment,
  onUpdateComment,
  onDeleteComment,
}: TaskDetailModalProps) {
  const [maximized, setMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [commentToDelete, setCommentToDelete] = useState<string | null>(null);

  const [titleDraft, setTitleDraft] = useState('');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDirty, setTitleDirty] = useState(false);
  const [descDraft, setDescDraft] = useState('');
  const [editingDesc, setEditingDesc] = useState(false);

  const [newCheckText, setNewCheckText] = useState('');
  const [editingCheckId, setEditingCheckId] = useState<string | null>(null);
  const [editingCheckText, setEditingCheckText] = useState('');

  const [newComment, setNewComment] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentText, setEditingCommentText] = useState('');

  const [tagInput, setTagInput] = useState('');
  const [showTagPicker, setShowTagPicker] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const lastTaskIdRef = useRef<string | null>(null);
  const skipNextTitleBlurSaveRef = useRef(false);

  useEffect(() => {
    if (task) {
      lastTaskIdRef.current = task.id;
      setTitleDraft(task.title);
      setEditingTitle(false);
      setTitleDirty(false);
      setDescDraft(task.description);
      setEditingDesc(false);
      setMenuOpen(false);
      setShowTagPicker(false);
      setNewCheckText('');
      setNewComment('');
      setEditingCheckId(null);
      setEditingCommentId(null);
    } else {
      lastTaskIdRef.current = null;
      setEditingTitle(false);
      setTitleDirty(false);
    }
  }, [task?.id]);

  useEffect(() => {
    if (task && !editingDesc) {
      setDescDraft(task.description);
    }
  }, [task?.description, editingDesc]);

  useEffect(() => {
    if (!task) return;
    const synced = resolveTitleDraftUpdate({
      currentDraft: titleDraft,
      isEditing: editingTitle,
      isDirty: titleDirty,
      nextTaskTitle: task.title,
      prevTaskId: lastTaskIdRef.current,
      nextTaskId: task.id,
    });
    lastTaskIdRef.current = task.id;
    if (synced.draft !== titleDraft) setTitleDraft(synced.draft);
    if (synced.isEditing !== editingTitle) setEditingTitle(synced.isEditing);
    if (synced.isDirty !== titleDirty) setTitleDirty(synced.isDirty);
  }, [task?.id, task?.title, editingTitle, titleDirty, titleDraft]);

  const handleEscape = () => {
    if (!task) return;
    if (confirmDeleteOpen || commentToDelete) return;
    if (menuOpen) {
      setMenuOpen(false);
      menuButtonRef.current?.focus();
      return;
    }
    if (editingTitle) {
      skipNextTitleBlurSaveRef.current = true;
      setTitleDraft(task.title);
      setEditingTitle(false);
      setTitleDirty(false);
      titleInputRef.current?.blur();
      return;
    }
    if (editingCheckId) {
      setEditingCheckId(null);
      setEditingCheckText('');
      return;
    }
    if (editingCommentId) {
      setEditingCommentId(null);
      setEditingCommentText('');
      return;
    }
    if (editingDesc) {
      setDescDraft(task.description);
      setEditingDesc(false);
      return;
    }
    if (showTagPicker) {
      setShowTagPicker(false);
      setTagInput('');
      return;
    }
    onClose();
  };

  useDialogFocus(Boolean(task), panelRef, {
    initialFocusRef: closeBtnRef,
    onEscape: handleEscape,
  });

  useEffect(() => {
    if (!task) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
    };
  }, [task]);

  if (!task) return null;

  const currentCol = columns.find((c) => c.id === task.columnId);
  const isCompleted = Boolean(currentCol?.isCompletion);
  const overdue = isTaskOverdue(task.dueDate, isCompleted);

  const doneCount = task.checklist.filter((i) => i.completed).length;
  const totalCheck = task.checklist.length;
  const checkPct = totalCheck === 0 ? 0 : Math.round((doneCount / totalCheck) * 100);

  const handleSaveTitle = () => {
    if (skipNextTitleBlurSaveRef.current) {
      skipNextTitleBlurSaveRef.current = false;
      return;
    }
    const cleaned = titleDraft.trim();
    if (cleaned && cleaned !== task.title) {
      onUpdateTask(task.id, { title: cleaned });
      setTitleDraft(cleaned);
    } else {
      setTitleDraft(task.title);
    }
    setEditingTitle(false);
    setTitleDirty(false);
  };

  const handleSaveDesc = () => {
    onUpdateTask(task.id, { description: descDraft.trim() });
    setEditingDesc(false);
  };

  const handleToggleTag = (name: string) => {
    const canonical = findTagDefinition(tags, name)?.name ?? normalizeTagLabel(name);
    if (!canonical) return;
    const key = canonical.toLowerCase();
    const next = hasTag(task.tags, canonical)
      ? task.tags.filter((t) => normalizeTagLabel(t).toLowerCase() !== key)
      : [...task.tags, canonical];
    onUpdateTask(task.id, { tags: next });
  };

  const handleAddTag = () => {
    const cleaned = normalizeTagLabel(tagInput);
    if (!cleaned) return;
    const canonical = findTagDefinition(tags, cleaned)?.name ?? cleaned;
    if (!hasTag(task.tags, canonical)) {
      onUpdateTask(task.id, { tags: [...task.tags, canonical] });
    }
    setTagInput('');
  };

  const sortedHistory = [...task.history].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-slate-950/55 backdrop-blur-[2px] animate-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-label="Detalhes da tarefa"
        onClick={onClose}
      >
        <div
          ref={panelRef}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className={`flex flex-col bg-app-card border border-app modal-shadow animate-modal-panel overflow-hidden outline-none transition-[max-width,height] duration-150 ${
            maximized
              ? 'w-full h-[100dvh] sm:h-[94vh] sm:max-w-[96vw] sm:rounded-xl'
              : 'w-full h-[96dvh] sm:h-auto sm:max-h-[90vh] sm:max-w-4xl rounded-t-2xl sm:rounded-xl'
          }`}
        >
          {/* Modal Header */}
          <div className="flex items-center justify-between gap-3 px-5 sm:px-6 py-3.5 border-b border-app shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-medium text-app-muted whitespace-nowrap">
                {currentCol?.title ?? 'Coluna'}
              </span>
              {isCompleted && (
                <>
                  <span className="text-app-muted text-xs" aria-hidden="true">·</span>
                  <span
                    className="text-xs font-medium whitespace-nowrap"
                    style={{ color: 'var(--success-text)' }}
                  >
                    Concluída
                  </span>
                </>
              )}
              {task.isArchived && (
                <>
                  <span className="text-app-muted text-xs" aria-hidden="true">·</span>
                  <span
                    className="text-xs font-medium whitespace-nowrap"
                    style={{ color: 'var(--warning-text)' }}
                  >
                    Arquivada
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setMaximized((v) => !v)}
                className="hidden sm:flex p-2 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
                title={maximized ? 'Restaurar tamanho' : 'Maximizar janela'}
                aria-label={maximized ? 'Restaurar tamanho' : 'Maximizar janela'}
              >
                {maximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>

              <div ref={menuRef} className="relative">
                <button
                  ref={menuButtonRef}
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="p-2 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
                  aria-label="Mais ações da tarefa"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                {menuOpen && (
                  <div
                    role="menu"
                    data-dropdown-open="true"
                    className="absolute right-0 mt-1.5 w-48 rounded-xl bg-app-card border border-app modal-shadow py-1.5 z-40"
                  >
                    {!task.isArchived && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onDuplicateTask(task.id);
                        }}
                        className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                      >
                        <Copy className="w-4 h-4 text-app-muted" />
                        <span>Duplicar tarefa</span>
                      </button>
                    )}
                    {task.isArchived ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onRestoreTask(task.id);
                        }}
                        className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                      >
                        <ArchiveRestore className="w-4 h-4 text-app-muted" />
                        <span>Restaurar tarefa</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onArchiveTask(task.id);
                          onClose();
                        }}
                        className="w-full px-3.5 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2 text-left"
                      >
                        <Archive className="w-4 h-4 text-app-muted" />
                        <span>Arquivar tarefa</span>
                      </button>
                    )}
                    <div className="my-1 border-t border-app" />
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setConfirmDeleteOpen(true);
                      }}
                      className="w-full px-3.5 py-2 text-sm hover:bg-app-subtle flex items-center gap-2 text-left"
                      style={{ color: 'var(--destructive-text)' }}
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Excluir tarefa</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                ref={closeBtnRef}
                type="button"
                onClick={onClose}
                className="p-2 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
                aria-label="Fechar detalhes"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Modal Body — 2-column responsive layout */}
          <div className="flex-1 overflow-y-auto app-scroll grid grid-cols-1 lg:grid-cols-12 min-h-0">
            {/* Main Column (Title, Description, Checklist, Comments) */}
            <div className="lg:col-span-8 p-5 sm:p-6 space-y-7 lg:border-r border-app">
              {/* Editable Title */}
              <div>
                <input
                  ref={titleInputRef}
                  type="text"
                  value={titleDraft}
                  onFocus={() => setEditingTitle(true)}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setTitleDraft(nextVal);
                    setEditingTitle(true);
                    setTitleDirty(nextVal !== task.title);
                  }}
                  onBlur={handleSaveTitle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      skipNextTitleBlurSaveRef.current = true;
                      setTitleDraft(task.title);
                      setEditingTitle(false);
                      setTitleDirty(false);
                      e.currentTarget.blur();
                    }
                  }}
                  aria-label="Título da tarefa"
                  className="w-full font-display text-xl sm:text-2xl font-semibold text-app-fg bg-transparent rounded-lg px-2 -mx-2 py-1 hover:bg-app-subtle/60 focus:bg-app-bg focus:border-transparent transition-colors"
                />
                <p className="mt-1 text-xs text-app-muted tabular-nums">
                  Criada {formatDateTime(task.createdAt)} · Atualizada {formatDateTime(task.updatedAt)}
                </p>
              </div>

              {/* Description */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-app-muted">Descrição</h3>
                  {!editingDesc && (
                    <button
                      type="button"
                      onClick={() => setEditingDesc(true)}
                      className="text-xs font-medium text-app-primary hover:underline"
                    >
                      {task.description ? 'Editar' : 'Adicionar descrição'}
                    </button>
                  )}
                </div>
                {editingDesc ? (
                  <div className="space-y-2">
                    <textarea
                      value={descDraft}
                      onChange={(e) => setDescDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setDescDraft(task.description);
                          setEditingDesc(false);
                        }
                      }}
                      rows={4}
                      autoFocus
                      placeholder="Descreva os detalhes da tarefa..."
                      className="w-full rounded-lg border border-app bg-app-bg px-3.5 py-2.5 text-sm text-app-fg placeholder:text-app-muted leading-relaxed resize-y"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSaveDesc}
                        className="px-3.5 py-1.5 rounded-lg bg-app-primary text-white text-xs font-medium"
                      >
                        Salvar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDescDraft(task.description);
                          setEditingDesc(false);
                        }}
                        className="px-3.5 py-1.5 rounded-lg border border-app text-app-fg text-xs font-medium hover:bg-app-subtle"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    onClick={() => setEditingDesc(true)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setEditingDesc(true)}
                    className="rounded-lg p-3 -mx-3 hover:bg-app-subtle/70 transition-colors cursor-text"
                  >
                    {task.description ? (
                      <p className="text-sm text-app-fg leading-relaxed whitespace-pre-wrap">
                        {task.description}
                      </p>
                    ) : (
                      <p className="text-sm text-app-muted italic">
                        Clique para adicionar uma descrição mais detalhada.
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Checklist */}
              <section className="space-y-3 pt-4 border-t border-app">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckSquare className="w-4 h-4 text-app-muted" />
                    <h3 className="text-sm font-semibold text-app-fg">Checklist</h3>
                    {totalCheck > 0 && (
                      <span className="text-xs font-mono tabular-nums text-app-muted">
                        {doneCount}/{totalCheck} ({checkPct}%)
                      </span>
                    )}
                  </div>
                </div>

                {totalCheck > 0 && (
                  <div className="h-1.5 w-full rounded-full bg-app-subtle overflow-hidden">
                    <div
                      className="h-full rounded-full transition-[width] duration-200"
                      style={{
                        width: `${checkPct}%`,
                        backgroundColor: checkPct === 100 ? 'var(--success)' : 'var(--primary)',
                      }}
                    />
                  </div>
                )}

                <ul className="space-y-1.5">
                  {task.checklist.map((item) => (
                    <li
                      key={item.id}
                      className="group flex items-start gap-2.5 px-2.5 py-2 rounded-lg hover:bg-app-subtle/70 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleChecklistItem(task.id, item.id)}
                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                          item.completed
                            ? 'bg-[var(--primary)] border-[var(--primary)] text-white'
                            : 'border-[var(--border-strong)] bg-app-card hover:border-[var(--primary)]'
                        }`}
                        aria-label={item.completed ? 'Desmarcar item' : 'Concluir item'}
                      >
                        {item.completed && <Check className="w-3 h-3" strokeWidth={3} />}
                      </button>

                      {editingCheckId === item.id ? (
                        <div className="flex-1 flex items-center gap-2">
                          <input
                            type="text"
                            value={editingCheckText}
                            onChange={(e) => setEditingCheckText(e.target.value)}
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                onUpdateChecklistItem(task.id, item.id, editingCheckText);
                                setEditingCheckId(null);
                                setEditingCheckText('');
                              } else if (e.key === 'Escape') {
                                e.stopPropagation();
                                setEditingCheckId(null);
                                setEditingCheckText('');
                              }
                            }}
                            className="flex-1 rounded border border-app bg-app-bg px-2.5 py-1 text-sm text-app-fg"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateChecklistItem(task.id, item.id, editingCheckText);
                              setEditingCheckId(null);
                            }}
                            className="px-2.5 py-1 rounded bg-app-primary text-white text-xs font-medium"
                          >
                            Salvar
                          </button>
                        </div>
                      ) : (
                        <>
                          <span
                            onClick={() => {
                              setEditingCheckId(item.id);
                              setEditingCheckText(item.text);
                            }}
                            className={`flex-1 text-sm leading-snug cursor-pointer ${
                              item.completed ? 'line-through text-app-muted' : 'text-app-fg'
                            }`}
                          >
                            {item.text}
                          </span>
                          <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCheckId(item.id);
                                setEditingCheckText(item.text);
                              }}
                              className="p-1 rounded text-app-muted hover:text-app-fg"
                              aria-label="Editar item do checklist"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteChecklistItem(task.id, item.id)}
                              className="p-1 rounded text-app-muted hover:text-[var(--destructive-text)]"
                              aria-label="Excluir item do checklist"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                </ul>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newCheckText.trim()) return;
                    onAddChecklistItem(task.id, newCheckText);
                    setNewCheckText('');
                  }}
                  className="flex items-center gap-2 pt-1"
                >
                  <input
                    type="text"
                    value={newCheckText}
                    onChange={(e) => setNewCheckText(e.target.value)}
                    placeholder="Adicionar item ao checklist..."
                    className="flex-1 h-9 rounded-lg border border-app bg-app-bg px-3 text-sm text-app-fg placeholder:text-app-muted"
                  />
                  <button
                    type="submit"
                    disabled={!newCheckText.trim()}
                    className="inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-app text-xs font-medium text-app-fg hover:bg-app-subtle disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Adicionar</span>
                  </button>
                </form>
              </section>

              {/* Comments */}
              <section className="space-y-4 pt-4 border-t border-app">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-app-muted" />
                  <h3 className="text-sm font-semibold text-app-fg">Comentários</h3>
                  <span className="text-xs font-mono tabular-nums text-app-muted">
                    {task.comments.length}
                  </span>
                </div>

                {/* Add Comment */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newComment.trim()) return;
                    onAddComment(task.id, newComment);
                    setNewComment('');
                  }}
                  className="flex items-start gap-2.5"
                >
                  <UserAvatar src={currentUser.avatar} name={currentUser.name} size="sm" />
                  <div className="flex-1 space-y-2">
                    <textarea
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      rows={2}
                      placeholder="Escreva uma nota ou comentário..."
                      className="w-full rounded-lg border border-app bg-app-bg px-3 py-2 text-sm text-app-fg placeholder:text-app-muted resize-none"
                    />
                    {newComment.trim() && (
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-app-primary text-white text-xs font-medium"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>Publicar</span>
                        </button>
                      </div>
                    )}
                  </div>
                </form>

                {task.comments.length === 0 ? (
                  <p className="text-xs text-app-muted pl-8">
                    Nenhum comentário ainda. Use o campo acima para registrar observações.
                  </p>
                ) : (
                  <ul className="space-y-3.5">
                    {task.comments.map((cm) => (
                      <li key={cm.id} className="flex items-start gap-2.5">
                        <UserAvatar src={cm.authorAvatar} name={cm.authorName} size="sm" />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-baseline justify-between gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-app-fg">
                              {cm.authorName}
                            </span>
                            <span className="text-[11px] text-app-muted tabular-nums">
                              {formatDateTime(cm.createdAt)}
                              {cm.updatedAt ? ' (editado)' : ''}
                            </span>
                          </div>
                          {editingCommentId === cm.id ? (
                            <div className="mt-1.5 space-y-2">
                              <textarea
                                value={editingCommentText}
                                onChange={(e) => setEditingCommentText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setEditingCommentId(null);
                                    setEditingCommentText('');
                                  }
                                }}
                                rows={2}
                                autoFocus
                                className="w-full rounded-lg border border-app bg-app-bg px-3 py-2 text-sm text-app-fg resize-none"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    onUpdateComment(task.id, cm.id, editingCommentText);
                                    setEditingCommentId(null);
                                  }}
                                  className="px-3 py-1 rounded-lg bg-app-primary text-white text-xs font-medium"
                                >
                                  Salvar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCommentId(null)}
                                  className="px-3 py-1 rounded-lg border border-app text-xs font-medium text-app-fg"
                                >
                                  Cancelar
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <p className="mt-1 text-sm text-app-fg leading-relaxed whitespace-pre-wrap">
                                {cm.content}
                              </p>
                              <div className="mt-1 flex items-center gap-3 text-xs text-app-muted">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingCommentId(cm.id);
                                    setEditingCommentText(cm.content);
                                  }}
                                  className="hover:text-app-fg transition-colors"
                                >
                                  Editar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCommentToDelete(cm.id)}
                                  className="hover:text-[var(--destructive-text)] transition-colors"
                                >
                                  Excluir
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            {/* Right Sidebar: Properties & Immutable History */}
            <div className="lg:col-span-4 p-5 sm:p-6 bg-app-subtle/40 space-y-6">
              <div className="space-y-4">
                <h3 className="text-xs font-semibold text-app-muted">Propriedades</h3>

                {/* Column selector */}
                <div>
                  <label htmlFor="detail-col" className="block text-xs text-app-muted mb-1">
                    Coluna atual
                  </label>
                  <select
                    id="detail-col"
                    value={task.columnId}
                    disabled={task.isArchived}
                    onChange={(e) => onMoveTask(task.id, e.target.value)}
                    className="w-full h-9 rounded-lg border border-app bg-app-card px-3 text-sm text-app-fg disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {columns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                        {c.isCompletion ? ' (conclusão)' : ''}
                      </option>
                    ))}
                  </select>
                  {task.isArchived && (
                    <p className="mt-1.5 text-[11px] text-app-muted leading-snug">
                      Restaure a tarefa antes de movê-la entre colunas.
                    </p>
                  )}
                </div>

                {/* Priority selector */}
                <div>
                  <label htmlFor="detail-prio" className="block text-xs text-app-muted mb-1">
                    Prioridade
                  </label>
                  <select
                    id="detail-prio"
                    value={task.priority}
                    onChange={(e) =>
                      onUpdateTask(task.id, { priority: e.target.value as TaskPriority })
                    }
                    className="w-full h-9 rounded-lg border border-app bg-app-card px-3 text-sm text-app-fg"
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {PRIORITY_META[p].label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Due date */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="detail-due"
                      className="flex items-center gap-1 text-xs text-app-muted"
                    >
                      <Calendar className="w-3 h-3" />
                      <span>Data de vencimento</span>
                    </label>
                    {task.dueDate && (
                      <button
                        type="button"
                        onClick={() => onUpdateTask(task.id, { dueDate: null })}
                        className="text-[11px] text-app-muted hover:text-app-fg"
                      >
                        Limpar
                      </button>
                    )}
                  </div>
                  <input
                    id="detail-due"
                    type="date"
                    value={task.dueDate ?? ''}
                    onChange={(e) =>
                      onUpdateTask(task.id, { dueDate: e.target.value || null })
                    }
                    className="w-full h-9 rounded-lg border border-app bg-app-card px-3 text-sm text-app-fg tabular-nums"
                  />
                  {task.dueDate && overdue && (
                    <p
                      className="mt-1 inline-flex items-center gap-1 text-xs font-medium"
                      style={{ color: 'var(--destructive-text)' }}
                    >
                      <Clock className="w-3 h-3" />
                      <span>Prazo vencido ({formatFullDate(task.dueDate)})</span>
                    </p>
                  )}
                </div>

                {/* Completion Timestamp (read-only derived) */}
                {task.completedAt && (
                  <div className="text-xs text-app-muted pt-1">
                    Concluída em{' '}
                    <span className="font-medium text-app-fg tabular-nums">
                      {formatDateTime(task.completedAt)}
                    </span>
                  </div>
                )}

                {/* Tags */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="flex items-center gap-1 text-xs text-app-muted">
                      <Tag className="w-3 h-3" />
                      <span>Etiquetas</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowTagPicker((v) => !v)}
                      className="text-xs font-medium text-app-primary hover:underline"
                    >
                      {showTagPicker ? 'Concluir' : 'Gerenciar'}
                    </button>
                  </div>

                  {task.tags.length === 0 ? (
                    <p className="text-xs text-app-muted">Sem etiquetas</p>
                  ) : (
                    <div className="flex flex-wrap gap-x-2.5 gap-y-1.5">
                      {task.tags.map((name) => {
                        const color = getTagColor(tags, name);
                        return (
                          <span
                            key={name}
                            className="inline-flex items-center gap-1.5 text-xs text-app-fg"
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <span>{name}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {showTagPicker && (
                    <div className="mt-2.5 p-3 rounded-lg bg-app-card border border-app space-y-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        {tags.map((tg) => {
                          const active = hasTag(task.tags, tg.name);
                          return (
                            <button
                              key={tg.name}
                              type="button"
                              onClick={() => handleToggleTag(tg.name)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border transition-colors ${
                                active
                                  ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-app-primary'
                                  : 'border-app text-app-muted hover:text-app-fg'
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
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={tagInput}
                          onChange={(e) => setTagInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddTag();
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              setShowTagPicker(false);
                              setTagInput('');
                            }
                          }}
                          placeholder="Nova etiqueta..."
                          className="flex-1 h-8 rounded border border-app bg-app-bg px-2.5 text-xs text-app-fg"
                        />
                        <button
                          type="button"
                          onClick={handleAddTag}
                          className="h-8 px-2.5 rounded border border-app text-xs font-medium text-app-fg hover:bg-app-subtle"
                        >
                          Ok
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Chronological History (read-only) */}
              <div className="pt-5 border-t border-app space-y-3">
                <div className="flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-app-muted" />
                  <h3 className="text-xs font-semibold text-app-muted">Histórico</h3>
                </div>
                <ol className="space-y-3 max-h-64 overflow-y-auto app-scroll pr-1">
                  {sortedHistory.map((ev) => (
                    <li key={ev.id} className="text-xs leading-relaxed">
                      <p className="text-app-fg">{ev.message}</p>
                      <p className="text-[11px] text-app-muted mt-0.5 tabular-nums">
                        {ev.actorName} · {formatDateTime(ev.createdAt)}
                      </p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Excluir tarefa permanentemente?"
        description={`A tarefa "${task.title}" será removida do Organiza junto com seus checklists e comentários. Essa ação não pode ser desfeita.`}
        confirmLabel="Excluir tarefa"
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          onDeleteTask(task.id);
          onClose();
        }}
      />

      <ConfirmDialog
        open={Boolean(commentToDelete)}
        title="Excluir comentário?"
        description="O comentário será removido desta tarefa permanentemente."
        confirmLabel="Excluir"
        onCancel={() => setCommentToDelete(null)}
        onConfirm={() => {
          if (commentToDelete) onDeleteComment(task.id, commentToDelete);
          setCommentToDelete(null);
        }}
      />
    </>
  );
}
