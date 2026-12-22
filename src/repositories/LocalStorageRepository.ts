import { buildSeedState } from '../data/seed';
import { BoardState } from '../types';
import { migrateBoardIdsToUuid } from '../utils/id';
import {
  CURRENT_SCHEMA_VERSION,
  LoadStateResult,
  MigrationOutput,
  STORAGE_KEY,
  StorageAdapter,
  applyLoadSideEffects,
  buildExportPayload,
  createStateBackupDetailed,
  executeBackupRestore,
  getDefaultStorage,
  hasBackupAvailable,
  inspectBoardStateForHydration,
  migrateBoardState,
  preserveExternalConflictPayload,
  preserveInMemoryStatePreRestore,
  readRawState,
  saveBoardState,
  serializeBoardState,
  validateRawEnvelope,
} from '../utils/storage';
import {
  BoardMutationEnvelope,
  BoardMutationResult,
  BoardVersionState,
  cloneBoardVersionState,
  createInitialBoardVersionState,
} from './BoardMutations';
import {
  BackupOperationResult,
  BoardRepository,
  ConflictPreservationPayload,
  ExportedBoardSnapshot,
  ExternalBoardChangeEvent,
  LoadBoardResult,
  PreservationResult,
  RepositoryCapabilities,
  RepositoryError,
  RepositoryErrorCode,
  ResetBoardResult,
  SaveBoardOptions,
  SaveBoardResult,
  SyncBootstrapSnapshot,
} from './BoardRepository';
import { applyGranularMutationToState } from './localMutationAdapter';
import {
  USER_PREFERENCES_STORAGE_KEY,
  extractLegacyPreferencesFromRaw,
} from './LocalStoragePreferencesRepository';

export interface StorageEventLike {
  key: string | null;
  newValue: string | null;
}

export interface StorageEventTargetLike {
  addEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
  removeEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
}

export interface LocalStorageRepositoryOptions {
  /** Permite injetar um StorageAdapter em memória para testes Node sem DOM. */
  storage?: StorageAdapter | null;
  /** Permite injetar factory de estado inicial para testes. */
  seedFactory?: () => BoardState;
  /** Permite injetar migração customizada (ex.: simular falha de migração em testes). */
  migrate?: (parsed: Record<string, unknown>, fromVersion: number) => MigrationOutput;
  /** Permite injetar alvo de eventos `storage` para testes Node sem `window`. */
  eventTarget?: StorageEventTargetLike | null;
  /** Permite restringir mutações granulares a um identificador de usuário específico (isolamento em testes). */
  ownerUserId?: string | null;
}

function classifyErrorCode(message: string, quotaExceeded?: boolean): RepositoryErrorCode {
  if (quotaExceeded) return 'quota_exceeded';
  const normalized = message.toLowerCase();
  if (normalized.includes('cheio')) return 'quota_exceeded';
  if (normalized.includes('não está disponível') || normalized.includes('nao esta disponivel')) {
    return 'unavailable';
  }
  return 'unknown';
}

function toLoadBoardResult(result: LoadStateResult): LoadBoardResult {
  let error: RepositoryError | null = null;
  if (result.error) {
    let code: RepositoryErrorCode;
    if (result.status === 'corrupt') {
      code = 'corrupt';
    } else if (result.status === 'incompatible') {
      code = 'incompatible';
    } else {
      code = classifyErrorCode(result.error);
    }
    error = { code, message: result.error };
  }

  return {
    status: result.status,
    state: result.state,
    canPersist: result.canPersist,
    shouldPersistAfterLoad: result.shouldPersistAfterHydration,
    revision: result.loadedRaw ?? result.preservedRaw ?? null,
    migratedFromVersion: result.migratedFromVersion,
    backupAvailable: result.backupAvailable,
    warnings: result.warnings,
    error,
  };
}

function getDefaultEventTarget(): StorageEventTargetLike | null {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    return window as unknown as StorageEventTargetLike;
  }
  return null;
}

/**
 * Implementação de `BoardRepository` apoiada em `src/utils/storage.ts`,
 * preservando integralmente chaves, formatos v1, backups, migrações e
 * proteções contra corrupção ou perda de dados.
 */
export class LocalStorageRepository implements BoardRepository {
  readonly kind = 'local' as const;
  readonly capabilities: RepositoryCapabilities = {
    supportsBackup: true,
    supportsRawPreservation: true,
    supportsExternalSync: true,
    supportsSyncBootstrap: true,
    supportsGranularMutations: true,
  };

  private readonly hasInjectedStorage: boolean;
  private readonly injectedStorage: StorageAdapter | null;
  private readonly seedFactory: () => BoardState;
  private readonly migrate?: (
    parsed: Record<string, unknown>,
    fromVersion: number
  ) => MigrationOutput;
  private readonly hasInjectedEventTarget: boolean;
  private readonly injectedEventTarget: StorageEventTargetLike | null;
  private readonly ownerUserId: string | null;
  private versionState: BoardVersionState = {
    boardVersion: 1,
    columnVersions: {},
    taskVersions: {},
    revision: null,
  };

  constructor(options: LocalStorageRepositoryOptions = {}) {
    this.hasInjectedStorage = 'storage' in options;
    this.injectedStorage = options.storage ?? null;
    this.seedFactory = options.seedFactory ?? buildSeedState;
    this.migrate = options.migrate;
    this.hasInjectedEventTarget = 'eventTarget' in options;
    this.injectedEventTarget = options.eventTarget ?? null;
    this.ownerUserId = options.ownerUserId ?? null;
  }

  getVersionState(): BoardVersionState {
    return cloneBoardVersionState(this.versionState);
  }

  private syncVersionState(state: BoardState, revision: string | null, reset = false): void {
    if (reset || Object.keys(this.versionState.columnVersions).length === 0) {
      this.versionState = createInitialBoardVersionState(state, revision);
      return;
    }
    const columnVersions: Record<string, number> = {};
    for (const col of state.columns) {
      columnVersions[col.id] = this.versionState.columnVersions[col.id] ?? 1;
    }
    const taskVersions: Record<string, number> = {};
    for (const task of state.tasks) {
      taskVersions[task.id] = this.versionState.taskVersions[task.id] ?? 1;
    }
    this.versionState = {
      boardVersion: this.versionState.boardVersion,
      columnVersions,
      taskVersions,
      revision,
    };
  }

  private resolveStorage(): StorageAdapter | null {
    return this.hasInjectedStorage ? this.injectedStorage : getDefaultStorage();
  }

  private resolveEventTarget(): StorageEventTargetLike | null {
    return this.hasInjectedEventTarget ? this.injectedEventTarget : getDefaultEventTarget();
  }

  private inspectPlan(storage: StorageAdapter | null) {
    const plan = inspectBoardStateForHydration({
      storage,
      seedFactory: this.seedFactory,
      ...(this.migrate ? { migrate: this.migrate } : {}),
    });

    if (
      plan.result.status !== 'ok' &&
      plan.result.status !== 'migrated' &&
      plan.result.status !== 'recovered'
    ) {
      return plan;
    }

    const uuidMig = migrateBoardIdsToUuid(plan.result.state);
    if (!uuidMig.migrated) {
      return plan;
    }

    const hasExistingBackup = Boolean(plan.pending.backupBeforeWrite);
    const rawForBackup = plan.pending.backupBeforeWrite?.raw ?? plan.result.loadedRaw;
    const warnings = [
      ...plan.result.warnings,
      'Identificadores legados foram atualizados para UUID preservando as referências do quadro.',
    ];

    return {
      result: {
        ...plan.result,
        status: hasExistingBackup ? plan.result.status : ('migrated' as const),
        state: uuidMig.state,
        canPersist: false,
        shouldPersistAfterHydration: true,
        preservedRaw: hasExistingBackup ? plan.result.preservedRaw : rawForBackup,
        loadedRaw: hasExistingBackup ? plan.result.loadedRaw : null,
        warnings,
      },
      pending: {
        ...plan.pending,
        ...(!hasExistingBackup && rawForBackup
          ? { backupBeforeWrite: { raw: rawForBackup, reason: 'pre-migration' as const } }
          : {}),
      },
      hasPendingSideEffects:
        plan.hasPendingSideEffects || Boolean(!hasExistingBackup && rawForBackup),
    };
  }

  /**
   * Inspeção síncrona pura (zero escritas) para bootstrap sem flash visual.
   * Quando `hasPendingSideEffects` for `true`, o chamador deve executar `load()`
   * após a montagem para gravar backup/cópia corrompida com segurança.
   */
  peekSync(): SyncBootstrapSnapshot {
    const storage = this.resolveStorage();
    const plan = this.inspectPlan(storage);
    const result = toLoadBoardResult(plan.result);
    this.syncVersionState(result.state, result.revision, true);
    return {
      result,
      hasPendingSideEffects: plan.hasPendingSideEffects,
    };
  }

  async load(): Promise<LoadBoardResult> {
    const storage = this.resolveStorage();
    const plan = this.inspectPlan(storage);
    const finalized = plan.hasPendingSideEffects
      ? applyLoadSideEffects(plan, storage)
      : plan.result;
    const result = toLoadBoardResult(finalized);
    this.syncVersionState(result.state, result.revision, true);
    return result;
  }

  async applyMutation(envelope: BoardMutationEnvelope): Promise<BoardMutationResult> {
    const storage = this.resolveStorage();
    if (!storage) {
      return {
        ok: false,
        status: 'failed',
        versions: this.getVersionState(),
        revision: this.versionState.revision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: {
          code: 'unavailable',
          message: 'O armazenamento local não está disponível neste navegador.',
        },
      };
    }

    const currentRead = readRawState(storage);
    if (currentRead.status === 'error') {
      return {
        ok: false,
        status: 'failed',
        versions: this.getVersionState(),
        revision: this.versionState.revision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: {
          code: 'unavailable',
          message:
            currentRead.error ?? 'Não foi possível ler os dados salvos neste navegador.',
        },
      };
    }

    const currentRevision = currentRead.status === 'empty' ? null : currentRead.raw;
    if (
      envelope.concurrency &&
      'expectedRevision' in envelope.concurrency &&
      envelope.concurrency.expectedRevision !== undefined &&
      currentRevision !== envelope.concurrency.expectedRevision
    ) {
      return {
        ok: false,
        status: 'failed',
        versions: { ...this.getVersionState(), revision: currentRevision },
        revision: currentRevision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: {
          code: 'revision_conflict',
          message:
            'Os dados salvos foram alterados externamente. A mutação foi recusada para evitar sobrescrita silenciosa.',
          entity: 'board',
          expectedRevision: envelope.concurrency.expectedRevision,
          actualRevision: currentRevision,
        },
      };
    }

    const plan = this.inspectPlan(storage);
    if (
      plan.hasPendingSideEffects ||
      plan.result.status === 'corrupt' ||
      plan.result.status === 'incompatible' ||
      plan.result.status === 'error'
    ) {
      return {
        ok: false,
        status: 'failed',
        versions: this.getVersionState(),
        revision: currentRevision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: {
          code: 'persistence_failed',
          message:
            plan.result.error ??
            'Execute o carregamento inicial (load) para concluir backup e migração antes de aplicar mutações.',
        },
      };
    }

    const currentState = plan.result.state;
    const baseVersions = this.versionState;
    if (
      Object.keys(baseVersions.columnVersions).length === 0 ||
      baseVersions.revision !== currentRevision
    ) {
      this.syncVersionState(currentState, currentRevision);
    }

    const outcome = applyGranularMutationToState(
      currentState,
      this.versionState,
      envelope,
      { ownerUserId: this.ownerUserId }
    );

    if (!outcome.ok || outcome.status === 'failed') {
      return {
        ok: false,
        status: 'failed',
        versions: this.getVersionState(),
        revision: currentRevision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: outcome.error,
      };
    }

    if (outcome.status === 'noop') {
      return {
        ok: true,
        status: 'noop',
        versions: this.getVersionState(),
        revision: currentRevision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: null,
      };
    }

    const stateToPersist = this.attachLegacyPreferencesIfNeeded(outcome.nextState, storage);
    const saveResult = saveBoardState(stateToPersist, storage);
    if (!saveResult.ok) {
      const message =
        saveResult.error ?? 'Não foi possível salvar as alterações localmente neste navegador.';
      return {
        ok: false,
        status: 'failed',
        versions: this.getVersionState(),
        revision: currentRevision,
        ...(envelope.context?.idempotencyKey
          ? { idempotencyKey: envelope.context.idempotencyKey }
          : {}),
        affectedIds: { columns: [], tasks: [] },
        error: {
          code: saveResult.quotaExceeded ? 'quota_exceeded' : 'persistence_failed',
          message,
        },
      };
    }

    const nextRevision = saveResult.serialized ?? serializeBoardState(stateToPersist);
    this.versionState = {
      ...outcome.nextVersions,
      revision: nextRevision,
    };

    return {
      ok: true,
      status: 'applied',
      versions: this.getVersionState(),
      revision: nextRevision,
      ...(envelope.context?.idempotencyKey
        ? { idempotencyKey: envelope.context.idempotencyKey }
        : {}),
      affectedIds: outcome.affectedIds,
      error: null,
    };
  }

  async save(state: BoardState, options?: SaveBoardOptions): Promise<SaveBoardResult> {
    const storage = this.resolveStorage();
    if (!storage) {
      return {
        ok: false,
        revision: null,
        error: {
          code: 'unavailable',
          message: 'O armazenamento local não está disponível neste navegador.',
        },
      };
    }

    if (options && 'expectedRevision' in options && options.expectedRevision !== undefined) {
      const currentRead = readRawState(storage);
      if (currentRead.status === 'error') {
        return {
          ok: false,
          revision: null,
          error: {
            code: 'unavailable',
            message:
              currentRead.error ?? 'Não foi possível verificar a versão salva neste navegador.',
          },
        };
      }
      const currentRevision = currentRead.status === 'empty' ? null : currentRead.raw;
      if (currentRevision !== options.expectedRevision) {
        return {
          ok: false,
          revision: currentRevision,
          error: {
            code: 'conflict',
            message:
              'Os dados salvos foram alterados externamente. A gravação foi interrompida para evitar sobrescrita silenciosa.',
          },
        };
      }
    }

    // Proteção contra perda em falha parcial de migração (A05.4):
    // Não descarta theme/sidebarCollapsed legados de STORAGE_KEY enquanto a
    // chave independente de preferências ainda não tiver sido gravada com sucesso.
    const stateToPersist = this.attachLegacyPreferencesIfNeeded(state, storage);
    const result = saveBoardState(stateToPersist, storage);
    if (!result.ok) {
      const message =
        result.error ?? 'Não foi possível salvar as alterações localmente neste navegador.';
      return {
        ok: false,
        revision: null,
        error: {
          code: classifyErrorCode(message, result.quotaExceeded),
          message,
        },
      };
    }

    const nextRevision = result.serialized ?? serializeBoardState(stateToPersist);
    this.syncVersionState(state, nextRevision);

    return {
      ok: true,
      revision: nextRevision,
      error: null,
    };
  }

  private attachLegacyPreferencesIfNeeded(
    state: BoardState,
    storage: StorageAdapter
  ): BoardState {
    try {
      const prefsRaw = storage.getItem(USER_PREFERENCES_STORAGE_KEY);
      if (prefsRaw !== null && prefsRaw.trim() !== '') {
        return state;
      }
      const existingRaw = storage.getItem(STORAGE_KEY);
      const legacyPrefs = extractLegacyPreferencesFromRaw(existingRaw);
      if (!legacyPrefs) {
        return state;
      }
      return {
        ...state,
        ...legacyPrefs,
      } as BoardState;
    } catch {
      return state;
    }
  }

  async resetToSeed(seedState: BoardState): Promise<ResetBoardResult> {
    const storage = this.resolveStorage();
    if (!storage) {
      return {
        ok: false,
        revision: null,
        backupAvailable: false,
        backupCreated: false,
        backupError: null,
        error: {
          code: 'unavailable',
          message: 'O armazenamento local não está disponível neste navegador.',
        },
      };
    }

    let backupCreated = false;
    let backupError: RepositoryError | null = null;
    const existing = readRawState(storage);
    if (existing.status === 'ok' && existing.raw) {
      const backupRes = createStateBackupDetailed(existing.raw, 'pre-reset', storage);
      backupCreated = backupRes.ok;
      if (!backupRes.ok) {
        const message =
          backupRes.error ?? 'Não foi possível criar o backup anterior à restauração inicial.';
        backupError = {
          code: classifyErrorCode(message, backupRes.quotaExceeded),
          message,
        };
      }
    } else if (existing.status === 'error') {
      backupError = {
        code: 'unavailable',
        message:
          existing.error ?? 'Não foi possível ler os dados salvos para criar o backup pré-reset.',
      };
    }

    const seedToPersist = this.attachLegacyPreferencesIfNeeded(seedState, storage);
    const saveResult = saveBoardState(seedToPersist, storage);
    const backupAvailable = hasBackupAvailable(storage);

    if (!saveResult.ok) {
      const message =
        saveResult.error ?? 'Não foi possível restaurar os dados iniciais neste navegador.';
      return {
        ok: false,
        revision: null,
        backupAvailable,
        backupCreated,
        backupError,
        error: {
          code: classifyErrorCode(message, saveResult.quotaExceeded),
          message,
        },
      };
    }

    const nextRevision = saveResult.serialized ?? serializeBoardState(seedToPersist);
    this.syncVersionState(seedState, nextRevision, true);

    return {
      ok: true,
      revision: nextRevision,
      backupAvailable,
      backupCreated,
      backupError,
      error: null,
    };
  }

  async hasBackup(): Promise<boolean> {
    return hasBackupAvailable(this.resolveStorage());
  }

  async restoreFromBackup(): Promise<BackupOperationResult> {
    const storage = this.resolveStorage();
    const result = executeBackupRestore(storage, this.seedFactory);
    const backupAvailable = hasBackupAvailable(storage);

    if (!result.ok || !result.state) {
      const message = result.error ?? 'Não foi possível restaurar o backup.';
      const normalized = message.toLowerCase();
      let code: RepositoryErrorCode = classifyErrorCode(message);
      if (normalized.includes('nenhum backup')) {
        code = 'not_found';
      } else if (
        normalized.includes('não pôde ser validado') ||
        normalized.includes('falha ao sanitizar')
      ) {
        code = 'corrupt';
      }
      return {
        ok: false,
        state: null,
        revision: null,
        backupAvailable,
        warnings: [],
        error: { code, message },
      };
    }

    const uuidMig = migrateBoardIdsToUuid(result.state);
    let finalState = uuidMig.state;
    let finalRevision = result.savedRaw;
    const warnings = [...result.warnings];

    if (uuidMig.migrated && storage) {
      const stateToPersist = this.attachLegacyPreferencesIfNeeded(finalState, storage);
      const saved = saveBoardState(stateToPersist, storage);
      if (saved.ok) {
        finalRevision = saved.serialized ?? serializeBoardState(stateToPersist);
      }
      warnings.push(
        'Identificadores legados do backup foram atualizados para UUID preservando as referências do quadro.'
      );
    }

    this.syncVersionState(finalState, finalRevision, true);

    return {
      ok: true,
      state: finalState,
      revision: finalRevision,
      backupAvailable,
      warnings,
      error: null,
    };
  }

  async preserveBeforeReplace(state: BoardState, reason: string): Promise<PreservationResult> {
    const storage = this.resolveStorage();
    const result = preserveInMemoryStatePreRestore(state, reason, storage);
    if (!result.ok) {
      const message =
        result.error ??
        'Não foi possível preservar suas alterações em memória antes da atualização.';
      return {
        ok: false,
        error: {
          code: classifyErrorCode(message, result.quotaExceeded),
          message,
        },
      };
    }
    return { ok: true, error: null };
  }

  async preserveConflict(
    payload: ConflictPreservationPayload,
    reason: string
  ): Promise<PreservationResult> {
    const storage = this.resolveStorage();
    const raw =
      payload.raw !== undefined
        ? payload.raw
        : payload.state
        ? serializeBoardState(payload.state)
        : '';

    if (!raw || !raw.trim()) {
      return { ok: true, error: null };
    }

    const result = preserveExternalConflictPayload(raw, reason, storage);
    if (!result.ok) {
      const message =
        result.error ?? 'Não foi possível preservar a versão da outra aba antes de salvar.';
      return {
        ok: false,
        error: {
          code: classifyErrorCode(message, result.quotaExceeded),
          message,
        },
      };
    }

    return { ok: true, error: null };
  }

  exportPayload(state: BoardState): ExportedBoardSnapshot {
    return buildExportPayload(state);
  }

  subscribeExternalChanges(listener: (event: ExternalBoardChangeEvent) => void): () => void {
    const target = this.resolveEventTarget();
    if (!target) {
      return () => {};
    }

    const handler = (event: StorageEventLike) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;

      const incomingRaw = event.key === null ? null : event.newValue;
      if (incomingRaw === null || incomingRaw.trim() === '') {
        listener({
          type: 'removed',
          reason:
            'Os dados salvos foram removidos em outra aba. O salvamento automático foi pausado para proteger as informações desta aba.',
        });
        return;
      }

      const envelope = validateRawEnvelope(incomingRaw);
      if (envelope.status === 'incompatible') {
        listener({
          type: 'incompatible',
          rawPayload: incomingRaw,
          reason:
            'Outra aba gravou dados em uma versão mais recente do formato. O salvamento automático foi pausado.',
        });
        return;
      }

      if (envelope.status === 'corrupt') {
        listener({
          type: 'corrupt',
          rawPayload: incomingRaw,
          reason:
            'Outra aba gravou dados inválidos ou corrompidos. O salvamento automático foi pausado para evitar perda de informações.',
        });
        return;
      }

      try {
        const migrated = migrateBoardState(envelope.parsed, envelope.version, this.seedFactory);
        const uuidMig = migrateBoardIdsToUuid(migrated.state);
        listener({
          type: 'updated',
          state: {
            ...uuidMig.state,
            schemaVersion: CURRENT_SCHEMA_VERSION,
          },
          revision: incomingRaw,
          warnings: uuidMig.migrated
            ? [
                ...migrated.warnings,
                'Identificadores legados foram atualizados para UUID preservando as referências do quadro.',
              ]
            : migrated.warnings,
        });
      } catch {
        listener({
          type: 'corrupt',
          rawPayload: incomingRaw,
          reason:
            'Outra aba gravou dados que não puderam ser validados com segurança. O salvamento automático foi pausado.',
        });
      }
    };

    target.addEventListener('storage', handler);
    return () => {
      target.removeEventListener('storage', handler);
    };
  }
}

export function createLocalStorageRepository(
  options: LocalStorageRepositoryOptions = {}
): BoardRepository {
  return new LocalStorageRepository(options);
}
