import { BoardState } from '../types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

function bytesToUuidV4(bytes: Uint8Array): string {
  // RFC 4122 versão 4 e variante 10xx
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Gera um identificador único UUID v4 completo usando Web Crypto.
 */
export function generateUuid(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID().toLowerCase();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return bytesToUuidV4(bytes);
  }
  throw new Error('Ambiente sem suporte criptográfico seguro (Web Crypto) para geração de UUID.');
}

/**
 * Fábrica centralizada compatível com assinaturas `(prefix?: string) => string`.
 * Sempre retorna UUID v4 completo, ignorando prefixos curtos legados.
 */
export function createEntityId(_prefix?: string): string {
  return generateUuid();
}

export interface UuidMigrationResult {
  state: BoardState;
  migrated: boolean;
  /** Mapa `idAntigo -> uuidNovo` para auditoria e preservação de referências. */
  idMap: Record<string, string>;
}

/**
 * Converte de forma pura e idempotente IDs legados (não-UUID) do quadro,
 * colunas, tarefas, checklists, comentários e histórico para UUID v4 completo,
 * preservando todas as referências entre entidades.
 *
 * Registros que já possuem UUID válido e único mantêm seus identificadores intactos.
 */
export function migrateBoardIdsToUuid(
  state: BoardState,
  uuidFactory: () => string = generateUuid
): UuidMigrationResult {
  const idMap: Record<string, string> = {};
  const usedIds = new Set<string>();
  let migrated = false;

  const ensureUuid = (rawId: string | undefined): string => {
    const cleaned = typeof rawId === 'string' ? rawId.trim() : '';
    if (cleaned && isValidUuid(cleaned) && !usedIds.has(cleaned.toLowerCase())) {
      const normalized = cleaned.toLowerCase();
      usedIds.add(normalized);
      if (normalized !== rawId) {
        migrated = true;
      }
      return normalized;
    }

    let next = uuidFactory().toLowerCase();
    while (usedIds.has(next)) {
      next = uuidFactory().toLowerCase();
    }
    usedIds.add(next);
    if (cleaned) {
      idMap[cleaned] = next;
    }
    migrated = true;
    return next;
  };

  // 1. Quadro
  const nextBoardId = state.id !== undefined ? ensureUuid(state.id) : ensureUuid(undefined);

  // 2. Colunas (mapeadas antes das tarefas para preservar task.columnId)
  const columnIdMap = new Map<string, string>();
  const nextColumns = state.columns.map((col) => {
    const nextId = ensureUuid(col.id);
    if (col.id !== nextId) {
      columnIdMap.set(col.id, nextId);
      return { ...col, id: nextId };
    }
    columnIdMap.set(col.id, nextId);
    return col;
  });

  // 3. Tarefas e entidades filhas (checklist, comentários e histórico)
  const nextTasks = state.tasks.map((task) => {
    let taskChanged = false;
    const nextTaskId = ensureUuid(task.id);
    if (nextTaskId !== task.id) taskChanged = true;

    const mappedColumnId = columnIdMap.get(task.columnId) ?? task.columnId;
    if (mappedColumnId !== task.columnId) taskChanged = true;

    let checklistChanged = false;
    const nextChecklist = task.checklist.map((item) => {
      const nextId = ensureUuid(item.id);
      if (nextId !== item.id) {
        checklistChanged = true;
        return { ...item, id: nextId };
      }
      return item;
    });
    if (checklistChanged) taskChanged = true;

    let commentsChanged = false;
    const nextComments = task.comments.map((comment) => {
      const nextId = ensureUuid(comment.id);
      if (nextId !== comment.id) {
        commentsChanged = true;
        return { ...comment, id: nextId };
      }
      return comment;
    });
    if (commentsChanged) taskChanged = true;

    let historyChanged = false;
    const nextHistory = task.history.map((event) => {
      const nextId = ensureUuid(event.id);
      if (nextId !== event.id) {
        historyChanged = true;
        return { ...event, id: nextId };
      }
      return event;
    });
    if (historyChanged) taskChanged = true;

    if (!taskChanged) return task;
    return {
      ...task,
      id: nextTaskId,
      columnId: mappedColumnId,
      checklist: checklistChanged ? nextChecklist : task.checklist,
      comments: commentsChanged ? nextComments : task.comments,
      history: historyChanged ? nextHistory : task.history,
    };
  });

  if (!migrated) {
    return { state, migrated: false, idMap };
  }

  return {
    state: {
      ...state,
      id: nextBoardId,
      columns: nextColumns,
      tasks: nextTasks,
    },
    migrated: true,
    idMap,
  };
}
