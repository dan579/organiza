import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSeedState } from '../data/seed';
import { BoardState } from '../types';
import {
  BACKUP_STORAGE_KEY,
  CONFLICT_STORAGE_KEY,
  CORRUPT_STORAGE_KEY,
  CURRENT_SCHEMA_VERSION,
  PRE_RESTORE_STORAGE_KEY,
  STORAGE_KEY,
  StorageAdapter,
  serializeBoardState,
} from '../utils/storage';
import { ExternalBoardChangeEvent } from './BoardRepository';
import {
  LocalStorageRepository,
  StorageEventLike,
  StorageEventTargetLike,
} from './LocalStorageRepository';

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
    listenerCount: () => listeners.size,
    emit: (event: StorageEventLike) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

function makeQuotaError(): Error {
  const err = new Error('QuotaExceededError');
  err.name = 'QuotaExceededError';
  return err;
}

describe('A05.2 — LocalStorageRepository', () => {
  it('1. carrega estado vazio sem escrever automaticamente e com revision nula', async () => {
    const { adapter, writes } = createMemoryStorage();
    const repo = new LocalStorageRepository({ storage: adapter });

    const peek = repo.peekSync();
    assert.equal(peek.result.status, 'empty');
    assert.equal(peek.result.canPersist, true);
    assert.equal(peek.result.revision, null);
    assert.equal(peek.hasPendingSideEffects, false);
    assert.equal(writes.length, 0);

    const loaded = await repo.load();
    assert.equal(loaded.status, 'empty');
    assert.equal(loaded.canPersist, true);
    assert.equal(loaded.revision, null);
    assert.equal(loaded.error, null);
    assert.equal(writes.length, 0);
  });

  it('2. carrega estado v1 válido preservando revision e sem criar backup desnecessário', async () => {
    const seed = buildSeedState();
    const raw = serializeBoardState(seed);
    const { adapter, writes } = createMemoryStorage({ [STORAGE_KEY]: raw });
    const repo = new LocalStorageRepository({ storage: adapter });

    const loaded = await repo.load();
    assert.equal(loaded.status, 'ok');
    assert.equal(loaded.canPersist, true);
    assert.equal(loaded.revision, raw);
    assert.equal(loaded.warnings.length, 0);
    assert.equal(loaded.error, null);
    assert.equal(writes.length, 0);
  });

  it('3. migra estado legado v0 criando backup antes de liberar persistência (peekSync puro)', async () => {
    const seed = buildSeedState();
    const { schemaVersion: _ignored, ...legacy } = seed;
    const legacyRaw = JSON.stringify(legacy);
    const { adapter, data, writes } = createMemoryStorage({ [STORAGE_KEY]: legacyRaw });
    const repo = new LocalStorageRepository({ storage: adapter });

    const peek = repo.peekSync();
    assert.equal(peek.result.status, 'migrated');
    assert.equal(peek.result.canPersist, false);
    assert.equal(peek.result.migratedFromVersion, 0);
    assert.equal(peek.hasPendingSideEffects, true);
    assert.equal(writes.length, 0);

    const loaded = await repo.load();
    assert.equal(loaded.status, 'migrated');
    assert.equal(loaded.canPersist, true);
    assert.equal(loaded.shouldPersistAfterLoad, true);
    assert.equal(loaded.backupAvailable, true);
    assert.equal(data.get(STORAGE_KEY), legacyRaw);
    const backup = JSON.parse(data.get(BACKUP_STORAGE_KEY) || '{}');
    assert.equal(backup.reason, 'pre-migration');
    assert.equal(backup.raw, legacyRaw);
  });

  it('4. recupera estado v1 com avisos criando backup prévio', async () => {
    const seed = buildSeedState();
    const damaged: BoardState = {
      ...seed,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      tasks: [
        {
          ...seed.tasks[0],
          columnId: 'coluna-inexistente',
        },
      ],
    };
    const raw = JSON.stringify(damaged);
    const { adapter, data } = createMemoryStorage({ [STORAGE_KEY]: raw });
    const repo = new LocalStorageRepository({ storage: adapter });

    const loaded = await repo.load();
    assert.equal(loaded.status, 'recovered');
    assert.equal(loaded.canPersist, true);
    assert.ok(loaded.warnings.length > 0);
    assert.equal(loaded.backupAvailable, true);
    const backup = JSON.parse(data.get(BACKUP_STORAGE_KEY) || '{}');
    assert.equal(backup.reason, 'corrupt-recovery');
    assert.equal(backup.raw, raw);
  });

  it('5. preserva dados corrompidos e versões incompatíveis bloqueando persistência automática', async () => {
    const broken = '{ json quebrado';
    const corruptMem = createMemoryStorage({ [STORAGE_KEY]: broken });
    const corruptRepo = new LocalStorageRepository({ storage: corruptMem.adapter });
    const corruptRes = await corruptRepo.load();
    assert.equal(corruptRes.status, 'corrupt');
    assert.equal(corruptRes.canPersist, false);
    assert.equal(corruptRes.error?.code, 'corrupt');
    assert.equal(corruptMem.data.get(STORAGE_KEY), broken);
    assert.equal(JSON.parse(corruptMem.data.get(CORRUPT_STORAGE_KEY) || '{}').raw, broken);

    const futureRaw = JSON.stringify({
      ...buildSeedState(),
      schemaVersion: CURRENT_SCHEMA_VERSION + 5,
    });
    const futureMem = createMemoryStorage({ [STORAGE_KEY]: futureRaw });
    const futureRepo = new LocalStorageRepository({ storage: futureMem.adapter });
    const futureRes = await futureRepo.load();
    assert.equal(futureRes.status, 'incompatible');
    assert.equal(futureRes.canPersist, false);
    assert.equal(futureRes.error?.code, 'incompatible');
    assert.equal(futureMem.data.get(STORAGE_KEY), futureRaw);
    assert.equal(JSON.parse(futureMem.data.get(CORRUPT_STORAGE_KEY) || '{}').raw, futureRaw);
  });

  it('6. bloqueia persistência e traduz erro quando falha o backup pré-migração ou recuperação', async () => {
    const seed = buildSeedState();
    const { schemaVersion: _ignored, ...legacy } = seed;
    const legacyRaw = JSON.stringify(legacy);
    const data = new Map<string, string>([[STORAGE_KEY, legacyRaw]]);
    const failingBackupStorage: StorageAdapter = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        if (key === BACKUP_STORAGE_KEY) throw makeQuotaError();
        data.set(key, value);
      },
    };
    const repo = new LocalStorageRepository({ storage: failingBackupStorage });
    const loaded = await repo.load();
    assert.equal(loaded.status, 'error');
    assert.equal(loaded.canPersist, false);
    assert.equal(loaded.error?.code, 'quota_exceeded');
    assert.equal(data.get(STORAGE_KEY), legacyRaw);
  });

  it('7. respeita expectedRevision e impede sobrescrita silenciosa em conflito', async () => {
    const initial = buildSeedState();
    const mem = createMemoryStorage();
    const repo = new LocalStorageRepository({ storage: mem.adapter });

    // Primeiro save com estado vazio esperado (null)
    const firstSave = await repo.save(initial, { expectedRevision: null });
    assert.equal(firstSave.ok, true);
    assert.ok(firstSave.revision);

    // Simula alteração externa por outra aba
    const externalState: BoardState = { ...initial, boardName: 'Quadro Outra Aba' };
    const externalRaw = serializeBoardState(externalState);
    mem.data.set(STORAGE_KEY, externalRaw);

    // Save com expectedRevision desatualizado deve recusar sem sobrescrever
    const conflicted = await repo.save(
      { ...initial, boardName: 'Quadro Local' },
      { expectedRevision: firstSave.revision }
    );
    assert.equal(conflicted.ok, false);
    assert.equal(conflicted.error?.code, 'conflict');
    assert.equal(conflicted.revision, externalRaw);
    assert.equal(mem.data.get(STORAGE_KEY), externalRaw);

    // Save com expectedRevision atualizado sucede
    const resolved = await repo.save(
      { ...initial, boardName: 'Quadro Resolvido' },
      { expectedRevision: externalRaw }
    );
    assert.equal(resolved.ok, true);
    assert.equal(JSON.parse(mem.data.get(STORAGE_KEY) || '{}').boardName, 'Quadro Resolvido');
  });

  it('8. traduz QuotaExceededError e storage indisponível corretamente', async () => {
    const quotaStorage: StorageAdapter = {
      getItem: () => null,
      setItem: () => {
        throw makeQuotaError();
      },
    };
    const quotaRepo = new LocalStorageRepository({ storage: quotaStorage });
    const seed = buildSeedState();

    const saveErr = await quotaRepo.save(seed);
    assert.equal(saveErr.ok, false);
    assert.equal(saveErr.error?.code, 'quota_exceeded');

    const resetErr = await quotaRepo.resetToSeed(seed);
    assert.equal(resetErr.ok, false);
    assert.equal(resetErr.error?.code, 'quota_exceeded');

    const preRestoreErr = await quotaRepo.preserveBeforeReplace(seed, 'test');
    assert.equal(preRestoreErr.ok, false);
    assert.equal(preRestoreErr.error?.code, 'quota_exceeded');

    const conflictErr = await quotaRepo.preserveConflict({ state: seed }, 'test');
    assert.equal(conflictErr.ok, false);
    assert.equal(conflictErr.error?.code, 'quota_exceeded');

    const unavailableRepo = new LocalStorageRepository({ storage: null });
    assert.equal((await unavailableRepo.load()).error?.code, 'unavailable');
    assert.equal((await unavailableRepo.save(seed)).error?.code, 'unavailable');
    assert.equal((await unavailableRepo.hasBackup()), false);
  });

  it('9. restaura backup preservando estado atual em PRE_RESTORE e mantendo BACKUP intacto', async () => {
    const current = { ...buildSeedState(), boardName: 'Atual' };
    const backedUp = { ...buildSeedState(), boardName: 'Backup Válido' };
    const currentRaw = serializeBoardState(current);
    const backupEntry = JSON.stringify({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceKey: STORAGE_KEY,
      reason: 'manual',
      savedAt: '2026-06-01T12:00:00.000Z',
      raw: serializeBoardState(backedUp),
    });

    const mem = createMemoryStorage({
      [STORAGE_KEY]: currentRaw,
      [BACKUP_STORAGE_KEY]: backupEntry,
    });
    const repo = new LocalStorageRepository({ storage: mem.adapter });

    assert.equal(await repo.hasBackup(), true);
    const restored = await repo.restoreFromBackup();
    assert.equal(restored.ok, true);
    assert.equal(restored.state?.boardName, 'Backup Válido');
    assert.equal(JSON.parse(mem.data.get(STORAGE_KEY) || '{}').boardName, 'Backup Válido');
    assert.equal(JSON.parse(mem.data.get(PRE_RESTORE_STORAGE_KEY) || '{}').raw, currentRaw);
    assert.equal(mem.data.get(BACKUP_STORAGE_KEY), backupEntry);

    // Sem backup disponível -> code: 'not_found'
    const emptyMem = createMemoryStorage();
    const emptyRepo = new LocalStorageRepository({ storage: emptyMem.adapter });
    const missing = await emptyRepo.restoreFromBackup();
    assert.equal(missing.ok, false);
    assert.equal(missing.error?.code, 'not_found');
  });

  it('10. preserveConflict roteia payloads válidos para CONFLICT e inválidos para CORRUPT sem tocar BACKUP', async () => {
    const backupEntry = JSON.stringify({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceKey: STORAGE_KEY,
      reason: 'manual',
      savedAt: '2026-06-01T12:00:00.000Z',
      raw: serializeBoardState(buildSeedState()),
    });
    const mem = createMemoryStorage({ [BACKUP_STORAGE_KEY]: backupEntry });
    const repo = new LocalStorageRepository({ storage: mem.adapter });

    const validExternal = serializeBoardState({ ...buildSeedState(), boardName: 'Externa' });
    const okValid = await repo.preserveConflict({ raw: validExternal }, 'conflict-keep-local');
    assert.equal(okValid.ok, true);
    assert.equal(JSON.parse(mem.data.get(CONFLICT_STORAGE_KEY) || '{}').raw, validExternal);
    assert.equal(mem.data.get(BACKUP_STORAGE_KEY), backupEntry);

    const invalidExternal = '{ invalido';
    const okInvalid = await repo.preserveConflict({ raw: invalidExternal }, 'conflict-keep-local');
    assert.equal(okInvalid.ok, true);
    assert.equal(JSON.parse(mem.data.get(CORRUPT_STORAGE_KEY) || '{}').raw, invalidExternal);
    assert.equal(mem.data.get(BACKUP_STORAGE_KEY), backupEntry);
  });

  it('11. resetToSeed cria backup pré-reset antes de substituir os dados', async () => {
    const original = { ...buildSeedState(), boardName: 'Antes do Reset' };
    const originalRaw = serializeBoardState(original);
    const mem = createMemoryStorage({ [STORAGE_KEY]: originalRaw });
    const repo = new LocalStorageRepository({ storage: mem.adapter });

    const nextSeed = { ...buildSeedState(), boardName: 'Novo Seed' };
    const resetRes = await repo.resetToSeed(nextSeed);
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.backupAvailable, true);
    assert.equal(JSON.parse(mem.data.get(STORAGE_KEY) || '{}').boardName, 'Novo Seed');
    const backup = JSON.parse(mem.data.get(BACKUP_STORAGE_KEY) || '{}');
    assert.equal(backup.reason, 'pre-reset');
    assert.equal(backup.raw, originalRaw);
  });

  it('12. exportPayload inclui schemaVersion e exportedAt compatíveis com recarregamento', async () => {
    const seed = buildSeedState();
    const repo = new LocalStorageRepository({ storage: createMemoryStorage().adapter });
    const exported = repo.exportPayload(seed);

    assert.equal(exported.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.ok(!Number.isNaN(new Date(exported.exportedAt).getTime()));
    assert.equal(exported.boardName, seed.boardName);
    assert.equal(exported.tasks.length, seed.tasks.length);
  });

  it('13. subscribeExternalChanges traduz eventos externos, ignora chaves alheias e faz unsubscribe', () => {
    const fakeTarget = createFakeEventTarget();
    const repo = new LocalStorageRepository({
      storage: createMemoryStorage().adapter,
      eventTarget: fakeTarget.target,
    });

    const received: ExternalBoardChangeEvent[] = [];
    const unsubscribe = repo.subscribeExternalChanges((ev) => received.push(ev));
    assert.equal(fakeTarget.listenerCount(), 1);

    // Chave irrelevante -> ignorada
    fakeTarget.emit({ key: 'outra_chave', newValue: 'qualquer' });
    assert.equal(received.length, 0);

    // Atualização válida
    const updatedRaw = serializeBoardState({ ...buildSeedState(), boardName: 'Sincronizado' });
    fakeTarget.emit({ key: STORAGE_KEY, newValue: updatedRaw });
    assert.equal(received[0]?.type, 'updated');
    if (received[0]?.type === 'updated') {
      assert.equal(received[0].state.boardName, 'Sincronizado');
      assert.equal(received[0].revision, updatedRaw);
    }

    // Remoção
    fakeTarget.emit({ key: STORAGE_KEY, newValue: null });
    assert.equal(received[1]?.type, 'removed');

    // Payload corrompido
    fakeTarget.emit({ key: STORAGE_KEY, newValue: '{ quebrado' });
    assert.equal(received[2]?.type, 'corrupt');

    // Versão futura incompatível
    const futureRaw = JSON.stringify({
      ...buildSeedState(),
      schemaVersion: CURRENT_SCHEMA_VERSION + 3,
    });
    fakeTarget.emit({ key: STORAGE_KEY, newValue: futureRaw });
    assert.equal(received[3]?.type, 'incompatible');

    // Unsubscribe remove listener
    unsubscribe();
    assert.equal(fakeTarget.listenerCount(), 0);
    fakeTarget.emit({ key: STORAGE_KEY, newValue: updatedRaw });
    assert.equal(received.length, 4);
  });
});
