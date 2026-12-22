import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSeedState } from '../data/seed';
import { createBoardPersistenceController } from '../hooks/boardPersistenceController';
import { DEMO_USER_IDENTITY, UserActorInfo } from '../identity/userIdentity';
import {
  LocalStorageRepository,
  StorageEventLike,
  StorageEventTargetLike,
} from '../repositories/LocalStorageRepository';
import { ExternalBoardChangeEvent } from '../repositories/BoardRepository';
import { BoardState } from '../types';
import {
  applyAddComment,
  applyUpdateTask,
  buildCreatedTask,
} from './boardOps';
import { createId } from './date';
import {
  createEntityId,
  generateUuid,
  isValidUuid,
  migrateBoardIdsToUuid,
} from './id';
import {
  BACKUP_STORAGE_KEY,
  CURRENT_SCHEMA_VERSION,
  STORAGE_KEY,
  StorageAdapter,
} from './storage';

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

function createFakeEventTarget() {
  const listeners = new Set<(event: StorageEventLike) => void>();
  const target: StorageEventTargetLike = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  return {
    target,
    emit: (event: StorageEventLike) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function makeLegacyBoardState(): BoardState {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    boardName: 'Quadro Legado',
    columns: [
      {
        id: 'col_todo',
        title: 'A fazer',
        position: 0,
        isCompletion: false,
        isCollapsed: false,
        accentColor: '#64748B',
      },
      {
        id: 'col_done',
        title: 'Concluído',
        position: 1,
        isCompletion: true,
        isCollapsed: false,
        accentColor: '#10B981',
      },
    ],
    tasks: [
      {
        id: 'task_1',
        title: 'Preparar migração',
        description: 'Converter IDs legados sem perder referências.',
        columnId: 'col_todo',
        position: 0,
        priority: 'alta',
        tags: ['Dados'],
        dueDate: '2026-12-30',
        checklist: [
          {
            id: 'ck_1',
            text: 'Auditar colunas',
            completed: true,
            createdAt: '2026-01-01T10:00:00.000Z',
          },
        ],
        comments: [
          {
            id: 'cm_1',
            authorName: 'Mariana Costa',
            content: 'Comentário original preservado.',
            createdAt: '2026-01-01T11:00:00.000Z',
          },
        ],
        history: [
          {
            id: 'hs_1',
            type: 'created',
            message: 'Tarefa criada na coluna "A fazer".',
            actorName: 'Mariana Costa',
            createdAt: '2026-01-01T10:00:00.000Z',
          },
        ],
        createdAt: '2026-01-01T10:00:00.000Z',
        updatedAt: '2026-01-01T11:00:00.000Z',
        completedAt: null,
        isArchived: false,
      },
      {
        id: 'task_2',
        title: 'Validar conclusão',
        description: 'Garantir vínculo com coluna de conclusão.',
        columnId: 'col_done',
        position: 0,
        priority: 'media',
        tags: [],
        dueDate: null,
        checklist: [],
        comments: [],
        history: [
          {
            id: 'hs_2',
            type: 'created',
            message: 'Tarefa criada na coluna "Concluído".',
            actorName: 'Mariana Costa',
            createdAt: '2026-01-02T10:00:00.000Z',
          },
        ],
        createdAt: '2026-01-02T10:00:00.000Z',
        updatedAt: '2026-01-02T10:00:00.000Z',
        completedAt: '2026-01-02T12:00:00.000Z',
        isArchived: false,
      },
    ],
    tags: [{ name: 'Dados', color: '#2563EB' }],
  };
}

function collectAllBoardIds(state: BoardState): string[] {
  const ids: string[] = [];
  if (state.id) ids.push(state.id);
  for (const col of state.columns) ids.push(col.id);
  for (const task of state.tasks) {
    ids.push(task.id);
    for (const item of task.checklist) ids.push(item.id);
    for (const cm of task.comments) ids.push(cm.id);
    for (const ev of task.history) ids.push(ev.id);
  }
  return ids;
}

describe('A05.6 — Identidade e identificadores UUID', () => {
  it('1. gera UUID v4 válido via generateUuid, createEntityId e createId', () => {
    const samples = [
      generateUuid(),
      createEntityId('task'),
      createId('col'),
      createId('cm'),
      createId('ck'),
      createId('hs'),
      createId('toast'),
    ];

    for (const id of samples) {
      assert.match(id, UUID_V4_REGEX);
      assert.equal(isValidUuid(id), true);
      assert.equal(id.length, 36);
    }

    assert.equal(isValidUuid('col_todo'), false);
    assert.equal(isValidUuid('task_12345'), false);
    assert.equal(isValidUuid(''), false);
  });

  it('2. garante unicidade em geração em lote (500 UUIDs)', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 500; i++) {
      generated.add(generateUuid());
    }
    assert.equal(generated.size, 500);
  });

  it('3. migra registros legados não-UUID sem perda de dados', () => {
    const legacy = makeLegacyBoardState();
    const res = migrateBoardIdsToUuid(legacy);

    assert.equal(res.migrated, true);
    assert.ok(res.state.id && isValidUuid(res.state.id));
    assert.equal(res.state.boardName, legacy.boardName);
    assert.equal(res.state.columns.length, 2);
    assert.equal(res.state.tasks.length, 2);
    assert.deepEqual(res.state.tags, legacy.tags);

    const task1 = res.state.tasks[0];
    assert.equal(task1.title, 'Preparar migração');
    assert.equal(task1.description, 'Converter IDs legados sem perder referências.');
    assert.equal(task1.priority, 'alta');
    assert.equal(task1.dueDate, '2026-12-30');
    assert.equal(task1.checklist.length, 1);
    assert.equal(task1.checklist[0].text, 'Auditar colunas');
    assert.equal(task1.checklist[0].completed, true);
    assert.equal(task1.comments.length, 1);
    assert.equal(task1.comments[0].content, 'Comentário original preservado.');
    assert.equal(task1.history.length, 1);
    assert.equal(task1.history[0].message, 'Tarefa criada na coluna "A fazer".');

    const allIds = collectAllBoardIds(res.state);
    assert.equal(new Set(allIds).size, allIds.length);
    for (const id of allIds) {
      assert.match(id, UUID_V4_REGEX);
    }
  });

  it('4. é idempotente e preserva UUIDs válidos já existentes', () => {
    const legacy = makeLegacyBoardState();
    const first = migrateBoardIdsToUuid(legacy);
    assert.equal(first.migrated, true);

    const second = migrateBoardIdsToUuid(first.state);
    assert.equal(second.migrated, false);
    assert.equal(second.state, first.state);
    assert.deepEqual(second.idMap, {});

    // Mistura: coluna já com UUID válido e tarefa legada não-UUID
    const existingColUuid = generateUuid();
    const existingTaskUuid = generateUuid();
    const mixed: BoardState = {
      ...legacy,
      id: generateUuid(),
      columns: [
        { ...legacy.columns[0], id: existingColUuid },
        { ...legacy.columns[1], id: 'col_done' },
      ],
      tasks: [
        {
          ...legacy.tasks[0],
          id: existingTaskUuid,
          columnId: existingColUuid,
          checklist: [{ ...legacy.tasks[0].checklist[0], id: generateUuid() }],
          comments: [{ ...legacy.tasks[0].comments[0], id: generateUuid() }],
          history: [{ ...legacy.tasks[0].history[0], id: generateUuid() }],
        },
        { ...legacy.tasks[1], id: 'task_2', columnId: 'col_done' },
      ],
    };

    const migratedMixed = migrateBoardIdsToUuid(mixed);
    assert.equal(migratedMixed.migrated, true);
    assert.equal(migratedMixed.state.id, mixed.id);
    assert.equal(migratedMixed.state.columns[0].id, existingColUuid);
    assert.equal(migratedMixed.state.tasks[0].id, existingTaskUuid);
    assert.equal(migratedMixed.state.tasks[0].columnId, existingColUuid);
    assert.equal(isValidUuid(migratedMixed.state.columns[1].id), true);
    assert.notEqual(migratedMixed.state.columns[1].id, 'col_done');
    assert.equal(migratedMixed.state.tasks[1].columnId, migratedMixed.state.columns[1].id);
  });

  it('5. preserva referências entre entidades e resolve colisões de IDs duplicados', () => {
    const legacy = makeLegacyBoardState();
    // Força colisão entre duas tarefas com o mesmo UUID válido
    const sharedUuid = generateUuid();
    const withDuplicate: BoardState = {
      ...legacy,
      tasks: [
        { ...legacy.tasks[0], id: sharedUuid },
        { ...legacy.tasks[1], id: sharedUuid },
      ],
    };

    const res = migrateBoardIdsToUuid(withDuplicate);
    assert.equal(res.migrated, true);

    const [colTodo, colDone] = res.state.columns;
    const [task1, task2] = res.state.tasks;

    assert.equal(task1.columnId, colTodo.id);
    assert.equal(task2.columnId, colDone.id);
    assert.equal(res.idMap['col_todo'], colTodo.id);
    assert.equal(res.idMap['col_done'], colDone.id);
    assert.notEqual(task1.id, task2.id);
    assert.equal(isValidUuid(task1.id), true);
    assert.equal(isValidUuid(task2.id), true);
  });

  it('6. mantém seed de demonstração compatível com UUIDs únicos por execução', () => {
    const seedA = buildSeedState();
    const seedB = buildSeedState();

    assert.ok(seedA.id && isValidUuid(seedA.id));
    assert.ok(seedB.id && isValidUuid(seedB.id));
    assert.equal(seedA.columns.length, 4);
    assert.ok(seedA.tasks.length >= 10);

    const idsA = collectAllBoardIds(seedA);
    const idsB = collectAllBoardIds(seedB);

    assert.equal(new Set(idsA).size, idsA.length);
    assert.equal(new Set(idsB).size, idsB.length);
    for (const id of idsA) {
      assert.match(id, UUID_V4_REGEX);
    }

    const colIdsA = new Set(seedA.columns.map((c) => c.id));
    for (const task of seedA.tasks) {
      assert.equal(colIdsA.has(task.columnId), true);
    }

    // Duas chamadas não compartilham os mesmos IDs estáticos
    const setA = new Set(idsA);
    const overlap = idsB.filter((id) => setA.has(id));
    assert.equal(overlap.length, 0);
  });

  it('7. separa identidade do usuário das regras puras de negócio', () => {
    const customActor: UserActorInfo = {
      name: 'Carlos Eduardo',
      avatar: 'https://example.com/carlos.png',
    };

    const seed = buildSeedState({ actor: customActor });
    assert.equal(seed.tasks[0].history[0].actorName, 'Carlos Eduardo');
    const firstComment = seed.tasks.flatMap((t) => t.comments)[0];
    assert.equal(firstComment.authorName, 'Carlos Eduardo');
    assert.equal(firstComment.authorAvatar, 'https://example.com/carlos.png');

    const created = buildCreatedTask(
      seed,
      { title: 'Nova tarefa com ator injetado', columnId: seed.columns[0].id },
      { actor: customActor }
    );
    assert.ok(created);
    assert.equal(isValidUuid(created.id), true);
    assert.equal(created.history[0].actorName, 'Carlos Eduardo');

    const withTask: BoardState = { ...seed, tasks: [...seed.tasks, created] };
    const withComment = applyAddComment(withTask, created.id, 'Teste de autoria', {
      actor: customActor,
    });
    const updatedTask = withComment.tasks.find((t) => t.id === created.id)!;
    assert.equal(updatedTask.comments[0].authorName, 'Carlos Eduardo');
    assert.equal(updatedTask.comments[0].authorAvatar, 'https://example.com/carlos.png');
    assert.equal(
      updatedTask.history[updatedTask.history.length - 1].actorName,
      'Carlos Eduardo'
    );

    const updatedDefault = applyUpdateTask(withComment, created.id, {
      title: 'Título atualizado sem ator explícito',
    });
    const taskDefault = updatedDefault.tasks.find((t) => t.id === created.id)!;
    assert.equal(
      taskDefault.history[taskDefault.history.length - 1].actorName,
      DEMO_USER_IDENTITY.name
    );
  });

  it('8. persiste, faz backup pré-migração e reidrata UUIDs sem remigrar após recarga', async () => {
    const legacy = makeLegacyBoardState();
    const legacyRaw = JSON.stringify(legacy);
    const { adapter, data, writes } = createMemoryStorage({ [STORAGE_KEY]: legacyRaw });
    const repo1 = new LocalStorageRepository({ storage: adapter });

    // peekSync é puro e detecta migração pendente com proteção de backup
    const peek = repo1.peekSync();
    assert.equal(peek.result.status, 'migrated');
    assert.equal(peek.result.canPersist, false);
    assert.equal(peek.result.shouldPersistAfterLoad, true);
    assert.equal(peek.hasPendingSideEffects, true);
    assert.equal(writes.length, 0);

    // Controlador executa hidratação (cria backup -> grava estado migrado)
    const controller = createBoardPersistenceController({ repository: repo1 });
    const unmount = controller.mount(() => {});
    await controller.ensureHydrated();
    await controller.waitForIdle();
    unmount();

    const backup = JSON.parse(data.get(BACKUP_STORAGE_KEY) || '{}');
    assert.equal(backup.reason, 'pre-migration');
    assert.equal(backup.raw, legacyRaw);

    const persistedAfterMigration = JSON.parse(data.get(STORAGE_KEY) || '{}') as BoardState;
    assert.ok(persistedAfterMigration.id && isValidUuid(persistedAfterMigration.id));
    assert.equal(persistedAfterMigration.tasks.length, 2);
    const persistedIds = collectAllBoardIds(persistedAfterMigration);
    for (const id of persistedIds) {
      assert.match(id, UUID_V4_REGEX);
    }

    // Nova instância (simula recarregamento da página): sem nova migração nem escritas extras
    const writesBeforeReload = writes.length;
    const fakeTarget = createFakeEventTarget();
    const repo2 = new LocalStorageRepository({
      storage: adapter,
      eventTarget: fakeTarget.target,
    });
    const reloaded = await repo2.load();

    assert.equal(reloaded.status, 'ok');
    assert.equal(reloaded.canPersist, true);
    assert.equal(reloaded.shouldPersistAfterLoad, false);
    assert.equal(writes.length, writesBeforeReload);
    assert.equal(reloaded.state.id, persistedAfterMigration.id);
    assert.deepEqual(
      reloaded.state.columns.map((c) => c.id),
      persistedAfterMigration.columns.map((c) => c.id)
    );
    assert.equal(reloaded.state.tasks[0].columnId, reloaded.state.columns[0].id);
    assert.equal(reloaded.state.tasks[1].columnId, reloaded.state.columns[1].id);

    // Evento externo com IDs legados também é normalizado para UUID
    const events: ExternalBoardChangeEvent[] = [];
    const unsub = repo2.subscribeExternalChanges((ev) => events.push(ev));
    fakeTarget.emit({ key: STORAGE_KEY, newValue: legacyRaw });
    unsub();
    assert.equal(events[0]?.type, 'updated');
    if (events[0]?.type === 'updated') {
      assert.equal(isValidUuid(events[0].state.id ?? ''), true);
      assert.equal(isValidUuid(events[0].state.columns[0].id), true);
      assert.equal(events[0].state.tasks[0].columnId, events[0].state.columns[0].id);
    }
  });
});
