import { DEMO_USER_IDENTITY } from './identity/userIdentity';

export type NavPage = 'overview' | 'board' | 'tasks' | 'reports' | 'settings';

export type TaskPriority = 'baixa' | 'media' | 'alta' | 'urgente';

export type SortOption = 'manual' | 'dueDate' | 'priority' | 'createdAt';

export type DueDateFilter = 'all' | 'overdue' | 'today' | 'week' | 'none';

export type CompletionFilter = 'all' | 'active' | 'completed';

export type ThemeMode = 'light' | 'dark';

export interface ChecklistItem {
  id: string;
  text: string;
  completed: boolean;
  createdAt: string;
  /** Posição monotônica opcional (SQL: bigint convertido de forma segura). */
  position?: number;
  /** Versão otimista opcional do item no banco relacional. */
  version?: number;
}

export interface TaskComment {
  id: string;
  /** Identificador UUID do autor (nullable no SQL caso a conta tenha sido removida). */
  authorId?: string | null;
  authorName: string;
  authorAvatar?: string;
  content: string;
  createdAt: string;
  updatedAt?: string;
}

export type HistoryEventType =
  | 'created'
  | 'title_changed'
  | 'description_changed'
  | 'priority_changed'
  | 'due_date_changed'
  | 'column_moved'
  | 'completion_changed'
  | 'tags_changed'
  | 'checklist_updated'
  | 'comment_added'
  | 'comment_updated'
  | 'comment_deleted'
  | 'archived'
  | 'restored'
  | 'unknown';

export interface TaskHistoryEvent {
  id: string;
  /** Identificador UUID do quadro ao qual o evento pertence (SQL: board_id). */
  boardId?: string;
  /** Identificador UUID do ator (nullable no SQL caso a conta tenha sido removida). */
  actorId?: string | null;
  type: HistoryEventType;
  message: string;
  actorName: string;
  /** Metadados estruturados opcionais (SQL: metadata jsonb; sem conteúdo bruto de comentários). */
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface KanbanColumn {
  id: string;
  title: string;
  position: number;
  isCompletion: boolean;
  isCollapsed: boolean;
  accentColor: string;
}

export interface TagDefinition {
  /** Identificador UUID opcional da etiqueta (obrigatório na camada SQL). */
  id?: string;
  name: string;
  /** Nome normalizado gerado no servidor (lower(btrim(name))). */
  normalizedName?: string;
  color: string;
  /** Versão otimista opcional da etiqueta no banco relacional. */
  version?: number;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  columnId: string;
  position: number;
  priority: TaskPriority;
  tags: string[];
  dueDate: string | null;
  checklist: ChecklistItem[];
  comments: TaskComment[];
  history: TaskHistoryEvent[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  isArchived: boolean;
}

export interface BoardState {
  /** Identificador UUID opcional do quadro (preservando compatibilidade com snapshots v1 legados). */
  id?: string;
  schemaVersion?: number;
  boardName: string;
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
}

export interface UserPreferences {
  theme: ThemeMode;
  sidebarCollapsed: boolean;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  theme: 'light',
  sidebarCollapsed: false,
};

export interface TaskFilters {
  search: string;
  priorities: TaskPriority[];
  tags: string[];
  dueDate: DueDateFilter;
  completion: CompletionFilter;
  onlyOverdue: boolean;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
}

export const PRIORITY_ORDER: Record<TaskPriority, number> = {
  urgente: 0,
  alta: 1,
  media: 2,
  baixa: 3,
};

export const PRIORITY_META: Record<
  TaskPriority,
  { label: string; dotColor: string; textColor: string; softBg: string }
> = {
  baixa: {
    label: 'Baixa',
    dotColor: 'var(--success)',
    textColor: 'var(--success-text)',
    softBg: 'var(--success-soft)',
  },
  media: {
    label: 'Média',
    dotColor: 'var(--warning)',
    textColor: 'var(--warning-text)',
    softBg: 'var(--warning-soft)',
  },
  alta: {
    label: 'Alta',
    dotColor: 'var(--orange)',
    textColor: 'var(--orange-text)',
    softBg: 'var(--orange-soft)',
  },
  urgente: {
    label: 'Urgente',
    dotColor: 'var(--destructive)',
    textColor: 'var(--destructive-text)',
    softBg: 'var(--destructive-soft)',
  },
};

export const TAG_PALETTE = [
  '#2563EB',
  '#8B5CF6',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#0EA5E9',
  '#64748B',
];

/**
 * @deprecated Prefira injetar `UserIdentity` via store/props (ou `DEMO_USER_IDENTITY` explicitamente no modo demo).
 */
export const CURRENT_USER = {
  name: DEMO_USER_IDENTITY.name,
  email: DEMO_USER_IDENTITY.email ?? '',
  role: DEMO_USER_IDENTITY.role ?? '',
  avatar: DEMO_USER_IDENTITY.avatar ?? '',
};
