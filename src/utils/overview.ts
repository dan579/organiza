import { KanbanColumn, Task, TaskHistoryEvent, TaskPriority } from '../types';
import { getTodayISO, parseLocalDate } from './date';

const DAY_MS = 1000 * 60 * 60 * 24;
const RECENT_EVENTS_LIMIT = 8;
const ATTENTION_LIST_LIMIT = 6;

export interface OverviewRecentEvent extends TaskHistoryEvent {
  taskId: string;
  taskTitle: string;
}

export interface OverviewStats {
  sortedColumns: KanbanColumn[];
  columnMap: Map<string, KanbanColumn>;
  activeCount: number;
  openCount: number;
  completedCount: number;
  completionRate: number;
  overdueCount: number;
  dueSoonCount: number;
  overdueIds: Set<string>;
  columnCounts: Map<string, number>;
  priorityCounts: Record<TaskPriority, number>;
  attentionList: Task[];
  recentEvents: OverviewRecentEvent[];
}

/**
 * Calcula indicadores, contagens por coluna/prioridade, lista de atenção e
 * eventos recentes da Visão Geral em uma única varredura sobre as tarefas,
 * mantendo apenas os top-N eventos sem alocar/ordenar todo o histórico.
 */
export function computeOverviewStats(
  columns: KanbanColumn[],
  tasks: Task[],
  todayISO: string = getTodayISO()
): OverviewStats {
  const sortedColumns = [...columns].sort((a, b) => a.position - b.position);
  const columnMap = new Map(sortedColumns.map((c) => [c.id, c]));
  const columnCounts = new Map<string, number>();
  for (const col of sortedColumns) {
    columnCounts.set(col.id, 0);
  }

  const priorityCounts: Record<TaskPriority, number> = {
    urgente: 0,
    alta: 0,
    media: 0,
    baixa: 0,
  };

  const todayMs = parseLocalDate(todayISO).getTime();
  const dueSoonLimitMs = todayMs + 7 * DAY_MS;

  let activeCount = 0;
  let completedCount = 0;
  let openCount = 0;

  const overdueTasks: Task[] = [];
  const overdueIds = new Set<string>();
  const dueSoonTasks: Task[] = [];
  const topEvents: OverviewRecentEvent[] = [];

  for (const task of tasks) {
    if (task.isArchived) continue;
    activeCount += 1;

    columnCounts.set(task.columnId, (columnCounts.get(task.columnId) ?? 0) + 1);

    const isCompleted = Boolean(columnMap.get(task.columnId)?.isCompletion);
    if (isCompleted) {
      completedCount += 1;
    } else {
      openCount += 1;
      priorityCounts[task.priority] += 1;

      if (task.dueDate) {
        const dueMs = parseLocalDate(task.dueDate).getTime();
        if (dueMs < todayMs) {
          overdueTasks.push(task);
          overdueIds.add(task.id);
        } else if (dueMs >= todayMs && dueMs <= dueSoonLimitMs) {
          dueSoonTasks.push(task);
        }
      }
    }

    for (const ev of task.history) {
      if (topEvents.length < RECENT_EVENTS_LIMIT) {
        topEvents.push({
          ...ev,
          taskId: task.id,
          taskTitle: task.title,
        });
        topEvents.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      } else if (ev.createdAt.localeCompare(topEvents[RECENT_EVENTS_LIMIT - 1].createdAt) > 0) {
        topEvents[RECENT_EVENTS_LIMIT - 1] = {
          ...ev,
          taskId: task.id,
          taskTitle: task.title,
        };
        topEvents.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      }
    }
  }

  dueSoonTasks.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));

  const attentionList: Task[] = [];
  const seenAttention = new Set<string>();
  for (const task of overdueTasks) {
    if (attentionList.length >= ATTENTION_LIST_LIMIT) break;
    if (seenAttention.has(task.id)) continue;
    seenAttention.add(task.id);
    attentionList.push(task);
  }
  for (const task of dueSoonTasks) {
    if (attentionList.length >= ATTENTION_LIST_LIMIT) break;
    if (seenAttention.has(task.id)) continue;
    seenAttention.add(task.id);
    attentionList.push(task);
  }

  const completionRate =
    activeCount === 0 ? 0 : Math.round((completedCount / activeCount) * 100);

  return {
    sortedColumns,
    columnMap,
    activeCount,
    openCount,
    completedCount,
    completionRate,
    overdueCount: overdueTasks.length,
    dueSoonCount: dueSoonTasks.length,
    overdueIds,
    columnCounts,
    priorityCounts,
    attentionList,
    recentEvents: topEvents,
  };
}
