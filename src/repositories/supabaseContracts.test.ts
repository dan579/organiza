import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSeedState } from '../data/seed';
import { DEMO_USER_IDENTITY } from '../identity/userIdentity';
import { generateUuid } from '../utils/id';
import {
  BoardVersionState,
  createInitialBoardVersionState,
  describeBoardMutation,
  validateBoardMutationEnvelope,
} from './BoardMutations';
import { applyGranularMutationToState } from './localMutationAdapter';
import {
  PUBLIC_RPC_NAMES,
  RpcMutationResult,
  _RPC_CONTRACT_COMPLETE,
  buildTaskUpdateSqlPatch,
  mapCommentDtoToDomain,
  mapHistoryEventDtoToDomain,
  mapRpcMutationResultToBoardMutationResult,
  mapSqlErrorToMutationError,
  parsePgBigInt,
  safeBigIntToNumber,
  serializeBigIntParam,
} from './supabaseContracts';

describe('A06.4.4 — Contratos TypeScript alinhados às 20 migrations SQL', () => {
  it('1. enumera exatamente as 30 RPCs públicas e exclui history_append público', () => {
    assert.equal(_RPC_CONTRACT_COMPLETE, true);
    assert.equal(PUBLIC_RPC_NAMES.length, 30);
    assert.equal(new Set(PUBLIC_RPC_NAMES).size, 30);
    assert.equal((PUBLIC_RPC_NAMES as readonly string[]).includes('history_append'), false);
    assert.equal((PUBLIC_RPC_NAMES as readonly string[]).includes('checklist_reorder'), true);
    assert.equal((PUBLIC_RPC_NAMES as readonly string[]).includes('comment_list'), true);
    assert.equal((PUBLIC_RPC_NAMES as readonly string[]).includes('history_list'), true);
  });

  it('2. converte bigint PostgreSQL sem perda de precisão e falha explicitamente fora da faixa segura', () => {
    assert.equal(parsePgBigInt('65536'), 65536n);
    assert.equal(parsePgBigInt('9007199254740993'), 9007199254740993n);
    assert.equal(safeBigIntToNumber('131072'), 131072);
    assert.equal(safeBigIntToNumber(65536), 65536);
    assert.equal(serializeBigIntParam(9007199254740993n), '9007199254740993');

    assert.throws(() => safeBigIntToNumber('9007199254740992'), RangeError);
    assert.throws(() => safeBigIntToNumber('-9007199254740992'), RangeError);
    assert.throws(() => parsePgBigInt('12.34'), RangeError);
    assert.throws(() => parsePgBigInt('abc'), RangeError);
    assert.throws(() => parsePgBigInt(Number.MAX_SAFE_INTEGER + 1), RangeError);
  });

  it('3. mapeia códigos SQLSTATE ORG01–ORG06 e 42501 preservando metadados sem mascarar conflitos', () => {
    const conflict = mapSqlErrorToMutationError({
      code: 'ORG01',
      message: 'Versão divergente',
      details: JSON.stringify({
        code: 'version_conflict',
        entity: 'task',
        entityId: '11111111-1111-4111-8111-111111111111',
        expectedVersion: 2,
        actualVersion: 3,
      }),
    });
    assert.equal(conflict.code, 'version_conflict');
    assert.equal(conflict.entity, 'task');
    assert.equal(conflict.expectedVersion, 2);
    assert.equal(conflict.actualVersion, 3);

    assert.equal(mapSqlErrorToMutationError({ code: 'ORG02', message: 'rev' }).code, 'revision_conflict');
    assert.equal(mapSqlErrorToMutationError({ code: 'ORG03', message: 'val' }).code, 'validation_failed');
    assert.equal(mapSqlErrorToMutationError({ code: 'ORG04', message: 'nf' }).code, 'not_found');
    assert.equal(mapSqlErrorToMutationError({ code: 'ORG05', message: 'lim' }).code, 'limit_exceeded');
    assert.equal(mapSqlErrorToMutationError({ code: 'ORG06', message: 'del' }).code, 'account_deleting');
    assert.equal(mapSqlErrorToMutationError({ code: '42501', message: 'denied' }).code, 'unauthorized');
    assert.equal(mapSqlErrorToMutationError({ code: 'XX000', message: 'boom' }).code, 'unknown');
  });

  it('4. serializa patch de task_update com tag_ids snake_case e desserializa comentários/histórico/mutações', () => {
    const tagId = generateUuid();
    const sqlPatch = buildTaskUpdateSqlPatch(
      { title: 'Novo', description: 'Desc', priority: 'alta', dueDate: '2026-12-31' },
      [tagId]
    );
    assert.deepEqual(sqlPatch, {
      title: 'Novo',
      description: 'Desc',
      priority: 'alta',
      dueDate: '2026-12-31',
      tag_ids: [tagId],
    });

    const comment = mapCommentDtoToDomain({
      id: generateUuid(),
      taskId: generateUuid(),
      authorId: null,
      authorName: 'Conta removida',
      authorAvatar: null,
      content: 'Oi',
      createdAt: '2026-12-23T10:00:00.000Z',
      updatedAt: null,
    });
    assert.equal(comment.authorId, null);
    assert.equal(comment.authorAvatar, undefined);
    assert.equal(comment.updatedAt, undefined);

    const history = mapHistoryEventDtoToDomain({
      id: generateUuid(),
      taskId: generateUuid(),
      boardId: generateUuid(),
      actorId: generateUuid(),
      actorName: 'Alice',
      eventType: 'comment_added',
      message: 'Comentário adicionado.',
      metadata: { commentId: comment.id },
      createdAt: '2026-12-23T10:00:00.000Z',
    });
    assert.equal(history.type, 'comment_added');
    assert.equal(history.metadata?.commentId, comment.id);

    const currentVersions: BoardVersionState = {
      boardVersion: 1,
      columnVersions: { c1: 1 },
      taskVersions: { t1: 1 },
      tagVersions: { g1: 1 },
      checklistVersions: { k1: 1 },
      revision: null,
    };
    const rawResult: RpcMutationResult = {
      ok: true,
      status: 'applied',
      versions: {
        boardVersion: 2,
        columnVersions: { c1: 2 },
        taskVersions: { t1: 2 },
        tagVersions: { g1: 2 },
        checklistVersions: { k1: 2 },
      },
      revision: null,
      affectedIds: { columns: ['c1'], tasks: ['t1'], tags: ['g1'] },
      data: null,
      error: null,
    };
    const mapped = mapRpcMutationResultToBoardMutationResult(rawResult, currentVersions);
    assert.equal(mapped.ok, true);
    assert.equal(mapped.versions.tagVersions?.g1, 2);
    assert.equal(mapped.versions.checklistVersions?.k1, 2);
    assert.deepEqual(mapped.affectedIds.tags, ['g1']);
  });

  it('5. suporta checklist.reorder e conflitos otimistas expectedItemVersion / expectedTagVersion', () => {
    const seed = buildSeedState();
    const task = seed.tasks[0];
    const i1 = generateUuid();
    const i2 = generateUuid();
    const ctx = { boardId: seed.id!, actor: DEMO_USER_IDENTITY, timestamp: '2026-12-23T10:00:00.000Z' };

    assert.equal(
      describeBoardMutation({ type: 'checklist.reorder', taskId: task.id, itemId: i1, targetIndex: 0 }).requiresTransaction,
      true
    );
    assert.equal(
      validateBoardMutationEnvelope({
        command: { type: 'checklist.reorder', taskId: task.id, itemId: i1, targetIndex: -1 },
        context: ctx,
      }).ok,
      false
    );

    const v0 = createInitialBoardVersionState(seed, 'rev-1');
    const c1 = applyGranularMutationToState(seed, v0, {
      command: { type: 'checklist.create', taskId: task.id, itemId: i1, text: 'Primeiro' },
      context: ctx,
    });
    const c2 = applyGranularMutationToState(c1.nextState, c1.nextVersions, {
      command: { type: 'checklist.create', taskId: task.id, itemId: i2, text: 'Segundo' },
      context: ctx,
    });
    assert.equal(c2.ok, true);

    const reordered = applyGranularMutationToState(c2.nextState, c2.nextVersions, {
      command: { type: 'checklist.reorder', taskId: task.id, itemId: i2, targetIndex: 0 },
      context: ctx,
    });
    assert.equal(reordered.ok, true);
    const updatedList = reordered.nextState.tasks.find((t) => t.id === task.id)!.checklist;
    const idx2 = updatedList.findIndex((x) => x.id === i2);
    assert.equal(idx2, 0);

    // Conflito expectedItemVersion
    const itemConflict = applyGranularMutationToState(
      reordered.nextState,
      { ...reordered.nextVersions, checklistVersions: { [i2]: 3 } },
      {
        command: { type: 'checklist.reorder', taskId: task.id, itemId: i2, targetIndex: 1 },
        context: ctx,
        concurrency: { expectedItemVersion: 1 },
      }
    );
    assert.equal(itemConflict.ok, false);
    assert.equal(itemConflict.error?.code, 'version_conflict');
    assert.equal(itemConflict.error?.entity, 'checklist');

    // Conflito expectedTagVersion
    const tagName = seed.tags[0].name;
    const tagConflict = applyGranularMutationToState(
      reordered.nextState,
      { ...reordered.nextVersions, tagVersions: { [tagName]: 5 } },
      {
        command: { type: 'tag.delete', name: tagName },
        context: ctx,
        concurrency: { expectedTagVersion: 2 },
      }
    );
    assert.equal(tagConflict.ok, false);
    assert.equal(tagConflict.error?.code, 'version_conflict');
    assert.equal(tagConflict.error?.entity, 'tag');
  });
});
