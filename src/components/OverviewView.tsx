import { useMemo } from 'react';
import { ArrowRight, Calendar, Clock, Plus } from 'lucide-react';
import { KanbanColumn, NavPage, PRIORITY_META, TagDefinition, Task } from '../types';
import {
  formatDateTime,
  formatShortDate,
  isDueToday,
  isDueWithinDays,
  isTaskOverdue,
} from '../utils/date';
import { PriorityIndicator, TagText } from './PriorityIndicator';

interface OverviewViewProps {
  boardName: string;
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
  onNavigate: (page: NavPage) => void;
  onOpenTask: (taskId: string) => void;
  onOpenCreateTask: () => void;
}

export function OverviewView({
  boardName,
  columns,
  tasks,
  tags,
  onNavigate,
  onOpenTask,
  onOpenCreateTask,
}: OverviewViewProps) {
  const sortedColumns = useMemo(
    () => [...columns].sort((a, b) => a.position - b.position),
    [columns]
  );
  const columnMap = useMemo(
    () => new Map(sortedColumns.map((c) => [c.id, c])),
    [sortedColumns]
  );

  const activeTasks = useMemo(() => tasks.filter((t) => !t.isArchived), [tasks]);
  const completedTasks = useMemo(
    () => activeTasks.filter((t) => columnMap.get(t.columnId)?.isCompletion),
    [activeTasks, columnMap]
  );
  const openTasks = useMemo(
    () => activeTasks.filter((t) => !columnMap.get(t.columnId)?.isCompletion),
    [activeTasks, columnMap]
  );
  const overdueTasks = useMemo(
    () => openTasks.filter((t) => isTaskOverdue(t.dueDate, false)),
    [openTasks]
  );
  const dueSoonTasks = useMemo(
    () =>
      openTasks
        .filter((t) => isDueToday(t.dueDate) || isDueWithinDays(t.dueDate, 7))
        .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '')),
    [openTasks]
  );

  const completionRate =
    activeTasks.length === 0
      ? 0
      : Math.round((completedTasks.length / activeTasks.length) * 100);

  const recentEvents = useMemo(() => {
    const all = activeTasks.flatMap((task) =>
      task.history.map((h) => ({
        ...h,
        taskId: task.id,
        taskTitle: task.title,
      }))
    );
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8);
  }, [activeTasks]);

  const attentionList = useMemo(() => {
    const combined = [...overdueTasks, ...dueSoonTasks];
    const seen = new Set<string>();
    return combined
      .filter((t) => {
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      })
      .slice(0, 6);
  }, [overdueTasks, dueSoonTasks]);

  return (
    <div className="h-full overflow-y-auto app-scroll bg-app-bg">
      <div className="max-w-6xl mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-8">
        {/* Heading */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-semibold text-app-fg tracking-tight">
              {boardName}
            </h2>
            <p className="mt-1 text-sm text-app-muted">
              Acompanhamento resumido das suas atividades e prazos mais próximos.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('board')}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-app bg-app-card text-sm font-medium text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap"
            >
              <span>Abrir quadro</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onOpenCreateTask}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-app-primary text-white text-sm font-medium whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Nova tarefa</span>
            </button>
          </div>
        </div>

        {/* KPI Row — flat surface with subtle hairlines, tabular numbers */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Tarefas ativas</p>
            <p className="mt-2 font-display text-3xl font-semibold text-app-fg tabular-nums">
              {activeTasks.length}
            </p>
            <p className="mt-1 text-xs text-app-muted tabular-nums">
              {openTasks.length} em aberto
            </p>
          </div>

          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Taxa de conclusão</p>
            <p
              className="mt-2 font-display text-3xl font-semibold tabular-nums"
              style={{ color: 'var(--success-text)' }}
            >
              {completionRate}%
            </p>
            <div className="mt-2.5 h-1.5 w-full rounded-full bg-app-subtle overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{ width: `${completionRate}%`, backgroundColor: 'var(--success)' }}
              />
            </div>
          </div>

          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Prazos vencidos</p>
            <p
              className="mt-2 font-display text-3xl font-semibold tabular-nums"
              style={{
                color: overdueTasks.length > 0 ? 'var(--destructive-text)' : 'var(--foreground)',
              }}
            >
              {overdueTasks.length}
            </p>
            <p className="mt-1 text-xs text-app-muted">
              {overdueTasks.length === 0 ? 'Tudo em dia' : 'Requerem atenção'}
            </p>
          </div>

          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Próximos 7 dias</p>
            <p
              className="mt-2 font-display text-3xl font-semibold tabular-nums"
              style={{ color: 'var(--primary)' }}
            >
              {dueSoonTasks.length}
            </p>
            <p className="mt-1 text-xs text-app-muted">Com vencimento próximo</p>
          </div>
        </div>

        {/* Two-column overview section */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Attention tasks */}
          <section className="lg:col-span-7 rounded-xl bg-app-card border border-app overflow-hidden">
            <div className="px-5 py-4 border-b border-app flex items-center justify-between">
              <h3 className="text-sm font-semibold text-app-fg">Prazos que pedem atenção</h3>
              <button
                type="button"
                onClick={() => onNavigate('tasks')}
                className="text-xs font-medium text-app-primary hover:underline"
              >
                Ver todas
              </button>
            </div>
            {attentionList.length === 0 ? (
              <div className="px-5 py-10 text-center text-sm text-app-muted">
                Nenhuma tarefa atrasada ou com prazo para os próximos 7 dias.
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {attentionList.map((task) => {
                  const overdue = isTaskOverdue(task.dueDate, false);
                  const col = columnMap.get(task.columnId);
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        onClick={() => onOpenTask(task.id)}
                        className="w-full px-5 py-3.5 text-left hover:bg-app-subtle/70 transition-colors flex items-start justify-between gap-4"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-app-fg truncate">
                            {task.title}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-app-muted">
                            <span>{col?.title}</span>
                            <span aria-hidden="true">·</span>
                            <PriorityIndicator priority={task.priority} />
                            {task.tags[0] && (
                              <>
                                <span aria-hidden="true">·</span>
                                <TagText name={task.tags[0]} tags={tags} />
                              </>
                            )}
                          </div>
                        </div>
                        {task.dueDate && (
                          <span
                            className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums mt-0.5"
                            style={{
                              color: overdue ? 'var(--destructive-text)' : 'var(--warning-text)',
                            }}
                          >
                            {overdue ? (
                              <Clock className="w-3.5 h-3.5" />
                            ) : (
                              <Calendar className="w-3.5 h-3.5" />
                            )}
                            <span>{formatShortDate(task.dueDate)}</span>
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Distribution by column */}
          <section className="lg:col-span-5 rounded-xl bg-app-card border border-app overflow-hidden">
            <div className="px-5 py-4 border-b border-app">
              <h3 className="text-sm font-semibold text-app-fg">Distribuição por coluna</h3>
            </div>
            <div className="p-5 space-y-4">
              {sortedColumns.map((col) => {
                const count = activeTasks.filter((t) => t.columnId === col.id).length;
                const pct =
                  activeTasks.length === 0 ? 0 : Math.round((count / activeTasks.length) * 100);
                return (
                  <div key={col.id} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-app-fg">
                        {col.title}
                        {col.isCompletion ? ' (conclusão)' : ''}
                      </span>
                      <span className="text-app-muted font-mono tabular-nums">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-app-subtle overflow-hidden">
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: col.isCompletion ? 'var(--success)' : col.accentColor || 'var(--primary)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}

              <div className="pt-4 border-t border-app">
                <p className="text-xs font-medium text-app-muted mb-2.5">Prioridades em aberto</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  {(['urgente', 'alta', 'media', 'baixa'] as const).map((p) => {
                    const count = openTasks.filter((t) => t.priority === p).length;
                    return (
                      <div key={p} className="flex items-center justify-between">
                        <span style={{ color: PRIORITY_META[p].textColor }} className="font-medium">
                          {PRIORITY_META[p].label}
                        </span>
                        <span className="font-mono tabular-nums text-app-fg">{count}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Recent activity */}
        <section className="rounded-xl bg-app-card border border-app overflow-hidden">
          <div className="px-5 py-4 border-b border-app">
            <h3 className="text-sm font-semibold text-app-fg">Atividade recente</h3>
          </div>
          {recentEvents.length === 0 ? (
            <p className="px-5 py-8 text-center text-sm text-app-muted">
              As alterações nas tarefas aparecerão aqui.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {recentEvents.map((ev) => (
                <li key={ev.id}>
                  <button
                    type="button"
                    onClick={() => onOpenTask(ev.taskId)}
                    className="w-full px-5 py-3 text-left hover:bg-app-subtle/70 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4"
                  >
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-app-fg">{ev.taskTitle}</span>
                      <span className="text-xs text-app-muted ml-0 sm:ml-2 block sm:inline">
                        {ev.message}
                      </span>
                    </div>
                    <span className="text-xs text-app-muted whitespace-nowrap tabular-nums shrink-0">
                      {formatDateTime(ev.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
