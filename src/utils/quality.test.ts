import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatDateTime } from './date';
import { computeOverviewStats } from './overview';
import { KanbanColumn, Task } from '../types';

function makeCol(overrides: Partial<KanbanColumn> & { id: string; title: string }): KanbanColumn {
  return {
    position: 0,
    isCompletion: false,
    isCollapsed: false,
    accentColor: '#64748B',
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> & { id: string; columnId: string }): Task {
  return {
    title: 'Tarefa',
    description: '',
    position: 0,
    priority: 'media',
    dueDate: null,
    completedAt: null,
    tags: [],
    checklist: [],
    comments: [],
    history: [],
    isArchived: false,
    createdAt: '2026-06-10T10:00:00.000Z',
    updatedAt: '2026-06-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('A15 — formatDateTime (passado, presente e futuro)', () => {
  const now = new Date('2026-06-10T14:00:00');

  it('retorna "agora mesmo" apenas dentro da tolerância de 60s', () => {
    assert.equal(formatDateTime(new Date(now.getTime() - 30_000).toISOString(), now), 'agora mesmo');
    assert.equal(formatDateTime(new Date(now.getTime() + 30_000).toISOString(), now), 'agora mesmo');
  });

  it('formata datas passadas em português brasileiro', () => {
    assert.equal(formatDateTime(new Date(now.getTime() - 5 * 60_000).toISOString(), now), 'há 5 min');
    const threeHoursAgo = formatDateTime(new Date(now.getTime() - 3 * 3600_000).toISOString(), now);
    assert.match(threeHoursAgo, /^hoje às /);
    const twoDaysAgo = formatDateTime(new Date('2026-06-08T09:30:00').toISOString(), now);
    assert.doesNotMatch(twoDaysAgo, /agora|há |hoje/);
  });

  it('distingue corretamente datas futuras sem mostrar "agora mesmo"', () => {
    assert.equal(formatDateTime(new Date(now.getTime() + 12 * 60_000).toISOString(), now), 'em 12 min');
    const fourHoursAhead = formatDateTime(new Date(now.getTime() + 4 * 3600_000).toISOString(), now);
    assert.match(fourHoursAhead, /^hoje às /);
    const nextWeek = formatDateTime(new Date('2026-06-17T10:15:00').toISOString(), now);
    assert.doesNotMatch(nextWeek, /agora|há |em /);
  });

  it('retorna a string original quando a data é inválida', () => {
    assert.equal(formatDateTime('data-invalida', now), 'data-invalida');
  });
});

describe('A14 — computeOverviewStats (varredura única e eventos top-8)', () => {
  const columns: KanbanColumn[] = [
    makeCol({ id: 'done', title: 'Concluído', position: 2, isCompletion: true }),
    makeCol({ id: 'todo', title: 'A fazer', position: 0 }),
    makeCol({ id: 'doing', title: 'Fazendo', position: 1 }),
  ];

  it('retorna métricas zeradas quando não há tarefas', () => {
    const stats = computeOverviewStats(columns, [], '2026-06-10');
    assert.deepEqual(
      stats.sortedColumns.map((c) => c.id),
      ['todo', 'doing', 'done']
    );
    assert.equal(stats.activeCount, 0);
    assert.equal(stats.openCount, 0);
    assert.equal(stats.completedCount, 0);
    assert.equal(stats.completionRate, 0);
    assert.equal(stats.overdueCount, 0);
    assert.equal(stats.dueSoonCount, 0);
    assert.equal(stats.attentionList.length, 0);
    assert.equal(stats.recentEvents.length, 0);
  });

  it('calcula indicadores, prioridades, colunas e atenção excluindo arquivadas', () => {
    const tasks: Task[] = [
      makeTask({
        id: 't1',
        columnId: 'todo',
        priority: 'urgente',
        dueDate: '2026-06-08', // atrasada
      }),
      makeTask({
        id: 't2',
        columnId: 'doing',
        priority: 'alta',
        dueDate: '2026-06-10', // hoje -> próximos 7 dias
      }),
      makeTask({
        id: 't3',
        columnId: 'doing',
        priority: 'media',
        dueDate: '2026-06-15', // +5 dias -> próximos 7 dias
      }),
      makeTask({
        id: 't4',
        columnId: 'todo',
        priority: 'baixa',
        dueDate: '2026-06-30', // além de 7 dias
      }),
      makeTask({
        id: 't5',
        columnId: 'done',
        priority: 'urgente',
        dueDate: '2026-06-01', // concluída -> não atrasada
      }),
      makeTask({
        id: 't6',
        columnId: 'todo',
        isArchived: true,
        priority: 'urgente',
        dueDate: '2026-06-01', // arquivada -> ignorada
      }),
    ];

    const stats = computeOverviewStats(columns, tasks, '2026-06-10');
    assert.equal(stats.activeCount, 5);
    assert.equal(stats.openCount, 4);
    assert.equal(stats.completedCount, 1);
    assert.equal(stats.completionRate, 20);
    assert.equal(stats.overdueCount, 1);
    assert.equal(stats.dueSoonCount, 2);
    assert.equal(stats.overdueIds.has('t1'), true);
    assert.equal(stats.overdueIds.has('t2'), false);
    assert.equal(stats.columnCounts.get('todo'), 2);
    assert.equal(stats.columnCounts.get('doing'), 2);
    assert.equal(stats.columnCounts.get('done'), 1);
    assert.deepEqual(stats.priorityCounts, {
      urgente: 1,
      alta: 1,
      media: 1,
      baixa: 1,
    });
    assert.deepEqual(
      stats.attentionList.map((t) => t.id),
      ['t1', 't2', 't3']
    );
  });

  it('mantém exatamente os 8 eventos mais recentes em ordem decrescente', () => {
    const history = Array.from({ length: 12 }, (_, i) => ({
      id: `ev-${i + 1}`,
      type: 'title_changed' as const,
      message: `Evento ${i + 1}`,
      actorName: 'Demo',
      createdAt: `2026-06-${String(i + 1).padStart(2, '0')}T12:00:00.000Z`,
    }));

    const tasks: Task[] = [
      makeTask({ id: 't1', columnId: 'todo', title: 'Tarefa A', history: history.slice(0, 6) }),
      makeTask({ id: 't2', columnId: 'doing', title: 'Tarefa B', history: history.slice(6) }),
      makeTask({
        id: 't3',
        columnId: 'todo',
        title: 'Arquivada',
        isArchived: true,
        history: [
          {
            id: 'ev-arch',
            type: 'archived',
            message: 'Arquivada',
            actorName: 'Demo',
            createdAt: '2026-12-31T23:59:59.000Z',
          },
        ],
      }),
    ];

    const stats = computeOverviewStats(columns, tasks, '2026-06-15');
    assert.equal(stats.recentEvents.length, 8);
    assert.deepEqual(
      stats.recentEvents.map((e) => e.id),
      ['ev-12', 'ev-11', 'ev-10', 'ev-9', 'ev-8', 'ev-7', 'ev-6', 'ev-5']
    );
    assert.equal(stats.recentEvents[0].taskTitle, 'Tarefa B');
  });
});
