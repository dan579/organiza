import { useMemo } from 'react';
import { KanbanColumn, PRIORITY_META, TagDefinition, Task, TaskPriority } from '../types';
import { findTagDefinition, normalizeTagLabel } from '../utils/boardOps';
import { isTaskOverdue } from '../utils/date';

interface ReportsViewProps {
  columns: KanbanColumn[];
  tasks: Task[];
  tags: TagDefinition[];
}

export function ReportsView({ columns, tasks, tags }: ReportsViewProps) {
  const sortedColumns = useMemo(
    () => [...columns].sort((a, b) => a.position - b.position),
    [columns]
  );
  const columnMap = useMemo(
    () => new Map(sortedColumns.map((c) => [c.id, c])),
    [sortedColumns]
  );

  const activeTasks = useMemo(() => tasks.filter((t) => !t.isArchived), [tasks]);
  const archivedCount = tasks.length - activeTasks.length;

  const stats = useMemo(() => {
    const completed = activeTasks.filter((t) =>
      Boolean(columnMap.get(t.columnId)?.isCompletion)
    );
    const open = activeTasks.filter((t) => !columnMap.get(t.columnId)?.isCompletion);
    const overdue = open.filter((t) => isTaskOverdue(t.dueDate, false));
    const onTime = open.filter((t) => t.dueDate && !isTaskOverdue(t.dueDate, false));
    const noDue = open.filter((t) => !t.dueDate);

    let totalCheck = 0;
    let doneCheck = 0;
    activeTasks.forEach((t) => {
      totalCheck += t.checklist.length;
      doneCheck += t.checklist.filter((c) => c.completed).length;
    });

    const checklistRate = totalCheck === 0 ? 0 : Math.round((doneCheck / totalCheck) * 100);
    const completionRate =
      activeTasks.length === 0
        ? 0
        : Math.round((completed.length / activeTasks.length) * 100);

    return {
      completed: completed.length,
      open: open.length,
      overdue: overdue.length,
      onTime: onTime.length,
      noDue: noDue.length,
      totalCheck,
      doneCheck,
      checklistRate,
      completionRate,
    };
  }, [activeTasks, columnMap]);

  const byColumn = useMemo(() => {
    const counts = sortedColumns.map((col) => ({
      col,
      count: activeTasks.filter((t) => t.columnId === col.id).length,
    }));
    const max = Math.max(1, ...counts.map((c) => c.count));
    return { counts, max };
  }, [sortedColumns, activeTasks]);

  const byPriority = useMemo(() => {
    const list: TaskPriority[] = ['urgente', 'alta', 'media', 'baixa'];
    const items = list.map((priority) => ({
      priority,
      label: PRIORITY_META[priority].label,
      color: PRIORITY_META[priority].dotColor,
      textColor: PRIORITY_META[priority].textColor,
      count: activeTasks.filter((t) => t.priority === priority).length,
    }));
    const max = Math.max(1, ...items.map((i) => i.count));
    return { items, max };
  }, [activeTasks]);

  const byTag = useMemo(() => {
    const map = new Map<string, { name: string; count: number; color: string }>();
    activeTasks.forEach((t) => {
      const seenInTask = new Set<string>();
      t.tags.forEach((rawTag) => {
        const cleaned = normalizeTagLabel(rawTag);
        if (!cleaned) return;
        const key = cleaned.toLowerCase();
        if (seenInTask.has(key)) return;
        seenInTask.add(key);

        const existing = map.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          const def = findTagDefinition(tags, cleaned);
          map.set(key, {
            name: def?.name ?? cleaned,
            count: 1,
            color: def?.color ?? '#64748B',
          });
        }
      });
    });
    const list = Array.from(map.values()).sort((a, b) => b.count - a.count);
    const max = Math.max(1, ...list.map((i) => i.count));
    return { list, max };
  }, [activeTasks, tags]);

  const totalOpenForBar = Math.max(1, stats.overdue + stats.onTime + stats.noDue);

  return (
    <div className="h-full overflow-y-auto app-scroll bg-app-bg">
      <div className="max-w-6xl mx-auto px-4 lg:px-8 py-6 lg:py-8 space-y-6">
        <div>
          <h2 className="font-display text-2xl font-semibold text-app-fg tracking-tight">
            Relatórios
          </h2>
          <p className="mt-1 text-sm text-app-muted">
            Indicadores calculados em tempo real a partir das tarefas do seu quadro.
          </p>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Concluídas</p>
            <p className="mt-2 font-display text-3xl font-semibold text-app-fg tabular-nums">
              {stats.completed}
            </p>
            <p className="mt-1 text-xs text-app-muted tabular-nums">
              {stats.completionRate}% do quadro ativo
            </p>
          </div>
          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Checklist concluído</p>
            <p className="mt-2 font-display text-3xl font-semibold text-app-fg tabular-nums">
              {stats.checklistRate}%
            </p>
            <p className="mt-1 text-xs text-app-muted tabular-nums">
              {stats.doneCheck} de {stats.totalCheck} itens
            </p>
          </div>
          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Tarefas em atraso</p>
            <p
              className="mt-2 font-display text-3xl font-semibold tabular-nums"
              style={{
                color: stats.overdue > 0 ? 'var(--destructive-text)' : 'var(--foreground)',
              }}
            >
              {stats.overdue}
            </p>
            <p className="mt-1 text-xs text-app-muted tabular-nums">
              {stats.onTime} dentro do prazo
            </p>
          </div>
          <div className="rounded-xl bg-app-card border border-app p-5">
            <p className="text-xs font-medium text-app-muted">Arquivadas</p>
            <p className="mt-2 font-display text-3xl font-semibold text-app-fg tabular-nums">
              {archivedCount}
            </p>
            <p className="mt-1 text-xs text-app-muted">Fora da visualização ativa</p>
          </div>
        </div>

        {/* Column & Priority charts */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-xl bg-app-card border border-app p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-app-fg">Volume por coluna</h3>
              <p className="text-xs text-app-muted mt-0.5">
                Distribuição das {activeTasks.length} tarefas ativas
              </p>
            </div>
            <div className="space-y-3.5 pt-1">
              {byColumn.counts.map(({ col, count }) => (
                <div key={col.id} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-app-fg">{col.title}</span>
                    <span className="font-mono tabular-nums text-app-muted">{count}</span>
                  </div>
                  <div className="h-2.5 w-full rounded bg-app-subtle overflow-hidden">
                    <div
                      className="h-full rounded transition-[width] duration-200"
                      style={{
                        width: `${(count / byColumn.max) * 100}%`,
                        backgroundColor: col.isCompletion
                          ? 'var(--success)'
                          : col.accentColor || 'var(--primary)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl bg-app-card border border-app p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-app-fg">Distribuição por prioridade</h3>
              <p className="text-xs text-app-muted mt-0.5">
                Concentração de criticidade no quadro
              </p>
            </div>
            <div className="space-y-3.5 pt-1">
              {byPriority.items.map((item) => (
                <div key={item.priority} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium" style={{ color: item.textColor }}>
                      {item.label}
                    </span>
                    <span className="font-mono tabular-nums text-app-muted">{item.count}</span>
                  </div>
                  <div className="h-2.5 w-full rounded bg-app-subtle overflow-hidden">
                    <div
                      className="h-full rounded transition-[width] duration-200"
                      style={{
                        width: `${(item.count / byPriority.max) * 100}%`,
                        backgroundColor: item.color,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Deadlines composition & Tags */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-xl bg-app-card border border-app p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-app-fg">Pontualidade das tarefas em aberto</h3>
              <p className="text-xs text-app-muted mt-0.5">
                Proporção entre atrasadas, no prazo e sem vencimento definido
              </p>
            </div>

            <div className="h-4 w-full rounded-md overflow-hidden flex bg-app-subtle">
              {stats.overdue > 0 && (
                <div
                  style={{
                    width: `${(stats.overdue / totalOpenForBar) * 100}%`,
                    backgroundColor: 'var(--destructive)',
                  }}
                  title={`Atrasadas: ${stats.overdue}`}
                />
              )}
              {stats.onTime > 0 && (
                <div
                  style={{
                    width: `${(stats.onTime / totalOpenForBar) * 100}%`,
                    backgroundColor: 'var(--primary)',
                  }}
                  title={`No prazo: ${stats.onTime}`}
                />
              )}
              {stats.noDue > 0 && (
                <div
                  style={{
                    width: `${(stats.noDue / totalOpenForBar) * 100}%`,
                    backgroundColor: 'var(--border-strong)',
                  }}
                  title={`Sem prazo: ${stats.noDue}`}
                />
              )}
            </div>

            <div className="grid grid-cols-3 gap-3 pt-1 text-xs">
              <div>
                <p className="text-app-muted">Atrasadas</p>
                <p
                  className="mt-0.5 font-mono text-lg font-semibold tabular-nums"
                  style={{ color: 'var(--destructive-text)' }}
                >
                  {stats.overdue}
                </p>
              </div>
              <div>
                <p className="text-app-muted">No prazo</p>
                <p
                  className="mt-0.5 font-mono text-lg font-semibold tabular-nums"
                  style={{ color: 'var(--primary)' }}
                >
                  {stats.onTime}
                </p>
              </div>
              <div>
                <p className="text-app-muted">Sem prazo</p>
                <p className="mt-0.5 font-mono text-lg font-semibold text-app-fg tabular-nums">
                  {stats.noDue}
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-xl bg-app-card border border-app p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-app-fg">Etiquetas mais utilizadas</h3>
              <p className="text-xs text-app-muted mt-0.5">
                Temas recorrentes entre suas tarefas ativas
              </p>
            </div>
            {byTag.list.length === 0 ? (
              <p className="text-xs text-app-muted py-4">
                Nenhuma etiqueta aplicada às tarefas ativas.
              </p>
            ) : (
              <div className="space-y-3">
                {byTag.list.slice(0, 6).map((tg) => (
                  <div key={tg.name} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-app-fg">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: tg.color }}
                        />
                        <span>{tg.name}</span>
                      </span>
                      <span className="font-mono tabular-nums text-app-muted">{tg.count}</span>
                    </div>
                    <div className="h-2 w-full rounded bg-app-subtle overflow-hidden">
                      <div
                        className="h-full rounded transition-[width] duration-200"
                        style={{
                          width: `${(tg.count / byTag.max) * 100}%`,
                          backgroundColor: tg.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
