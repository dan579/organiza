import { DEFAULT_USER_PREFERENCES, ThemeMode, UserPreferences } from '../types';
import {
  STORAGE_KEY,
  StorageAdapter,
  getDefaultStorage,
  isQuotaExceededError,
} from '../utils/storage';
import type { StorageEventLike, StorageEventTargetLike } from './LocalStorageRepository';
import {
  LoadPreferencesResult,
  PreferencesError,
  PreferencesRepositoryCapabilities,
  SavePreferencesResult,
  UserPreferencesRepository,
} from './UserPreferencesRepository';

export const USER_PREFERENCES_STORAGE_KEY = 'organiza_user_preferences_v1';

export interface LocalStoragePreferencesRepositoryOptions {
  /** Permite injetar um StorageAdapter em memória para testes Node sem DOM. */
  storage?: StorageAdapter | null;
  /** Permite customizar a chave de persistência das preferências (padrão: `organiza_user_preferences_v1`). */
  storageKey?: string;
  /** Chave legada do quadro usada exclusivamente para leitura e migração segura. */
  legacyBoardStorageKey?: string;
  /** Permite injetar alvo de eventos `storage` para testes Node sem `window`. */
  eventTarget?: StorageEventTargetLike | null;
}

export interface SanitizedPreferencesResult {
  value: UserPreferences;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getDefaultEventTarget(): StorageEventTargetLike | null {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    return window as unknown as StorageEventTargetLike;
  }
  return null;
}

function classifyPreferencesError(err: unknown): PreferencesError {
  if (isQuotaExceededError(err)) {
    return {
      code: 'quota_exceeded',
      message: 'O espaço de armazenamento local está cheio. Não foi possível salvar as preferências.',
    };
  }
  return {
    code: 'unknown',
    message: 'Não foi possível acessar o armazenamento local para as preferências.',
  };
}

/**
 * Sanitiza qualquer entrada de preferências, aplicando padrões seguros para
 * campos ausentes ou inválidos sem lançar exceções.
 */
export function sanitizeUserPreferences(input: unknown): SanitizedPreferencesResult {
  const warnings: string[] = [];
  if (!isRecord(input)) {
    return {
      value: { ...DEFAULT_USER_PREFERENCES },
      warnings: ['Preferências inválidas substituídas pelos valores padrão.'],
    };
  }

  let theme: ThemeMode = DEFAULT_USER_PREFERENCES.theme;
  if (input.theme === 'light' || input.theme === 'dark') {
    theme = input.theme;
  } else if (input.theme !== undefined) {
    warnings.push('Preferência de tema inválida substituída por "light".');
  }

  let sidebarCollapsed: boolean = DEFAULT_USER_PREFERENCES.sidebarCollapsed;
  if (typeof input.sidebarCollapsed === 'boolean') {
    sidebarCollapsed = input.sidebarCollapsed;
  } else if (input.sidebarCollapsed !== undefined) {
    warnings.push('Preferência da barra lateral inválida substituída pelo padrão.');
  }

  return {
    value: { theme, sidebarCollapsed },
    warnings,
  };
}

/**
 * Extrai preferências legadas (`theme` / `sidebarCollapsed`) de um payload JSON
 * antigo de `BoardState`. Retorna `null` se não houver campos legados válidos.
 */
export function extractLegacyPreferencesFromRaw(
  raw: string | null
): Partial<UserPreferences> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const extracted: Partial<UserPreferences> = {};
    let found = false;
    if (parsed.theme === 'light' || parsed.theme === 'dark') {
      extracted.theme = parsed.theme;
      found = true;
    }
    if (typeof parsed.sidebarCollapsed === 'boolean') {
      extracted.sidebarCollapsed = parsed.sidebarCollapsed;
      found = true;
    }
    return found ? extracted : null;
  } catch {
    return null;
  }
}

export class LocalStoragePreferencesRepository implements UserPreferencesRepository {
  readonly kind = 'local' as const;
  readonly capabilities: PreferencesRepositoryCapabilities = {
    supportsSyncRead: true,
    supportsExternalSync: true,
  };

  private readonly hasInjectedStorage: boolean;
  private readonly injectedStorage: StorageAdapter | null;
  private readonly storageKey: string;
  private readonly legacyBoardStorageKey: string;
  private readonly hasInjectedEventTarget: boolean;
  private readonly injectedEventTarget: StorageEventTargetLike | null;

  constructor(options: LocalStoragePreferencesRepositoryOptions = {}) {
    this.hasInjectedStorage = 'storage' in options;
    this.injectedStorage = options.storage ?? null;
    this.storageKey = options.storageKey ?? USER_PREFERENCES_STORAGE_KEY;
    this.legacyBoardStorageKey = options.legacyBoardStorageKey ?? STORAGE_KEY;
    this.hasInjectedEventTarget = 'eventTarget' in options;
    this.injectedEventTarget = options.eventTarget ?? null;
  }

  private resolveStorage(): StorageAdapter | null {
    return this.hasInjectedStorage ? this.injectedStorage : getDefaultStorage();
  }

  private resolveEventTarget(): StorageEventTargetLike | null {
    return this.hasInjectedEventTarget ? this.injectedEventTarget : getDefaultEventTarget();
  }

  private readLegacyPreferences(storage: StorageAdapter): Partial<UserPreferences> | null {
    try {
      const legacyRaw = storage.getItem(this.legacyBoardStorageKey);
      return extractLegacyPreferencesFromRaw(legacyRaw);
    } catch {
      return null;
    }
  }

  private inspect(storage: StorageAdapter | null): LoadPreferencesResult {
    if (!storage) {
      return {
        status: 'error',
        preferences: { ...DEFAULT_USER_PREFERENCES },
        warnings: [],
        error: {
          code: 'unavailable',
          message: 'O armazenamento local não está disponível para preferências.',
        },
        needsMigration: false,
      };
    }

    let raw: string | null;
    try {
      raw = storage.getItem(this.storageKey);
    } catch (err) {
      return {
        status: 'error',
        preferences: { ...DEFAULT_USER_PREFERENCES },
        warnings: [],
        error: classifyPreferencesError(err),
        needsMigration: false,
      };
    }

    // Preferências independentes já existem: nunca sobrescrever com valores legados.
    if (raw !== null && raw.trim() !== '') {
      try {
        const parsed: unknown = JSON.parse(raw);
        const sanitized = sanitizeUserPreferences(parsed);
        return {
          status: sanitized.warnings.length > 0 ? 'recovered' : 'ok',
          preferences: sanitized.value,
          warnings: sanitized.warnings,
          error: null,
          needsMigration: false,
        };
      } catch {
        return {
          status: 'recovered',
          preferences: { ...DEFAULT_USER_PREFERENCES },
          warnings: ['Preferências salvas estavam corrompidas e foram substituídas pelo padrão em memória.'],
          error: {
            code: 'corrupt',
            message: 'Não foi possível ler as preferências salvas (JSON inválido).',
          },
          needsMigration: false,
        };
      }
    }

    // Chave independente ausente: inspeciona dados legados em modo somente leitura.
    const legacy = this.readLegacyPreferences(storage);
    if (legacy) {
      return {
        status: 'recovered',
        preferences: {
          ...DEFAULT_USER_PREFERENCES,
          ...legacy,
        },
        warnings: ['Preferências encontradas no formato legado do quadro, prontas para migração segura.'],
        error: null,
        needsMigration: true,
      };
    }

    return {
      status: 'empty',
      preferences: { ...DEFAULT_USER_PREFERENCES },
      warnings: [],
      error: null,
      needsMigration: false,
    };
  }

  /**
   * Inspeção síncrona pura (zero escritas) para evitar flash de tema incorreto.
   * Quando `needsMigration` for `true`, o chamador deve executar `load()` para
   * persistir as preferências extraídas no armazenamento independente.
   */
  peekSync(): LoadPreferencesResult {
    return this.inspect(this.resolveStorage());
  }

  /**
   * Carrega as preferências independentes e, se ainda não existirem, migra de
   * forma segura e idempotente a partir dos campos legados do quadro — sem
   * remover os campos originais de `STORAGE_KEY` caso a gravação falhe.
   */
  async load(): Promise<LoadPreferencesResult> {
    const storage = this.resolveStorage();
    const inspected = this.inspect(storage);

    if (!storage || !inspected.needsMigration) {
      return { ...inspected, needsMigration: false };
    }

    const saveRes = await this.save(inspected.preferences);
    if (!saveRes.ok) {
      return {
        status: 'recovered',
        preferences: inspected.preferences,
        warnings: [
          ...inspected.warnings,
          'As preferências legadas foram carregadas em memória, mas ainda não puderam ser gravadas no armazenamento independente.',
        ],
        error: saveRes.error,
        needsMigration: true,
      };
    }

    return {
      status: 'ok',
      preferences: saveRes.preferences,
      warnings: ['Preferências migradas com segurança para armazenamento independente.'],
      error: null,
      needsMigration: false,
    };
  }

  async save(preferences: UserPreferences): Promise<SavePreferencesResult> {
    const sanitized = sanitizeUserPreferences(preferences).value;
    const storage = this.resolveStorage();
    if (!storage) {
      return {
        ok: false,
        preferences: sanitized,
        error: {
          code: 'unavailable',
          message: 'O armazenamento local não está disponível para salvar as preferências.',
        },
      };
    }

    const serialized = JSON.stringify(sanitized);
    try {
      const existing = storage.getItem(this.storageKey);
      if (existing === serialized) {
        return { ok: true, preferences: sanitized, error: null };
      }
      storage.setItem(this.storageKey, serialized);
      return { ok: true, preferences: sanitized, error: null };
    } catch (err) {
      return {
        ok: false,
        preferences: sanitized,
        error: classifyPreferencesError(err),
      };
    }
  }

  async update(patch: Partial<UserPreferences>): Promise<SavePreferencesResult> {
    const storage = this.resolveStorage();
    const current = this.inspect(storage).preferences;
    const merged = sanitizeUserPreferences({
      ...current,
      ...patch,
    }).value;
    return this.save(merged);
  }

  subscribeExternalChanges(listener: (preferences: UserPreferences) => void): () => void {
    const target = this.resolveEventTarget();
    if (!target) {
      return () => {};
    }

    const handler = (event: StorageEventLike) => {
      if (event.key !== this.storageKey && event.key !== null) return;
      if (event.key === null || event.newValue === null || event.newValue.trim() === '') {
        listener({ ...DEFAULT_USER_PREFERENCES });
        return;
      }
      try {
        const parsed: unknown = JSON.parse(event.newValue);
        listener(sanitizeUserPreferences(parsed).value);
      } catch {
        // Ignora payload corrompido vindo de outra aba sem quebrar a interface atual.
      }
    };

    target.addEventListener('storage', handler);
    return () => {
      target.removeEventListener('storage', handler);
    };
  }
}

export function createLocalStoragePreferencesRepository(
  options: LocalStoragePreferencesRepositoryOptions = {}
): UserPreferencesRepository {
  return new LocalStoragePreferencesRepository(options);
}
