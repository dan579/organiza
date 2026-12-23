import { UserIdentity } from '../identity/userIdentity';
import {
  BoardState,
  HistoryEventType,
  Task,
  TaskPriority,
} from '../types';
import { DeleteColumnStrategy } from '../utils/boardOps';

/** Versão monotônica (>= 1) para controle de concorrência otimista por entidade. */
export type EntityVersion = number;

/**
 * Snapshot de versões mantido para suportar concorrência granular
 * (ex.: colunas/tarefas no Supabase) sem depender de tokens específicos do LocalStorage.
 */
export interface BoardVersionState {
  /** Versão estrutural do quadro (nome, colunas, etiquetas). */
  boardVersion: EntityVersion;
  /** Versão individual de cada coluna (ordenação, movimentação, propriedades). */
  columnVersions: Record<string, EntityVersion>;
  /** Versão individual de cada tarefa (campos, checklist, comentários, posição). */
  taskVersions: Record<string, EntityVersion>;
  /** Versão individual opcional de cada etiqueta (SQL: tags.version). */
  tagVersions?: Record<string, EntityVersion>;
  /** Versão individual opcional de cada item de checklist (SQL: checklist_items.version). */
  checklistVersions?: Record<string, EntityVersion>;
  /** Token opaco de revisão do armazenamento completo (quando fornecido pelo repositório). */
  revision: string | null;
}

/**
 * Pré-condições opcionais de concorrência otimista para um comando granular.
 */
export interface MutationExpectedVersion {
  expectedBoardVersion?: EntityVersion;
  expectedColumnVersion?: EntityVersion;
  /** Versão esperada da coluna de destino em movimentações entre colunas. */
  expectedTargetColumnVersion?: EntityVersion;
  expectedTaskVersion?: EntityVersion;
  /** Versão esperada da etiqueta (SQL: p_expected_tag_version). */
  expectedTagVersion?: EntityVersion;
  /** Versão esperada do item de checklist (SQL: p_expected_item_version). */
  expectedItemVersion?: EntityVersion;
  expectedRevision?: string | null;
}

/**
 * Contexto desacoplado de execução do comando.
 * A identidade vem sempre da abstração `UserIdentity`, sem dependência de provedor externo.
 */
export interface MutationContext {
  boardId: string;
  actor: UserIdentity;
  /** Chave opcional para deduplicação de retries em backends remotos. */
  idempotencyKey?: string;
  /** Timestamp ISO opcional para execução determinística e auditoria. */
  timestamp?: string;
}

export type MutationEntityKind =
  | 'board'
  | 'column'
  | 'task'
  | 'tag'
  | 'checklist'
  | 'comment'
  | 'history';

export type MutationErrorCode =
  | 'version_conflict'
  | 'revision_conflict'
  | 'validation_failed'
  | 'not_found'
  | 'limit_exceeded'
  | 'account_deleting'
  | 'unauthorized'
  | 'unavailable'
  | 'quota_exceeded'
  | 'network'
  | 'persistence_failed'
  | 'unknown';

/** Mapeamento exato entre SQLSTATE customizados do Organiza (PostgreSQL) e códigos TS. */
export const SQL_ERROR_CODE_MAP: Readonly<Record<string, MutationErrorCode>> = {
  ORG01: 'version_conflict',
  ORG02: 'revision_conflict',
  ORG03: 'validation_failed',
  ORG04: 'not_found',
  ORG05: 'limit_exceeded',
  ORG06: 'account_deleting',
  '42501': 'unauthorized',
};

export interface BoardMutationError {
  code: MutationErrorCode;
  message: string;
  entity?: MutationEntityKind;
  entityId?: string;
  expectedVersion?: EntityVersion;
  actualVersion?: EntityVersion;
  expectedRevision?: string | null;
  actualRevision?: string | null;
}

export type MutationAtomicity = 'single' | 'atomic_multi_record';

export interface BoardMutationDescriptor {
  atomicity: MutationAtomicity;
  requiresTransaction: boolean;
  affectedEntities: MutationEntityKind[];
}

export type BoardPropertiesPatch = Partial<Pick<BoardState, 'boardName'>>;

export interface ColumnUpdatePatch {
  title?: string;
  isCollapsed?: boolean;
  accentColor?: string;
}

export type TaskUpdatePatch = Partial<
  Pick<Task, 'title' | 'description' | 'priority' | 'dueDate' | 'tags'>
>;

export interface ChecklistUpdatePatch {
  text?: string;
  completed?: boolean;
}

/**
 * União discriminada de comandos granulares do Organiza.
 * Cada comando carrega apenas os dados mínimos da operação — nunca snapshots integrais.
 */
export type BoardMutationCommand =
  // --- Quadro ---
  | { type: 'board.update_name'; boardName: string }
  | { type: 'board.update_properties'; patch: BoardPropertiesPatch }
  // --- Colunas ---
  | {
      type: 'column.create';
      columnId: string;
      title: string;
      isCompletion?: boolean;
      accentColor?: string;
    }
  | { type: 'column.update'; columnId: string; patch: ColumnUpdatePatch }
  | { type: 'column.set_completion'; columnId: string }
  | { type: 'column.reorder'; sourceColumnId: string; targetColumnId: string }
  | { type: 'column.move_step'; columnId: string; direction: -1 | 1 }
  | { type: 'column.delete'; columnId: string; strategy: DeleteColumnStrategy }
  // --- Etiquetas ---
  | { type: 'tag.create'; name: string; color?: string }
  | { type: 'tag.update'; currentName: string; nextName: string; color?: string }
  | { type: 'tag.delete'; name: string }
  | { type: 'tag.attach_to_task'; taskId: string; tagName: string; color?: string }
  | { type: 'tag.detach_from_task'; taskId: string; tagName: string }
  // --- Tarefas ---
  | {
      type: 'task.create';
      taskId: string;
      title: string;
      description?: string;
      columnId: string;
      priority?: TaskPriority;
      dueDate?: string | null;
      tags?: string[];
    }
  | { type: 'task.update'; taskId: string; patch: TaskUpdatePatch }
  | {
      type: 'task.move';
      taskId: string;
      targetColumnId: string;
      targetIndex?: number;
    }
  | {
      type: 'task.reorder';
      taskId: string;
      columnId: string;
      targetIndex: number;
    }
  | {
      type: 'task.duplicate';
      sourceTaskId: string;
      newTaskId: string;
      checklistItemIds?: string[];
    }
  | { type: 'task.archive'; taskId: string }
  | { type: 'task.restore'; taskId: string }
  | { type: 'task.delete'; taskId: string }
  // --- Checklist ---
  | { type: 'checklist.create'; taskId: string; itemId: string; text: string }
  | {
      type: 'checklist.update';
      taskId: string;
      itemId: string;
      patch: ChecklistUpdatePatch;
    }
  | { type: 'checklist.delete'; taskId: string; itemId: string }
  | {
      type: 'checklist.reorder';
      taskId: string;
      itemId: string;
      targetIndex: number;
    }
  // --- Comentários ---
  | { type: 'comment.create'; taskId: string; commentId: string; content: string }
  | { type: 'comment.update'; taskId: string; commentId: string; content: string }
  | { type: 'comment.delete'; taskId: string; commentId: string }
  // --- Histórico ---
  | {
      type: 'history.append';
      taskId: string;
      eventId: string;
      eventType: HistoryEventType;
      message: string;
    };

export interface BoardMutationEnvelope<
  C extends BoardMutationCommand = BoardMutationCommand,
> {
  command: C;
  context: MutationContext;
  concurrency?: MutationExpectedVersion;
}

export interface BoardMutationAffectedIds {
  columns: string[];
  tasks: string[];
  /** Identificadores UUID das etiquetas afetadas (retornado pelo contrato SQL). */
  tags?: string[];
}

export interface BoardMutationResult<T = undefined> {
  ok: boolean;
  status: 'applied' | 'noop' | 'failed';
  versions: BoardVersionState;
  revision: string | null;
  idempotencyKey?: string;
  affectedIds: BoardMutationAffectedIds;
  data?: T;
  error: BoardMutationError | null;
}

/**
 * Descreve a exigência de atomicidade de cada comando para orientar futuras
 * implementações transacionais (ex.: RPC/transações no Supabase) sem implementá-las agora.
 */
export function describeBoardMutation(
  command: BoardMutationCommand
): BoardMutationDescriptor {
  switch (command.type) {
    case 'board.update_name':
    case 'board.update_properties':
      return {
        atomicity: 'single',
        requiresTransaction: false,
        affectedEntities: ['board'],
      };
    case 'column.create':
      return command.isCompletion
        ? {
            atomicity: 'atomic_multi_record',
            requiresTransaction: true,
            affectedEntities: ['board', 'column'],
          }
        : {
            atomicity: 'single',
            requiresTransaction: false,
            affectedEntities: ['board', 'column'],
          };
    case 'column.update':
      return {
        atomicity: 'single',
        requiresTransaction: false,
        affectedEntities: ['column'],
      };
    case 'column.set_completion':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['board', 'column', 'task', 'history'],
      };
    case 'column.reorder':
    case 'column.move_step':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['board', 'column'],
      };
    case 'column.delete':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['board', 'column', 'task', 'history'],
      };
    case 'tag.create':
      return {
        atomicity: 'single',
        requiresTransaction: false,
        affectedEntities: ['board', 'tag'],
      };
    case 'tag.update':
    case 'tag.delete':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['board', 'tag', 'task', 'history'],
      };
    case 'tag.attach_to_task':
    case 'tag.detach_from_task':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['tag', 'task', 'history'],
      };
    case 'task.create':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['task', 'tag', 'history'],
      };
    case 'task.update':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['task', 'tag', 'history'],
      };
    case 'task.move':
    case 'task.reorder':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['column', 'task', 'history'],
      };
    case 'task.duplicate':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['task', 'checklist', 'history'],
      };
    case 'task.archive':
    case 'task.restore':
    case 'task.delete':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['column', 'task', 'history'],
      };
    case 'checklist.create':
    case 'checklist.update':
    case 'checklist.delete':
    case 'checklist.reorder':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['task', 'checklist', 'history'],
      };
    case 'comment.create':
    case 'comment.update':
    case 'comment.delete':
      return {
        atomicity: 'atomic_multi_record',
        requiresTransaction: true,
        affectedEntities: ['task', 'comment', 'history'],
      };
    case 'history.append':
      return {
        atomicity: 'single',
        requiresTransaction: false,
        affectedEntities: ['task', 'history'],
      };
  }
}

export function createInitialBoardVersionState(
  state: BoardState,
  revision: string | null = null
): BoardVersionState {
  const columnVersions: Record<string, EntityVersion> = {};
  for (const col of state.columns) {
    columnVersions[col.id] = 1;
  }
  const taskVersions: Record<string, EntityVersion> = {};
  for (const task of state.tasks) {
    taskVersions[task.id] = 1;
  }
  return {
    boardVersion: 1,
    columnVersions,
    taskVersions,
    revision,
  };
}

export function cloneBoardVersionState(versions: BoardVersionState): BoardVersionState {
  return {
    boardVersion: versions.boardVersion,
    columnVersions: { ...versions.columnVersions },
    taskVersions: { ...versions.taskVersions },
    ...(versions.tagVersions ? { tagVersions: { ...versions.tagVersions } } : {}),
    ...(versions.checklistVersions
      ? { checklistVersions: { ...versions.checklistVersions } }
      : {}),
    revision: versions.revision,
  };
}

function failValidation(
  message: string,
  entity?: MutationEntityKind,
  entityId?: string
): { ok: false; error: BoardMutationError } {
  return {
    ok: false,
    error: {
      code: 'validation_failed',
      message,
      ...(entity ? { entity } : {}),
      ...(entityId ? { entityId } : {}),
    },
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidISODateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

const VALID_PRIORITIES = new Set<TaskPriority>(['baixa', 'media', 'alta', 'urgente']);

/**
 * Valida em tempo de execução os campos mínimos obrigatórios do envelope e do comando.
 */
export function validateBoardMutationEnvelope(
  envelope: BoardMutationEnvelope
): { ok: true } | { ok: false; error: BoardMutationError } {
  if (!envelope || !envelope.command || !envelope.context) {
    return failValidation('Envelope de mutação inválido.');
  }

  const { context, command } = envelope;
  if (!isNonEmptyString(context.boardId)) {
    return failValidation('Identificador do quadro (boardId) é obrigatório.', 'board');
  }
  if (!context.actor || !isNonEmptyString(context.actor.id) || !isNonEmptyString(context.actor.name)) {
    return failValidation('Identidade do usuário (actor) é obrigatória para executar mutações.');
  }
  if (context.timestamp !== undefined && Number.isNaN(Date.parse(context.timestamp))) {
    return failValidation('Timestamp informado no contexto de mutação é inválido.');
  }

  switch (command.type) {
    case 'board.update_name':
      if (!isNonEmptyString(command.boardName)) {
        return failValidation('Informe um nome válido para o quadro.', 'board', context.boardId);
      }
      return { ok: true };

    case 'board.update_properties':
      if (command.patch.boardName !== undefined && !isNonEmptyString(command.patch.boardName)) {
        return failValidation('Informe um nome válido para o quadro.', 'board', context.boardId);
      }
      return { ok: true };

    case 'column.create':
      if (!isNonEmptyString(command.columnId)) {
        return failValidation('Identificador da coluna é obrigatório.', 'column');
      }
      if (!isNonEmptyString(command.title)) {
        return failValidation('Informe um nome válido para a coluna.', 'column', command.columnId);
      }
      return { ok: true };

    case 'column.update':
      if (!isNonEmptyString(command.columnId)) {
        return failValidation('Identificador da coluna é obrigatório.', 'column');
      }
      if (command.patch.title !== undefined && !isNonEmptyString(command.patch.title)) {
        return failValidation('Informe um nome válido para a coluna.', 'column', command.columnId);
      }
      if (command.patch.accentColor !== undefined && !isNonEmptyString(command.patch.accentColor)) {
        return failValidation('Cor de destaque inválida para a coluna.', 'column', command.columnId);
      }
      return { ok: true };

    case 'column.set_completion':
      if (!isNonEmptyString(command.columnId)) {
        return failValidation('Identificador da coluna é obrigatório.', 'column');
      }
      return { ok: true };

    case 'column.reorder':
      if (!isNonEmptyString(command.sourceColumnId) || !isNonEmptyString(command.targetColumnId)) {
        return failValidation('Colunas de origem e destino são obrigatórias.', 'column');
      }
      return { ok: true };

    case 'column.move_step':
      if (!isNonEmptyString(command.columnId)) {
        return failValidation('Identificador da coluna é obrigatório.', 'column');
      }
      if (command.direction !== -1 && command.direction !== 1) {
        return failValidation('Direção de movimentação de coluna inválida.', 'column', command.columnId);
      }
      return { ok: true };

    case 'column.delete':
      if (!isNonEmptyString(command.columnId)) {
        return failValidation('Identificador da coluna é obrigatório.', 'column');
      }
      if (
        !command.strategy ||
        (command.strategy.action !== 'archive' && command.strategy.action !== 'move')
      ) {
        return failValidation('Estratégia de exclusão de coluna inválida.', 'column', command.columnId);
      }
      if (
        command.strategy.action === 'move' &&
        !isNonEmptyString(command.strategy.targetColumnId)
      ) {
        return failValidation('Coluna de destino obrigatória para realocação.', 'column', command.columnId);
      }
      return { ok: true };

    case 'tag.create':
    case 'tag.delete':
      if (!isNonEmptyString(command.name)) {
        return failValidation('Informe um nome válido para a etiqueta.', 'tag');
      }
      return { ok: true };

    case 'tag.update':
      if (!isNonEmptyString(command.currentName) || !isNonEmptyString(command.nextName)) {
        return failValidation('Informe nomes válidos para renomear a etiqueta.', 'tag');
      }
      return { ok: true };

    case 'tag.attach_to_task':
    case 'tag.detach_from_task':
      if (!isNonEmptyString(command.taskId)) {
        return failValidation('Identificador da tarefa é obrigatório.', 'task');
      }
      if (!isNonEmptyString(command.tagName)) {
        return failValidation('Informe um nome válido para a etiqueta.', 'tag');
      }
      return { ok: true };

    case 'task.create':
      if (!isNonEmptyString(command.taskId)) {
        return failValidation('Identificador da tarefa é obrigatório.', 'task');
      }
      if (!isNonEmptyString(command.title)) {
        return failValidation('Informe um título válido para a tarefa.', 'task', command.taskId);
      }
      if (!isNonEmptyString(command.columnId)) {
        return failValidation('Coluna de destino é obrigatória.', 'column');
      }
      if (command.priority !== undefined && !VALID_PRIORITIES.has(command.priority)) {
        return failValidation('Prioridade inválida para a tarefa.', 'task', command.taskId);
      }
      if (
        command.dueDate !== undefined &&
        command.dueDate !== null &&
        command.dueDate !== '' &&
        !isValidISODateOnly(command.dueDate)
      ) {
        return failValidation('Data de vencimento inválida (use YYYY-MM-DD).', 'task', command.taskId);
      }
      return { ok: true };

    case 'task.update':
      if (!isNonEmptyString(command.taskId)) {
        return failValidation('Identificador da tarefa é obrigatório.', 'task');
      }
      if (command.patch.title !== undefined && !isNonEmptyString(command.patch.title)) {
        return failValidation('Informe um título válido para a tarefa.', 'task', command.taskId);
      }
      if (
        command.patch.priority !== undefined &&
        !VALID_PRIORITIES.has(command.patch.priority)
      ) {
        return failValidation('Prioridade inválida para a tarefa.', 'task', command.taskId);
      }
      if (
        command.patch.dueDate !== undefined &&
        command.patch.dueDate !== null &&
        command.patch.dueDate !== '' &&
        !isValidISODateOnly(command.patch.dueDate)
      ) {
        return failValidation('Data de vencimento inválida (use YYYY-MM-DD).', 'task', command.taskId);
      }
      return { ok: true };

    case 'task.move':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.targetColumnId)) {
        return failValidation('Tarefa e coluna de destino são obrigatórias.', 'task');
      }
      if (
        command.targetIndex !== undefined &&
        (!Number.isInteger(command.targetIndex) || command.targetIndex < 0)
      ) {
        return failValidation('Índice de destino inválido.', 'task', command.taskId);
      }
      return { ok: true };

    case 'task.reorder':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.columnId)) {
        return failValidation('Tarefa e coluna são obrigatórias para reordenação.', 'task');
      }
      if (!Number.isInteger(command.targetIndex) || command.targetIndex < 0) {
        return failValidation('Índice de reordenação inválido.', 'task', command.taskId);
      }
      return { ok: true };

    case 'task.duplicate':
      if (!isNonEmptyString(command.sourceTaskId) || !isNonEmptyString(command.newTaskId)) {
        return failValidation('IDs de origem e nova tarefa são obrigatórios.', 'task');
      }
      if (command.sourceTaskId === command.newTaskId) {
        return failValidation('A nova tarefa duplicada deve possuir um ID diferente.', 'task', command.newTaskId);
      }
      return { ok: true };

    case 'task.archive':
    case 'task.restore':
    case 'task.delete':
      if (!isNonEmptyString(command.taskId)) {
        return failValidation('Identificador da tarefa é obrigatório.', 'task');
      }
      return { ok: true };

    case 'checklist.create':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.itemId)) {
        return failValidation('IDs da tarefa e do item são obrigatórios.', 'checklist');
      }
      if (!isNonEmptyString(command.text)) {
        return failValidation('Informe o texto do item do checklist.', 'checklist', command.itemId);
      }
      return { ok: true };

    case 'checklist.update':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.itemId)) {
        return failValidation('IDs da tarefa e do item são obrigatórios.', 'checklist');
      }
      if (command.patch.text !== undefined && !isNonEmptyString(command.patch.text)) {
        return failValidation('Informe o texto do item do checklist.', 'checklist', command.itemId);
      }
      return { ok: true };

    case 'checklist.delete':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.itemId)) {
        return failValidation('IDs da tarefa e do item são obrigatórios.', 'checklist');
      }
      return { ok: true };

    case 'checklist.reorder':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.itemId)) {
        return failValidation('IDs da tarefa e do item são obrigatórios.', 'checklist');
      }
      if (!Number.isInteger(command.targetIndex) || command.targetIndex < 0) {
        return failValidation('Índice de reordenação do checklist inválido.', 'checklist', command.itemId);
      }
      return { ok: true };

    case 'comment.create':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.commentId)) {
        return failValidation('IDs da tarefa e do comentário são obrigatórios.', 'comment');
      }
      if (!isNonEmptyString(command.content)) {
        return failValidation('Escreva uma mensagem antes de comentar.', 'comment', command.commentId);
      }
      return { ok: true };

    case 'comment.update':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.commentId)) {
        return failValidation('IDs da tarefa e do comentário são obrigatórios.', 'comment');
      }
      if (!isNonEmptyString(command.content)) {
        return failValidation('O comentário não pode ficar vazio.', 'comment', command.commentId);
      }
      return { ok: true };

    case 'comment.delete':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.commentId)) {
        return failValidation('IDs da tarefa e do comentário são obrigatórios.', 'comment');
      }
      return { ok: true };

    case 'history.append':
      if (!isNonEmptyString(command.taskId) || !isNonEmptyString(command.eventId)) {
        return failValidation('IDs da tarefa e do evento são obrigatórios.', 'history');
      }
      if (!isNonEmptyString(command.message)) {
        return failValidation('Mensagem do evento de histórico é obrigatória.', 'history', command.eventId);
      }
      return { ok: true };
  }
}

/**
 * Verifica conflitos otimistas de revisão, versão estrutural do quadro,
 * versão de coluna(s) e versão individual de tarefa.
 */
export function checkMutationConcurrency(
  state: BoardState,
  command: BoardMutationCommand,
  versions: BoardVersionState,
  concurrency?: MutationExpectedVersion
): BoardMutationError | null {
  if (!concurrency) return null;

  if (
    'expectedRevision' in concurrency &&
    concurrency.expectedRevision !== undefined &&
    versions.revision !== concurrency.expectedRevision
  ) {
    return {
      code: 'revision_conflict',
      message:
        'A revisão salva foi alterada externamente. Recarregue os dados antes de aplicar esta mutação.',
      entity: 'board',
      expectedRevision: concurrency.expectedRevision,
      actualRevision: versions.revision,
    };
  }

  if (
    concurrency.expectedBoardVersion !== undefined &&
    versions.boardVersion !== concurrency.expectedBoardVersion
  ) {
    return {
      code: 'version_conflict',
      message: 'A estrutura do quadro foi alterada por outra operação.',
      entity: 'board',
      expectedVersion: concurrency.expectedBoardVersion,
      actualVersion: versions.boardVersion,
    };
  }

  if (concurrency.expectedTaskVersion !== undefined) {
    const taskId =
      'taskId' in command
        ? command.taskId
        : command.type === 'task.duplicate'
        ? command.sourceTaskId
        : undefined;
    if (taskId) {
      const actualTaskVersion = versions.taskVersions[taskId];
      if (
        actualTaskVersion !== undefined &&
        actualTaskVersion !== concurrency.expectedTaskVersion
      ) {
        return {
          code: 'version_conflict',
          message: 'A tarefa foi atualizada por outra operação.',
          entity: 'task',
          entityId: taskId,
          expectedVersion: concurrency.expectedTaskVersion,
          actualVersion: actualTaskVersion,
        };
      }
    }
  }

  if (concurrency.expectedColumnVersion !== undefined) {
    let sourceColId: string | undefined;
    if (
      command.type === 'column.update' ||
      command.type === 'column.set_completion' ||
      command.type === 'column.move_step' ||
      command.type === 'column.delete' ||
      command.type === 'task.create' ||
      command.type === 'task.reorder'
    ) {
      sourceColId = command.columnId;
    } else if (command.type === 'column.reorder') {
      sourceColId = command.sourceColumnId;
    } else if (
      command.type === 'task.move' ||
      command.type === 'task.archive' ||
      command.type === 'task.restore' ||
      command.type === 'task.delete'
    ) {
      sourceColId = state.tasks.find((t) => t.id === command.taskId)?.columnId;
    } else if (command.type === 'task.duplicate') {
      sourceColId = state.tasks.find((t) => t.id === command.sourceTaskId)?.columnId;
    }
    if (sourceColId) {
      const actualColVersion = versions.columnVersions[sourceColId];
      if (
        actualColVersion !== undefined &&
        actualColVersion !== concurrency.expectedColumnVersion
      ) {
        return {
          code: 'version_conflict',
          message: 'A coluna foi alterada por outra operação.',
          entity: 'column',
          entityId: sourceColId,
          expectedVersion: concurrency.expectedColumnVersion,
          actualVersion: actualColVersion,
        };
      }
    }
  }

  if (concurrency.expectedTargetColumnVersion !== undefined) {
    let targetColId: string | undefined;
    if (command.type === 'task.move' || command.type === 'column.reorder') {
      targetColId = command.targetColumnId;
    } else if (command.type === 'column.delete' && command.strategy.action === 'move') {
      targetColId = command.strategy.targetColumnId;
    }
    if (targetColId) {
      const actualTargetVersion = versions.columnVersions[targetColId];
      if (
        actualTargetVersion !== undefined &&
        actualTargetVersion !== concurrency.expectedTargetColumnVersion
      ) {
        return {
          code: 'version_conflict',
          message: 'A coluna de destino foi alterada por outra operação.',
          entity: 'column',
          entityId: targetColId,
          expectedVersion: concurrency.expectedTargetColumnVersion,
          actualVersion: actualTargetVersion,
        };
      }
    }
  }

  if (concurrency.expectedItemVersion !== undefined && versions.checklistVersions) {
    if (
      command.type === 'checklist.update' ||
      command.type === 'checklist.delete' ||
      command.type === 'checklist.reorder'
    ) {
      const actualItemVersion = versions.checklistVersions[command.itemId];
      if (
        actualItemVersion !== undefined &&
        actualItemVersion !== concurrency.expectedItemVersion
      ) {
        return {
          code: 'version_conflict',
          message: 'O item do checklist foi alterado por outra operação.',
          entity: 'checklist',
          entityId: command.itemId,
          expectedVersion: concurrency.expectedItemVersion,
          actualVersion: actualItemVersion,
        };
      }
    }
  }

  if (concurrency.expectedTagVersion !== undefined && versions.tagVersions) {
    let tagKey: string | undefined;
    if (command.type === 'tag.update') {
      tagKey = command.currentName;
    } else if (command.type === 'tag.delete') {
      tagKey = command.name;
    } else if (command.type === 'tag.attach_to_task' || command.type === 'tag.detach_from_task') {
      tagKey = command.tagName;
    }
    if (tagKey) {
      const tagDef = state.tags.find(
        (t) =>
          (t.id && t.id === tagKey) ||
          t.name.trim().toLowerCase() === tagKey!.trim().toLowerCase()
      );
      const versionKey = tagDef?.id ?? tagKey;
      const actualTagVersion = versions.tagVersions[versionKey];
      if (
        actualTagVersion !== undefined &&
        actualTagVersion !== concurrency.expectedTagVersion
      ) {
        return {
          code: 'version_conflict',
          message: 'A etiqueta foi alterada por outra operação.',
          entity: 'tag',
          entityId: versionKey,
          expectedVersion: concurrency.expectedTagVersion,
          actualVersion: actualTagVersion,
        };
      }
    }
  }

  return null;
}
