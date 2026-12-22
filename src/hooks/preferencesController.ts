import {
  UserPreferencesRepository,
} from '../repositories/UserPreferencesRepository';
import { DEFAULT_USER_PREFERENCES, ThemeMode, UserPreferences } from '../types';
import { MutationResult } from '../utils/boardOps';
import { buildMutationResult } from './boardPersistenceController';

export interface PreferencesSnapshot {
  preferences: UserPreferences;
  isHydrated: boolean;
  error: string | null;
  warnings: string[];
}

export interface PreferencesControllerOptions {
  repository: UserPreferencesRepository;
}

/**
 * Controlador independente para preferências de interface (`theme`, `sidebarCollapsed`).
 * Mantém atualizações síncronas na UI, fila sequencial com consolidação de patches
 * e isolamento total em relação ao `BoardRepository`.
 */
export class PreferencesController {
  private readonly repository: UserPreferencesRepository;

  private preferences: UserPreferences;
  private isHydrated: boolean;
  private error: string | null = null;
  private warnings: string[] = [];
  private needsLoad: boolean;
  private hydrationDone = false;
  private hydrationPromise: Promise<void> | null = null;
  private dirtyKeys = new Set<keyof UserPreferences>();

  private pendingPatch: Partial<UserPreferences> = {};
  private hasPendingPatch = false;
  private isFlushing = false;
  private idleWaiters: Array<() => void> = [];

  private activeMountToken = 0;
  private listener: ((snapshot: PreferencesSnapshot) => void) | null = null;
  private unsubscribeExternal: (() => void) | null = null;

  constructor(options: PreferencesControllerOptions) {
    this.repository = options.repository;

    if (typeof this.repository.peekSync === 'function') {
      const peek = this.repository.peekSync();
      this.preferences = { ...peek.preferences };
      this.warnings = peek.warnings;
      this.error = peek.error?.message ?? null;
      this.isHydrated = true;
      this.needsLoad = Boolean(peek.needsMigration);
      this.hydrationDone = !this.needsLoad;
    } else {
      this.preferences = { ...DEFAULT_USER_PREFERENCES };
      this.isHydrated = false;
      this.needsLoad = true;
    }
  }

  getSnapshot(): PreferencesSnapshot {
    return {
      preferences: this.preferences,
      isHydrated: this.isHydrated,
      error: this.error,
      warnings: this.warnings,
    };
  }

  getPreferences(): UserPreferences {
    return this.preferences;
  }

  private emit(): void {
    if (this.listener) {
      this.listener(this.getSnapshot());
    }
  }

  private resolveIdleWaiters(): void {
    if (this.isFlushing || this.hasPendingPatch) return;
    if (this.idleWaiters.length === 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  waitForIdle(): Promise<void> {
    if (!this.isFlushing && !this.hasPendingPatch) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  mount(onSnapshot: (snapshot: PreferencesSnapshot) => void): () => void {
    const token = ++this.activeMountToken;
    this.listener = onSnapshot;

    if (!this.unsubscribeExternal) {
      this.unsubscribeExternal = this.repository.subscribeExternalChanges((external) => {
        this.handleExternalChange(external);
      });
    }

    if (this.needsLoad) {
      void this.ensureHydrated();
    }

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

  ensureHydrated(): Promise<void> {
    if (this.hydrationDone || !this.needsLoad) {
      return Promise.resolve();
    }
    if (this.hydrationPromise) {
      return this.hydrationPromise;
    }

    this.hydrationPromise = (async () => {
      try {
        const loaded = await this.repository.load();
        const next: UserPreferences = { ...loaded.preferences };
        // Preserva alterações locais feitas antes do término de um load assíncrono.
        if (this.dirtyKeys.has('theme')) {
          next.theme = this.preferences.theme;
        }
        if (this.dirtyKeys.has('sidebarCollapsed')) {
          next.sidebarCollapsed = this.preferences.sidebarCollapsed;
        }
        this.preferences = next;
        this.warnings = loaded.warnings;
        this.error = loaded.error?.message ?? null;
        this.isHydrated = true;
        this.hydrationDone = true;
        this.needsLoad = false;
        this.emit();
      } catch (err) {
        this.isHydrated = true;
        this.hydrationDone = true;
        this.needsLoad = false;
        this.error =
          err instanceof Error && err.message
            ? err.message
            : 'Não foi possível carregar as preferências do usuário.';
        this.emit();
      } finally {
        this.hydrationPromise = null;
      }
    })();

    return this.hydrationPromise;
  }

  private handleExternalChange(external: UserPreferences): void {
    if (
      external.theme === this.preferences.theme &&
      external.sidebarCollapsed === this.preferences.sidebarCollapsed
    ) {
      return;
    }
    // Não sobrescreve chaves que ainda possuem gravação local pendente.
    const next: UserPreferences = {
      theme: this.pendingPatch.theme ?? external.theme,
      sidebarCollapsed: this.pendingPatch.sidebarCollapsed ?? external.sidebarCollapsed,
    };
    this.preferences = next;
    this.error = null;
    this.emit();
  }

  private enqueuePatch(patch: Partial<UserPreferences>): void {
    this.pendingPatch = { ...this.pendingPatch, ...patch };
    this.hasPendingPatch = true;
    if (!this.isFlushing) {
      void this.flushQueue();
    }
  }

  private async flushQueue(): Promise<void> {
    if (this.isFlushing) return;
    this.isFlushing = true;

    try {
      while (this.hasPendingPatch) {
        const patch = this.pendingPatch;
        this.pendingPatch = {};
        this.hasPendingPatch = false;

        let result;
        try {
          result = await this.repository.update(patch);
        } catch (err) {
          result = {
            ok: false,
            preferences: this.preferences,
            error: {
              code: 'unknown' as const,
              message:
                err instanceof Error && err.message
                  ? err.message
                  : 'Não foi possível salvar as preferências.',
            },
          };
        }

        if (result.ok) {
          this.error = null;
          if (!this.hasPendingPatch) {
            this.dirtyKeys.clear();
          }
        } else {
          this.error = result.error?.message ?? 'Não foi possível salvar as preferências.';
          // Mantém o estado local em memória e evita loop infinito de tentativas.
          break;
        }
      }
    } finally {
      this.isFlushing = false;
      this.emit();
      this.resolveIdleWaiters();
    }
  }

  updatePreference<K extends keyof UserPreferences>(
    key: K,
    value: UserPreferences[K],
    noopReason: string
  ): MutationResult<UserPreferences[K]> {
    if (this.preferences[key] === value) {
      return buildMutationResult('noop', false, noopReason, value);
    }
    this.preferences = { ...this.preferences, [key]: value };
    this.dirtyKeys.add(key);
    this.emit();
    this.enqueuePatch({ [key]: value });
    return buildMutationResult('applied', this.error === null, null, value);
  }

  setTheme(theme: ThemeMode): MutationResult<ThemeMode> {
    return this.updatePreference('theme', theme, 'O tema selecionado já está ativo.');
  }

  toggleTheme(): MutationResult<ThemeMode> {
    const nextTheme: ThemeMode = this.preferences.theme === 'dark' ? 'light' : 'dark';
    return this.setTheme(nextTheme);
  }

  setSidebarCollapsed(collapsed: boolean): MutationResult<boolean> {
    return this.updatePreference(
      'sidebarCollapsed',
      collapsed,
      'A barra lateral já está nesse estado.'
    );
  }

  toggleSidebar(): MutationResult<boolean> {
    return this.setSidebarCollapsed(!this.preferences.sidebarCollapsed);
  }
}

export function createPreferencesController(
  options: PreferencesControllerOptions
): PreferencesController {
  return new PreferencesController(options);
}
