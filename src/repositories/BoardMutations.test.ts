import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSeedState } from '../data/seed';
import { DEMO_USER_IDENTITY, UserIdentity } from '../identity/userIdentity';
import { BoardState } from '../types';
import { generateUuid } from '../utils/id';
import {
  BACKUP_STORAGE_KEY,
  CURRENT_SCHEMA_VERSION,
  STORAGE_KEY,
  StorageAdapter,
  serializeBoardState,
} from '../utils/storage';
import {
  BoardMutationEnvelope,
  createInitialBoardVersionState,
  describeBoardMutation,
  validateBoardMutationEnvelope,
} from './BoardMutations';
import { applyGranularMutationToState } from './localMutationAdapter';
import { LocalStorageRepository } from './LocalStorageRepository';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  const writes: Array<{ key: string; value: string }> = [];
  const adapter: StorageAdapter = {
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      writes.push({ key, value });
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
  return { adapter, data, writes };
}

function makeQuotaError(): Error {
  const err = new Error('QuotaExceededError');
  err.name = 'QuotaExceededError';
  return err;
}

function makeContext(boardId: string, actor: UserIdentity = DEMO_USER_IDENTITY) {
  return {
    boardId,
    actor,
    idempotencyKey: generateUuid(),
    timestamp: '2026-12-20T12:00:00.000Z',
  };
}

describe('A05.7 — Contrato de mutações granulares', () => {
  it('1. valida tipagem e rejeita envelopes/comandos inválidos em tempo de execução', () => {
    const seed = buildSeedState();
    const validEnvelope: BoardMutationEnvelope = {
      command: {
        type: 'task.create',
        taskId: generateUuid(),
        title: 'Tarefa granular',
        columnId: seed.columns[0].id,
        priority: 'alta',
      },
      context: makeContext(seed.id!),
    };
    assert.equal(validateBoardMutationEnvelope(validEnvelope).ok, true);

    const invalidEmptyTitle = validateBoardMutationEnvelope({
      command: {
        type: 'task.create',
        taskId: generateUuid(),
        title: '   ',
        columnId: seed.columns[0].id,
      },
      context: makeContext(seed.id!),
    });
    assert.equal(invalidEmptyTitle.ok, false);
    if (!invalidEmptyTitle.ok) {
      assert.equal(invalidEmptyTitle.error.code, 'validation_failed');
    }

    const invalidBoardId = validateBoardMutationEnvelope({
      command: { type: 'board.update_name', boardName: 'Novo nome' },
      context: { ...makeContext(seed.id!), boardId: '' },
    });
    assert.equal(invalidBoardId.ok, false);

    const invalidMoveIdx = validateBoardMutationEnvelope({
      command: {
        type: 'task.reorder',
        taskId: seed.tasks[0].id,
        columnId: seed.columns[0].id,
        targetIndex: -1,
      },
      context: makeContext(seed.id!),
    });
    assert.equal(invalidMoveIdx.ok, false);

    const invalidDeleteStrategy = validateBoardMutationEnvelope({
      command: {
        type: 'column.delete',
        columnId: seed.columns[0].id,
        strategy: { action: 'move', targetColumnId: '   ' },
      },
      context: makeContext(seed.id!),
    });
    assert.equal(invalidDeleteStrategy.ok, false);
  });

  it('2. executa mutações granulares sem alterar referências de entidades não relacionadas', () => {
    const seed = buildSeedState();
    const versions = createInitialBoardVersionState(seed, 'rev-1');
    const targetTask = seed.tasks[0];
    const untouchedTask = seed.tasks[1];
    const untouchedCol = seed.columns[1];

    const res = applyGranularMutationToState(seed, versions, {
      command: {
        type: 'task.update',
        taskId: targetTask.id,
        patch: { title: 'Título atualizado granularmente' },
      },
      context: makeContext(seed.id!),
      concurrency: { expectedTaskVersion: 1 },
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 'applied');
    assert.deepEqual(res.affectedIds.tasks, [targetTask.id]);
    assert.equal(res.affectedIds.columns.length, 0);
    assert.equal(res.nextVersions.taskVersions[targetTask.id], 2);
    assert.equal(res.nextVersions.taskVersions[untouchedTask.id], 1);
    assert.equal(res.nextVersions.boardVersion, 1);

    // Garantia de imutabilidade estrutural: entidades não relacionadas preservam a mesma referência
    const sameUntouchedTask = res.nextState.tasks.find((t) => t.id === untouchedTask.id);
    const sameUntouchedCol = res.nextState.columns.find((c) => c.id === untouchedCol.id);
    assert.equal(sameUntouchedTask, untouchedTask);
    assert.equal(sameUntouchedCol, untouchedCol);

    // Atualização granular de coluna (sem tocar tarefas nem outras colunas)
    const colRes = applyGranularMutationToState(res.nextState, res.nextVersions, {
      command: {
        type: 'column.update',
        columnId: seed.columns[0].id,
        patch: { accentColor: '#8B5CF6', isCollapsed: true },
      },
      context: makeContext(seed.id!),
      concurrency: { expectedColumnVersion: 1 },
    });
    assert.equal(colRes.ok, true);
    assert.deepEqual(colRes.affectedIds.columns, [seed.columns[0].id]);
    assert.equal(colRes.affectedIds.tasks.length, 0);
    assert.equal(colRes.nextVersions.columnVersions[seed.columns[0].id], 2);
    assert.equal(colRes.nextVersions.columnVersions[untouchedCol.id], 1);

    // Associação e remoção granular de etiqueta em tarefa específica
    const attachRes = applyGranularMutationToState(colRes.nextState, colRes.nextVersions, {
      command: {
        type: 'tag.attach_to_task',
        taskId: targetTask.id,
        tagName: 'NovaTagGranular',
        color: '#0EA5E9',
      },
      context: makeContext(seed.id!),
    });
    assert.equal(attachRes.ok, true);
    assert.ok(attachRes.nextState.tags.some((t) => t.name === 'NovaTagGranular'));
    assert.ok(
      attachRes.nextState.tasks
        .find((t) => t.id === targetTask.id)!
        .tags.includes('NovaTagGranular')
    );

    const detachRes = applyGranularMutationToState(attachRes.nextState, attachRes.nextVersions, {
      command: {
        type: 'tag.detach_from_task',
        taskId: targetTask.id,
        tagName: 'NovaTagGranular',
      },
      context: makeContext(seed.id!),
    });
    assert.equal(detachRes.ok, true);
    assert.ok(detachRes.nextState.tags.some((t) => t.name === 'NovaTagGranular'));
    assert.equal(
      detachRes.nextState.tasks
        .find((t) => t.id === targetTask.id)!
        .tags.includes('NovaTagGranular'),
      false
    );
  });

  it('3. detecta e rejeita conflitos de versão (board, coluna origem/destino, tarefa e revision)', () => {
    const seed = buildSeedState();
    const versions = createInitialBoardVersionState(seed, 'rev-atual');
    versions.boardVersion = 3;
    versions.columnVersions[seed.columns[0].id] = 4;
    versions.columnVersions[seed.columns[1].id] = 5;
    versions.taskVersions[seed.tasks[0].id] = 2;

    const boardConflict = applyGranularMutationToState(seed, versions, {
      command: { type: 'board.update_name', boardName: 'Outro' },
      context: makeContext(seed.id!),
      concurrency: { expectedBoardVersion: 2 },
    });
    assert.equal(boardConflict.ok, false);
    assert.equal(boardConflict.error?.code, 'version_conflict');
    assert.equal(boardConflict.error?.expectedVersion, 2);
    assert.equal(boardConflict.error?.actualVersion, 3);

    const taskConflict = applyGranularMutationToState(seed, versions, {
      command: {
        type: 'task.update',
        taskId: seed.tasks[0].id,
        patch: { priority: 'urgente' },
      },
      context: makeContext(seed.id!),
      concurrency: { expectedTaskVersion: 1 },
    });
    assert.equal(taskConflict.ok, false);
    assert.equal(taskConflict.error?.code, 'version_conflict');
    assert.equal(taskConflict.error?.entity, 'task');

    const colConflict = applyGranularMutationToState(seed, versions, {
      command: {
        type: 'task.move',
        taskId: seed.tasks[0].id,
        targetColumnId: seed.columns[1].id,
      },
      context: makeContext(seed.id!),
      concurrency: {
        expectedColumnVersion: 4,
        expectedTargetColumnVersion: 1,
      },
    });
    assert.equal(colConflict.ok, false);
    assert.equal(colConflict.error?.code, 'version_conflict');
    assert.equal(colConflict.error?.entityId, seed.columns[1].id);

    const revConflict = applyGranularMutationToState(seed, versions, {
      command: { type: 'board.update_name', boardName: 'Outro' },
      context: makeContext(seed.id!),
      concurrency: { expectedRevision: 'rev-antiga' },
    });
    assert.equal(revConflict.ok, false);
    assert.equal(revConflict.error?.code, 'revision_conflict');
  });

  it('4. executa movimentação entre colunas e reordenação mantendo posições contíguas', () => {
    const seed = buildSeedState();
    const col0 = seed.columns[0].id;
    const col1 = seed.columns[1].id;
    const colDone = seed.columns.find((c) => c.isCompletion)!.id;
    const col0Tasks = seed.tasks
      .filter((t) => !t.isArchived && t.columnId === col0)
      .sort((a, b) => a.position - b.position);
    assert.ok(col0Tasks.length >= 2);

    const versions = createInitialBoardVersionState(seed, 'rev-1');

    // Reordena dentro da mesma coluna
    const reordered = applyGranularMutationToState(seed, versions, {
      command: {
        type: 'task.reorder',
        taskId: col0Tasks[1].id,
        columnId: col0,
        targetIndex: 0,
      },
      context: makeContext(seed.id!),
      concurrency: { expectedColumnVersion: 1, expectedTaskVersion: 1 },
    });
    assert.equal(reordered.ok, true);
    const updatedCol0 = reordered.nextState.tasks
      .filter((t) => !t.isArchived && t.columnId === col0)
      .sort((a, b) => a.position - b.position);
    assert.equal(updatedCol0[0].id, col0Tasks[1].id);
    assert.deepEqual(
      updatedCol0.map((t) => t.position),
      updatedCol0.map((_, i) => i)
    );

    // Move para coluna diferente (e impede task.reorder entre colunas distintas)
    const wrongReorder = applyGranularMutationToState(reordered.nextState, reordered.nextVersions, {
      command: {
        type: 'task.reorder',
        taskId: col0Tasks[1].id,
        columnId: col1,
        targetIndex: 0,
      },
      context: makeContext(seed.id!),
    });
    assert.equal(wrongReorder.ok, false);
    assert.equal(wrongReorder.error?.code, 'validation_failed');

    const moved = applyGranularMutationToState(reordered.nextState, reordered.nextVersions, {
      command: {
        type: 'task.move',
        taskId: col0Tasks[1].id,
        targetColumnId: colDone,
        targetIndex: 0,
      },
      context: makeContext(seed.id!),
      concurrency: {
        expectedColumnVersion: reordered.nextVersions.columnVersions[col0],
        expectedTargetColumnVersion: reordered.nextVersions.columnVersions[colDone],
      },
    });
    assert.equal(moved.ok, true);
    const movedTask = moved.nextState.tasks.find((t) => t.id === col0Tasks[1].id)!;
    assert.equal(movedTask.columnId, colDone);
    assert.ok(movedTask.completedAt);
    assert.ok(moved.nextVersions.columnVersions[col0] > reordered.nextVersions.columnVersions[col0]);
    assert.ok(moved.nextVersions.columnVersions[colDone] > reordered.nextVersions.columnVersions[colDone]);
  });

  it('5. classifica corretamente operações compostas que exigem execução atômica', () => {
    const atomicCommands = [
      describeBoardMutation({ type: 'task.move', taskId: 'a', targetColumnId: 'b' }),
      describeBoardMutation({ type: 'task.reorder', taskId: 'a', columnId: 'b', targetIndex: 0 }),
      describeBoardMutation({ type: 'column.reorder', sourceColumnId: 'a', targetColumnId: 'b' }),
      describeBoardMutation({ type: 'column.set_completion', columnId: 'a' }),
      describeBoardMutation({
        type: 'column.delete',
        columnId: 'a',
        strategy: { action: 'archive' },
      }),
      describeBoardMutation({ type: 'tag.update', currentName: 'a', nextName: 'b' }),
      describeBoardMutation({ type: 'tag.delete', name: 'a' }),
      describeBoardMutation({ type: 'task.duplicate', sourceTaskId: 'a', newTaskId: 'b' }),
    ];

    for (const desc of atomicCommands) {
      assert.equal(desc.atomicity, 'atomic_multi_record');
      assert.equal(desc.requiresTransaction, true);
    }

    const singleCommands = [
      describeBoardMutation({ type: 'board.update_name', boardName: 'Novo' }),
      describeBoardMutation({ type: 'column.update', columnId: 'a', patch: { title: 'B' } }),
      describeBoardMutation({ type: 'tag.create', name: 'Nova' }),
      describeBoardMutation({
        type: 'history.append',
        taskId: 'a',
        eventId: 'e',
        eventType: 'unknown',
        message: 'Nota',
      }),
    ];

    for (const desc of singleCommands) {
      assert.equal(desc.atomicity, 'single');
      assert.equal(desc.requiresTransaction, false);
    }
  });

  it('6. mantém compatibilidade total com LocalStorageRepository (ciclo de comandos, noop e recarga)', async () => {
    const seed = buildSeedState();
    const initialRaw = serializeBoardState(seed);
    const { adapter, writes } = createMemoryStorage({ [STORAGE_KEY]: initialRaw });
    const repo = new LocalStorageRepository({ storage: adapter });

    assert.equal(repo.capabilities.supportsGranularMutations, true);
    const loaded = await repo.load();
    assert.equal(loaded.status, 'ok');

    const newTaskId = generateUuid();
    const newItemId = generateUuid();
    const newCommentId = generateUuid();
    const newEventId = generateUuid();

    const created = await repo.applyMutation({
      command: {
        type: 'task.create',
        taskId: newTaskId,
        title: 'Criada via comando granular',
        columnId: seed.columns[0].id,
        priority: 'alta',
      },
      context: makeContext(seed.id!),
      concurrency: { expectedRevision: loaded.revision },
    });
    assert.equal(created.ok, true);
    assert.equal(created.status, 'applied');
    assert.ok(created.revision);

    // Retry idempotente com o mesmo taskId -> noop sem escrita extra
    const writesAfterCreate = writes.length;
    const retry = await repo.applyMutation({
      command: {
        type: 'task.create',
        taskId: newTaskId,
        title: 'Criada via comando granular',
        columnId: seed.columns[0].id,
      },
      context: makeContext(seed.id!),
    });
    assert.equal(retry.ok, true);
    assert.equal(retry.status, 'noop');
    assert.equal(writes.length, writesAfterCreate);

    // Checklist, comentário e histórico granulares
    const ckRes = await repo.applyMutation({
      command: {
        type: 'checklist.create',
        taskId: newTaskId,
        itemId: newItemId,
        text: 'Validar contrato',
      },
      context: makeContext(seed.id!),
    });
    assert.equal(ckRes.ok, true);

    const cmRes = await repo.applyMutation({
      command: {
        type: 'comment.create',
        taskId: newTaskId,
        commentId: newCommentId,
        content: 'Comentário granular salvo.',
      },
      context: makeContext(seed.id!),
    });
    assert.equal(cmRes.ok, true);

    const hsRes = await repo.applyMutation({
      command: {
        type: 'history.append',
        taskId: newTaskId,
        eventId: newEventId,
        eventType: 'unknown',
        message: 'Evento de auditoria granular.',
      },
      context: makeContext(seed.id!),
    });
    assert.equal(hsRes.ok, true);

    // Nova instância reidrata tudo intacto
    const reloaded = await new LocalStorageRepository({ storage: adapter }).load();
    const savedTask = reloaded.state.tasks.find((t) => t.id === newTaskId)!;
    assert.equal(savedTask.title, 'Criada via comando granular');
    assert.equal(savedTask.checklist[0].id, newItemId);
    assert.equal(savedTask.comments[0].id, newCommentId);
    assert.ok(savedTask.history.some((ev) => ev.id === newEventId));
  });

  it('7. preserva backup, recuperação e exportação ao operar com mutações granulares', async () => {
    const seed = buildSeedState();
    const { schemaVersion: _omit, ...legacy } = seed;
    const legacyRaw = JSON.stringify(legacy);
    const { adapter, data } = createMemoryStorage({ [STORAGE_KEY]: legacyRaw });
    const repo = new LocalStorageRepository({ storage: adapter });

    // Antes de load(), applyMutation recusa para não pular o backup pré-migração
    const blocked = await repo.applyMutation({
      command: { type: 'board.update_name', boardName: 'Bloqueado' },
      context: makeContext(seed.id!),
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error?.code, 'persistence_failed');
    assert.equal(data.get(STORAGE_KEY), legacyRaw);

    // Após load(), backup foi criado; concluir persistência da migração libera mutações granulares
    const loaded = await repo.load();
    assert.equal(loaded.backupAvailable, true);
    assert.equal(JSON.parse(data.get(BACKUP_STORAGE_KEY) || '{}').raw, legacyRaw);
    const savedMigrated = await repo.save(loaded.state, { expectedRevision: loaded.revision });
    assert.equal(savedMigrated.ok, true);

    const mutated = await repo.applyMutation({
      command: { type: 'board.update_name', boardName: 'Quadro Pós-Migração' },
      context: makeContext(loaded.state.id!),
    });
    assert.equal(mutated.ok, true);

    const after = await repo.load();
    const exported = repo.exportPayload(after.state);
    assert.equal(exported.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(exported.boardName, 'Quadro Pós-Migração');
  });

  it('8. traduz falhas de persistência (QuotaExceededError e storage indisponível)', async () => {
    const seed = buildSeedState();
    const raw = serializeBoardState(seed);
    const quotaStorage: StorageAdapter = {
      getItem: (key) => (key === STORAGE_KEY ? raw : null),
      setItem: () => {
        throw makeQuotaError();
      },
    };
    const quotaRepo = new LocalStorageRepository({ storage: quotaStorage });
    await quotaRepo.load();

    const quotaRes = await quotaRepo.applyMutation({
      command: { type: 'board.update_name', boardName: 'Sem espaço' },
      context: makeContext(seed.id!),
    });
    assert.equal(quotaRes.ok, false);
    assert.equal(quotaRes.status, 'failed');
    assert.equal(quotaRes.error?.code, 'quota_exceeded');

    const unavailableRepo = new LocalStorageRepository({ storage: null });
    const unavailRes = await unavailableRepo.applyMutation({
      command: { type: 'board.update_name', boardName: 'Indisponível' },
      context: makeContext(seed.id!),
    });
    assert.equal(unavailRes.ok, false);
    assert.equal(unavailRes.error?.code, 'unavailable');
  });

  it('9. garante identidade do ator e isolamento entre usuários', async () => {
    const owner: UserIdentity = {
      id: 'user-owner-1',
      name: 'Ana Silva',
      isDemo: false,
    };
    const intruder: UserIdentity = {
      id: 'user-intruder-2',
      name: 'Outro Usuário',
      isDemo: false,
    };

    const seed = buildSeedState({ actor: owner });
    const { adapter } = createMemoryStorage({ [STORAGE_KEY]: serializeBoardState(seed) });
    const repo = new LocalStorageRepository({
      storage: adapter,
      ownerUserId: owner.id,
    });
    await repo.load();

    const denied = await repo.applyMutation({
      command: { type: 'board.update_name', boardName: 'Invasão' },
      context: makeContext(seed.id!, intruder),
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.error?.code, 'unauthorized');

    const commentId = generateUuid();
    const allowed = await repo.applyMutation({
      command: {
        type: 'comment.create',
        taskId: seed.tasks[0].id,
        commentId,
        content: 'Comentário autorizado',
      },
      context: makeContext(seed.id!, owner),
    });
    assert.equal(allowed.ok, true);

    const reloaded = await repo.load();
    const comment = reloaded.state.tasks[0].comments.find((c) => c.id === commentId)!;
    assert.equal(comment.authorName, 'Ana Silva');
  });

  it('10. não causa regressão nas operações de checklist, comentário, exclusão e arquivamento via comandos', () => {
    const seed = buildSeedState();
    const task = seed.tasks[0];
    const col0 = seed.columns[0];
    const versions = createInitialBoardVersionState(seed, 'rev-1');

    const ckId = generateUuid();
    const s1 = applyGranularMutationToState(seed, versions, {
      command: { type: 'checklist.create', taskId: task.id, itemId: ckId, text: 'Item 1' },
      context: makeContext(seed.id!),
    });
    assert.equal(s1.ok, true);

    const s2 = applyGranularMutationToState(s1.nextState, s1.nextVersions, {
      command: {
        type: 'checklist.update',
        taskId: task.id,
        itemId: ckId,
        patch: { text: 'Item 1 editado', completed: true },
      },
      context: makeContext(seed.id!),
    });
    assert.equal(s2.ok, true);
    const updatedItem = s2.nextState.tasks
      .find((t) => t.id === task.id)!
      .checklist.find((i) => i.id === ckId)!;
    assert.equal(updatedItem.text, 'Item 1 editado');
    assert.equal(updatedItem.completed, true);

    const s3 = applyGranularMutationToState(s2.nextState, s2.nextVersions, {
      command: { type: 'task.archive', taskId: task.id },
      context: makeContext(seed.id!),
    });
    assert.equal(s3.ok, true);
    assert.equal(s3.nextState.tasks.find((t) => t.id === task.id)!.isArchived, true);

    const s4 = applyGranularMutationToState(s3.nextState, s3.nextVersions, {
      command: { type: 'task.restore', taskId: task.id },
      context: makeContext(seed.id!),
    });
    assert.equal(s4.ok, true);
    assert.equal(s4.nextState.tasks.find((t) => t.id === task.id)!.isArchived, false);

    const s5 = applyGranularMutationToState(s4.nextState, s4.nextVersions, {
      command: { type: 'checklist.delete', taskId: task.id, itemId: ckId },
      context: makeContext(seed.id!),
    });
    assert.equal(s5.ok, true);
    assert.equal(
      s5.nextState.tasks.find((t) => t.id === task.id)!.checklist.some((i) => i.id === ckId),
      false
    );

    const s6 = applyGranularMutationToState(s5.nextState, s5.nextVersions, {
      command: {
        type: 'column.delete',
        columnId: col0.id,
        strategy: { action: 'move', targetColumnId: seed.columns[1].id },
      },
      context: makeContext(seed.id!),
    });
    assert.equal(s6.ok, true);
    assert.equal(s6.nextState.columns.some((c) => c.id === col0.id), false);
    assert.equal(
      s6.nextState.tasks.some((t) => t.columnId === col0.id),
      false
    );
  });

  it('11. valida dueDate real, checa expectedColumnVersion em archive/restore/delete/duplicate e limpa versões obsoletas', async () => {
    const seed = buildSeedState();

    // dueDate inválida deve ser rejeitada em task.create e task.update
    const badCreateDate = validateBoardMutationEnvelope({
      command: {
        type: 'task.create',
        taskId: generateUuid(),
        title: 'Data inválida',
        columnId: seed.columns[0].id,
        dueDate: '2026-02-31',
      },
      context: makeContext(seed.id!),
    });
    assert.equal(badCreateDate.ok, false);
    if (!badCreateDate.ok) assert.equal(badCreateDate.error.code, 'validation_failed');

    const badUpdateDate = validateBoardMutationEnvelope({
      command: {
        type: 'task.update',
        taskId: seed.tasks[0].id,
        patch: { dueDate: '31/12/2026' },
      },
      context: makeContext(seed.id!),
    });
    assert.equal(badUpdateDate.ok, false);

    // Data válida e null continuam aceitos
    const validUpdateDate = validateBoardMutationEnvelope({
      command: {
        type: 'task.update',
        taskId: seed.tasks[0].id,
        patch: { dueDate: '2026-12-31' },
      },
      context: makeContext(seed.id!),
    });
    assert.equal(validUpdateDate.ok, true);

    // expectedColumnVersion deve ser checado em task.archive, task.restore, task.delete e task.duplicate
    const versions = createInitialBoardVersionState(seed, 'rev-1');
    const colId = seed.tasks[0].columnId;
    versions.columnVersions[colId] = 7;

    for (const cmd of [
      { type: 'task.archive' as const, taskId: seed.tasks[0].id },
      { type: 'task.restore' as const, taskId: seed.tasks[0].id },
      { type: 'task.delete' as const, taskId: seed.tasks[0].id },
      { type: 'task.duplicate' as const, sourceTaskId: seed.tasks[0].id, newTaskId: generateUuid() },
    ]) {
      const conflict = applyGranularMutationToState(seed, versions, {
        command: cmd,
        context: makeContext(seed.id!),
        concurrency: { expectedColumnVersion: 1 },
      });
      assert.equal(conflict.ok, false);
      assert.equal(conflict.error?.code, 'version_conflict');
      assert.equal(conflict.error?.entityId, colId);
    }

    // syncVersionState via save() deve remover chaves de tarefas/colunas excluídas
    const { adapter } = createMemoryStorage({ [STORAGE_KEY]: serializeBoardState(seed) });
    const repo = new LocalStorageRepository({ storage: adapter });
    await repo.load();
    const removedTaskId = seed.tasks[0].id;
    assert.equal(repo.getVersionState().taskVersions[removedTaskId], 1);

    const withoutTask: BoardState = {
      ...seed,
      tasks: seed.tasks.filter((t) => t.id !== removedTaskId),
    };
    await repo.save(withoutTask);
    assert.equal(repo.getVersionState().taskVersions[removedTaskId], undefined);
  });
});
