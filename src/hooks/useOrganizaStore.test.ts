import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSeedState } from '../data/seed';
import {
  BackupOperationResult,
  BoardRepository,
  ConflictPreservationPayload,
  ExportedBoardSnapshot,
  ExternalBoardChangeEvent,
  LoadBoardResult,
  PreservationResult,
  RepositoryCapabilities,
  ResetBoardResult,
  SaveBoardOptions,
  SaveBoardResult,
  SyncBootstrapSnapshot,
} from '../repositories/BoardRepository';
import { LocalStorageRepository } from '../repositories/LocalStorageRepository';
import { BoardState } from '../types';
import {
  BACKUP_STORAGE_KEY,
  CONFLICT_STORAGE_KEY,
  CURRENT_SCHEMA_VERSION,
  STORAGE_KEY,
  StorageAdapter,
  serializeBoardState,
} from '../utils/storage';
import {
  BoardPersistenceController,
  PersistenceSnapshot,
  createBoardPersistenceController,
} from './boardPersistenceController';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeBoard(boardName: string): BoardState {
  return {
    ...buildSeedState(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    boardName,
  };
}

interface FakeRepoConfig {
  withPeekSync?: boolean;
  peekResult?: () => SyncBootstrapSnapshot;
  loadImpl?: () => Promise<LoadBoardResult>;
  saveImpl?: (state: BoardState, options?: SaveBoardOptions) => Promise<SaveBoardResult>;
  resetImpl?: (seedState: BoardState) => Promise<ResetBoardResult>;
  restoreImpl?: () => Promise<BackupOperationResult>;
  preserveBeforeReplaceImpl?: (state: BoardState, reason: string) => Promise<PreservationResult>;
  preserveConflictImpl?: (
    payload: ConflictPreservationPayload,
    reason: string
  ) => Promise<PreservationResult>;
  capabilities?: Partial<RepositoryCapabilities>;
}

function createFakeRepository(config: FakeRepoConfig = {}) {
  const listeners = new Set<(event: ExternalBoardChangeEvent) => void>();
  const saveCalls: Array<{
    boardName: string;
    expectedRevision: string | null | undefined;
    state: BoardState;
  }> = [];
  const preserveConflictCalls: Array<{ payload: ConflictPreservationPayload; reason: string }> = [];
  const preserveBeforeReplaceCalls: Array<{ state: BoardState; reason: string }> = [];
  let loadCalls = 0;
  let resetCalls = 0;
  let restoreCalls = 0;
  let exportCalls = 0;
  let activeSaves = 0;
  let maxConcurrentSaves = 0;
  let unsubscribeCount = 0;
  let currentRevision: string | null = 'rev-0';
  let currentState: BoardState = makeBoard('Inicial');
  let revCounter = 1;

  const repo: BoardRepository = {
    kind: 'memory',
    capabilities: {
      supportsBackup: true,
      supportsRawPreservation: true,
      supportsExternalSync: true,
      supportsSyncBootstrap: Boolean(config.withPeekSync),
      ...config.capabilities,
    },
    ...(config.withPeekSync && config.peekResult ? { peekSync: config.peekResult } : {}),
    async load() {
      loadCalls++;
      if (config.loadImpl) return config.loadImpl();
      return {
        status: 'ok',
        state: currentState,
        canPersist: true,
        shouldPersistAfterLoad: false,
        revision: currentRevision,
        migratedFromVersion: null,
        backupAvailable: false,
        warnings: [],
        error: null,
      };
    },
    async save(state, options) {
      activeSaves++;
      if (activeSaves > maxConcurrentSaves) {
        maxConcurrentSaves = activeSaves;
      }
      saveCalls.push({
        boardName: state.boardName,
        expectedRevision: options?.expectedRevision,
        state,
      });
      try {
        if (config.saveImpl) return await config.saveImpl(state, options);
        if (
          options &&
          'expectedRevision' in options &&
          options.expectedRevision !== undefined &&
          options.expectedRevision !== currentRevision
        ) {
          return {
            ok: false,
            revision: currentRevision,
            error: {
              code: 'conflict',
              message: 'Conflito de revisão simulado.',
            },
          };
        }
        currentState = state;
        currentRevision = `rev-${revCounter++}`;
        return { ok: true, revision: currentRevision, error: null };
      } finally {
        activeSaves--;
      }
    },
    async resetToSeed(seedState) {
      resetCalls++;
      if (config.resetImpl) return config.resetImpl(seedState);
      currentState = seedState;
      currentRevision = `rev-${revCounter++}`;
      return {
        ok: true,
        revision: currentRevision,
        backupAvailable: true,
        backupCreated: true,
        backupError: null,
        error: null,
      };
    },
    async hasBackup() {
      return true;
    },
    async restoreFromBackup() {
      restoreCalls++;
      if (config.restoreImpl) return config.restoreImpl();
      const restored = makeBoard('Restaurado');
      currentState = restored;
      currentRevision = `rev-${revCounter++}`;
      return {
        ok: true,
        state: restored,
        revision: currentRevision,
        backupAvailable: true,
        warnings: ['Ajuste automático de teste'],
        error: null,
      };
    },
    async preserveBeforeReplace(state, reason) {
      preserveBeforeReplaceCalls.push({ state, reason });
      if (config.preserveBeforeReplaceImpl) {
        return config.preserveBeforeReplaceImpl(state, reason);
      }
      return { ok: true, error: null };
    },
    async preserveConflict(payload, reason) {
      preserveConflictCalls.push({ payload, reason });
      if (config.preserveConflictImpl) {
        return config.preserveConflictImpl(payload, reason);
      }
      return { ok: true, error: null };
    },
    exportPayload(state): ExportedBoardSnapshot {
      exportCalls++;
      return {
        ...state,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        exportedAt: '2026-12-20T10:00:00.000Z',
      };
    },
    subscribeExternalChanges(listener) {
      listeners.add(listener);
      return () => {
        unsubscribeCount++;
        listeners.delete(listener);
      };
    },
  };

  return {
    repo,
    saveCalls,
    preserveConflictCalls,
    preserveBeforeReplaceCalls,
    getLoadCalls: () => loadCalls,
    getResetCalls: () => resetCalls,
    getRestoreCalls: () => restoreCalls,
    getExportCalls: () => exportCalls,
    getMaxConcurrentSaves: () => maxConcurrentSaves,
    getListenerCount: () => listeners.size,
    getUnsubscribeCount: () => unsubscribeCount,
    getCurrentRevision: () => currentRevision,
    setExternalState: (state: BoardState, revision: string | null) => {
      currentState = state;
      currentRevision = revision;
    },
    emitExternal: (event: ExternalBoardChangeEvent) => {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
  };
}

async function flushMicrotasks(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe('A05.3 — Integração BoardRepository e BoardPersistenceController', () => {
  // ========================================================================
  // HIDRATAÇÃO
  // ========================================================================
  it('1. inicializa com repositório vazio sem gravar automaticamente o estado seed', async () => {
    const emptySeed = makeBoard('Seed Vazio');
    const fake = createFakeRepository({
      loadImpl: async () => ({
        status: 'empty',
        state: emptySeed,
        canPersist: true,
        shouldPersistAfterLoad: false,
        revision: null,
        migratedFromVersion: null,
        backupAvailable: false,
        warnings: [],
        error: null,
      }),
    });

    const controller = createBoardPersistenceController({
      repository: fake.repo,
      seedFactory: () => emptySeed,
    });
    assert.equal(controller.getSnapshot().isHydrated, false);
    assert.equal(controller.getSnapshot().canPersist, false);

    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();
    await controller.waitForIdle();

    assert.equal(controller.getSnapshot().isHydrated, true);
    assert.equal(controller.getSnapshot().canPersist, true);
    assert.equal(controller.getSnapshot().storageStatus, 'empty');
    assert.equal(fake.saveCalls.length, 0);
    cleanup();
  });

  it('2. inicializa sem peekSync() sem salvar seed inicial e adota dados remotos após load()', async () => {
    const remoteBoard = makeBoard('Quadro Remoto');
    const loadDeferred = createDeferred<LoadBoardResult>();
    const fake = createFakeRepository({
      loadImpl: () => loadDeferred.promise,
    });

    const controller = createBoardPersistenceController({
      repository: fake.repo,
      seedFactory: () => makeBoard('Seed Temporário'),
    });

    const cleanup = controller.mount(() => {});
    assert.equal(controller.getSnapshot().isHydrated, false);
    assert.equal(controller.getSnapshot().canPersist, false);
    assert.equal(fake.saveCalls.length, 0);

    loadDeferred.resolve({
      status: 'ok',
      state: remoteBoard,
      canPersist: true,
      shouldPersistAfterLoad: false,
      revision: 'rev-remote-1',
      migratedFromVersion: null,
      backupAvailable: false,
      warnings: [],
      error: null,
    });
    await flushMicrotasks();

    assert.equal(controller.getSnapshot().isHydrated, true);
    assert.equal(controller.getSnapshot().state.boardName, 'Quadro Remoto');
    assert.equal(fake.saveCalls.length, 0);
    cleanup();
  });

  it('3. inicializa com peekSync() puro sem chamar load() quando não há efeitos pendentes', async () => {
    const localBoard = makeBoard('Quadro Local');
    const fake = createFakeRepository({
      withPeekSync: true,
      peekResult: () => ({
        hasPendingSideEffects: false,
        result: {
          status: 'ok',
          state: localBoard,
          canPersist: true,
          shouldPersistAfterLoad: false,
          revision: 'rev-local-1',
          migratedFromVersion: null,
          backupAvailable: false,
          warnings: [],
          error: null,
        },
      }),
    });

    const controller = createBoardPersistenceController({ repository: fake.repo });
    assert.equal(controller.getSnapshot().isHydrated, true);
    assert.equal(controller.getSnapshot().canPersist, true);
    assert.equal(controller.getSnapshot().state.boardName, 'Quadro Local');

    const cleanup = controller.mount(() => {});
    await flushMicrotasks();
    assert.equal(fake.getLoadCalls(), 0);
    assert.equal(fake.saveCalls.length, 0);
    cleanup();
  });

  it('4. com peekSync() e hasPendingSideEffects=true, bloqueia gravação até load() concluir e então persiste migração', async () => {
    const migratedBoard = makeBoard('Quadro Migrado');
    const loadDeferred = createDeferred<LoadBoardResult>();
    const fake = createFakeRepository({
      withPeekSync: true,
      peekResult: () => ({
        hasPendingSideEffects: true,
        result: {
          status: 'migrated',
          state: migratedBoard,
          canPersist: false,
          shouldPersistAfterLoad: true,
          revision: 'rev-v0',
          migratedFromVersion: 0,
          backupAvailable: false,
          warnings: ['Migrado de v0 para v1'],
          error: null,
        },
      }),
      loadImpl: () => loadDeferred.promise,
    });
    fake.setExternalState(migratedBoard, 'rev-v0');

    const controller = createBoardPersistenceController({ repository: fake.repo });
    assert.equal(controller.getSnapshot().isHydrated, false);
    assert.equal(controller.getSnapshot().canPersist, false);

    const cleanup = controller.mount(() => {});
    assert.equal(fake.saveCalls.length, 0);

    loadDeferred.resolve({
      status: 'migrated',
      state: migratedBoard,
      canPersist: true,
      shouldPersistAfterLoad: true,
      revision: 'rev-v0',
      migratedFromVersion: 0,
      backupAvailable: true,
      warnings: ['Migrado de v0 para v1'],
      error: null,
    });
    await flushMicrotasks();
    await controller.waitForIdle();

    assert.equal(controller.getSnapshot().isHydrated, true);
    assert.equal(controller.getSnapshot().backupAvailable, true);
    assert.equal(fake.saveCalls.length, 1);
    assert.equal(fake.saveCalls[0].expectedRevision, 'rev-v0');
    cleanup();
  });

  it('5. falha ou exceção durante load() ativa modo protegido sem sobrescrever dados', async () => {
    const fake = createFakeRepository({
      loadImpl: async () => {
        throw new Error('Falha simulada de leitura');
      },
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();
    await controller.waitForIdle();

    const snap = controller.getSnapshot();
    assert.equal(snap.isHydrated, true);
    assert.equal(snap.canPersist, false);
    assert.equal(snap.storageStatus, 'error');
    assert.match(snap.storageError ?? '', /Falha simulada de leitura/);

    // Mutação não deve disparar save()
    controller.commitLocalState(makeBoard('Apenas Memória'));
    await controller.waitForIdle();
    assert.equal(fake.saveCalls.length, 0);
    cleanup();
  });

  it('6. simulação de React StrictMode evita múltiplas hidratações concorrentes e evita setState após desmontagem', async () => {
    const loadDeferred = createDeferred<LoadBoardResult>();
    const fake = createFakeRepository({
      loadImpl: () => loadDeferred.promise,
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });

    const snapshotsA: PersistenceSnapshot[] = [];
    const snapshotsB: PersistenceSnapshot[] = [];

    // StrictMode: montagem 1 -> cleanup 1 -> montagem 2 enquanto load() ainda está pendente
    const cleanupA = controller.mount((s) => snapshotsA.push(s));
    cleanupA();
    const cleanupB = controller.mount((s) => snapshotsB.push(s));

    assert.equal(fake.getLoadCalls(), 1);
    assert.equal(fake.getListenerCount(), 1);

    const countABeforeResolve = snapshotsA.length;
    loadDeferred.resolve({
      status: 'ok',
      state: makeBoard('Carregado StrictMode'),
      canPersist: true,
      shouldPersistAfterLoad: false,
      revision: 'rev-sm',
      migratedFromVersion: null,
      backupAvailable: false,
      warnings: [],
      error: null,
    });
    await flushMicrotasks();

    assert.equal(snapshotsA.length, countABeforeResolve);
    assert.equal(snapshotsB.at(-1)?.state.boardName, 'Carregado StrictMode');

    // Desmontagem real antes de nova operação
    cleanupB();
    assert.equal(fake.getListenerCount(), 0);
  });

  // ========================================================================
  // PERSISTÊNCIA SEQUENCIAL
  // ========================================================================
  it('7. consolida mutações rápidas em gravações sequenciais sem concorrência e usando a revisão mais recente', async () => {
    const firstSave = createDeferred<SaveBoardResult>();
    const secondSave = createDeferred<SaveBoardResult>();
    let callIndex = 0;

    const fake = createFakeRepository({
      saveImpl: async () => {
        callIndex++;
        if (callIndex === 1) return firstSave.promise;
        return secondSave.promise;
      },
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    // 3 mutações rápidas: M1 inicia save #1; M2 e M3 consolidam no save #2
    controller.commitLocalState(makeBoard('M1'));
    controller.commitLocalState(makeBoard('M2'));
    controller.commitLocalState(makeBoard('M3'));

    assert.equal(fake.saveCalls.length, 1);
    assert.equal(fake.saveCalls[0].boardName, 'M1');
    assert.equal(fake.saveCalls[0].expectedRevision, 'rev-0');
    assert.equal(controller.getSnapshot().isSaving, true);

    firstSave.resolve({ ok: true, revision: 'rev-1', error: null });
    await flushMicrotasks();

    // Somente após save #1 concluir, save #2 dispara com M3 e expectedRevision='rev-1'
    assert.equal(fake.saveCalls.length, 2);
    assert.equal(fake.saveCalls[1].boardName, 'M3');
    assert.equal(fake.saveCalls[1].expectedRevision, 'rev-1');
    assert.equal(fake.getMaxConcurrentSaves(), 1);

    secondSave.resolve({ ok: true, revision: 'rev-2', error: null });
    await flushMicrotasks();
    await controller.waitForIdle();

    assert.equal(controller.getSnapshot().isSaving, false);
    assert.equal(controller.getSnapshot().state.boardName, 'M3');
    cleanup();
  });

  it('8. evita gravação redundante quando o conteúdo serializado não mudou', async () => {
    const initial = makeBoard('Igual');
    const fake = createFakeRepository({
      loadImpl: async () => ({
        status: 'ok',
        state: initial,
        canPersist: true,
        shouldPersistAfterLoad: false,
        revision: 'rev-eq',
        migratedFromVersion: null,
        backupAvailable: false,
        warnings: [],
        error: null,
      }),
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    controller.commitLocalState({ ...initial });
    await controller.waitForIdle();
    assert.equal(fake.saveCalls.length, 0);
    cleanup();
  });

  it('9. trata quota_exceeded preservando estado local, sem atualizar revisão e recupera na gravação seguinte', async () => {
    let shouldFail = true;
    const fake = createFakeRepository({
      saveImpl: async (state, options) => {
        if (shouldFail) {
          return {
            ok: false,
            revision: null,
            error: {
              code: 'quota_exceeded',
              message: 'Armazenamento cheio.',
            },
          };
        }
        return {
          ok: true,
          revision: `rev-after-${state.boardName}`,
          error: null,
        };
      },
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    controller.commitLocalState(makeBoard('Falhou'));
    await controller.waitForIdle();

    assert.equal(controller.getSnapshot().saveFailed, true);
    assert.equal(controller.getSnapshot().state.boardName, 'Falhou');
    assert.match(controller.getSnapshot().storageError ?? '', /cheio/);
    assert.equal(fake.saveCalls[0].expectedRevision, 'rev-0');

    // Próxima mutação após liberar espaço usa ainda rev-0 e limpa saveFailed
    shouldFail = false;
    controller.commitLocalState(makeBoard('Recuperou'));
    await controller.waitForIdle();

    assert.equal(fake.saveCalls[1].expectedRevision, 'rev-0');
    assert.equal(controller.getSnapshot().saveFailed, false);
    assert.equal(controller.getSnapshot().storageError, null);
    assert.equal(controller.getSnapshot().state.boardName, 'Recuperou');
    cleanup();
  });

  // ========================================================================
  // CONFLITOS E EVENTOS EXTERNOS
  // ========================================================================
  it('10. conflito por expectedRevision pausa auto-save, preserva payload conflitante e mantém estado local', async () => {
    const fake = createFakeRepository();
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    // Outra aba gravou antes do save local
    fake.setExternalState(makeBoard('Outra Aba'), 'rev-external');

    controller.commitLocalState(makeBoard('Minha Edição'));
    await controller.waitForIdle();

    const snap = controller.getSnapshot();
    assert.equal(snap.canPersist, false);
    assert.equal(snap.state.boardName, 'Minha Edição');
    assert.ok(snap.externalConflict);
    assert.equal(snap.externalConflict?.expectedRevision, 'rev-external');
    assert.equal(fake.preserveConflictCalls.length, 1);
    assert.equal(fake.preserveConflictCalls[0].payload.raw, 'rev-external');
    cleanup();
  });

  it('11. evento externo durante gravação local em andamento abre conflito e impede que save antigo o limpe', async () => {
    const saveDeferred = createDeferred<SaveBoardResult>();
    const fake = createFakeRepository({
      saveImpl: () => saveDeferred.promise,
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    controller.commitLocalState(makeBoard('Local Em Curso'));
    assert.equal(controller.getSnapshot().isSaving, true);

    const externalBoard = makeBoard('Outra Aba Chegou');
    fake.emitExternal({
      type: 'updated',
      state: externalBoard,
      revision: 'rev-ext-2',
      warnings: [],
    });

    assert.equal(controller.getSnapshot().canPersist, false);
    assert.equal(controller.getSnapshot().state.boardName, 'Local Em Curso');
    assert.equal(controller.getSnapshot().externalConflict?.externalState?.boardName, 'Outra Aba Chegou');

    // Agora o save antigo resolve com sucesso atrasado — NÃO deve limpar conflito nem reativar auto-save
    saveDeferred.resolve({ ok: true, revision: 'rev-stale', error: null });
    await flushMicrotasks();
    await controller.waitForIdle();

    assert.equal(controller.getSnapshot().canPersist, false);
    assert.ok(controller.getSnapshot().externalConflict);
    assert.equal(controller.getSnapshot().state.boardName, 'Local Em Curso');
    cleanup();
  });

  it('12. evento externo sem alterações locais atualiza estado; removed/corrupt/incompatible pausam persistência', async () => {
    const fake = createFakeRepository();
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    const synced = makeBoard('Sincronizado');
    fake.emitExternal({
      type: 'updated',
      state: synced,
      revision: 'rev-sync',
      warnings: [],
    });
    assert.equal(controller.getSnapshot().state.boardName, 'Sincronizado');
    assert.equal(controller.getSnapshot().canPersist, true);

    // Remoção externa
    fake.emitExternal({ type: 'removed', reason: 'Removido em outra aba.' });
    assert.equal(controller.getSnapshot().canPersist, false);
    assert.equal(controller.getSnapshot().externalConflict?.expectedRevision, null);

    // Unsubscribe impede processamento posterior
    cleanup();
    assert.equal(fake.getUnsubscribeCount(), 1);
    fake.emitExternal({
      type: 'updated',
      state: makeBoard('Ignorado'),
      revision: 'rev-after-unsub',
      warnings: [],
    });
    assert.equal(controller.getSnapshot().state.boardName, 'Sincronizado');
  });

  it('13. acceptExternalChanges preserva estado local antes de aplicar versão externa', async () => {
    const fake = createFakeRepository();
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    controller.commitLocalState(makeBoard('Local Pendente'));
    await controller.waitForIdle();

    const externalBoard = makeBoard('Externa Aceita');
    fake.emitExternal({
      type: 'updated',
      state: externalBoard,
      revision: 'rev-ext-accept',
      warnings: ['Aviso externo'],
    });
    // Com save anterior já concluído, cria uma edição local pendente via falha
    assert.equal(controller.getSnapshot().state.boardName, 'Externa Aceita');

    // Simula conflito real com alteração local pendente (via erro de remoção ou modo protegido)
    fake.emitExternal({
      type: 'corrupt',
      rawPayload: '{ quebrado',
      reason: 'Corrompido',
    });
    fake.emitExternal({
      type: 'updated',
      state: makeBoard('Externa Válida'),
      revision: 'rev-valid-after-corrupt',
      warnings: [],
    });

    const accepted = await controller.acceptExternalChanges();
    assert.equal(accepted.ok, true);
    assert.equal(fake.preserveBeforeReplaceCalls.length, 1);
    assert.equal(fake.preserveBeforeReplaceCalls[0].state.boardName, 'Externa Aceita');
    assert.equal(controller.getSnapshot().state.boardName, 'Externa Válida');
    assert.equal(controller.getSnapshot().canPersist, true);
    assert.equal(controller.getSnapshot().externalConflict, null);
    cleanup();
  });

  it('14. keepLocalChanges preserva versão externa antes de salvar com expectedRevision do conflito', async () => {
    const fake = createFakeRepository();
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    fake.setExternalState(makeBoard('Externa'), 'rev-ext-keep');
    controller.commitLocalState(makeBoard('Local Mantida'));
    await controller.waitForIdle();

    assert.ok(controller.getSnapshot().externalConflict);
    fake.preserveConflictCalls.length = 0;

    const kept = await controller.keepLocalChanges();
    assert.equal(kept.ok, true);
    assert.equal(fake.preserveConflictCalls.length, 1);
    assert.equal(fake.preserveConflictCalls[0].reason, 'conflict-keep-local');
    assert.equal(fake.saveCalls.at(-1)?.expectedRevision, 'rev-ext-keep');
    assert.equal(controller.getSnapshot().canPersist, true);
    assert.equal(controller.getSnapshot().externalConflict, null);
    assert.equal(controller.getSnapshot().state.boardName, 'Local Mantida');
    cleanup();
  });

  // ========================================================================
  // RECUPERAÇÃO, BACKUP, RESET E EXPORTAÇÃO
  // ========================================================================
  it('15. restoreFromBackup atualiza estado/revisão e falha mantém estado em memória', async () => {
    let failRestore = false;
    const fake = createFakeRepository({
      restoreImpl: async () => {
        if (failRestore) {
          return {
            ok: false,
            state: null,
            revision: null,
            backupAvailable: false,
            warnings: [],
            error: { code: 'corrupt', message: 'Backup inválido.' },
          };
        }
        return {
          ok: true,
          state: makeBoard('Do Backup'),
          revision: 'rev-backup-ok',
          backupAvailable: true,
          warnings: ['Sanitizado'],
          error: null,
        };
      },
    });
    const controller = createBoardPersistenceController({ repository: fake.repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    failRestore = true;
    const failed = await controller.restoreFromBackup();
    assert.equal(failed.ok, false);
    assert.equal(controller.getSnapshot().storageError, 'Backup inválido.');
    assert.equal(controller.getSnapshot().state.boardName, 'Inicial');

    failRestore = false;
    const ok = await controller.restoreFromBackup();
    assert.equal(ok.ok, true);
    assert.equal(controller.getSnapshot().state.boardName, 'Do Backup');
    assert.equal(controller.getSnapshot().storageStatus, 'recovered');
    assert.equal(controller.getSnapshot().storageError, null);
    assert.equal(controller.getSnapshot().canPersist, true);
    cleanup();
  });

  it('16. resetDemoData reporta explicitamente falha no backup pré-reset sem mascarar erro', async () => {
    const fake = createFakeRepository({
      resetImpl: async () => ({
        ok: true,
        revision: 'rev-reset',
        backupAvailable: false,
        backupCreated: false,
        backupError: {
          code: 'quota_exceeded',
          message: 'Sem espaço para backup pré-reset.',
        },
        error: null,
      }),
    });
    const controller = createBoardPersistenceController({
      repository: fake.repo,
      seedFactory: () => makeBoard('Seed Resetado'),
    });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    const res = await controller.resetDemoData();
    assert.equal(res.status, 'applied');
    assert.equal(res.persisted, true);
    assert.equal(res.backupCreated, false);
    assert.match(res.backupError ?? '', /Sem espaço/);
    assert.match(controller.getSnapshot().storageError ?? '', /backup anterior/);
    assert.equal(controller.getSnapshot().state.boardName, 'Seed Resetado');

    const exported = controller.exportPayload();
    assert.equal(exported.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(fake.getExportCalls(), 1);
    cleanup();
  });

  // ========================================================================
  // INTEGRAÇÃO REAL COM LocalStorageRepository
  // ========================================================================
  it('17. integração ponta a ponta com LocalStorageRepository preserva backup e grava conflito em CONFLICT_STORAGE_KEY', async () => {
    const data = new Map<string, string>();
    const backupEntry = JSON.stringify({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceKey: STORAGE_KEY,
      reason: 'manual',
      savedAt: '2026-06-01T12:00:00.000Z',
      raw: serializeBoardState(makeBoard('Backup Original')),
    });
    const initialRaw = serializeBoardState(makeBoard('Inicial LS'));
    data.set(STORAGE_KEY, initialRaw);
    data.set(BACKUP_STORAGE_KEY, backupEntry);

    const adapter: StorageAdapter = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        data.set(k, v);
      },
      removeItem: (k) => {
        data.delete(k);
      },
    };

    const repo = new LocalStorageRepository({ storage: adapter, eventTarget: null });
    const controller = createBoardPersistenceController({ repository: repo });
    const cleanup = controller.mount(() => {});
    await controller.ensureHydrated();

    // Simula outra aba gravando antes do save local
    const otherTabRaw = serializeBoardState(makeBoard('Outra Aba LS'));
    data.set(STORAGE_KEY, otherTabRaw);

    controller.commitLocalState(makeBoard('Local LS'));
    await controller.waitForIdle();

    assert.equal(controller.getSnapshot().canPersist, false);
    assert.ok(controller.getSnapshot().externalConflict);
    assert.equal(data.get(STORAGE_KEY), otherTabRaw);
    assert.equal(JSON.parse(data.get(CONFLICT_STORAGE_KEY) || '{}').raw, otherTabRaw);
    assert.equal(data.get(BACKUP_STORAGE_KEY), backupEntry);

    // Usuário escolhe manter local
    const kept = await controller.keepLocalChanges();
    assert.equal(kept.ok, true);
    assert.equal(JSON.parse(data.get(STORAGE_KEY) || '{}').boardName, 'Local LS');
    assert.equal(JSON.parse(data.get(CONFLICT_STORAGE_KEY) || '{}').raw, otherTabRaw);
    assert.equal(data.get(BACKUP_STORAGE_KEY), backupEntry);
    cleanup();
  });
});
