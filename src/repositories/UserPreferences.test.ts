import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSeedState } from '../data/seed';
import { createBoardPersistenceController } from '../hooks/boardPersistenceController';
import { createPreferencesController } from '../hooks/preferencesController';
import { BoardState, DEFAULT_USER_PREFERENCES, UserPreferences } from '../types';
import {
  BACKUP_STORAGE_KEY,
  CURRENT_SCHEMA_VERSION,
  STORAGE_KEY,
  StorageAdapter,
  serializeBoardState,
} from '../utils/storage';
import {
  LocalStoragePreferencesRepository,
  USER_PREFERENCES_STORAGE_KEY,
  sanitizeUserPreferences,
} from './LocalStoragePreferencesRepository';
import {
  LocalStorageRepository,
  StorageEventLike,
  StorageEventTargetLike,
} from './LocalStorageRepository';
import { LoadPreferencesResult, UserPreferencesRepository } from './UserPreferencesRepository';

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
      for (const listener of [...listeners]) {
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

function makeLegacyV1Raw(
  boardName: string,
  legacyPrefs: { theme?: unknown; sidebarCollapsed?: unknown }
): string {
  return JSON.stringify({
    ...buildSeedState(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    boardName,
    ...legacyPrefs,
  });
}

describe('A05.4 — Separação de BoardState e UserPreferences', () => {
  // ========================================================================
  // PERSISTÊNCIA INDEPENDENTE
  // ========================================================================
  it('1. retorna valores padrão sem escrita quando não existem preferências nem dados legados', async () => {
    const { adapter, writes } = createMemoryStorage();
    const repo = new LocalStoragePreferencesRepository({ storage: adapter });

    const peek = repo.peekSync();
    assert.equal(peek.status, 'empty');
    assert.deepEqual(peek.preferences, DEFAULT_USER_PREFERENCES);
    assert.equal(peek.needsMigration, false);

    const loaded = await repo.load();
    assert.equal(loaded.status, 'empty');
    assert.deepEqual(loaded.preferences, DEFAULT_USER_PREFERENCES);
    assert.equal(writes.length, 0);
  });

  it('2. carrega preferências válidas e evita escrita redundante ao salvar valor idêntico', async () => {
    const initial = JSON.stringify({ theme: 'dark', sidebarCollapsed: true });
    const { adapter, writes } = createMemoryStorage({
      [USER_PREFERENCES_STORAGE_KEY]: initial,
    });
    const repo = new LocalStoragePreferencesRepository({ storage: adapter });

    const loaded = await repo.load();
    assert.equal(loaded.status, 'ok');
    assert.deepEqual(loaded.preferences, { theme: 'dark', sidebarCollapsed: true });
    assert.equal(loaded.warnings.length, 0);

    const redundant = await repo.save({ theme: 'dark', sidebarCollapsed: true });
    assert.equal(redundant.ok, true);
    assert.equal(writes.length, 0);
  });

  it('3. trata JSON corrompido e campos inválidos com valores padrão seguros', async () => {
    const broken = createMemoryStorage({ [USER_PREFERENCES_STORAGE_KEY]: '{ quebrado' });
    const brokenRepo = new LocalStoragePreferencesRepository({ storage: broken.adapter });
    const brokenLoaded = await brokenRepo.load();
    assert.equal(brokenLoaded.status, 'recovered');
    assert.equal(brokenLoaded.error?.code, 'corrupt');
    assert.deepEqual(brokenLoaded.preferences, DEFAULT_USER_PREFERENCES);
    assert.equal(broken.data.get(USER_PREFERENCES_STORAGE_KEY), '{ quebrado');

    const invalidFields = createMemoryStorage({
      [USER_PREFERENCES_STORAGE_KEY]: JSON.stringify({ theme: 'neon', sidebarCollapsed: 'sim' }),
    });
    const invalidRepo = new LocalStoragePreferencesRepository({ storage: invalidFields.adapter });
    const invalidLoaded = await invalidRepo.load();
    assert.equal(invalidLoaded.status, 'recovered');
    assert.deepEqual(invalidLoaded.preferences, DEFAULT_USER_PREFERENCES);
    assert.equal(invalidLoaded.warnings.length, 2);

    assert.deepEqual(sanitizeUserPreferences(null).value, DEFAULT_USER_PREFERENCES);
  });

  it('4. trata falha de leitura, storage indisponível e QuotaExceededError sem lançar exceções', async () => {
    const throwingRead: StorageAdapter = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {},
    };
    const readRepo = new LocalStoragePreferencesRepository({ storage: throwingRead });
    const readRes = await readRepo.load();
    assert.equal(readRes.status, 'error');
    assert.deepEqual(readRes.preferences, DEFAULT_USER_PREFERENCES);

    const nullRepo = new LocalStoragePreferencesRepository({ storage: null });
    assert.equal((await nullRepo.load()).error?.code, 'unavailable');
    assert.equal((await nullRepo.save({ theme: 'dark', sidebarCollapsed: false })).error?.code, 'unavailable');

    const quotaStorage: StorageAdapter = {
      getItem: () => null,
      setItem: () => {
        throw makeQuotaError();
      },
    };
    const quotaRepo = new LocalStoragePreferencesRepository({ storage: quotaStorage });
    const saveRes = await quotaRepo.save({ theme: 'dark', sidebarCollapsed: true });
    assert.equal(saveRes.ok, false);
    assert.equal(saveRes.error?.code, 'quota_exceeded');
  });

  it('5. atualiza cada preferência de forma independente sem sobrescrever a outra', async () => {
    const { adapter, data } = createMemoryStorage({
      [USER_PREFERENCES_STORAGE_KEY]: JSON.stringify({ theme: 'light', sidebarCollapsed: true }),
    });
    const repo = new LocalStoragePreferencesRepository({ storage: adapter });

    const r1 = await repo.update({ theme: 'dark' });
    assert.equal(r1.ok, true);
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'dark',
      sidebarCollapsed: true,
    });

    const r2 = await repo.update({ sidebarCollapsed: false });
    assert.equal(r2.ok, true);
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'dark',
      sidebarCollapsed: false,
    });
  });

  it('6. sincroniza eventos externos de preferências ignorando chave do quadro e suporta unsubscribe', () => {
    const fakeTarget = createFakeEventTarget();
    const { adapter } = createMemoryStorage();
    const repo = new LocalStoragePreferencesRepository({
      storage: adapter,
      eventTarget: fakeTarget.target,
    });

    const received: UserPreferences[] = [];
    const unsubscribe = repo.subscribeExternalChanges((p) => received.push(p));
    assert.equal(fakeTarget.listenerCount(), 1);

    // Evento do quadro deve ser ignorado
    fakeTarget.emit({ key: STORAGE_KEY, newValue: makeLegacyV1Raw('Outro', { theme: 'dark' }) });
    assert.equal(received.length, 0);

    // Evento de preferências válidas
    fakeTarget.emit({
      key: USER_PREFERENCES_STORAGE_KEY,
      newValue: JSON.stringify({ theme: 'dark', sidebarCollapsed: true }),
    });
    assert.deepEqual(received[0], { theme: 'dark', sidebarCollapsed: true });

    // Remoção retorna padrões
    fakeTarget.emit({ key: USER_PREFERENCES_STORAGE_KEY, newValue: null });
    assert.deepEqual(received[1], DEFAULT_USER_PREFERENCES);

    unsubscribe();
    assert.equal(fakeTarget.listenerCount(), 0);
    fakeTarget.emit({
      key: USER_PREFERENCES_STORAGE_KEY,
      newValue: JSON.stringify({ theme: 'dark', sidebarCollapsed: false }),
    });
    assert.equal(received.length, 2);
  });

  // ========================================================================
  // MIGRAÇÃO SEGURA DE DADOS LEGADOS V1
  // ========================================================================
  it('7. migra preferências de BoardState v1 de forma idempotente preservando dados operacionais', async () => {
    const legacyRaw = makeLegacyV1Raw('Meu Quadro V1', {
      theme: 'dark',
      sidebarCollapsed: true,
    });
    const { adapter, data, writes } = createMemoryStorage({ [STORAGE_KEY]: legacyRaw });
    const prefsRepo = new LocalStoragePreferencesRepository({ storage: adapter });

    // peekSync é puro (zero escritas), mas já entrega o tema escuro para evitar flash
    const peek = prefsRepo.peekSync();
    assert.deepEqual(peek.preferences, { theme: 'dark', sidebarCollapsed: true });
    assert.equal(peek.needsMigration, true);
    assert.equal(writes.length, 0);

    // load() persiste no armazenamento independente e NÃO altera STORAGE_KEY
    const firstLoad = await prefsRepo.load();
    assert.equal(firstLoad.status, 'ok');
    assert.equal(firstLoad.needsMigration, false);
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'dark',
      sidebarCollapsed: true,
    });
    assert.equal(data.get(STORAGE_KEY), legacyRaw);

    // Usuário altera tema após migração; reexecução de load() NÃO sobrescreve com valor legado
    await prefsRepo.update({ theme: 'light' });
    const writesBeforeSecondLoad = writes.length;
    const secondLoad = await prefsRepo.load();
    assert.equal(secondLoad.status, 'ok');
    assert.deepEqual(secondLoad.preferences, { theme: 'light', sidebarCollapsed: true });
    assert.equal(writes.length, writesBeforeSecondLoad);
  });

  it('8. não migra nem cria chave quando BoardState v1 não possui preferências legadas', async () => {
    const pureV1 = serializeBoardState(buildSeedState());
    const { adapter, data, writes } = createMemoryStorage({ [STORAGE_KEY]: pureV1 });
    const prefsRepo = new LocalStoragePreferencesRepository({ storage: adapter });

    const loaded = await prefsRepo.load();
    assert.equal(loaded.status, 'empty');
    assert.deepEqual(loaded.preferences, DEFAULT_USER_PREFERENCES);
    assert.equal(data.has(USER_PREFERENCES_STORAGE_KEY), false);
    assert.equal(writes.length, 0);
  });

  it('9. preferências independentes existentes têm prioridade sobre valores legados', async () => {
    const { adapter, data } = createMemoryStorage({
      [STORAGE_KEY]: makeLegacyV1Raw('Legado', { theme: 'dark', sidebarCollapsed: true }),
      [USER_PREFERENCES_STORAGE_KEY]: JSON.stringify({ theme: 'light', sidebarCollapsed: false }),
    });
    const prefsRepo = new LocalStoragePreferencesRepository({ storage: adapter });

    const loaded = await prefsRepo.load();
    assert.equal(loaded.status, 'ok');
    assert.deepEqual(loaded.preferences, { theme: 'light', sidebarCollapsed: false });
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'light',
      sidebarCollapsed: false,
    });
  });

  it('10. em falha ao persistir preferências migradas, LocalStorageRepository.save preserva campos legados em STORAGE_KEY', async () => {
    const legacyRaw = makeLegacyV1Raw('Quadro Protegido', {
      theme: 'dark',
      sidebarCollapsed: true,
    });
    const data = new Map<string, string>([[STORAGE_KEY, legacyRaw]]);
    let blockPrefsWrites = true;
    const adapter: StorageAdapter = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        if (blockPrefsWrites && key === USER_PREFERENCES_STORAGE_KEY) {
          throw makeQuotaError();
        }
        data.set(key, value);
      },
      removeItem: (key) => {
        data.delete(key);
      },
    };

    const prefsRepo = new LocalStoragePreferencesRepository({ storage: adapter });
    const boardRepo = new LocalStorageRepository({ storage: adapter });

    // Tentativa de migração falha por quota
    const failedMigration = await prefsRepo.load();
    assert.equal(failedMigration.error?.code, 'quota_exceeded');
    assert.equal(failedMigration.needsMigration, true);
    assert.deepEqual(failedMigration.preferences, { theme: 'dark', sidebarCollapsed: true });
    assert.equal(data.has(USER_PREFERENCES_STORAGE_KEY), false);

    // Usuário continua usando o quadro e salva uma alteração no quadro
    const loadedBoard = await boardRepo.load();
    const updatedBoard: BoardState = { ...loadedBoard.state, boardName: 'Quadro Atualizado' };
    const boardSave = await boardRepo.save(updatedBoard, { expectedRevision: loadedBoard.revision });
    assert.equal(boardSave.ok, true);

    // Campos legados ainda estão preservados em STORAGE_KEY enquanto prefs não foram gravadas!
    const rawAfterBoardSave = JSON.parse(data.get(STORAGE_KEY) || '{}');
    assert.equal(rawAfterBoardSave.boardName, 'Quadro Atualizado');
    assert.equal(rawAfterBoardSave.theme, 'dark');
    assert.equal(rawAfterBoardSave.sidebarCollapsed, true);

    // Agora espaço é liberado: migração conclui com sucesso e próximo save do quadro limpa os legados
    blockPrefsWrites = false;
    const retryMigration = await prefsRepo.load();
    assert.equal(retryMigration.status, 'ok');
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'dark',
      sidebarCollapsed: true,
    });

    const boardSave2 = await boardRepo.save(
      { ...updatedBoard, boardName: 'Quadro Limpo' },
      { expectedRevision: boardSave.revision }
    );
    assert.equal(boardSave2.ok, true);
    const rawFinal = JSON.parse(data.get(STORAGE_KEY) || '{}');
    assert.equal(rawFinal.boardName, 'Quadro Limpo');
    assert.equal('theme' in rawFinal, false);
    assert.equal('sidebarCollapsed' in rawFinal, false);
  });

  // ========================================================================
  // SEPARAÇÃO E INTEGRAÇÃO COM CONTROLLERS
  // ========================================================================
  it('11. alterar tema ou sidebar não modifica BoardState e não dispara save do quadro', async () => {
    const { adapter, data } = createMemoryStorage({
      [STORAGE_KEY]: serializeBoardState(buildSeedState()),
    });
    const boardRepo = new LocalStorageRepository({ storage: adapter, eventTarget: null });
    const prefsRepo = new LocalStoragePreferencesRepository({ storage: adapter, eventTarget: null });

    let boardSaveCount = 0;
    const wrappedBoardRepo = {
      ...boardRepo,
      kind: boardRepo.kind,
      capabilities: boardRepo.capabilities,
      peekSync: () => boardRepo.peekSync(),
      load: () => boardRepo.load(),
      save: async (state: BoardState, options?: { expectedRevision?: string | null }) => {
        boardSaveCount++;
        return boardRepo.save(state, options);
      },
      resetToSeed: (seed: BoardState) => boardRepo.resetToSeed(seed),
      hasBackup: () => boardRepo.hasBackup(),
      restoreFromBackup: () => boardRepo.restoreFromBackup(),
      preserveBeforeReplace: (s: BoardState, r: string) => boardRepo.preserveBeforeReplace(s, r),
      preserveConflict: (p: { raw?: string; state?: BoardState | null }, r: string) =>
        boardRepo.preserveConflict(p, r),
      exportPayload: (s: BoardState) => boardRepo.exportPayload(s),
      subscribeExternalChanges: (l: Parameters<typeof boardRepo.subscribeExternalChanges>[0]) =>
        boardRepo.subscribeExternalChanges(l),
    };

    const boardController = createBoardPersistenceController({ repository: wrappedBoardRepo });
    const prefsController = createPreferencesController({ repository: prefsRepo });

    const cleanupBoard = boardController.mount(() => {});
    const cleanupPrefs = prefsController.mount(() => {});
    await boardController.ensureHydrated();
    await prefsController.ensureHydrated();

    const boardRefBefore = boardController.getState();
    assert.equal(prefsController.setTheme('dark').status, 'applied');
    assert.equal(prefsController.toggleSidebar().status, 'applied');
    await prefsController.waitForIdle();
    await boardController.waitForIdle();

    assert.equal(boardController.getState(), boardRefBefore);
    assert.equal(boardSaveCount, 0);
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'dark',
      sidebarCollapsed: true,
    });

    // Exportação contém apenas dados operacionais do quadro
    const exported = boardController.exportPayload();
    assert.equal('theme' in exported, false);
    assert.equal('sidebarCollapsed' in exported, false);

    // Recarregamento com novas instâncias mantém tema e sidebar
    const prefsControllerReloaded = createPreferencesController({ repository: prefsRepo });
    assert.deepEqual(prefsControllerReloaded.getPreferences(), {
      theme: 'dark',
      sidebarCollapsed: true,
    });

    cleanupBoard();
    cleanupPrefs();
  });

  it('12. falha de preferências não bloqueia o Kanban; reset e restauração preservam tema e sidebar', async () => {
    const initialBoard = buildSeedState();
    const backupEntry = JSON.stringify({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceKey: STORAGE_KEY,
      reason: 'manual',
      savedAt: '2026-12-20T00:00:00.000Z',
      raw: serializeBoardState({ ...initialBoard, boardName: 'Quadro do Backup' }),
    });
    const data = new Map<string, string>([
      [STORAGE_KEY, serializeBoardState({ ...initialBoard, boardName: 'Quadro Atual' })],
      [BACKUP_STORAGE_KEY, backupEntry],
      [USER_PREFERENCES_STORAGE_KEY, JSON.stringify({ theme: 'dark', sidebarCollapsed: true })],
    ]);

    const adapter: StorageAdapter = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => {
        if (k === USER_PREFERENCES_STORAGE_KEY) throw makeQuotaError();
        data.set(k, v);
      },
      removeItem: (k) => {
        data.delete(k);
      },
    };

    const boardRepo = new LocalStorageRepository({ storage: adapter, eventTarget: null });
    const prefsRepo = new LocalStoragePreferencesRepository({ storage: adapter, eventTarget: null });

    const boardController = createBoardPersistenceController({ repository: boardRepo });
    const prefsController = createPreferencesController({ repository: prefsRepo });

    const c1 = boardController.mount(() => {});
    const c2 = prefsController.mount(() => {});
    await boardController.ensureHydrated();
    await prefsController.ensureHydrated();

    // Falha ao salvar preferência não afeta boardController
    prefsController.setTheme('light');
    await prefsController.waitForIdle();
    assert.ok(prefsController.getSnapshot().error);
    assert.equal(boardController.isPersistenceActive(), true);

    // Mutação e save do quadro continuam funcionando normalmente
    boardController.commitLocalState({ ...boardController.getState(), boardName: 'Quadro Salvo' });
    await boardController.waitForIdle();
    assert.equal(JSON.parse(data.get(STORAGE_KEY) || '{}').boardName, 'Quadro Salvo');

    // Restaurar backup e resetar demonstração não alteram preferências do usuário
    const restored = await boardController.restoreFromBackup();
    assert.equal(restored.ok, true);
    assert.equal(boardController.getState().boardName, 'Quadro do Backup');
    assert.equal(prefsController.getPreferences().sidebarCollapsed, true);

    const reset = await boardController.resetDemoData();
    assert.equal(reset.status, 'applied');
    assert.equal(prefsController.getPreferences().sidebarCollapsed, true);
    assert.deepEqual(JSON.parse(data.get(USER_PREFERENCES_STORAGE_KEY) || '{}'), {
      theme: 'dark',
      sidebarCollapsed: true,
    });

    c1();
    c2();
  });

  it('13. PreferencesController sem peekSync preserva alteração local feita antes do load assíncrono e consolida patches', async () => {
    let resolveLoad!: (res: LoadPreferencesResult) => void;
    const loadPromise = new Promise<LoadPreferencesResult>((resolve) => {
      resolveLoad = resolve;
    });
    const updateCalls: Array<Partial<UserPreferences>> = [];

    const asyncRepo: UserPreferencesRepository = {
      kind: 'memory',
      capabilities: { supportsSyncRead: false, supportsExternalSync: false },
      load: () => loadPromise,
      save: async (prefs) => ({ ok: true, preferences: prefs, error: null }),
      update: async (patch) => {
        updateCalls.push(patch);
        return {
          ok: true,
          preferences: { ...DEFAULT_USER_PREFERENCES, ...patch },
          error: null,
        };
      },
      subscribeExternalChanges: () => () => {},
    };

    const controller = createPreferencesController({ repository: asyncRepo });
    const cleanup = controller.mount(() => {});

    // Usuário alterna tema e sidebar rapidamente antes mesmo de load() resolver
    controller.setTheme('dark');
    controller.setSidebarCollapsed(true);

    resolveLoad({
      status: 'ok',
      preferences: { theme: 'light', sidebarCollapsed: false },
      warnings: [],
      error: null,
    });
    await controller.ensureHydrated();
    await controller.waitForIdle();

    // Alterações locais prevaleceram sobre o load atrasado
    assert.deepEqual(controller.getPreferences(), { theme: 'dark', sidebarCollapsed: true });
    assert.deepEqual(updateCalls.reduce((acc, p) => ({ ...acc, ...p }), {}), {
      theme: 'dark',
      sidebarCollapsed: true,
    });
    cleanup();
  });
});
