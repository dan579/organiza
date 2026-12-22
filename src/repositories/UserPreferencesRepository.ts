import { UserPreferences } from '../types';

export type PreferencesLoadStatus = 'empty' | 'ok' | 'recovered' | 'error';

export type PreferencesErrorCode =
  | 'unavailable'
  | 'quota_exceeded'
  | 'corrupt'
  | 'unknown';

export interface PreferencesError {
  code: PreferencesErrorCode;
  message: string;
}

export interface PreferencesRepositoryCapabilities {
  /** Indica se o repositório oferece leitura síncrona pura para evitar flash de tema. */
  supportsSyncRead: boolean;
  /** Indica se o repositório notifica alterações externas entre abas ou dispositivos. */
  supportsExternalSync: boolean;
}

export interface LoadPreferencesResult {
  status: PreferencesLoadStatus;
  preferences: UserPreferences;
  warnings: string[];
  error: PreferencesError | null;
  /** Verdadeiro quando o bootstrap síncrono identificou dados legados pendentes de migração via `load()`. */
  needsMigration?: boolean;
}

export interface SavePreferencesResult {
  ok: boolean;
  preferences: UserPreferences;
  error: PreferencesError | null;
}

/**
 * Contrato independente para persistência de preferências de interface do usuário,
 * desacoplado de `BoardRepository` e de detalhes do armazenamento físico.
 */
export interface UserPreferencesRepository {
  readonly kind: 'local' | 'supabase' | 'memory';
  readonly capabilities: PreferencesRepositoryCapabilities;

  /** Leitura síncrona pura opcional (zero escritas) para inicialização sem flash de tema. */
  peekSync?(): LoadPreferencesResult;

  /** Carrega e valida preferências, executando migração segura de dados legados quando aplicável. */
  load(): Promise<LoadPreferencesResult>;

  /** Substitui completamente o objeto de preferências persistido. */
  save(preferences: UserPreferences): Promise<SavePreferencesResult>;

  /** Atualiza apenas as chaves informadas sem sobrescrever outras preferências persistidas. */
  update(patch: Partial<UserPreferences>): Promise<SavePreferencesResult>;

  /** Inscreve um ouvinte para alterações externas de preferências e retorna função `unsubscribe`. */
  subscribeExternalChanges(
    listener: (preferences: UserPreferences) => void
  ): () => void;
}
