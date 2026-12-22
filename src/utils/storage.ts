import { buildSeedState } from '../data/seed';
import { DEMO_USER_IDENTITY } from '../identity/userIdentity';
import {
  BoardState,
  ChecklistItem,
  HistoryEventType,
  KanbanColumn,
  TAG_PALETTE,
  TagDefinition,
  Task,
  TaskComment,
  TaskHistoryEvent,
  TaskPriority,
} from '../types';
import { canonicalizeTagList } from './boardOps';
import { generateUuid } from './id';

export const STORAGE_KEY = 'organiza_demo_state_v1';
export const BACKUP_STORAGE_KEY = 'organiza_demo_state_backup_latest';
export const CORRUPT_STORAGE_KEY = 'organiza_demo_state_corrupt_latest';
export const CONFLICT_STORAGE_KEY = 'organiza_demo_state_conflict_latest';
export const PRE_RESTORE_STORAGE_KEY = 'organiza_demo_state_pre_restore_latest';
export const CURRENT_SCHEMA_VERSION = 1;

const VALID_PRIORITIES = new Set<TaskPriority>(['baixa', 'media', 'alta', 'urgente']);

const VALID_HISTORY_TYPES = new Set<HistoryEventType>([
  'created',
  'title_changed',
  'description_changed',
  'priority_changed',
  'due_date_changed',
  'column_moved',
  'completion_changed',
  'tags_changed',
  'checklist_updated',
  'comment_added',
  'comment_updated',
  'comment_deleted',
  'archived',
  'restored',
]);

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type BackupReason = 'pre-migration' | 'pre-reset' | 'corrupt-recovery' | 'manual';

export interface StoredBackupRecord {
  schemaVersion: number;
  sourceKey: string;
  reason: BackupReason;
  savedAt: string;
  raw: string;
}

export type LoadStatus =
  | 'empty'
  | 'ok'
  | 'migrated'
  | 'recovered'
  | 'corrupt'
  | 'incompatible'
  | 'error';

export interface LoadStateResult {
  status: LoadStatus;
  /** Estado em memória para exibição; quando canPersist=false, NÃO deve ser gravado automaticamente. */
  state: BoardState;
  isHydrated: boolean;
  canPersist: boolean;
  /** True apenas quando houve migração/recuperação segura que pode ser gravada após backup. */
  shouldPersistAfterHydration: boolean;
  migratedFromVersion: number | null;
  backupAvailable: boolean;
  /** Conteúdo bruto original quando houve falha/corrupção, mantido sem alterações. */
  preservedRaw: string | null;
  /** Conteúdo bruto lido quando o estado foi carregado normalmente (status 'ok'). */
  loadedRaw: string | null;
  warnings: string[];
  error: string | null;
}

export interface RawReadResult {
  status: 'empty' | 'ok' | 'error';
  raw: string | null;
  error: string | null;
}

export interface SaveStateResult {
  ok: boolean;
  error: string | null;
  quotaExceeded?: boolean;
}

export interface PreserveStateResult {
  ok: boolean;
  error: string | null;
  quotaExceeded: boolean;
}

export interface ConflictPreservationResult extends PreserveStateResult {
  target: 'conflict' | 'corrupt' | 'none';
}

export interface PendingLoadSideEffects {
  preserveCorrupt?: { raw: string; reason: string };
  backupBeforeWrite?: { raw: string; reason: BackupReason };
}

export interface BoardLoadPlan {
  result: LoadStateResult;
  pending: PendingLoadSideEffects;
  hasPendingSideEffects: boolean;
}

export interface LoadOptions {
  storage?: StorageAdapter | null;
  /** Permite injetar migração customizada (útil para testes de falha de migração). */
  migrate?: (parsed: Record<string, unknown>, fromVersion: number) => MigrationOutput;
  /** Permite injetar factory de estado inicial para testes. */
  seedFactory?: () => BoardState;
}

export interface MigrationOutput {
  state: BoardState;
  warnings: string[];
}

export interface SanitizationResult<T> {
  value: T;
  warnings: string[];
}

export function getDefaultStorage(): StorageAdapter | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

export function serializeBoardState(state: BoardState): string {
  return JSON.stringify({
    ...state,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidISODateOnly(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function normalizeISODateTime(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) {
    const dt = new Date(value);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString();
    }
  }
  return fallback;
}

function makeUniqueId(base: string, used: Set<string>, _prefix: string): string {
  const cleaned = base.trim();
  if (cleaned && !used.has(cleaned)) {
    used.add(cleaned);
    return cleaned;
  }
  let candidate = generateUuid();
  while (used.has(candidate)) {
    candidate = generateUuid();
  }
  used.add(candidate);
  return candidate;
}

// ============================================================================
// 1. LEITURA
// ============================================================================

export function readRawState(storage: StorageAdapter | null = getDefaultStorage()): RawReadResult {
  if (!storage) {
    return {
      status: 'error',
      raw: null,
      error: 'O armazenamento local não está disponível neste navegador.',
    };
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null || raw.trim() === '') {
      return { status: 'empty', raw: null, error: null };
    }
    return { status: 'ok', raw, error: null };
  } catch {
    return {
      status: 'error',
      raw: null,
      error: 'Não foi possível ler os dados salvos neste navegador.',
    };
  }
}

// ============================================================================
// 2. BACKUP
// ============================================================================

export function createStateBackupDetailed(
  raw: string,
  reason: BackupReason,
  storage: StorageAdapter | null = getDefaultStorage()
): PreserveStateResult {
  if (!storage) {
    return {
      ok: false,
      quotaExceeded: false,
      error: 'O armazenamento local não está disponível neste navegador.',
    };
  }
  if (!raw) {
    return {
      ok: false,
      quotaExceeded: false,
      error: 'Nenhum conteúdo disponível para criar backup.',
    };
  }
  try {
    const record: StoredBackupRecord = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceKey: STORAGE_KEY,
      reason,
      savedAt: new Date().toISOString(),
      raw,
    };
    storage.setItem(BACKUP_STORAGE_KEY, JSON.stringify(record));
    return { ok: true, quotaExceeded: false, error: null };
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    return {
      ok: false,
      quotaExceeded,
      error: quotaExceeded
        ? 'O espaço de armazenamento local está cheio. Não foi possível criar backup de segurança.'
        : 'Não foi possível criar backup de segurança neste navegador.',
    };
  }
}

export function createStateBackup(
  raw: string,
  reason: BackupReason,
  storage: StorageAdapter | null = getDefaultStorage()
): boolean {
  return createStateBackupDetailed(raw, reason, storage).ok;
}

export function preserveCorruptPayload(
  raw: string,
  reason: string,
  storage: StorageAdapter | null = getDefaultStorage()
): boolean {
  if (!storage || !raw) return false;
  try {
    storage.setItem(
      CORRUPT_STORAGE_KEY,
      JSON.stringify({
        sourceKey: STORAGE_KEY,
        reason,
        savedAt: new Date().toISOString(),
        raw,
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function preserveExternalConflictPayload(
  raw: string,
  reason: string,
  storage: StorageAdapter | null = getDefaultStorage()
): ConflictPreservationResult {
  if (!raw || !raw.trim()) {
    return { ok: true, error: null, quotaExceeded: false, target: 'none' };
  }
  if (!storage) {
    return {
      ok: false,
      error: 'O armazenamento local não está disponível neste navegador.',
      quotaExceeded: false,
      target: 'none',
    };
  }

  const envelope = validateRawEnvelope(raw);
  let isValidPayload = false;
  if (envelope.status === 'valid') {
    try {
      migrateBoardState(envelope.parsed, envelope.version);
      isValidPayload = true;
    } catch {
      isValidPayload = false;
    }
  }
  const targetKey = isValidPayload ? CONFLICT_STORAGE_KEY : CORRUPT_STORAGE_KEY;
  const target: 'conflict' | 'corrupt' = isValidPayload ? 'conflict' : 'corrupt';

  try {
    storage.setItem(
      targetKey,
      JSON.stringify({
        schemaVersion: envelope.status === 'valid' ? envelope.version : null,
        sourceKey: STORAGE_KEY,
        reason,
        savedAt: new Date().toISOString(),
        raw,
      })
    );
    return { ok: true, error: null, quotaExceeded: false, target };
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    return {
      ok: false,
      error: quotaExceeded
        ? 'O espaço de armazenamento local está cheio. Não foi possível preservar a versão da outra aba antes de salvar.'
        : 'Não foi possível preservar a versão da outra aba antes de salvar.',
      quotaExceeded,
      target,
    };
  }
}

export function preserveInMemoryStatePreRestore(
  state: BoardState,
  reason = 'pre-accept-external',
  storage: StorageAdapter | null = getDefaultStorage()
): PreserveStateResult {
  if (!storage) {
    return {
      ok: false,
      quotaExceeded: false,
      error:
        'O armazenamento local não está disponível. Suas alterações em memória não foram substituídas.',
    };
  }
  try {
    storage.setItem(
      PRE_RESTORE_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        sourceKey: STORAGE_KEY,
        reason,
        savedAt: new Date().toISOString(),
        raw: serializeBoardState(state),
      })
    );
    return { ok: true, quotaExceeded: false, error: null };
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    return {
      ok: false,
      quotaExceeded,
      error: quotaExceeded
        ? 'O espaço de armazenamento local está cheio. Não foi possível preservar suas alterações em memória; nenhum dado local foi descartado.'
        : 'Não foi possível preservar suas alterações em memória antes da atualização; nenhum dado local foi descartado.',
    };
  }
}

export function readLatestBackup(
  storage: StorageAdapter | null = getDefaultStorage()
): StoredBackupRecord | null {
  if (!storage) return null;
  try {
    const serialized = storage.getItem(BACKUP_STORAGE_KEY);
    if (!serialized) return null;
    const parsed = JSON.parse(serialized) as unknown;
    if (!isRecord(parsed) || typeof parsed.raw !== 'string' || !parsed.raw.trim()) {
      return null;
    }
    return {
      schemaVersion:
        typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 0,
      sourceKey:
        typeof parsed.sourceKey === 'string' ? parsed.sourceKey : STORAGE_KEY,
      reason: (typeof parsed.reason === 'string'
        ? parsed.reason
        : 'manual') as BackupReason,
      savedAt:
        typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      raw: parsed.raw,
    };
  } catch {
    return null;
  }
}

export function hasBackupAvailable(
  storage: StorageAdapter | null = getDefaultStorage()
): boolean {
  return readLatestBackup(storage) !== null;
}

// ============================================================================
// 3. VALIDAÇÃO DE ENVELOPE
// ============================================================================

export type EnvelopeValidationResult =
  | {
      status: 'valid';
      parsed: Record<string, unknown>;
      version: number;
    }
  | {
      status: 'corrupt';
      error: string;
    }
  | {
      status: 'incompatible';
      version: number;
      error: string;
    };

export function validateRawEnvelope(raw: string): EnvelopeValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      status: 'corrupt',
      error:
        'Os dados salvos estão corrompidos (JSON inválido). O conteúdo original foi preservado e o salvamento automático está pausado.',
    };
  }

  if (!isRecord(parsed)) {
    return {
      status: 'corrupt',
      error:
        'Os dados salvos possuem formato inválido. O conteúdo original foi preservado e o salvamento automático está pausado.',
    };
  }

  const rawVersion = parsed.schemaVersion;
  let version = 0; // Ausência de schemaVersion indica formato legado (v0)
  if (rawVersion !== undefined) {
    if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 0) {
      return {
        status: 'corrupt',
        error:
          'A versão do formato salvo é inválida. O conteúdo original foi preservado e o salvamento automático está pausado.',
      };
    }
    version = rawVersion;
  }

  if (version > CURRENT_SCHEMA_VERSION) {
    return {
      status: 'incompatible',
      version,
      error: `Os dados salvos pertencem a uma versão mais recente do formato (v${version}). O conteúdo original foi preservado sem alterações.`,
    };
  }

  if (!Array.isArray(parsed.columns) || !Array.isArray(parsed.tasks)) {
    return {
      status: 'corrupt',
      error:
        'A estrutura de colunas ou tarefas salva está ausente ou inválida. O conteúdo original foi preservado e o salvamento automático está pausado.',
    };
  }

  return { status: 'valid', parsed, version };
}

// ============================================================================
// 4. SANITIZAÇÃO E NORMALIZAÇÃO
// ============================================================================

export function sanitizeColumns(rawColumns: unknown[]): SanitizationResult<KanbanColumn[]> {
  const warnings: string[] = [];
  const usedIds = new Set<string>();
  const intermediate: Array<{ col: KanbanColumn; originalIndex: number }> = [];

  rawColumns.forEach((entry, index) => {
    if (!isRecord(entry)) {
      warnings.push(`Coluna inválida na posição ${index + 1} foi ignorada.`);
      return;
    }

    const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
    const id = makeUniqueId(rawId, usedIds, 'col');
    if (!rawId) {
      warnings.push(`Coluna sem identificador na posição ${index + 1} recebeu novo ID (${id}).`);
    } else if (id !== rawId) {
      warnings.push(`Coluna com ID duplicado "${rawId}" foi renomeada para "${id}".`);
    }

    const title =
      typeof entry.title === 'string' && entry.title.trim()
        ? entry.title.trim()
        : `Coluna ${intermediate.length + 1}`;
    if (typeof entry.title !== 'string' || !entry.title.trim()) {
      warnings.push(`Coluna "${id}" estava sem título e recebeu "${title}".`);
    }

    const position =
      typeof entry.position === 'number' && Number.isFinite(entry.position)
        ? entry.position
        : index;
    if (typeof entry.position !== 'number' || !Number.isFinite(entry.position)) {
      warnings.push(`Posição inválida na coluna "${title}" foi normalizada.`);
    }

    const isCompletion = Boolean(entry.isCompletion);
    const isCollapsed = Boolean(entry.isCollapsed);
    const accentColor =
      typeof entry.accentColor === 'string' && entry.accentColor.trim()
        ? entry.accentColor.trim()
        : isCompletion
        ? '#10B981'
        : '#64748B';

    intermediate.push({
      col: { id, title, position, isCompletion, isCollapsed, accentColor },
      originalIndex: index,
    });
  });

  if (intermediate.length === 0) {
    return { value: [], warnings };
  }

  // Detecta posições duplicadas ou fora de sequência antes de normalizar
  const seenPositions = new Set<number>();
  let hadDuplicateColPos = false;
  intermediate.forEach(({ col }) => {
    if (seenPositions.has(col.position)) hadDuplicateColPos = true;
    seenPositions.add(col.position);
  });
  if (hadDuplicateColPos) {
    warnings.push('Posições duplicadas em colunas foram normalizadas.');
  }

  const normalized = intermediate
    .sort((a, b) =>
      a.col.position !== b.col.position
        ? a.col.position - b.col.position
        : a.originalIndex - b.originalIndex
    )
    .map(({ col }, idx) => ({ ...col, position: idx }));

  // Garante exatamente UMA coluna marcada como conclusão
  const completionIndices = normalized
    .map((c, idx) => (c.isCompletion ? idx : -1))
    .filter((idx) => idx !== -1);

  if (completionIndices.length === 0) {
    const lastIdx = normalized.length - 1;
    normalized[lastIdx] = { ...normalized[lastIdx], isCompletion: true };
    warnings.push(
      `Nenhuma coluna de conclusão encontrada; "${normalized[lastIdx].title}" foi definida como conclusão.`
    );
  } else if (completionIndices.length > 1) {
    const keepIdx = completionIndices[0];
    normalized.forEach((col, idx) => {
      if (idx !== keepIdx && col.isCompletion) {
        normalized[idx] = { ...col, isCompletion: false };
      }
    });
    warnings.push(
      `Múltiplas colunas de conclusão encontradas; apenas "${normalized[keepIdx].title}" permaneceu marcada como conclusão.`
    );
  }

  return { value: normalized, warnings };
}

export function sanitizeTags(rawTags: unknown): SanitizationResult<TagDefinition[]> {
  const warnings: string[] = [];
  if (!Array.isArray(rawTags)) {
    if (rawTags !== undefined) {
      warnings.push('Lista de etiquetas inválida foi substituída por lista vazia.');
    }
    return { value: [], warnings };
  }

  const seenLower = new Set<string>();
  const result: TagDefinition[] = [];

  rawTags.forEach((entry) => {
    if (!isRecord(entry) || typeof entry.name !== 'string') {
      warnings.push('Etiqueta inválida foi ignorada.');
      return;
    }
    const name = entry.name.trim();
    if (!name) return;
    const key = name.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);

    const color =
      typeof entry.color === 'string' && entry.color.trim()
        ? entry.color.trim()
        : TAG_PALETTE[result.length % TAG_PALETTE.length];
    result.push({ name, color });
  });

  return { value: result, warnings };
}

function sanitizeChecklist(raw: unknown, fallbackTime: string): ChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  const usedIds = new Set<string>();
  const items: ChecklistItem[] = [];

  raw.forEach((entry) => {
    if (!isRecord(entry)) return;
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!text) return;
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
    items.push({
      id: makeUniqueId(rawId, usedIds, 'ck'),
      text,
      completed: Boolean(entry.completed),
      createdAt: normalizeISODateTime(entry.createdAt, fallbackTime),
    });
  });

  return items;
}

function sanitizeComments(raw: unknown, fallbackTime: string): TaskComment[] {
  if (!Array.isArray(raw)) return [];
  const usedIds = new Set<string>();
  const comments: TaskComment[] = [];

  raw.forEach((entry) => {
    if (!isRecord(entry)) return;
    const content = typeof entry.content === 'string' ? entry.content.trim() : '';
    if (!content) return;
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
    const updatedAt =
      entry.updatedAt !== undefined
        ? normalizeISODateTime(entry.updatedAt, fallbackTime)
        : undefined;
    comments.push({
      id: makeUniqueId(rawId, usedIds, 'cm'),
      authorName:
        typeof entry.authorName === 'string' && entry.authorName.trim()
          ? entry.authorName.trim()
          : DEMO_USER_IDENTITY.name,
      authorAvatar:
        typeof entry.authorAvatar === 'string' && entry.authorAvatar.trim()
          ? entry.authorAvatar.trim()
          : undefined,
      content,
      createdAt: normalizeISODateTime(entry.createdAt, fallbackTime),
      ...(updatedAt ? { updatedAt } : {}),
    });
  });

  return comments;
}

function sanitizeHistory(
  raw: unknown,
  fallbackTime: string,
  taskTitle: string
): SanitizationResult<TaskHistoryEvent[]> {
  if (!Array.isArray(raw)) return { value: [], warnings: [] };
  const usedIds = new Set<string>();
  const events: TaskHistoryEvent[] = [];
  const warnings: string[] = [];

  raw.forEach((entry) => {
    if (!isRecord(entry)) return;
    const message = typeof entry.message === 'string' ? entry.message.trim() : '';
    if (!message) return;
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
    const rawTypeStr = typeof entry.type === 'string' ? entry.type.trim() : '';
    let type: HistoryEventType;
    if (rawTypeStr && VALID_HISTORY_TYPES.has(rawTypeStr as HistoryEventType)) {
      type = rawTypeStr as HistoryEventType;
    } else if (rawTypeStr === 'unknown') {
      type = 'unknown';
    } else {
      type = 'unknown';
      warnings.push(
        rawTypeStr
          ? `Evento de histórico com tipo desconhecido ("${rawTypeStr}") na tarefa "${taskTitle}" foi marcado como desconhecido.`
          : `Evento de histórico sem tipo válido na tarefa "${taskTitle}" foi marcado como desconhecido.`
      );
    }
    events.push({
      id: makeUniqueId(rawId, usedIds, 'hs'),
      type,
      message,
      actorName:
        typeof entry.actorName === 'string' && entry.actorName.trim()
          ? entry.actorName.trim()
          : DEMO_USER_IDENTITY.name,
      createdAt: normalizeISODateTime(entry.createdAt, fallbackTime),
    });
  });

  return { value: events, warnings };
}

export function normalizeAllTaskPositions(tasks: Task[]): {
  tasks: Task[];
  hadPositionIssues: boolean;
} {
  let hadPositionIssues = false;
  const activeByCol = new Map<string, Array<{ id: string; position: number; originalIndex: number }>>();

  tasks.forEach((task, originalIndex) => {
    if (task.isArchived) return;
    const bucket = activeByCol.get(task.columnId) ?? [];
    bucket.push({ id: task.id, position: task.position, originalIndex });
    activeByCol.set(task.columnId, bucket);
  });

  const posMap = new Map<string, number>();

  activeByCol.forEach((bucket) => {
    const seen = new Set<number>();
    bucket.forEach((item) => {
      if (seen.has(item.position) || !Number.isInteger(item.position) || item.position < 0) {
        hadPositionIssues = true;
      }
      seen.add(item.position);
    });

    const sorted = [...bucket].sort((a, b) =>
      a.position !== b.position ? a.position - b.position : a.originalIndex - b.originalIndex
    );

    sorted.forEach((item, idx) => {
      if (item.position !== idx) hadPositionIssues = true;
      posMap.set(item.id, idx);
    });
  });

  const normalized = tasks.map((t) =>
    posMap.has(t.id) ? { ...t, position: posMap.get(t.id)! } : t
  );
  return { tasks: normalized, hadPositionIssues };
}

export function sanitizeTasks(
  rawTasks: unknown[],
  columns: KanbanColumn[],
  tagDefs: TagDefinition[] = []
): SanitizationResult<Task[]> {
  const warnings: string[] = [];
  const usedIds = new Set<string>();
  const columnMap = new Map(columns.map((c) => [c.id, c]));
  const fallbackColumn = columns.find((c) => !c.isCompletion) ?? columns[0];
  const now = new Date().toISOString();

  const tasks: Task[] = [];
  let orphanedCount = 0;
  let invalidPriorityCount = 0;
  let skippedCount = 0;

  rawTasks.forEach((entry, index) => {
    if (!isRecord(entry)) {
      skippedCount++;
      return;
    }

    const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
    if (!rawTitle) {
      skippedCount++;
      return;
    }

    const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
    const id = makeUniqueId(rawId, usedIds, 'task');
    if (rawId && id !== rawId) {
      warnings.push(`Tarefa com ID duplicado "${rawId}" recebeu novo identificador "${id}".`);
    }

    const isArchived = Boolean(entry.isArchived);
    const rawColId = typeof entry.columnId === 'string' ? entry.columnId.trim() : '';
    let columnId = rawColId;
    if (!columnMap.has(columnId)) {
      columnId = fallbackColumn.id;
      orphanedCount++;
    }
    const targetCol = columnMap.get(columnId)!;

    let priority: TaskPriority = 'media';
    if (typeof entry.priority === 'string' && VALID_PRIORITIES.has(entry.priority as TaskPriority)) {
      priority = entry.priority as TaskPriority;
    } else if (entry.priority !== undefined) {
      invalidPriorityCount++;
    }

    const description = typeof entry.description === 'string' ? entry.description : '';

    const tags = Array.isArray(entry.tags)
      ? canonicalizeTagList(
          entry.tags.filter((tg): tg is string => typeof tg === 'string'),
          tagDefs
        )
      : [];

    let dueDate: string | null = null;
    if (entry.dueDate !== null && entry.dueDate !== undefined && entry.dueDate !== '') {
      if (isValidISODateOnly(entry.dueDate)) {
        dueDate = entry.dueDate.trim();
      } else {
        warnings.push(`Prazo inválido na tarefa "${rawTitle}" foi limpo.`);
      }
    }

    const createdAt = normalizeISODateTime(entry.createdAt, now);
    const updatedAt = normalizeISODateTime(entry.updatedAt, createdAt);

    let completedAt: string | null = null;
    if (entry.completedAt !== null && entry.completedAt !== undefined && entry.completedAt !== '') {
      const normalizedCompleted = normalizeISODateTime(entry.completedAt, updatedAt);
      completedAt = isArchived || targetCol.isCompletion ? normalizedCompleted : null;
    } else if (!isArchived && targetCol.isCompletion) {
      completedAt = updatedAt;
    }

    const rawPosition =
      typeof entry.position === 'number' && Number.isFinite(entry.position)
        ? entry.position
        : index;

    const historyResult = sanitizeHistory(entry.history, createdAt, rawTitle);
    warnings.push(...historyResult.warnings);

    tasks.push({
      id,
      title: rawTitle,
      description,
      columnId,
      position: rawPosition,
      priority,
      tags,
      dueDate,
      checklist: sanitizeChecklist(entry.checklist, createdAt),
      comments: sanitizeComments(entry.comments, createdAt),
      history: historyResult.value,
      createdAt,
      updatedAt,
      completedAt,
      isArchived,
    });
  });

  if (skippedCount > 0) {
    warnings.push(`${skippedCount} registro(s) de tarefa sem título válido foram ignorados.`);
  }
  if (orphanedCount > 0) {
    warnings.push(
      `${orphanedCount} tarefa(s) apontavam para colunas inexistentes e foram realocadas para "${fallbackColumn.title}".`
    );
  }
  if (invalidPriorityCount > 0) {
    warnings.push(
      `${invalidPriorityCount} tarefa(s) possuíam prioridade inválida e foram ajustadas para "Média".`
    );
  }

  const { tasks: normalizedTasks, hadPositionIssues } = normalizeAllTaskPositions(tasks);
  if (hadPositionIssues) {
    warnings.push('Posições duplicadas ou inconsistentes das tarefas foram normalizadas.');
  }

  return { value: normalizedTasks, warnings };
}

export function sanitizeBoardState(
  parsed: Record<string, unknown>,
  seedFactory: () => BoardState = buildSeedState
): MigrationOutput {
  const seed = seedFactory();
  const warnings: string[] = [];

  const colResult = sanitizeColumns(parsed.columns as unknown[]);
  warnings.push(...colResult.warnings);
  if (colResult.value.length === 0) {
    throw new Error('Nenhuma coluna válida foi encontrada nos dados armazenados.');
  }

  const tagResult = sanitizeTags(parsed.tags);
  warnings.push(...tagResult.warnings);

  const taskResult = sanitizeTasks(parsed.tasks as unknown[], colResult.value, tagResult.value);
  warnings.push(...taskResult.warnings);

  const boardName =
    typeof parsed.boardName === 'string' && parsed.boardName.trim()
      ? parsed.boardName.trim()
      : seed.boardName;

  const boardId =
    typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : undefined;

  return {
    state: {
      ...(boardId ? { id: boardId } : {}),
      schemaVersion: CURRENT_SCHEMA_VERSION,
      boardName,
      columns: colResult.value,
      tasks: taskResult.value,
      tags: tagResult.value,
    },
    warnings,
  };
}

// ============================================================================
// 5. MIGRAÇÃO
// ============================================================================

export function migrateBoardState(
  parsed: Record<string, unknown>,
  fromVersion: number,
  seedFactory: () => BoardState = buildSeedState
): MigrationOutput {
  if (fromVersion === 0 || fromVersion === 1) {
    // Migração v0 (legado sem schemaVersion) -> v1 (com schemaVersion e sanitização completa)
    return sanitizeBoardState(parsed, seedFactory);
  }
  throw new Error(`Migração não suportada a partir da versão ${fromVersion}.`);
}

// ============================================================================
// 6. ORQUESTRAÇÃO DE CARREGAMENTO E RECUPERAÇÃO
// ============================================================================

function buildInMemoryFallback(seedFactory: () => BoardState): BoardState {
  return {
    ...seedFactory(),
    schemaVersion: CURRENT_SCHEMA_VERSION,
  };
}

export function inspectBoardStateForHydration(options: LoadOptions = {}): BoardLoadPlan {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const seedFactory = options.seedFactory ?? buildSeedState;
  const migrateFn = options.migrate ?? ((p, v) => migrateBoardState(p, v, seedFactory));

  const read = readRawState(storage);

  if (read.status === 'error') {
    return {
      result: {
        status: 'error',
        state: buildInMemoryFallback(seedFactory),
        isHydrated: true,
        canPersist: false,
        shouldPersistAfterHydration: false,
        migratedFromVersion: null,
        backupAvailable: hasBackupAvailable(storage),
        preservedRaw: null,
        loadedRaw: null,
        warnings: [],
        error: read.error,
      },
      pending: {},
      hasPendingSideEffects: false,
    };
  }

  if (read.status === 'empty' || read.raw === null) {
    return {
      result: {
        status: 'empty',
        state: buildInMemoryFallback(seedFactory),
        isHydrated: true,
        canPersist: true,
        shouldPersistAfterHydration: false,
        migratedFromVersion: null,
        backupAvailable: hasBackupAvailable(storage),
        preservedRaw: null,
        loadedRaw: null,
        warnings: [],
        error: null,
      },
      pending: {},
      hasPendingSideEffects: false,
    };
  }

  const envelope = validateRawEnvelope(read.raw);

  if (envelope.status === 'corrupt' || envelope.status === 'incompatible') {
    return {
      result: {
        status: envelope.status,
        state: buildInMemoryFallback(seedFactory),
        isHydrated: true,
        canPersist: false,
        shouldPersistAfterHydration: false,
        migratedFromVersion: null,
        backupAvailable: hasBackupAvailable(storage),
        preservedRaw: read.raw,
        loadedRaw: null,
        warnings: [],
        error: envelope.error,
      },
      pending: {
        preserveCorrupt: { raw: read.raw, reason: envelope.status },
      },
      hasPendingSideEffects: true,
    };
  }

  const needsMigration = envelope.version < CURRENT_SCHEMA_VERSION;

  try {
    const migrated = migrateFn(envelope.parsed, envelope.version);
    const hadWarnings = migrated.warnings.length > 0;
    const backupReason: BackupReason | null = needsMigration
      ? 'pre-migration'
      : hadWarnings
      ? 'corrupt-recovery'
      : null;

    return {
      result: {
        status: needsMigration ? 'migrated' : hadWarnings ? 'recovered' : 'ok',
        state: {
          ...migrated.state,
          schemaVersion: CURRENT_SCHEMA_VERSION,
        },
        isHydrated: true,
        canPersist: backupReason === null,
        shouldPersistAfterHydration: needsMigration || hadWarnings,
        migratedFromVersion: needsMigration ? envelope.version : null,
        backupAvailable: hasBackupAvailable(storage),
        preservedRaw: backupReason !== null ? read.raw : null,
        loadedRaw: !needsMigration && !hadWarnings ? read.raw : null,
        warnings: migrated.warnings,
        error: null,
      },
      pending:
        backupReason !== null
          ? { backupBeforeWrite: { raw: read.raw, reason: backupReason } }
          : {},
      hasPendingSideEffects: backupReason !== null,
    };
  } catch (err) {
    return {
      result: {
        status: 'error',
        state: buildInMemoryFallback(seedFactory),
        isHydrated: true,
        canPersist: false,
        shouldPersistAfterHydration: false,
        migratedFromVersion: envelope.version,
        backupAvailable: hasBackupAvailable(storage),
        preservedRaw: read.raw,
        loadedRaw: null,
        warnings: [],
        error:
          'Não foi possível migrar ou recuperar os dados com segurança. O conteúdo original foi preservado e o salvamento automático está pausado.',
      },
      pending: {
        ...(needsMigration
          ? { backupBeforeWrite: { raw: read.raw, reason: 'pre-migration' as BackupReason } }
          : {}),
        preserveCorrupt: {
          raw: read.raw,
          reason: err instanceof Error ? err.message : 'migration-failed',
        },
      },
      hasPendingSideEffects: true,
    };
  }
}

export function applyLoadSideEffects(
  plan: BoardLoadPlan,
  storage: StorageAdapter | null = getDefaultStorage()
): LoadStateResult {
  let finalResult: LoadStateResult = { ...plan.result };

  if (plan.pending.backupBeforeWrite) {
    const { raw, reason } = plan.pending.backupBeforeWrite;
    const backupOutcome = createStateBackupDetailed(raw, reason, storage);
    if (!backupOutcome.ok) {
      const errorMessage =
        reason === 'pre-migration'
          ? backupOutcome.quotaExceeded
            ? 'O espaço de armazenamento local está cheio. Não foi possível criar backup antes da migração dos dados. O conteúdo original foi preservado e o salvamento automático está pausado.'
            : 'Não foi possível criar backup antes da migração dos dados. O conteúdo original foi preservado e o salvamento automático está pausado.'
          : backupOutcome.quotaExceeded
          ? 'O espaço de armazenamento local está cheio. Não foi possível criar backup antes de recuperar os dados. O conteúdo original foi preservado e o salvamento automático está pausado.'
          : 'Não foi possível criar backup antes de recuperar os dados. O conteúdo original foi preservado e o salvamento automático está pausado.';

      if (plan.pending.preserveCorrupt) {
        preserveCorruptPayload(
          plan.pending.preserveCorrupt.raw,
          plan.pending.preserveCorrupt.reason,
          storage
        );
      }

      return {
        ...finalResult,
        status: 'error',
        canPersist: false,
        shouldPersistAfterHydration: false,
        preservedRaw: raw,
        loadedRaw: null,
        backupAvailable: hasBackupAvailable(storage),
        error: errorMessage,
      };
    }

    finalResult = {
      ...finalResult,
      backupAvailable: hasBackupAvailable(storage),
      ...(finalResult.status === 'migrated' || finalResult.status === 'recovered'
        ? { canPersist: true, preservedRaw: null, loadedRaw: raw }
        : {}),
    };
  }

  if (plan.pending.preserveCorrupt) {
    preserveCorruptPayload(
      plan.pending.preserveCorrupt.raw,
      plan.pending.preserveCorrupt.reason,
      storage
    );
    finalResult = {
      ...finalResult,
      backupAvailable: hasBackupAvailable(storage),
    };
  }

  return finalResult;
}

export function loadBoardState(options: LoadOptions = {}): LoadStateResult {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage();
  const plan = inspectBoardStateForHydration(options);
  if (!plan.hasPendingSideEffects) {
    return plan.result;
  }
  return applyLoadSideEffects(plan, storage);
}

export function recoverStateFromBackup(
  storage: StorageAdapter | null = getDefaultStorage(),
  seedFactory: () => BoardState = buildSeedState
): {
  ok: boolean;
  state: BoardState | null;
  warnings: string[];
  error: string | null;
  backupMeta: Pick<StoredBackupRecord, 'reason' | 'savedAt' | 'schemaVersion'> | null;
} {
  const backup = readLatestBackup(storage);
  if (!backup) {
    return {
      ok: false,
      state: null,
      warnings: [],
      error: 'Nenhum backup disponível para recuperação.',
      backupMeta: null,
    };
  }

  const envelope = validateRawEnvelope(backup.raw);
  if (envelope.status !== 'valid') {
    return {
      ok: false,
      state: null,
      warnings: [],
      error: 'O backup armazenado não pôde ser validado.',
      backupMeta: {
        reason: backup.reason,
        savedAt: backup.savedAt,
        schemaVersion: backup.schemaVersion,
      },
    };
  }

  try {
    const recovered = migrateBoardState(envelope.parsed, envelope.version, seedFactory);
    return {
      ok: true,
      state: {
        ...recovered.state,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      },
      warnings: recovered.warnings,
      error: null,
      backupMeta: {
        reason: backup.reason,
        savedAt: backup.savedAt,
        schemaVersion: backup.schemaVersion,
      },
    };
  } catch {
    return {
      ok: false,
      state: null,
      warnings: [],
      error: 'Falha ao sanitizar os dados do backup.',
      backupMeta: {
        reason: backup.reason,
        savedAt: backup.savedAt,
        schemaVersion: backup.schemaVersion,
      },
    };
  }
}

export interface BackupRestoreExecutionResult {
  ok: boolean;
  state: BoardState | null;
  warnings: string[];
  error: string | null;
  savedRaw: string | null;
  previousStatePreserved: boolean;
  backupMeta: Pick<StoredBackupRecord, 'reason' | 'savedAt' | 'schemaVersion'> | null;
}

export function executeBackupRestore(
  storage: StorageAdapter | null = getDefaultStorage(),
  seedFactory: () => BoardState = buildSeedState
): BackupRestoreExecutionResult {
  if (!storage) {
    return {
      ok: false,
      state: null,
      warnings: [],
      error: 'O armazenamento local não está disponível neste navegador.',
      savedRaw: null,
      previousStatePreserved: false,
      backupMeta: null,
    };
  }

  // 1. Validar o backup antes de tocar no estado atual
  const recovery = recoverStateFromBackup(storage, seedFactory);
  if (!recovery.ok || !recovery.state) {
    return {
      ok: false,
      state: null,
      warnings: [],
      error: recovery.error ?? 'O backup não pôde ser validado.',
      savedRaw: null,
      previousStatePreserved: false,
      backupMeta: recovery.backupMeta,
    };
  }

  // 2. Preservar o estado atual antes de sobrescrever STORAGE_KEY
  let previousStatePreserved = false;
  try {
    const currentRaw = storage.getItem(STORAGE_KEY);
    if (currentRaw && currentRaw.trim()) {
      storage.setItem(
        PRE_RESTORE_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          sourceKey: STORAGE_KEY,
          reason: 'pre-restore',
          savedAt: new Date().toISOString(),
          raw: currentRaw,
        })
      );
      previousStatePreserved = true;
    }
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    return {
      ok: false,
      state: null,
      warnings: [],
      error: quotaExceeded
        ? 'O espaço de armazenamento local está cheio. Não foi possível preservar o estado atual antes da restauração. Nenhum dado foi substituído.'
        : 'Não foi possível preservar o estado atual antes da restauração. Nenhum dado foi substituído.',
      savedRaw: null,
      previousStatePreserved: false,
      backupMeta: recovery.backupMeta,
    };
  }

  // 3. Gravar o estado restaurado somente após validação e backup do atual
  const payload: BoardState = {
    ...recovery.state,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  };
  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
    storage.setItem(STORAGE_KEY, serialized);
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    return {
      ok: false,
      state: null,
      warnings: [],
      error: quotaExceeded
        ? 'O espaço de armazenamento local está cheio. Não foi possível gravar o backup restaurado neste navegador. Os dados anteriores foram mantidos.'
        : 'Não foi possível gravar o backup restaurado neste navegador. Os dados anteriores foram mantidos.',
      savedRaw: null,
      previousStatePreserved,
      backupMeta: recovery.backupMeta,
    };
  }

  return {
    ok: true,
    state: payload,
    warnings: recovery.warnings,
    error: null,
    savedRaw: serialized,
    previousStatePreserved,
    backupMeta: recovery.backupMeta,
  };
}

// ============================================================================
// 7. DETECÇÃO DE CONFLITO ENTRE ABAS
// ============================================================================

export type ExternalStorageChangeResult =
  | { type: 'none' }
  | { type: 'updated'; state: BoardState; warnings: string[]; raw: string }
  | {
      type: 'conflict';
      externalRaw: string;
      externalState: BoardState | null;
      warnings: string[];
      reason: string;
    };

export function detectExternalStorageChange(params: {
  newRaw: string | null;
  lastKnownSavedRaw: string | null;
  hasLocalChanges: boolean;
  canPersist: boolean;
  seedFactory?: () => BoardState;
}): ExternalStorageChangeResult {
  const { newRaw, lastKnownSavedRaw, hasLocalChanges, canPersist, seedFactory } = params;

  if (newRaw === lastKnownSavedRaw) {
    return { type: 'none' };
  }

  if (newRaw === null || newRaw.trim() === '') {
    return {
      type: 'conflict',
      externalRaw: newRaw ?? '',
      externalState: null,
      warnings: [],
      reason:
        'Os dados salvos foram removidos em outra aba. O salvamento automático foi pausado para proteger as informações desta aba.',
    };
  }

  const envelope = validateRawEnvelope(newRaw);
  if (envelope.status !== 'valid') {
    return {
      type: 'conflict',
      externalRaw: newRaw,
      externalState: null,
      warnings: [],
      reason:
        envelope.status === 'incompatible'
          ? 'Outra aba gravou dados em uma versão mais recente do formato. O salvamento automático foi pausado.'
          : 'Outra aba gravou dados inválidos ou corrompidos. O salvamento automático foi pausado para evitar perda de informações.',
    };
  }

  let parsedOutput: MigrationOutput;
  try {
    parsedOutput = migrateBoardState(envelope.parsed, envelope.version, seedFactory);
  } catch {
    return {
      type: 'conflict',
      externalRaw: newRaw,
      externalState: null,
      warnings: [],
      reason:
        'Outra aba gravou dados que não puderam ser validados com segurança. O salvamento automático foi pausado.',
    };
  }

  if (hasLocalChanges || !canPersist) {
    return {
      type: 'conflict',
      externalRaw: newRaw,
      externalState: {
        ...parsedOutput.state,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      },
      warnings: parsedOutput.warnings,
      reason:
        'Os dados foram alterados em outra aba enquanto esta aba possuía alterações próprias ou estava em modo protegido.',
    };
  }

  return {
    type: 'updated',
    state: {
      ...parsedOutput.state,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    },
    warnings: parsedOutput.warnings,
    raw: newRaw,
  };
}

// ============================================================================
// 8. EXPORTAÇÃO VERSIONADA
// ============================================================================

export interface ExportedBoardPayload extends BoardState {
  schemaVersion: number;
  exportedAt: string;
}

export function buildExportPayload(state: BoardState): ExportedBoardPayload {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    ...state,
  };
}

// ============================================================================
// 9. PERSISTÊNCIA
// ============================================================================

export function saveBoardState(
  state: BoardState,
  storage: StorageAdapter | null = getDefaultStorage()
): SaveStateResult & { serialized?: string } {
  if (!storage) {
    return {
      ok: false,
      error: 'O armazenamento local não está disponível neste navegador.',
    };
  }
  try {
    const serialized = serializeBoardState(state);
    storage.setItem(STORAGE_KEY, serialized);
    return { ok: true, error: null, quotaExceeded: false, serialized };
  } catch (err) {
    const quotaExceeded = isQuotaExceededError(err);
    return {
      ok: false,
      quotaExceeded,
      error: quotaExceeded
        ? 'O espaço de armazenamento local está cheio. Exporte seus dados ou libere espaço neste navegador.'
        : 'Não foi possível salvar as alterações localmente neste navegador.',
    };
  }
}
