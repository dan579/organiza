import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createDialogStack,
  getNextTrapFocusIndex,
  resolveTitleDraftUpdate,
  shouldIgnoreGlobalShortcut,
} from './a11y';
import {
  getColumnTaskCounts,
  getDeleteColumnFallbackColumn,
} from './boardOps';
import { KanbanColumn, Task } from '../types';

function makeColumn(overrides: Partial<KanbanColumn> & { id: string; title: string }): KanbanColumn {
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('a11y — contenção de foco (getNextTrapFocusIndex)', () => {
  it('retorna null quando não há elementos focáveis', () => {
    assert.equal(getNextTrapFocusIndex(0, 0, false), null);
    assert.equal(getNextTrapFocusIndex(0, 0, true), null);
  });

  it('avança circularmente com Tab e recua com Shift+Tab', () => {
    assert.equal(getNextTrapFocusIndex(0, 3, false), 1);
    assert.equal(getNextTrapFocusIndex(2, 3, false), 0);
    assert.equal(getNextTrapFocusIndex(2, 3, true), 1);
    assert.equal(getNextTrapFocusIndex(0, 3, true), 2);
  });

  it('corrige índice fora do intervalo (foco externo)', () => {
    assert.equal(getNextTrapFocusIndex(-1, 3, false), 0);
    assert.equal(getNextTrapFocusIndex(-1, 3, true), 2);
    assert.equal(getNextTrapFocusIndex(99, 3, false), 0);
  });
});

describe('a11y — atalhos globais (shouldIgnoreGlobalShortcut)', () => {
  it('permite n, N e / quando fora de campos, modais e menus', () => {
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', targetTagName: 'DIV' }), false);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'N', targetTagName: 'BODY' }), false);
    assert.equal(shouldIgnoreGlobalShortcut({ key: '/', targetTagName: 'BUTTON' }), false);
  });

  it('ignora quando usuário está digitando ou editando conteúdo', () => {
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', targetTagName: 'INPUT' }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: '/', targetTagName: 'TEXTAREA' }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', targetTagName: 'SELECT' }), true);
    assert.equal(
      shouldIgnoreGlobalShortcut({ key: 'n', targetTagName: 'DIV', isContentEditable: true }),
      true
    );
  });

  it('ignora com modificadores, defaultPrevented, modal/drawer aberto ou menu aberto', () => {
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', metaKey: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', ctrlKey: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: '/', altKey: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', defaultPrevented: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', hasOpenModalOrDrawer: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: '/', hasOpenModalOrDrawer: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'n', hasOpenMenu: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: '/', hasOpenMenu: true }), true);
    assert.equal(shouldIgnoreGlobalShortcut({ key: 'x', targetTagName: 'DIV' }), true);
  });
});

describe('a11y — precedência de Escape em diálogos aninhados (createDialogStack)', () => {
  it('dá prioridade ao diálogo mais recente até ser removido', () => {
    const stack = createDialogStack();
    const taskModal = Symbol('TaskDetailModal');
    const confirmModal = Symbol('ConfirmDialog');

    stack.push(taskModal);
    assert.equal(stack.size(), 1);
    assert.equal(stack.isTop(taskModal), true);

    stack.push(confirmModal);
    assert.equal(stack.size(), 2);
    assert.equal(stack.isTop(taskModal), false);
    assert.equal(stack.isTop(confirmModal), true);

    stack.remove(confirmModal);
    assert.equal(stack.size(), 1);
    assert.equal(stack.isTop(taskModal), true);

    stack.remove(taskModal);
    assert.equal(stack.size(), 0);
  });
});

describe('A10 — preservação de rascunho de título (resolveTitleDraftUpdate)', () => {
  it('preserva rascunho durante edição quando task.title muda externamente', () => {
    const res = resolveTitleDraftUpdate({
      currentDraft: 'Meu rascunho novo',
      isEditing: true,
      isDirty: true,
      nextTaskTitle: 'Título atualizado em outra aba',
      prevTaskId: 't1',
      nextTaskId: 't1',
    });
    assert.deepEqual(res, {
      draft: 'Meu rascunho novo',
      isEditing: true,
      isDirty: true,
    });
  });

  it('preserva rascunho não salvo mesmo que input tenha perdido foco', () => {
    const res = resolveTitleDraftUpdate({
      currentDraft: 'Rascunho sujo',
      isEditing: false,
      isDirty: true,
      nextTaskTitle: 'Título externo',
      prevTaskId: 't1',
      nextTaskId: 't1',
    });
    assert.equal(res.draft, 'Rascunho sujo');
    assert.equal(res.isDirty, true);
  });

  it('sincroniza quando não há edição ativa nem rascunho sujo', () => {
    const res = resolveTitleDraftUpdate({
      currentDraft: 'Antigo',
      isEditing: false,
      isDirty: false,
      nextTaskTitle: 'Novo título',
      prevTaskId: 't1',
      nextTaskId: 't1',
    });
    assert.deepEqual(res, {
      draft: 'Novo título',
      isEditing: false,
      isDirty: false,
    });
  });

  it('reinicia o rascunho ao trocar de tarefa', () => {
    const res = resolveTitleDraftUpdate({
      currentDraft: 'Rascunho da t1',
      isEditing: true,
      isDirty: true,
      nextTaskTitle: 'Título da t2',
      prevTaskId: 't1',
      nextTaskId: 't2',
    });
    assert.deepEqual(res, {
      draft: 'Título da t2',
      isEditing: false,
      isDirty: false,
    });
  });
});

describe('A10 — contagem e destino de arquivadas ao excluir coluna', () => {
  it('conta corretamente tarefas ativas, arquivadas e totais da coluna', () => {
    const tasks: Task[] = [
      makeTask({ id: 't1', columnId: 'col-a', isArchived: false }),
      makeTask({ id: 't2', columnId: 'col-a', isArchived: true }),
      makeTask({ id: 't3', columnId: 'col-a', isArchived: true }),
      makeTask({ id: 't4', columnId: 'col-b', isArchived: false }),
      makeTask({ id: 't5', columnId: 'col-b', isArchived: true }),
    ];

    assert.deepEqual(getColumnTaskCounts(tasks, 'col-a'), {
      activeCount: 1,
      archivedCount: 2,
      totalCount: 3,
    });
    assert.deepEqual(getColumnTaskCounts(tasks, 'col-c'), {
      activeCount: 0,
      archivedCount: 0,
      totalCount: 0,
    });
  });

  it('resolve a coluna de fallback coerente com applyDeleteColumn', () => {
    const cols: KanbanColumn[] = [
      makeColumn({ id: 'todo', title: 'A fazer', position: 0 }),
      makeColumn({ id: 'doing', title: 'Em andamento', position: 1 }),
      makeColumn({ id: 'done', title: 'Concluído', position: 2, isCompletion: true }),
    ];

    // Ao excluir 'todo', fallback não-conclusão é 'doing'
    assert.equal(getDeleteColumnFallbackColumn(cols, 'todo')?.id, 'doing');
    // Ao excluir 'done' (conclusão), 'doing' é promovida a conclusão, fallback é 'todo'
    assert.equal(getDeleteColumnFallbackColumn(cols, 'done')?.id, 'todo');
    // Com 2 colunas, ao excluir a não-conclusão sobra apenas a de conclusão
    const twoCols = [cols[0], cols[2]];
    assert.equal(getDeleteColumnFallbackColumn(twoCols, 'todo')?.id, 'done');
    // Com 1 coluna, não permite exclusão
    assert.equal(getDeleteColumnFallbackColumn([cols[0]], 'todo'), null);
  });
});
