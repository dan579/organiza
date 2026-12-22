import { BoardState, UserPreferences } from '../types';
import {
  BoardMutationEnvelope,
  BoardMutationResult,
  BoardVersionState,
} from './BoardMutations';

export type { UserPreferences };
export * from './BoardMutations';

export type BoardLoadStatus =
  | 'empty'
  | 'ok'
  | 'migrated'
  | 'recovered'
  | 'corrupt'
  | 'incompatible'
  | 'error';

export type RepositoryErrorCode =
  | 'unavailable'
  | 'quota_exceeded'
  | 'conflict'
  | 'corrupt'
  | 'incompatible'
  | 'unauthorized'
  | 'network'
  | 'not_found'
  | 'unknown';

export interface RepositoryError {
  code: RepositoryErrorCode;
  message: string;
}

export interface RepositoryCapabilities {
  /** Indica se o repositório gerencia backup e restauração de snapshots. */
  supportsBackup: boolean;
  /** Indica se o repositório consegue preservar payloads brutos corrompidos ou conflitantes. */
  supportsRawPreservation: boolean;
  /** Indica se o repositório notifica alterações externas (outras abas ou tempo real). */
  supportsExternalSync: boolean;
  /** Indica se o repositório oferece inspeção síncrona pura para bootstrap sem flash visual. */
  supportsSyncBootstrap: boolean;
  /** Indica se o repositório aceita comandos granulares com versionamento otimista. */
  supportsGranularMutations?: boolean;
}

export interface ExportedBoardSnapshot extends BoardState {
  schemaVersion: number;
  exportedAt: string;
}

export interface LoadBoardResult {
  status: BoardLoadStatus;
  /** Estado em memória para exibição; quando `canPersist` for `false`, não deve ser salvo automaticamente. */
  state: BoardState;
  canPersist: boolean;
  /** Verdadeiro apenas quando houve migração/recuperação segura pronta para gravação após backup. */
  shouldPersistAfterLoad: boolean;
  /** Token opaco representando a revisão persistida atual (nulo quando vazio ou não gravável). */
  revision: string | null;
  migratedFromVersion: number | null;
  backupAvailable: boolean;
  warnings: string[];
  error: RepositoryError | null;
}

export interface SyncBootstrapSnapshot {
  result: LoadBoardResult;
  /** Indica se há efeitos colaterais pendentes (backup/preservação) que devem ser concluídos via `load()`. */
  hasPendingSideEffects: boolean;
}

export interface SaveBoardOptions {
  /**
   * Revisão esperada atualmente armazenada. Quando informada, a gravação é
   * recusada com `error.code === 'conflict'` se a revisão persistida divergir.
   */
  expectedRevision?: string | null;
}

export interface SaveBoardResult {
  ok: boolean;
  revision: string | null;
  error: RepositoryError | null;
}

export interface ResetBoardResult extends SaveBoardResult {
  backupAvailable: boolean;
  /** Verdadeiro quando havia dados anteriores salvos e o backup pré-reset foi criado com sucesso. */
  backupCreated?: boolean;
  /** Erro ocorrido ao tentar criar o backup pré-reset (quando não foi possível gravá-lo). */
  backupError?: RepositoryError | null;
}

export interface BackupOperationResult {
  ok: boolean;
  state: BoardState | null;
  revision: string | null;
  backupAvailable: boolean;
  warnings: string[];
  error: RepositoryError | null;
}

export interface PreservationResult {
  ok: boolean;
  error: RepositoryError | null;
}

export interface ConflictPreservationPayload {
  raw?: string;
  state?: BoardState | null;
}

export type ExternalBoardChangeEvent =
  | {
      type: 'updated';
      state: BoardState;
      revision: string | null;
      warnings: string[];
    }
  | {
      type: 'removed';
      reason: string;
    }
  | {
      type: 'corrupt' | 'incompatible';
      rawPayload?: string;
      reason: string;
    };

/**
 * Contrato assíncrono de persistência do Organiza, desacoplado de detalhes de
 * armazenamento físico (LocalStorage hoje, Supabase ou outros backends futuramente).
 */
export interface BoardRepository {
  readonly kind: 'local' | 'supabase' | 'memory';
  readonly capabilities: RepositoryCapabilities;

  /**
   * Inspeção síncrona pura opcional (sem escritas ou efeitos colaterais).
   * Permite que repositórios locais evitem flash visual na inicialização sem
   * exigir suporte síncrono de repositórios remotos como Supabase.
   */
  peekSync?(): SyncBootstrapSnapshot;

  /** Carrega o quadro, aplicando validações, migrações e proteções antes de liberar escrita. */
  load(): Promise<LoadBoardResult>;

  /** Persiste o estado do quadro, respeitando `expectedRevision` quando informado. */
  save(state: BoardState, options?: SaveBoardOptions): Promise<SaveBoardResult>;

  /** Retorna o snapshot atual de versões por entidade quando suportado pelo repositório. */
  getVersionState?(): BoardVersionState;

  /**
   * Executa um comando granular com pré-condições de concorrência otimista.
   * No LocalStorage é adaptado sobre as regras puras de `boardOps`; em backends
   * relacionais futuros deve mapear para operações atômicas/transacionais.
   */
  applyMutation?(envelope: BoardMutationEnvelope): Promise<BoardMutationResult>;

  /** Substitui o estado persistido pelo estado inicial de demonstração, com backup prévio quando suportado. */
  resetToSeed(seedState: BoardState): Promise<ResetBoardResult>;

  /** Informa se há backup válido disponível para restauração. */
  hasBackup(): Promise<boolean>;

  /** Valida backup, preserva o estado atual e grava o estado restaurado com segurança. */
  restoreFromBackup(): Promise<BackupOperationResult>;

  /** Preserva o estado atual em memória antes de substituí-lo por uma versão externa. */
  preserveBeforeReplace(state: BoardState, reason: string): Promise<PreservationResult>;

  /** Preserva uma versão externa conflitante sem sobrescrever o backup principal válido. */
  preserveConflict(
    payload: ConflictPreservationPayload,
    reason: string
  ): Promise<PreservationResult>;

  /** Constrói payload versionado para exportação JSON. */
  exportPayload(state: BoardState): ExportedBoardSnapshot;

  /** Inscreve um ouvinte para alterações externas e retorna a função de cancelamento (`unsubscribe`). */
  subscribeExternalChanges(
    listener: (event: ExternalBoardChangeEvent) => void
  ): () => void;
}
