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
}

export interface TaskComment {
  id: string;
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
  | 'tags_changed'
  | 'checklist_updated'
  | 'archived'
  | 'restored';

export interface TaskHistoryEvent {
  id: string;
  type: HistoryEventType;
  message: string;
  actorName: string;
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
  name: string;
  color: string;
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
  schemaVersion?: number;
  boardName: string;
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
  theme: ThemeMode;
  sidebarCollapsed: boolean;
}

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

export const CURRENT_USER = {
  name: 'Mariana Costa',
  email: 'mariana.demo@organiza.app',
  role: 'Conta de demonstração',
  avatar: '/src/assets/images/avatar_demo_user_1797731209804.jpg',
};
