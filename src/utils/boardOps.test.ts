import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardState, Task } from '../types';
import { buildMutationResult, createSyncStateDispatcher } from '../hooks/useOrganizaStore';
import {
  applyAddChecklistItem,
  applyAddColumn,
  applyAddComment,
  applyArchiveTask,
  applyCreateTask,
  applyDeleteChecklistItem,
  applyDeleteColumn,
  applyDeleteComment,
  applyDeleteTag,
  applyDeleteTask,
  applyDuplicateTask,
  applyEnsureTag,
  applyMoveColumnStep,
  applyMoveTask,
  applyRenameColumn,
  applyRenameTag,
  applyReorderColumn,
  applyRestoreTask,
  applySetBoardName,
  applySetCompletionColumn,
  applyToggleChecklistItem,
  applyToggleColumnCollapsed,
  applyUpdateChecklistItem,
  applyUpdateComment,
  applyUpdateTask,
  buildCreatedTask,
  buildDuplicatedTask,
  canonicalizeTagList,
  findTagDefinition,
  getTagColor,
  hasTag,
  insertCreatedTaskIdempotent,
  resolveTaskDropIndex,
} from './boardOps';

function makeSequentialIdFactory() {
  let seq = 0;
  return (prefix: string) => `${prefix}_${++seq}`;
}

function makeTask(overrides: Partial<Task> & Pick<Task, 'id' | 'title' | 'columnId'>): Task {
  const baseTime = '2026-12-01T10:00:00.000Z';
  return {
    description: '',
    position: 0,
    priority: 'media',
    tags: [],
    dueDate: null,
    checklist: [],
    comments: [],
    history: [
      {
        id: `hs_init_${overrides.id}`,
        type: 'created',
        message: 'Tarefa criada.',
        actorName: 'Mariana Costa',
        createdAt: baseTime,
      },
    ],
    createdAt: baseTime,
    updatedAt: baseTime,
    completedAt: null,
    isArchived: false,
    ...overrides,
  };
}

function makeBaseState(): BoardState {
  return {
    boardName: 'Quadro Teste',
    columns: [
      { id: 'c_todo', title: 'A fazer', position: 0, isCompletion: false, isCollapsed: false, accentColor: '#64748B' },
      { id: 'c_doing', title: 'Em andamento', position: 1, isCompletion: false, isCollapsed: false, accentColor: '#2563EB' },
      { id: 'c_done', title: 'Concluído', position: 2, isCompletion: true, isCollapsed: false, accentColor: '#10B981' },
    ],
    tasks: [
      makeTask({ id: 't1', title: 'Pendente 1', columnId: 'c_todo', position: 0 }),
      makeTask({ id: 't2', title: 'Pendente 2', columnId: 'c_todo', position: 1 }),
      makeTask({ id: 't3', title: 'Em progresso', columnId: 'c_doing', position: 0 }),
      makeTask({
        id: 't4',
        title: 'Concluída 1',
        columnId: 'c_done',
        position: 0,
        completedAt: '2026-12-05T12:00:00.000Z',
      }),
      makeTask({
        id: 't_arch_done',
        title: 'Arquivada concluída',
        columnId: 'c_done',
        position: 1,
        completedAt: '2026-12-02T09:00:00.000Z',
        isArchived: true,
      }),
    ],
    tags: [
      { name: 'Trabalho', color: '#2563EB' },
      { name: 'Pessoal', color: '#8B5CF6' },
    ],
  };
}

describe('Organiza — integridade das operações do Kanban (Implementação 02)', () => {
  it('1. Excluir coluna de conclusão promovendo outra coluna preserva/preenche completedAt corretamente', () => {
    const state = makeBaseState();
    const now = '2026-12-19T15:00:00.000Z';

    // Caso A: move para a coluna que será promovida (c_doing)
    const afterMoveToPromoted = applyDeleteColumn(
      state,
      'c_done',
      { action: 'move', targetColumnId: 'c_doing' },
      { now, idFactory: makeSequentialIdFactory() }
    );
    assert.equal(afterMoveToPromoted.columns.length, 2);
    const promotedCol = afterMoveToPromoted.columns.find((c) => c.id === 'c_doing')!;
    assert.equal(promotedCol.isCompletion, true);

    // Tarefa que veio concluída preserva seu completedAt original
    const movedDone = afterMoveToPromoted.tasks.find((t) => t.id === 't4')!;
    assert.equal(movedDone.columnId, 'c_doing');
    assert.equal(movedDone.completedAt, '2026-12-05T12:00:00.000Z');

    // Tarefa que já estava na coluna promovida recebe completedAt = now
    const existingInPromoted = afterMoveToPromoted.tasks.find((t) => t.id === 't3')!;
    assert.equal(existingInPromoted.completedAt, now);

    // Posições ativas em c_doing ficam contíguas
    const activeInDoing = afterMoveToPromoted.tasks
      .filter((t) => !t.isArchived && t.columnId === 'c_doing')
      .sort((a, b) => a.position - b.position);
    assert.deepEqual(
      activeInDoing.map((t) => t.position),
      [0, 1]
    );

    // Caso B: move para coluna comum (c_todo) enquanto c_doing vira conclusão
    const afterMoveToCommon = applyDeleteColumn(
      state,
      'c_done',
      { action: 'move', targetColumnId: 'c_todo' },
      { now, idFactory: makeSequentialIdFactory() }
    );
    const movedToTodo = afterMoveToCommon.tasks.find((t) => t.id === 't4')!;
    assert.equal(movedToTodo.columnId, 'c_todo');
    assert.equal(movedToTodo.completedAt, null);
    assert.equal(afterMoveToCommon.tasks.find((t) => t.id === 't3')!.completedAt, now);
    assert.equal(
      afterMoveToCommon.columns.filter((c) => c.isCompletion).map((c) => c.id).join(','),
      'c_doing'
    );
  });

  it('2. Excluir coluna comum com estratégias move e archive (e bloquear exclusão da última coluna)', () => {
    const state = makeBaseState();
    const now = '2026-12-19T16:00:00.000Z';

    const moved = applyDeleteColumn(
      state,
      'c_todo',
      { action: 'move', targetColumnId: 'c_doing' },
      { now, idFactory: makeSequentialIdFactory() }
    );
    assert.equal(moved.columns.length, 2);
    const doingActive = moved.tasks
      .filter((t) => !t.isArchived && t.columnId === 'c_doing')
      .sort((a, b) => a.position - b.position);
    assert.deepEqual(
      doingActive.map((t) => [t.id, t.position]),
      [
        ['t3', 0],
        ['t1', 1],
        ['t2', 2],
      ]
    );

    const archived = applyDeleteColumn(
      state,
      'c_todo',
      { action: 'archive' },
      { now, idFactory: makeSequentialIdFactory() }
    );
    const t1 = archived.tasks.find((t) => t.id === 't1')!;
    assert.equal(t1.isArchived, true);
    assert.equal(t1.columnId, 'c_doing'); // fallback não-conclusão
    assert.equal(t1.history.at(-1)?.type, 'archived');

    // Bloqueia exclusão da última coluna
    const singleCol: BoardState = {
      ...state,
      columns: [state.columns[0]],
    };
    assert.equal(
      applyDeleteColumn(singleCol, 'c_todo', { action: 'archive' }),
      singleCol
    );
  });

  it('3. Excluir coluna com tarefas ativas e arquivadas não duplica eventos nem desloca posições', () => {
    const state = makeBaseState();
    const now = '2026-12-19T17:00:00.000Z';

    // Estratégia move
    const afterMove = applyDeleteColumn(
      state,
      'c_done',
      { action: 'move', targetColumnId: 'c_doing' },
      { now, idFactory: makeSequentialIdFactory() }
    );
    const archMove = afterMove.tasks.find((t) => t.id === 't_arch_done')!;
    assert.equal(archMove.columnId, 'c_doing');
    assert.equal(archMove.position, 1); // preservada
    assert.equal(archMove.completedAt, '2026-12-02T09:00:00.000Z');
    assert.equal(archMove.updatedAt, '2026-12-01T10:00:00.000Z');
    assert.equal(archMove.history.length, 1); // sem column_moved indevido

    // Estratégia archive
    const afterArchive = applyDeleteColumn(
      state,
      'c_done',
      { action: 'archive' },
      { now, idFactory: makeSequentialIdFactory() }
    );
    const archArch = afterArchive.tasks.find((t) => t.id === 't_arch_done')!;
    assert.equal(archArch.isArchived, true);
    assert.equal(archArch.columnId, 'c_todo'); // fallback não-conclusão
    assert.equal(archArch.updatedAt, '2026-12-01T10:00:00.000Z');
    assert.equal(archArch.history.length, 1); // sem evento 'archived' duplicado

    const activeNowArchived = afterArchive.tasks.find((t) => t.id === 't4')!;
    assert.equal(activeNowArchived.isArchived, true);
    assert.equal(activeNowArchived.columnId, 'c_todo');
    assert.equal(activeNowArchived.history.filter((h) => h.type === 'archived').length, 1);
  });

  it('4. Impede movimentação de tarefas arquivadas sem alterar posições ou histórico', () => {
    const state = makeBaseState();
    const after = applyMoveTask(state, 't_arch_done', 'c_todo', 0);
    assert.equal(after, state);

    const sameCol = applyMoveTask(state, 't_arch_done', 'c_done', 0);
    assert.equal(sameCol, state);
  });

  it('5. Criação e duplicação retornam resultado síncrono real e preservam regras', () => {
    const state = makeBaseState();
    const now = '2026-12-19T18:00:00.000Z';
    const idFactory = makeSequentialIdFactory();

    const invalidCreate = applyCreateTask(state, { title: '   ', columnId: 'c_todo' });
    assert.equal(invalidCreate.created, null);
    assert.equal(invalidCreate.nextState, state);

    const createdRes = applyCreateTask(
      state,
      {
        title: 'Nova tarefa concluída',
        columnId: 'c_done',
        priority: 'alta',
        tags: ['NovaTag'],
      },
      { now, idFactory }
    );
    assert.ok(createdRes.created);
    assert.equal(createdRes.created.completedAt, now);
    assert.equal(createdRes.created.position, 1);
    assert.ok(createdRes.nextState.tags.some((t) => t.name === 'NovaTag'));

    // Duplicação de tarefa com checklist e comentário
    const withCheck: BoardState = {
      ...createdRes.nextState,
      tasks: createdRes.nextState.tasks.map((t) =>
        t.id === 't1'
          ? {
              ...t,
              checklist: [
                { id: 'ck_orig', text: 'Item 1', completed: true, createdAt: now },
              ],
              comments: [
                { id: 'cm_orig', authorName: 'Mariana', content: 'Nota', createdAt: now },
              ],
            }
          : t
      ),
    };

    const dupRes = applyDuplicateTask(withCheck, 't1', { now, idFactory });
    assert.ok(dupRes.duplicated);
    assert.equal(dupRes.duplicated.title, 'Pendente 1 (cópia)');
    assert.equal(dupRes.duplicated.comments.length, 0);
    assert.equal(dupRes.duplicated.checklist[0].completed, false);
    assert.notEqual(dupRes.duplicated.checklist[0].id, 'ck_orig');
    assert.equal(dupRes.duplicated.history[0].type, 'created');

    // Tarefa inexistente retorna null
    const missingDup = applyDuplicateTask(withCheck, 'nao_existe');
    assert.equal(missingDup.duplicated, null);
    assert.equal(missingDup.nextState, withCheck);
  });

  it('6. Inserção idempotente evita duplicação de tarefas/IDs em dupla execução (React StrictMode)', () => {
    const state = makeBaseState();
    const idFactory = makeSequentialIdFactory();
    const now = '2026-12-19T18:10:00.000Z';

    const created = buildCreatedTask(state, { title: 'Única', columnId: 'c_todo' }, { now, idFactory })!;
    const once = insertCreatedTaskIdempotent(state, created);
    const twice = insertCreatedTaskIdempotent(once, created);
    assert.equal(once.tasks.length, state.tasks.length + 1);
    assert.equal(twice, once);
    assert.equal(twice.tasks.filter((t) => t.id === created.id).length, 1);

    const dup = buildDuplicatedTask(once, 't1', { now, idFactory })!;
    const dupOnce = insertCreatedTaskIdempotent(once, dup);
    const dupTwice = insertCreatedTaskIdempotent(dupOnce, dup);
    assert.equal(dupTwice, dupOnce);
    assert.equal(dupTwice.tasks.filter((t) => t.id === dup.id).length, 1);
  });

  it('7. Arquivar duas vezes a mesma tarefa é idempotente e não duplica histórico', () => {
    const state = makeBaseState();
    const first = applyArchiveTask(state, 't1', { now: '2026-12-19T18:20:00.000Z' });
    const t1AfterFirst = first.tasks.find((t) => t.id === 't1')!;
    assert.equal(t1AfterFirst.isArchived, true);
    assert.equal(t1AfterFirst.history.filter((h) => h.type === 'archived').length, 1);
    // Posição da t2 em c_todo normalizada para 0
    assert.equal(first.tasks.find((t) => t.id === 't2')!.position, 0);

    const second = applyArchiveTask(first, 't1', { now: '2026-12-19T18:25:00.000Z' });
    assert.equal(second, first);
    assert.equal(
      second.tasks.find((t) => t.id === 't1')!.history.filter((h) => h.type === 'archived').length,
      1
    );
  });

  it('8. Restaurar duas vezes a mesma tarefa não altera o estado na segunda chamada', () => {
    const state = makeBaseState();
    const first = applyRestoreTask(state, 't_arch_done', { now: '2026-12-19T18:30:00.000Z' });
    const restored = first.tasks.find((t) => t.id === 't_arch_done')!;
    assert.equal(restored.isArchived, false);
    assert.equal(restored.position, 1);
    assert.equal(restored.history.filter((h) => h.type === 'restored').length, 1);

    const second = applyRestoreTask(first, 't_arch_done', { now: '2026-12-19T18:35:00.000Z' });
    assert.equal(second, first);
    assert.equal(
      second.tasks.find((t) => t.id === 't_arch_done')!.history.filter((h) => h.type === 'restored').length,
      1
    );
  });

  it('9. Restaurar tarefa cuja coluna original não existe usa fallback seguro e falha se não houver colunas', () => {
    const base = makeBaseState();
    const withOrphanArchived: BoardState = {
      ...base,
      tasks: [
        ...base.tasks,
        makeTask({
          id: 't_orphan',
          title: 'Órfã arquivada',
          columnId: 'col_excluida',
          isArchived: true,
        }),
      ],
    };

    const restored = applyRestoreTask(withOrphanArchived, 't_orphan', {
      now: '2026-12-19T18:40:00.000Z',
    });
    const tOrphan = restored.tasks.find((t) => t.id === 't_orphan')!;
    assert.equal(tOrphan.isArchived, false);
    assert.equal(tOrphan.columnId, 'c_todo'); // primeira coluna válida
    assert.equal(tOrphan.position, 2);

    const noColumns: BoardState = { ...withOrphanArchived, columns: [] };
    assert.equal(applyRestoreTask(noColumns, 't_orphan'), noColumns);
  });

  it('10. Atualizar tarefa inexistente com novas etiquetas não cria etiquetas nem altera estado', () => {
    const state = makeBaseState();
    const after = applyUpdateTask(state, 'id_fantasma', {
      tags: ['EtiquetaFantasma'],
      title: 'Inexistente',
    });
    assert.equal(after, state);
    assert.equal(after.tags.some((t) => t.name === 'EtiquetaFantasma'), false);
  });

  it('11. Impede duplicação direta de tarefa arquivada', () => {
    const state = makeBaseState();
    const result = applyDuplicateTask(state, 't_arch_done');
    assert.equal(result.duplicated, null);
    assert.equal(result.nextState, state);
  });

  it('12. Operações normais (mover entre colunas, concluir/reabrir, reordenar no-op e atualizar existente) continuam corretas', () => {
    const state = makeBaseState();
    const t1ToDone = applyMoveTask(state, 't1', 'c_done', undefined, {
      now: '2026-12-19T19:00:00.000Z',
    });
    const moved = t1ToDone.tasks.find((t) => t.id === 't1')!;
    assert.equal(moved.columnId, 'c_done');
    assert.equal(moved.completedAt, '2026-12-19T19:00:00.000Z');
    assert.equal(moved.position, 1);
    assert.equal(t1ToDone.tasks.find((t) => t.id === 't2')!.position, 0);

    // Reabrir limpa completedAt
    const reopened = applyMoveTask(t1ToDone, 't1', 'c_doing', 0, {
      now: '2026-12-19T19:05:00.000Z',
    });
    assert.equal(reopened.tasks.find((t) => t.id === 't1')!.completedAt, null);
    assert.equal(reopened.tasks.find((t) => t.id === 't1')!.position, 0);
    assert.equal(reopened.tasks.find((t) => t.id === 't3')!.position, 1);

    // Mover para a mesma posição na mesma coluna é no-op
    assert.equal(applyMoveTask(reopened, 't1', 'c_doing', 0), reopened);

    // Atualizar tarefa existente com nova tag funciona normalmente
    const updated = applyUpdateTask(
      reopened,
      't1',
      { title: 'Título atualizado', tags: ['UrgenteX'] },
      { now: '2026-12-19T19:10:00.000Z' }
    );
    assert.equal(updated.tasks.find((t) => t.id === 't1')!.title, 'Título atualizado');
    assert.ok(updated.tags.some((t) => t.name === 'UrgenteX'));
  });
});

describe('Organiza — drag-and-drop, etiquetas e histórico (Implementação 02.1)', () => {
  it('13. resolveTaskDropIndex mapeia destino para o índice real mesmo com tarefas ocultas por filtros', () => {
    const tasks: Task[] = [
      makeTask({ id: 'h0', title: 'Oculta 0', columnId: 'c_todo', position: 0 }),
      makeTask({ id: 'v1', title: 'Visível 1', columnId: 'c_todo', position: 1 }),
      makeTask({ id: 'h2', title: 'Oculta 2', columnId: 'c_todo', position: 2 }),
      makeTask({ id: 'v3', title: 'Visível 3', columnId: 'c_todo', position: 3 }),
      makeTask({ id: 'h4', title: 'Oculta 4', columnId: 'c_todo', position: 4 }),
      makeTask({ id: 'arch', title: 'Arquivada', columnId: 'c_todo', position: 0, isArchived: true }),
      makeTask({ id: 'other', title: 'Outra col', columnId: 'c_doing', position: 0 }),
    ];

    // Soltar tarefa de outra coluna no final da coluna filtrada -> fim real (índice 5, após h4)
    assert.equal(resolveTaskDropIndex(tasks, 'c_todo', 'other', null), 5);

    // Soltar antes de v1 -> índice 1 (preserva h0 no índice 0)
    assert.equal(
      resolveTaskDropIndex(tasks, 'c_todo', 'other', {
        columnId: 'c_todo',
        taskId: 'v1',
        position: 'before',
      }),
      1
    );

    // Soltar após v3 -> índice 4 (antes de h4)
    assert.equal(
      resolveTaskDropIndex(tasks, 'c_todo', 'other', {
        columnId: 'c_todo',
        taskId: 'v3',
        position: 'after',
      }),
      4
    );

    // Arrastar v1 para depois de v3 dentro da mesma coluna: sem v1 a lista real é [h0, h2, v3, h4] -> idx 3
    assert.equal(
      resolveTaskDropIndex(tasks, 'c_todo', 'v1', {
        columnId: 'c_todo',
        taskId: 'v3',
        position: 'after',
      }),
      3
    );

    // Integrando com applyMoveTask: h0, h2 e h4 permanecem na ordem relativa correta
    const base = makeBaseState();
    const stateWithHidden: BoardState = { ...base, tasks };
    const moved = applyMoveTask(
      stateWithHidden,
      'other',
      'c_todo',
      resolveTaskDropIndex(tasks, 'c_todo', 'other', {
        columnId: 'c_todo',
        taskId: 'v1',
        position: 'before',
      })
    );
    const orderedTodo = moved.tasks
      .filter((t) => !t.isArchived && t.columnId === 'c_todo')
      .sort((a, b) => a.position - b.position)
      .map((t) => t.id);
    assert.deepEqual(orderedTodo, ['h0', 'other', 'v1', 'h2', 'v3', 'h4']);
  });

  it('14. Normalização, deduplicação e busca de cor de etiquetas são case-insensitive', () => {
    const defs = [
      { name: 'Urgente', color: '#EF4444' },
      { name: 'Trabalho', color: '#2563EB' },
    ];
    assert.deepEqual(
      canonicalizeTagList(['  urgente ', 'URGENTE', '', '  ', ' trabalho', 'NovaTag ', 'novatag'], defs),
      ['Urgente', 'Trabalho', 'NovaTag']
    );
    assert.equal(hasTag(['Urgente'], '  urgente '), true);
    assert.equal(findTagDefinition(defs, 'URGENTE')?.name, 'Urgente');
    assert.equal(getTagColor(defs, ' urgente '), '#EF4444');
    assert.equal(getTagColor(defs, 'inexistente'), '#64748B');

    const state = makeBaseState();
    const ensured = applyEnsureTag(state, '  trabalho  ', '#000000');
    assert.equal(ensured, state); // duplicata case-insensitive é ignorada

    const created = applyCreateTask(state, {
      title: 'Teste tag',
      columnId: 'c_todo',
      tags: ['  trabalho ', 'TRABALHO', '  Prioritária  '],
    });
    assert.deepEqual(created.created?.tags, ['Trabalho', 'Prioritária']);
  });

  it('15. Renomear e excluir etiquetas case-insensitive atualizam tarefas, deduplicam e emitem histórico preciso', () => {
    const now = '2026-12-19T20:00:00.000Z';
    const base = makeBaseState();
    const state: BoardState = {
      ...base,
      tags: [
        { name: 'Urgente', color: '#EF4444' },
        { name: 'Financeiro', color: '#10B981' },
      ],
      tasks: [
        makeTask({ id: 't1', title: 'A', columnId: 'c_todo', tags: ['urgente', 'Urgente', 'Financeiro'] }),
        makeTask({ id: 't2', title: 'B', columnId: 'c_todo', tags: ['URGENTE'] }),
        makeTask({ id: 't3', title: 'C', columnId: 'c_todo', tags: ['Financeiro'] }),
      ],
    };

    // Renomeação de cor apenas NÃO deve poluir histórico nem updatedAt das tarefas
    const colorOnly = applyRenameTag(state, 'Urgente', 'Urgente', '#0EA5E9', { now });
    assert.equal(colorOnly.tags.find((t) => t.name === 'Urgente')?.color, '#0EA5E9');
    assert.equal(colorOnly.tasks.find((t) => t.id === 't3')?.updatedAt, '2026-12-01T10:00:00.000Z');

    // Renomeação real com casing diferente no parâmetro oldName
    const renamed = applyRenameTag(state, 'urgente', 'Crítico', undefined, {
      now,
      idFactory: makeSequentialIdFactory(),
    });
    assert.ok(renamed.tags.some((t) => t.name === 'Crítico'));
    assert.equal(renamed.tags.some((t) => t.name.toLowerCase() === 'urgente'), false);
    assert.deepEqual(renamed.tasks.find((t) => t.id === 't1')?.tags, ['Crítico', 'Financeiro']);
    assert.deepEqual(renamed.tasks.find((t) => t.id === 't2')?.tags, ['Crítico']);
    assert.equal(renamed.tasks.find((t) => t.id === 't1')?.history.at(-1)?.type, 'tags_changed');
    assert.equal(renamed.tasks.find((t) => t.id === 't3')?.history.length, 1);

    // Renomear para tag já existente (colisão case-insensitive) é no-op
    assert.equal(applyRenameTag(renamed, 'Crítico', 'financeiro'), renamed);

    // Exclusão case-insensitive remove da lista global e só registra histórico em quem tinha a tag
    const deleted = applyDeleteTag(renamed, '  CRÍTICO  ', {
      now: '2026-12-19T20:05:00.000Z',
      idFactory: makeSequentialIdFactory(),
    });
    assert.equal(deleted.tags.some((t) => t.name.toLowerCase() === 'crítico'), false);
    assert.deepEqual(deleted.tasks.find((t) => t.id === 't1')?.tags, ['Financeiro']);
    assert.equal(deleted.tasks.find((t) => t.id === 't1')?.history.at(-1)?.type, 'tags_changed');
    assert.equal(deleted.tasks.find((t) => t.id === 't3')?.history.length, 1);
  });

  it('16. applyUpdateTask diferencia etiquetas adicionadas e removidas sem gerar evento para reordenação/casing', () => {
    const base = makeBaseState();
    const state: BoardState = {
      ...base,
      tasks: [makeTask({ id: 't1', title: 'Task', columnId: 'c_todo', tags: ['Trabalho'] })],
    };

    // Mesma etiqueta com espaços/casing diferente -> no-op de histórico
    const sameTag = applyUpdateTask(state, 't1', { tags: ['  trabalho '] }, { now: '2026-12-19T20:10:00.000Z' });
    assert.equal(sameTag.tasks[0].history.length, 1);
    assert.equal(sameTag.tasks[0].updatedAt, '2026-12-01T10:00:00.000Z');

    // Adição
    const added = applyUpdateTask(state, 't1', { tags: ['Trabalho', 'Pessoal'] }, { now: '2026-12-19T20:11:00.000Z' });
    assert.match(added.tasks[0].history.at(-1)?.message ?? '', /Etiqueta adicionada: Pessoal/i);

    // Remoção
    const removed = applyUpdateTask(added, 't1', { tags: ['Pessoal'] }, { now: '2026-12-19T20:12:00.000Z' });
    assert.match(removed.tasks[0].history.at(-1)?.message ?? '', /Etiqueta removida: Trabalho/i);
  });

  it('17. Checklist e comentários suprimem no-ops e geram histórico completo para comentários', () => {
    const state = makeBaseState();
    const idFactory = makeSequentialIdFactory();

    const withItem = applyAddChecklistItem(state, 't1', 'Revisar PR', {
      now: '2026-12-19T21:00:00.000Z',
      idFactory,
    });
    const itemId = withItem.tasks.find((t) => t.id === 't1')!.checklist[0].id;

    // Editar checklist com mesmo texto -> no-op
    assert.equal(applyUpdateChecklistItem(withItem, 't1', itemId, '  Revisar PR  '), withItem);
    // Editar ou excluir item inexistente -> no-op (sem alterar updatedAt)
    assert.equal(applyUpdateChecklistItem(withItem, 't1', 'ck_inexistente', 'Novo'), withItem);
    assert.equal(applyDeleteChecklistItem(withItem, 't1', 'ck_inexistente'), withItem);

    // Comentários: criar, editar no-op, editar real, excluir inexistente e excluir real
    const addedCm = applyAddComment(withItem, 't1', 'Primeira nota', {
      now: '2026-12-19T21:01:00.000Z',
      idFactory,
    });
    const tAfterAdd = addedCm.tasks.find((t) => t.id === 't1')!;
    const commentId = tAfterAdd.comments[0].id;
    assert.equal(tAfterAdd.history.at(-1)?.type, 'comment_added');

    assert.equal(applyUpdateComment(addedCm, 't1', commentId, '  Primeira nota  '), addedCm);
    assert.equal(applyUpdateComment(addedCm, 't1', 'cm_inexistente', 'X'), addedCm);

    const editedCm = applyUpdateComment(addedCm, 't1', commentId, 'Nota revisada', {
      now: '2026-12-19T21:02:00.000Z',
      idFactory,
    });
    const tAfterEdit = editedCm.tasks.find((t) => t.id === 't1')!;
    assert.equal(tAfterEdit.comments[0].updatedAt, '2026-12-19T21:02:00.000Z');
    assert.equal(tAfterEdit.history.at(-1)?.type, 'comment_updated');

    assert.equal(applyDeleteComment(editedCm, 't1', 'cm_inexistente'), editedCm);

    const deletedCm = applyDeleteComment(editedCm, 't1', commentId, {
      now: '2026-12-19T21:03:00.000Z',
      idFactory,
    });
    const tAfterDel = deletedCm.tasks.find((t) => t.id === 't1')!;
    assert.equal(tAfterDel.comments.length, 0);
    assert.equal(tAfterDel.updatedAt, '2026-12-19T21:03:00.000Z');
    assert.equal(tAfterDel.history.at(-1)?.type, 'comment_deleted');
  });

  it('18. setCompletionColumn ignora no-op e registra completion_changed nas tarefas afetadas', () => {
    const state = makeBaseState();

    // Já é coluna de conclusão -> no-op
    assert.equal(applySetCompletionColumn(state, 'c_done'), state);
    // Coluna inexistente -> no-op
    assert.equal(applySetCompletionColumn(state, 'c_fantasma'), state);

    const now = '2026-12-19T21:10:00.000Z';
    const switched = applySetCompletionColumn(state, 'c_doing', {
      now,
      idFactory: makeSequentialIdFactory(),
    });
    const t3 = switched.tasks.find((t) => t.id === 't3')!;
    assert.equal(t3.completedAt, now);
    assert.equal(t3.history.at(-1)?.type, 'completion_changed');

    const t4 = switched.tasks.find((t) => t.id === 't4')!;
    assert.equal(t4.completedAt, null);
    assert.equal(t4.history.at(-1)?.type, 'completion_changed');

    // Arquivada não é alterada
    const tArch = switched.tasks.find((t) => t.id === 't_arch_done')!;
    assert.equal(tArch.completedAt, '2026-12-02T09:00:00.000Z');
    assert.equal(tArch.history.length, 1);
  });
});

describe('Organiza — consistência do stateRef em operações encadeadas (Implementação 03.1)', () => {
  it('19. Operações encadeadas no mesmo tick mantêm stateRef sincronizado com criação e duplicação (A01)', () => {
    const initial = makeBaseState();
    const stateRef = { current: initial };
    const dispatchedStates: BoardState[] = [];
    const dispatcher = createSyncStateDispatcher(stateRef, (next) => {
      // Garante que setState recebe apenas o objeto de estado já calculado (sem updater funcional)
      assert.equal(typeof next, 'object');
      dispatchedStates.push(next);
    });
    const idFactory = makeSequentialIdFactory();
    const now = '2026-12-19T22:00:00.000Z';

    // 1. Adiciona nova coluna no mesmo tick
    dispatcher.update((prev) => ({
      ...prev,
      columns: [
        ...prev.columns,
        {
          id: 'c_review',
          title: 'Revisão',
          position: prev.columns.length,
          isCompletion: false,
          isCollapsed: false,
          accentColor: '#8B5CF6',
        },
      ],
    }));

    // 2. Cria tarefa imediatamente na coluna recém-criada
    const created = buildCreatedTask(
      dispatcher.getCurrent(),
      { title: 'Revisar entrega', columnId: 'c_review' },
      { now, idFactory }
    );
    assert.ok(created);
    assert.equal(created.columnId, 'c_review');
    dispatcher.update((prev) => insertCreatedTaskIdempotent(prev, created));

    // 3. Atualiza título e duplica no mesmo tick -> cópia deve refletir o título novo
    dispatcher.update((prev) =>
      applyUpdateTask(prev, created.id, { title: 'Revisar entrega final' }, { now, idFactory })
    );
    const duplicated = buildDuplicatedTask(dispatcher.getCurrent(), created.id, { now, idFactory });
    assert.ok(duplicated);
    assert.equal(duplicated.title, 'Revisar entrega final (cópia)');
    dispatcher.update((prev) => insertCreatedTaskIdempotent(prev, duplicated));

    // 4. Arquiva a duplicada e tenta duplicar novamente no mesmo tick -> deve bloquear
    dispatcher.update((prev) => applyArchiveTask(prev, duplicated.id, { now, idFactory }));
    const blockedDup = buildDuplicatedTask(dispatcher.getCurrent(), duplicated.id, {
      now,
      idFactory,
    });
    assert.equal(blockedDup, null);

    // 5. Exclui coluna e tenta criar nela no mesmo tick -> não deve aceitar coluna removida
    dispatcher.update((prev) =>
      applyDeleteColumn(prev, 'c_review', { action: 'move', targetColumnId: 'c_todo' }, { now, idFactory })
    );
    const afterDeleteState = dispatcher.getCurrent();
    assert.equal(afterDeleteState.columns.some((c) => c.id === 'c_review'), false);
    assert.equal(afterDeleteState.tasks.find((t) => t.id === created.id)?.columnId, 'c_todo');

    // Estado final na referência bate exatamente com o último estado enviado ao setState
    assert.equal(stateRef.current, dispatchedStates.at(-1));

    // Repetição no-op não dispara novo setState
    const countBeforeNoOp = dispatchedStates.length;
    dispatcher.update((prev) => prev);
    dispatcher.replace(stateRef.current);
    assert.equal(dispatchedStates.length, countBeforeNoOp);
  });
});

describe('Organiza — resultados reais e extração de regras (Implementação 03.2)', () => {
  it('20. applyAddColumn, applyRenameColumn e applyToggleColumnCollapsed tratam casos válidos, inválidos e no-op (A06)', () => {
    const state = makeBaseState();
    const idFactory = makeSequentialIdFactory();

    // Título vazio é rejeitado
    const invalidAdd = applyAddColumn(state, '   ', false, { idFactory });
    assert.equal(invalidAdd.column, null);
    assert.equal(invalidAdd.nextState, state);

    // Adição comum preserva coluna de conclusão existente e normaliza posições
    const added = applyAddColumn(state, '  Revisão  ', false, { idFactory });
    assert.ok(added.column);
    assert.equal(added.column.title, 'Revisão');
    assert.equal(added.column.position, 3);
    assert.equal(added.column.isCompletion, false);
    assert.equal(added.nextState.columns.filter((c) => c.isCompletion).length, 1);
    assert.deepEqual(
      added.nextState.columns.map((c) => c.position),
      [0, 1, 2, 3]
    );

    // Adição como conclusão garante exatamente UMA coluna de conclusão
    const addedCompletion = applyAddColumn(added.nextState, 'Entregue', true, { idFactory });
    assert.ok(addedCompletion.column);
    assert.equal(addedCompletion.column.isCompletion, true);
    assert.deepEqual(
      addedCompletion.nextState.columns.filter((c) => c.isCompletion).map((c) => c.id),
      [addedCompletion.column.id]
    );

    // Adição em quadro sem colunas promove automaticamente a conclusão
    const emptyColsState: BoardState = { ...state, columns: [] };
    const firstCol = applyAddColumn(emptyColsState, 'Inicial', false, { idFactory });
    assert.equal(firstCol.column?.isCompletion, true);

    // Renomeação: vazia, inexistente e mesmo título retornam mesma referência
    assert.equal(applyRenameColumn(added.nextState, 'c_todo', '   '), added.nextState);
    assert.equal(applyRenameColumn(added.nextState, 'c_inexistente', 'Novo'), added.nextState);
    assert.equal(applyRenameColumn(added.nextState, 'c_todo', '  A fazer  '), added.nextState);

    const renamed = applyRenameColumn(added.nextState, 'c_todo', '  Backlog  ');
    assert.equal(renamed.columns.find((c) => c.id === 'c_todo')?.title, 'Backlog');

    // Recolher coluna inexistente retorna mesma referência; válida alterna estado
    assert.equal(applyToggleColumnCollapsed(renamed, 'c_inexistente'), renamed);
    const collapsed = applyToggleColumnCollapsed(renamed, 'c_todo');
    assert.equal(collapsed.columns.find((c) => c.id === 'c_todo')?.isCollapsed, true);
    const expanded = applyToggleColumnCollapsed(collapsed, 'c_todo');
    assert.equal(expanded.columns.find((c) => c.id === 'c_todo')?.isCollapsed, false);
  });

  it('21. applyReorderColumn e applyMoveColumnStep preservam integridade das posições e bloqueiam no-op/inválidos (A06)', () => {
    const state = makeBaseState();

    // No-op e IDs inexistentes em reorder
    assert.equal(applyReorderColumn(state, 'c_todo', 'c_todo'), state);
    assert.equal(applyReorderColumn(state, 'c_inexistente', 'c_done'), state);
    assert.equal(applyReorderColumn(state, 'c_todo', 'c_inexistente'), state);

    const reordered = applyReorderColumn(state, 'c_done', 'c_todo');
    assert.deepEqual(
      reordered.columns.map((c) => [c.id, c.position]),
      [
        ['c_done', 0],
        ['c_todo', 1],
        ['c_doing', 2],
      ]
    );

    // Move step: limites do quadro e coluna inexistente são no-op/falha
    assert.equal(applyMoveColumnStep(state, 'c_inexistente', 1), state);
    assert.equal(applyMoveColumnStep(state, 'c_todo', -1), state);
    assert.equal(applyMoveColumnStep(state, 'c_done', 1), state);

    const steppedRight = applyMoveColumnStep(state, 'c_todo', 1);
    assert.deepEqual(
      steppedRight.columns.map((c) => [c.id, c.position]),
      [
        ['c_doing', 0],
        ['c_todo', 1],
        ['c_done', 2],
      ]
    );

    const steppedLeft = applyMoveColumnStep(steppedRight, 'c_done', -1);
    assert.deepEqual(
      steppedLeft.columns.map((c) => [c.id, c.position]),
      [
        ['c_doing', 0],
        ['c_done', 1],
        ['c_todo', 2],
      ]
    );
  });

  it('22. applyDeleteTask remove existente normalizando posições ativas e ignora inexistente (A06)', () => {
    const state = makeBaseState();

    // Tarefa inexistente -> mesma referência
    assert.equal(applyDeleteTask(state, 't_nao_existe'), state);

    // Excluir ativa t1 em c_todo -> t2 normalizada para posição 0
    const afterDeleteActive = applyDeleteTask(state, 't1');
    assert.equal(afterDeleteActive.tasks.some((t) => t.id === 't1'), false);
    const todoActive = afterDeleteActive.tasks
      .filter((t) => !t.isArchived && t.columnId === 'c_todo')
      .sort((a, b) => a.position - b.position);
    assert.deepEqual(
      todoActive.map((t) => [t.id, t.position]),
      [['t2', 0]]
    );

    // Excluir arquivada não desloca posições de ativas na coluna
    const afterDeleteArch = applyDeleteTask(afterDeleteActive, 't_arch_done');
    assert.equal(afterDeleteArch.tasks.some((t) => t.id === 't_arch_done'), false);
    assert.equal(afterDeleteArch.tasks.find((t) => t.id === 't4')?.position, 0);
  });

  it('23. applySetBoardName e applyUpdateTask retornam mesma referência em operações sem alteração real (A03)', () => {
    const state = makeBaseState();

    assert.equal(applySetBoardName(state, '   '), state);
    assert.equal(applySetBoardName(state, '  Quadro Teste  '), state);
    assert.equal(applySetBoardName(state, 'Novo Quadro').boardName, 'Novo Quadro');

    // Atualizar tarefa com valores idênticos retorna a mesma referência (no-op verdadeiro)
    assert.equal(applyUpdateTask(state, 't1', { title: '  Pendente 1  ' }), state);
    assert.equal(applyUpdateTask(state, 't1', { description: '' }), state);
    assert.equal(applyUpdateTask(state, 't1', { priority: 'media' }), state);
    assert.equal(applyUpdateTask(state, 't1', { dueDate: null }), state);
    assert.equal(applyUpdateTask(state, 't1', { tags: [] }), state);

    // Atualizar com título apenas espaços preserva o título existente -> no-op
    assert.equal(applyUpdateTask(state, 't1', { title: '   ' }), state);

    // Atualização real gera nova referência
    const updated = applyUpdateTask(state, 't1', { priority: 'urgente' });
    assert.notEqual(updated, state);
    assert.equal(updated.tasks.find((t) => t.id === 't1')?.priority, 'urgente');
  });

  it('24. buildMutationResult diferencia applied (persistido ou somente memória), noop e failed (A03)', () => {
    const appliedSaved = buildMutationResult('applied', true, null, { id: 't1' });
    assert.deepEqual(appliedSaved, {
      status: 'applied',
      changed: true,
      persisted: true,
      reason: null,
      data: { id: 't1' },
    });

    // Modo protegido (canPersist=false ou saveFailed=true): alteração não é apresentada como salva
    const appliedProtected = buildMutationResult('applied', false, null, { id: 't2' });
    assert.equal(appliedProtected.status, 'applied');
    assert.equal(appliedProtected.changed, true);
    assert.equal(appliedProtected.persisted, false);
    assert.ok(appliedProtected.reason && appliedProtected.reason.includes('apenas em memória'));

    const noopRes = buildMutationResult('noop', true, 'Nenhuma alteração realizada.');
    assert.deepEqual(noopRes, {
      status: 'noop',
      changed: false,
      persisted: false,
      reason: 'Nenhuma alteração realizada.',
    });

    const failedRes = buildMutationResult('failed', true, 'Coluna não encontrada.');
    assert.deepEqual(failedRes, {
      status: 'failed',
      changed: false,
      persisted: false,
      reason: 'Coluna não encontrada.',
    });
  });
});
