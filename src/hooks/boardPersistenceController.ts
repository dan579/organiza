import { buildSeedState } from '../data/seed';
import {
  BoardLoadStatus,
  BoardRepository,
  ExportedBoardSnapshot,
  ExternalBoardChangeEvent,
} from '../repositories/BoardRepository';
import { BoardState } from '../types';
import { MutationResult } from '../utils/boardOps';

export interface ExternalStorageConflict {
  externalRaw: string;
  externalState: BoardState | null;
  warnings: string[];
  reason: string;
  detectedAt: string;
  /** Revisão opaca esperada pelo repositório ao forçar gravação local via `keepLocalChanges`. */
  expectedRevision?: string | null;
}

export interface RestoreBackupActionResult {
  ok: boolean;
  error: string | null;
  warnings: string[];
}

export interface ConflictActionResult {
  ok: boolean;
  error: string | null;
}

export interface ResetDemoActionResult extends MutationResult {
  backupAvailable: boolean;
  backupCreated: boolean;
  backupError: string | null;
}

export interface PersistenceSnapshot {
  state: BoardState;
  isHydrated: boolean;
  isSaving: boolean;
  canPersist: boolean;
  storageStatus: BoardLoadStatus;
  storageWarnings: string[];
  backupAvailable: boolean;
  storageError: string | null;
  saveFailed: boolean;
  externalConflict: ExternalStorageConflict | null;
}

export interface BoardPersistenceControllerOptions {
  repository: BoardRepository;
  seedFactory?: () => BoardState;
}

export function buildMutationResult<T = undefined>(
  status: MutationResult<T>['status'],
  persistenceActive: boolean,
  reason: string | null = null,
  data?: T
): MutationResult<T> {
  const changed = status === 'applied';
  return {
    status,
    changed,
    persisted: changed && persistenceActive,
    reason:
      reason ??
      (changed && !persistenceActive
        ? 'Alteração aplicada apenas em memória (salvamento automático pausado).'
        : null),
    ...(data !== undefined ? { data } : {}),
  };
}

/**
 * Gera uma assinatura em memória apenas para evitar gravações redundantes e
 * detectar alterações locais não persistidas. Não é confundida com a revisão
 * opaca controlada pelo `BoardRepository`.
 */
function computeBoardFingerprint(state: BoardState): string {
  return JSON.stringify(state);
}

/**
 * Controlador assíncrono de persistência desacoplado do React para garantir:
 * - hidratação segura com ou sem `peekSync()` (incluindo React StrictMode);
 * - fila sequencial de gravações com consolidação de mutações rápidas;
 * - controle de revisão (`expectedRevision`) e resolução explícita de conflitos;
 * - assinatura e cancelamento de eventos externos;
 * - testabilidade direta em Node sem DOM.
 */
export class BoardPersistenceController {
  private readonly repository: BoardRepository;
  private readonly seedFactory: () => BoardState;

  private state: BoardState;
  private isHydrated: boolean;
  private isSaving = false;
  private canPersist: boolean;
  private storageStatus: BoardLoadStatus;
  private storageWarnings: string[];
  private backupAvailable: boolean;
  private storageError: string | null;
  private saveFailed = false;
  private externalConflict: ExternalStorageConflict | null = null;

  private currentRevision: string | null = null;
  private lastPersistedFingerprint: string | null = null;
  private needsLoad: boolean;
  private shouldPersistAfterBootstrap = false;
  private hydrationDone = false;
  private hydrationPromise: Promise<void> | null = null;
  private userMutatedBeforeHydration = false;

  private isFlushingSaves = false;
  private inFlightFingerprint: string | null = null;
  private pendingSaveState: BoardState | null = null;
  private pendingSaveFingerprint: string | null = null;
  private idleWaiters: Array<() => void> = [];
  private operationEpoch = 0;

  private activeMountToken = 0;
  private listener: ((snapshot: PersistenceSnapshot) => void) | null = null;
  private unsubscribeExternal: (() => void) | null = null;

  constructor(options: BoardPersistenceControllerOptions) {
    this.repository = options.repository;
    this.seedFactory = options.seedFactory ?? buildSeedState;

    if (typeof this.repository.peekSync === 'function') {
      const peek = this.repository.peekSync();
      const res = peek.result;
      this.state = res.state;
      this.storageStatus = res.status;
      this.storageWarnings = res.warnings;
      this.backupAvailable = res.backupAvailable;
      this.storageError = res.error?.message ?? null;
      this.currentRevision = res.revision;

      if (peek.hasPendingSideEffects) {
        this.isHydrated = false;
        this.canPersist = false;
        this.needsLoad = true;
        this.lastPersistedFingerprint = null;
      } else {
        this.isHydrated = true;
        this.canPersist = res.canPersist;
        this.needsLoad = false;
        this.hydrationDone = true;
        this.shouldPersistAfterBootstrap = res.canPersist && res.shouldPersistAfterLoad;
        this.lastPersistedFingerprint = res.shouldPersistAfterLoad
          ? null
          : computeBoardFingerprint(res.state);
      }
    } else {
      const fallback = this.seedFactory();
      this.state = fallback;
      this.isHydrated = false;
      this.canPersist = false;
      this.storageStatus = 'empty';
      this.storageWarnings = [];
      this.backupAvailable = false;
      this.storageError = null;
      this.currentRevision = null;
      this.lastPersistedFingerprint = null;
      this.needsLoad = true;
    }
  }

  getSnapshot(): PersistenceSnapshot {
    return {
      state: this.state,
      isHydrated: this.isHydrated,
      isSaving: this.isSaving,
      canPersist: this.canPersist,
      storageStatus: this.storageStatus,
      storageWarnings: this.storageWarnings,
      backupAvailable: this.backupAvailable,
      storageError: this.storageError,
      saveFailed: this.saveFailed,
      externalConflict: this.externalConflict,
    };
  }

  getState(): BoardState {
    return this.state;
  }

  isPersistenceActive(): boolean {
    return this.isHydrated && this.canPersist && !this.saveFailed;
  }

  private emit(): void {
    if (this.listener) {
      this.listener(this.getSnapshot());
    }
  }

  private computeHasLocalChanges(): boolean {
    if (this.saveFailed) return true;
    if (this.isFlushingSaves || this.pendingSaveState !== null) return true;
    if (this.lastPersistedFingerprint === null) return true;
    return computeBoardFingerprint(this.state) !== this.lastPersistedFingerprint;
  }

  private resolveIdleWaiters(): void {
    if (this.isFlushingSaves || this.pendingSaveState !== null) return;
    if (this.idleWaiters.length === 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  /** Aguarda o esvaziamento da fila de persistência (útil para testes e diagnósticos). */
  waitForIdle(): Promise<void> {
    if (!this.isFlushingSaves && this.pendingSaveState === null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  /**
   * Conecta um ouvinte de interface e inicia a hidratação/assinatura externa.
   * Seguro sob React StrictMode: um cleanup antigo não desmonta uma nova montagem.
   */
  mount(onSnapshot: (snapshot: PersistenceSnapshot) => void): () => void {
    const token = ++this.activeMountToken;
    this.listener = onSnapshot;

    if (!this.unsubscribeExternal) {
      this.unsubscribeExternal = this.repository.subscribeExternalChanges((event) => {
        this.handleExternalEvent(event);
      });
    }

    if (this.needsLoad) {
      void this.ensureHydrated();
    } else if (this.shouldPersistAfterBootstrap) {
      this.shouldPersistAfterBootstrap = false;
      this.enqueueSave(this.state);
    }

    // Sincroniza imediatamente caso o estado tenha mudado entre render e efeito.
    this.emit();

    return () => {
      if (this.activeMountToken !== token) return;
      this.listener = null;
      if (this.unsubscribeExternal) {
        this.unsubscribeExternal();
        this.unsubscribeExternal = null;
      }
    };
  }

  /** Garante que `repository.load()` execute no máximo uma vez de forma concorrente. */
  ensureHydrated(): Promise<void> {
    if (this.hydrationDone || !this.needsLoad) {
      return Promise.resolve();
    }
    if (this.hydrationPromise) {
      return this.hydrationPromise;
    }

    const epochAtStart = this.operationEpoch;
    this.hydrationPromise = (async () => {
      try {
        const loaded = await this.repository.load();
        if (epochAtStart !== this.operationEpoch) {
          this.hydrationDone = true;
          this.needsLoad = false;
          return;
        }

        const adoptLoadedState = !this.userMutatedBeforeHydration;
        if (adoptLoadedState) {
          this.state = loaded.state;
        }

        this.currentRevision = loaded.revision;
        this.storageStatus = loaded.status;
        this.storageWarnings = loaded.warnings;
        this.backupAvailable = loaded.backupAvailable;
        this.storageError = loaded.error?.message ?? null;
        this.canPersist = loaded.canPersist;
        this.isHydrated = true;
        this.hydrationDone = true;
        this.needsLoad = false;

        const loadedFingerprint = computeBoardFingerprint(loaded.state);
        if (loaded.shouldPersistAfterLoad) {
          this.lastPersistedFingerprint = null;
        } else {
          this.lastPersistedFingerprint = loadedFingerprint;
        }

        this.emit();

        if (
          loaded.canPersist &&
          (loaded.shouldPersistAfterLoad || this.userMutatedBeforeHydration)
        ) {
          this.enqueueSave(this.state);
        }
      } catch (err) {
        if (epochAtStart !== this.operationEpoch) {
          this.hydrationDone = true;
          this.needsLoad = false;
          return;
        }
        this.isHydrated = true;
        this.canPersist = false;
        this.hydrationDone = true;
        this.needsLoad = false;
        this.storageStatus = 'error';
        this.storageError =
          err instanceof Error && err.message
            ? err.message
            : 'Não foi possível carregar os dados salvos.';
        this.emit();
      } finally {
        this.hydrationPromise = null;
      }
    })();

    return this.hydrationPromise;
  }

  /** Substitui o estado local de forma síncrona e agenda persistência sequencial quando permitido. */
  commitLocalState(next: BoardState): BoardState {
    if (Object.is(next, this.state)) return this.state;
    this.state = next;
    if (!this.isHydrated) {
      this.userMutatedBeforeHydration = true;
      this.emit();
      return next;
    }
    this.emit();
    this.enqueueSave(next);
    return next;
  }

  /** Aplica um updater puro sobre a referência mais recente do estado. */
  updateLocalState(updater: (prev: BoardState) => BoardState): BoardState {
    return this.commitLocalState(updater(this.state));
  }

  private enqueueSave(targetState: BoardState): void {
    if (!this.isHydrated || !this.canPersist) {
      return;
    }

    const fp = computeBoardFingerprint(targetState);

    if (this.isFlushingSaves) {
      if (fp === this.inFlightFingerprint) {
        this.pendingSaveState = null;
        this.pendingSaveFingerprint = null;
      } else {
        this.pendingSaveState = targetState;
        this.pendingSaveFingerprint = fp;
      }
      return;
    }

    if (fp === this.lastPersistedFingerprint && !this.saveFailed) {
      return;
    }

    this.pendingSaveState = targetState;
    this.pendingSaveFingerprint = fp;
    void this.flushSaveQueue();
  }

  private async flushSaveQueue(): Promise<void> {
    if (this.isFlushingSaves) return;
    this.isFlushingSaves = true;

    try {
      while (this.pendingSaveState !== null && this.canPersist) {
        const targetState = this.pendingSaveState;
        const targetFp = this.pendingSaveFingerprint ?? computeBoardFingerprint(targetState);
        this.pendingSaveState = null;
        this.pendingSaveFingerprint = null;

        if (targetFp === this.lastPersistedFingerprint && !this.saveFailed) {
          continue;
        }

        const epoch = this.operationEpoch;
        const expectedRevision = this.currentRevision;
        this.inFlightFingerprint = targetFp;
        if (!this.isSaving) {
          this.isSaving = true;
          this.emit();
        }

        let result;
        try {
          result = await this.repository.save(targetState, { expectedRevision });
        } catch (err) {
          result = {
            ok: false,
            revision: null,
            error: {
              code: 'unknown' as const,
              message:
                err instanceof Error && err.message
                  ? err.message
                  : 'Não foi possível salvar as alterações localmente.',
            },
          };
        }

        // Operação foi superada por conflito, evento externo, restore ou reset.
        if (epoch !== this.operationEpoch) {
          break;
        }

        if (result.ok) {
          this.currentRevision = result.revision;
          this.lastPersistedFingerprint = targetFp;
          this.saveFailed = false;
          this.storageError = null;
          continue;
        }

        if (result.error?.code === 'conflict') {
          await this.handleSaveConflict(
            result.revision,
            result.error.message,
            epoch
          );
          break;
        }

        // Erro não-conflito (ex.: quota excedida, indisponível): preserva estado local e evita loop infinito.
        this.saveFailed = true;
        this.storageError =
          result.error?.message ?? 'Não foi possível salvar as alterações localmente.';
        break;
      }
    } finally {
      this.inFlightFingerprint = null;
      this.isFlushingSaves = false;
      this.isSaving = false;
      this.emit();
      this.resolveIdleWaiters();
    }
  }

  private async handleSaveConflict(
    externalRevision: string | null,
    message: string,
    epochAtFailure: number
  ): Promise<void> {
    if (epochAtFailure !== this.operationEpoch) return;

    this.operationEpoch++;
    this.pendingSaveState = null;
    this.pendingSaveFingerprint = null;
    this.canPersist = false;
    this.saveFailed = false;

    const existingExternalState = this.externalConflict?.externalState ?? null;
    const existingWarnings = this.externalConflict?.warnings ?? [];

    this.externalConflict = {
      externalRaw: externalRevision ?? this.externalConflict?.externalRaw ?? '',
      externalState: existingExternalState,
      warnings: existingWarnings,
      reason: message,
      detectedAt: new Date().toISOString(),
      expectedRevision: externalRevision,
    };

    let preservationError: string | null = null;
    if (
      this.repository.capabilities.supportsRawPreservation &&
      externalRevision &&
      externalRevision.trim()
    ) {
      const preserved = await this.repository.preserveConflict(
        { raw: externalRevision },
        'save-conflict'
      );
      if (!preserved.ok) {
        preservationError =
          preserved.error?.message ??
          'Não foi possível preservar a versão conflitante externamente.';
      }
    }

    this.storageError = preservationError;
    this.emit();
  }

  private handleExternalEvent(event: ExternalBoardChangeEvent): void {
    if (!this.isHydrated) {
      return;
    }

    if (event.type === 'updated') {
      // Ignora eco da própria revisão já conhecida.
      if (event.revision !== null && event.revision === this.currentRevision) {
        return;
      }

      // Se um save já acusou conflito antes da chegada do evento, enriquece o conflito existente.
      if (this.externalConflict && !this.externalConflict.externalState) {
        this.externalConflict = {
          ...this.externalConflict,
          externalRaw: event.revision ?? this.externalConflict.externalRaw,
          externalState: event.state,
          warnings: event.warnings,
          expectedRevision:
            event.revision !== null
              ? event.revision
              : this.externalConflict.expectedRevision,
        };
        this.emit();
        return;
      }

      if (this.computeHasLocalChanges() || !this.canPersist) {
        this.operationEpoch++;
        this.pendingSaveState = null;
        this.pendingSaveFingerprint = null;
        this.canPersist = false;
        this.isSaving = false;
        this.storageError = null;
        this.externalConflict = {
          externalRaw: event.revision ?? '',
          externalState: event.state,
          warnings: event.warnings,
          reason:
            'Os dados foram alterados em outra aba enquanto esta aba possuía alterações próprias ou estava em modo protegido.',
          detectedAt: new Date().toISOString(),
          expectedRevision: event.revision,
        };
        this.emit();
        return;
      }

      // Sem alterações locais: aplica atualização externa de forma transparente.
      this.operationEpoch++;
      this.pendingSaveState = null;
      this.pendingSaveFingerprint = null;
      this.state = event.state;
      this.currentRevision = event.revision;
      this.lastPersistedFingerprint = computeBoardFingerprint(event.state);
      this.saveFailed = false;
      this.isSaving = false;
      this.storageWarnings = event.warnings;
      this.storageStatus = event.warnings.length > 0 ? 'recovered' : 'ok';
      this.storageError = null;
      this.externalConflict = null;
      this.emit();
      return;
    }

    // Eventos 'removed', 'corrupt' ou 'incompatible': pausa auto-save imediatamente.
    this.operationEpoch++;
    this.pendingSaveState = null;
    this.pendingSaveFingerprint = null;
    this.canPersist = false;
    this.isSaving = false;
    this.storageError = null;

    if (event.type === 'removed') {
      this.externalConflict = {
        externalRaw: '',
        externalState: null,
        warnings: [],
        reason: event.reason,
        detectedAt: new Date().toISOString(),
        expectedRevision: null,
      };
    } else {
      const raw = event.rawPayload ?? '';
      this.externalConflict = {
        externalRaw: raw,
        externalState: null,
        warnings: [],
        reason: event.reason,
        detectedAt: new Date().toISOString(),
        expectedRevision: raw || undefined,
      };
    }

    this.emit();
  }

  dismissStorageError(): void {
    if (this.storageError === null) return;
    this.storageError = null;
    this.emit();
  }

  dismissStorageWarnings(): void {
    if (this.storageWarnings.length === 0) return;
    this.storageWarnings = [];
    this.emit();
  }

  exportPayload(state: BoardState = this.state): ExportedBoardSnapshot {
    return this.repository.exportPayload(state);
  }

  async restoreFromBackup(): Promise<RestoreBackupActionResult> {
    const result = await this.repository.restoreFromBackup();
    if (!result.ok || !result.state) {
      const message = result.error?.message ?? 'Não foi possível restaurar o backup.';
      this.storageError = message;
      this.backupAvailable = result.backupAvailable;
      this.emit();
      return { ok: false, error: message, warnings: [] };
    }

    this.operationEpoch++;
    this.pendingSaveState = null;
    this.pendingSaveFingerprint = null;
    this.isSaving = false;
    this.state = result.state;
    this.currentRevision = result.revision;
    this.lastPersistedFingerprint = computeBoardFingerprint(result.state);
    this.saveFailed = false;
    this.canPersist = true;
    this.isHydrated = true;
    this.hydrationDone = true;
    this.needsLoad = false;
    this.userMutatedBeforeHydration = false;
    this.externalConflict = null;
    this.storageStatus = 'recovered';
    this.storageWarnings = result.warnings;
    this.storageError = null;
    this.backupAvailable = result.backupAvailable;
    this.emit();
    return { ok: true, error: null, warnings: result.warnings };
  }

  async acceptExternalChanges(): Promise<ConflictActionResult> {
    const conflict = this.externalConflict;
    if (!conflict?.externalState) {
      return { ok: false, error: 'Não há dados válidos da outra aba para aplicar.' };
    }

    const preserved = await this.repository.preserveBeforeReplace(this.state, 'pre-restore');
    if (!preserved.ok) {
      const message =
        preserved.error?.message ??
        'Não foi possível preservar suas alterações em memória antes da atualização.';
      this.storageError = message;
      this.emit();
      return { ok: false, error: message };
    }

    const nextState = conflict.externalState;
    this.operationEpoch++;
    this.pendingSaveState = null;
    this.pendingSaveFingerprint = null;
    this.isSaving = false;
    this.state = nextState;
    this.currentRevision =
      conflict.expectedRevision !== undefined
        ? conflict.expectedRevision
        : conflict.externalRaw || null;
    this.lastPersistedFingerprint = computeBoardFingerprint(nextState);
    this.saveFailed = false;
    this.canPersist = true;
    this.storageStatus = conflict.warnings.length > 0 ? 'recovered' : 'ok';
    this.storageWarnings = conflict.warnings;
    this.storageError = null;
    this.externalConflict = null;
    this.emit();
    return { ok: true, error: null };
  }

  async keepLocalChanges(): Promise<ConflictActionResult> {
    const conflict = this.externalConflict;
    if (
      conflict &&
      ((conflict.externalRaw && conflict.externalRaw.trim()) || conflict.externalState)
    ) {
      const preserved = await this.repository.preserveConflict(
        {
          raw: conflict.externalRaw || undefined,
          state: conflict.externalState,
        },
        'conflict-keep-local'
      );
      if (!preserved.ok) {
        const message =
          preserved.error?.message ??
          'Não foi possível preservar a versão da outra aba antes de salvar.';
        this.storageError = message;
        this.emit();
        return { ok: false, error: message };
      }
    }

    const snapshotToSave = this.state;
    const savedFingerprint = computeBoardFingerprint(snapshotToSave);
    this.operationEpoch++;
    const epoch = this.operationEpoch;
    this.pendingSaveState = null;
    this.pendingSaveFingerprint = null;
    this.isSaving = true;
    this.emit();

    const saveOptions =
      conflict && conflict.expectedRevision !== undefined
        ? { expectedRevision: conflict.expectedRevision }
        : undefined;

    const saveResult = await this.repository.save(snapshotToSave, saveOptions);

    if (epoch !== this.operationEpoch) {
      return {
        ok: false,
        error: 'A resolução do conflito foi interrompida por uma atualização mais recente.',
      };
    }

    if (!saveResult.ok) {
      this.isSaving = false;
      if (saveResult.error?.code === 'conflict') {
        await this.handleSaveConflict(
          saveResult.revision,
          saveResult.error.message,
          epoch
        );
        return { ok: false, error: saveResult.error.message };
      }
      const message =
        saveResult.error?.message ?? 'Não foi possível salvar as alterações locais.';
      this.saveFailed = true;
      this.storageError = message;
      this.emit();
      return { ok: false, error: message };
    }

    this.currentRevision = saveResult.revision;
    this.lastPersistedFingerprint = savedFingerprint;
    this.saveFailed = false;
    this.canPersist = true;
    this.isSaving = false;
    this.externalConflict = null;
    this.storageStatus = 'ok';
    this.storageError = null;
    this.emit();

    // Se o usuário editou enquanto o save do conflito estava em andamento, agenda o delta.
    if (computeBoardFingerprint(this.state) !== savedFingerprint) {
      this.enqueueSave(this.state);
    }

    return { ok: true, error: null };
  }

  async resetDemoData(): Promise<ResetDemoActionResult> {
    const current = this.state;
    const next: BoardState = {
      ...this.seedFactory(),
      schemaVersion: current.schemaVersion ?? 1,
    };

    const result = await this.repository.resetToSeed(next);
    this.backupAvailable = result.backupAvailable;
    const backupErrorMsg = result.backupError?.message ?? null;
    const backupCreated = result.backupCreated ?? false;

    if (!result.ok) {
      const message =
        result.error?.message ?? 'Não foi possível restaurar os dados iniciais.';
      this.saveFailed = true;
      this.storageError = message;
      this.emit();
      return {
        ...buildMutationResult('failed', false, message),
        backupAvailable: result.backupAvailable,
        backupCreated,
        backupError: backupErrorMsg,
      };
    }

    this.operationEpoch++;
    this.pendingSaveState = null;
    this.pendingSaveFingerprint = null;
    this.isSaving = false;
    this.state = next;
    this.currentRevision = result.revision;
    this.lastPersistedFingerprint = computeBoardFingerprint(next);
    this.saveFailed = false;
    this.canPersist = true;
    this.isHydrated = true;
    this.hydrationDone = true;
    this.needsLoad = false;
    this.userMutatedBeforeHydration = false;
    this.storageStatus = 'ok';
    this.storageWarnings = [];
    this.externalConflict = null;

    if (backupErrorMsg) {
      const warningMsg = `Os dados iniciais foram restaurados, mas não foi possível criar o backup anterior: ${backupErrorMsg}`;
      this.storageError = warningMsg;
      this.emit();
      return {
        ...buildMutationResult('applied', true, warningMsg),
        backupAvailable: result.backupAvailable,
        backupCreated: false,
        backupError: backupErrorMsg,
      };
    }

    this.storageError = null;
    this.emit();
    return {
      ...buildMutationResult('applied', true),
      backupAvailable: result.backupAvailable,
      backupCreated,
      backupError: null,
    };
  }
}

export function createBoardPersistenceController(
  options: BoardPersistenceControllerOptions
): BoardPersistenceController {
  return new BoardPersistenceController(options);
}
