import {
  HistoryEventType,
  TaskComment,
  TaskHistoryEvent,
  TaskPriority,
  ThemeMode,
} from '../types';
import {
  BoardMutationAffectedIds,
  BoardMutationError,
  BoardMutationResult,
  BoardVersionState,
  ChecklistUpdatePatch,
  ColumnUpdatePatch,
  EntityVersion,
  MutationEntityKind,
  MutationErrorCode,
  SQL_ERROR_CODE_MAP,
  TaskUpdatePatch,
} from './BoardMutations';

/**
 * Contratos puros alinhados às 20 migrations PostgreSQL/Supabase aprovadas (A06.4.1–A06.4.3.4.1).
 *
 * IMPORTANTE:
 * - Este módulo NÃO instancia cliente Supabase, NÃO faz chamadas de rede e NÃO altera o domínio local.
 * - O banco aprovado nas 20 migrations é a fonte de verdade para nomes de RPC, parâmetros, retornos e erros.
 */

export type Uuid = string;
export type IsoTimestamp = string;
/** Data calendário ISO YYYY-MM-DD (SQL: date). */
export type IsoDateOnly = string;
/** Representação textual sem perda para inteiros PostgreSQL `bigint`. */
export type PgBigInt = string;

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const INTEGER_STRING_RE = /^-?\d+$/;

/**
 * Converte valores `bigint` vindos do PostgreSQL/PostgREST (string, number ou bigint)
 * para `bigint` nativo sem perda de precisão.
 */
export function parsePgBigInt(value: unknown, fieldName = 'position'): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new RangeError(
        `Valor numérico inseguro para bigint em "${fieldName}": ${String(value)}.`
      );
    }
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!INTEGER_STRING_RE.test(trimmed)) {
      throw new RangeError(
        `Formato inválido para bigint em "${fieldName}": "${value}".`
      );
    }
    return BigInt(trimmed);
  }
  throw new TypeError(
    `Tipo inválido para bigint em "${fieldName}": ${typeof value}.`
  );
}

/**
 * Converte `bigint` PostgreSQL para `number` JavaScript apenas quando estiver
 * estritamente dentro de `[Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]`.
 * Lança erro explícito para impedir truncamento silencioso de precisão.
 */
export function safeBigIntToNumber(value: unknown, fieldName = 'position'): number {
  const big = parsePgBigInt(value, fieldName);
  if (big > MAX_SAFE_BIGINT || big < MIN_SAFE_BIGINT) {
    throw new RangeError(
      `Valor bigint fora do intervalo seguro de number em "${fieldName}": ${big.toString()}.`
    );
  }
  return Number(big);
}

/**
 * Serializa um inteiro para envio seguro ao PostgreSQL (`bigint` / `integer`).
 */
export function serializeBigIntParam(value: bigint | number, fieldName = 'position'): PgBigInt {
  return parsePgBigInt(value, fieldName).toString();
}

// =============================================================================
// 1. Espelho das linhas de tabela (fonte de verdade: 20261221190100_a0641_core_tables.sql)
// =============================================================================

export interface DbBoardRow {
  id: Uuid;
  owner_id: Uuid;
  name: string;
  version: EntityVersion;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface DbUserPreferencesRow {
  user_id: Uuid;
  theme: ThemeMode;
  sidebar_collapsed: boolean;
  updated_at: IsoTimestamp;
}

export interface DbColumnRow {
  id: Uuid;
  board_id: Uuid;
  owner_id: Uuid;
  title: string;
  position: PgBigInt;
  is_completion: boolean;
  is_collapsed: boolean;
  accent_color: string;
  version: EntityVersion;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export type DbTaskStatus = 'active' | 'archived';

export interface DbTaskIdentityRow {
  id: Uuid;
  board_id: Uuid;
  owner_id: Uuid;
  status: DbTaskStatus;
  version: EntityVersion;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface DbTaskRow {
  task_id: Uuid;
  board_id: Uuid;
  owner_id: Uuid;
  status: 'active';
  column_id: Uuid;
  title: string;
  description: string;
  position: PgBigInt;
  priority: TaskPriority;
  due_date: IsoDateOnly | null;
  completed_at: IsoTimestamp | null;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface DbArchivedTaskRow {
  task_id: Uuid;
  board_id: Uuid;
  owner_id: Uuid;
  status: 'archived';
  original_column_id: Uuid | null;
  title: string;
  description: string;
  priority: TaskPriority;
  due_date: IsoDateOnly | null;
  completed_at: IsoTimestamp | null;
  archived_at: IsoTimestamp;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface DbTagRow {
  id: Uuid;
  owner_id: Uuid;
  name: string;
  normalized_name: string;
  color: string;
  version: EntityVersion;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface DbTaskTagRow {
  task_id: Uuid;
  tag_id: Uuid;
  owner_id: Uuid;
  created_at: IsoTimestamp;
}

export interface DbChecklistItemRow {
  id: Uuid;
  task_id: Uuid;
  owner_id: Uuid;
  text: string;
  completed: boolean;
  position: PgBigInt;
  version: EntityVersion;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp;
}

export interface DbTaskCommentRow {
  id: Uuid;
  task_id: Uuid;
  owner_id: Uuid;
  author_id: Uuid | null;
  author_name: string;
  author_avatar: string | null;
  content: string;
  created_at: IsoTimestamp;
  updated_at: IsoTimestamp | null;
}

export interface DbTaskHistoryEventRow {
  id: Uuid;
  task_id: Uuid;
  board_id: Uuid;
  owner_id: Uuid;
  actor_id: Uuid | null;
  actor_name: string;
  event_type: HistoryEventType;
  message: string;
  metadata: Record<string, unknown>;
  created_at: IsoTimestamp;
}

/** Colunas seguras expostas a `authenticated` em `account_deletion_requests`. */
export interface DbAccountDeletionRequestSafeRow {
  user_id: Uuid;
  status: string;
  requested_at: IsoTimestamp;
  data_purged_at: IsoTimestamp | null;
  auth_deleted_at: IsoTimestamp | null;
  completed_at: IsoTimestamp | null;
  updated_at: IsoTimestamp;
}

// =============================================================================
// 2. DTOs de leitura/mutação retornados pelas RPCs públicas
// =============================================================================

export interface BoardGetDto {
  id: Uuid;
  name: string;
  version: EntityVersion;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface RpcKeysetCursor {
  createdAt: IsoTimestamp;
  id: Uuid;
}

export interface RpcCommentDto {
  id: Uuid;
  taskId: Uuid;
  authorId: Uuid | null;
  authorName: string;
  authorAvatar: string | null;
  content: string;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp | null;
}

export interface RpcHistoryEventDto {
  id: Uuid;
  taskId: Uuid;
  boardId: Uuid;
  actorId: Uuid | null;
  actorName: string;
  eventType: HistoryEventType;
  message: string;
  metadata: Record<string, unknown>;
  createdAt: IsoTimestamp;
}

export interface RpcPageResult<T> {
  items: T[];
  hasMore: boolean;
  nextCursor: RpcKeysetCursor | null;
}

export type RpcCommentListPage = RpcPageResult<RpcCommentDto>;
export type RpcHistoryListPage = RpcPageResult<RpcHistoryEventDto>;

export interface RpcMutationVersions {
  boardVersion: EntityVersion | null;
  columnVersions: Record<Uuid, EntityVersion>;
  taskVersions: Record<Uuid, EntityVersion>;
  tagVersions: Record<Uuid, EntityVersion>;
  checklistVersions: Record<Uuid, EntityVersion>;
}

export interface RpcMutationAffectedIds {
  columns: Uuid[];
  tasks: Uuid[];
  tags: Uuid[];
}

export interface RpcMutationResult<TData = unknown> {
  ok: true;
  status: 'applied' | 'noop';
  versions: RpcMutationVersions;
  revision: null;
  affectedIds: RpcMutationAffectedIds;
  data: TData;
  error: null;
}

/**
 * Patch aceito por `public.task_update` (chaves validadas por `internal_validate_patch_keys`).
 * Atenção à chave `tag_ids` em snake_case (divergência documentada em A06.4.3.5 — F02).
 */
export interface RpcTaskUpdatePatch {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  dueDate?: IsoDateOnly | null;
  tag_ids?: Uuid[];
}

/**
 * Converte um patch de domínio TS (`TaskUpdatePatch`) para o formato exato esperado
 * por `public.task_update(p_task_id, p_patch, p_expected_task_version)`.
 */
export function buildTaskUpdateSqlPatch(
  patch: Omit<TaskUpdatePatch, 'tags'>,
  tagIds?: Uuid[]
): RpcTaskUpdatePatch {
  const sqlPatch: RpcTaskUpdatePatch = {};
  if (patch.title !== undefined) sqlPatch.title = patch.title;
  if (patch.description !== undefined) sqlPatch.description = patch.description;
  if (patch.priority !== undefined) sqlPatch.priority = patch.priority;
  if (patch.dueDate !== undefined) sqlPatch.dueDate = patch.dueDate;
  if (tagIds !== undefined) sqlPatch.tag_ids = tagIds;
  return sqlPatch;
}

// =============================================================================
// 3. Catálogo completo e tipado das 30 RPCs públicas
// =============================================================================

export const PUBLIC_RPC_NAMES = [
  'board_get',
  'board_update',
  'checklist_create',
  'checklist_delete',
  'checklist_reorder',
  'checklist_update',
  'column_create',
  'column_delete',
  'column_move_step',
  'column_reorder',
  'column_set_completion',
  'column_update',
  'comment_create',
  'comment_delete',
  'comment_list',
  'comment_update',
  'history_list',
  'tag_attach_to_task',
  'tag_create',
  'tag_delete',
  'tag_detach_from_task',
  'tag_update',
  'task_archive',
  'task_create',
  'task_delete',
  'task_duplicate',
  'task_move',
  'task_reorder',
  'task_restore',
  'task_update',
] as const;

export type PublicRpcName = (typeof PUBLIC_RPC_NAMES)[number];

export interface PublicRpcArgsMap {
  board_get: Record<string, never>;
  board_update: {
    p_board_id: Uuid;
    p_name: string;
    p_expected_board_version: EntityVersion;
  };
  column_create: {
    p_board_id: Uuid;
    p_column_id: Uuid;
    p_title: string;
    p_is_completion?: boolean;
    p_accent_color?: string | null;
    p_expected_board_version: EntityVersion;
  };
  column_update: {
    p_column_id: Uuid;
    p_patch: ColumnUpdatePatch;
    p_expected_column_version: EntityVersion;
  };
  column_set_completion: {
    p_board_id: Uuid;
    p_column_id: Uuid;
    p_expected_board_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  column_reorder: {
    p_board_id: Uuid;
    p_source_column_id: Uuid;
    p_target_column_id: Uuid;
    p_expected_board_version: EntityVersion;
    p_expected_column_version: EntityVersion;
    p_expected_target_column_version: EntityVersion;
  };
  column_move_step: {
    p_board_id: Uuid;
    p_column_id: Uuid;
    p_direction: -1 | 1;
    p_expected_board_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  column_delete: {
    p_board_id: Uuid;
    p_column_id: Uuid;
    p_action: 'archive' | 'move';
    p_target_column_id?: Uuid | null;
    p_expected_board_version: EntityVersion;
    p_expected_column_version: EntityVersion;
    p_expected_target_column_version?: EntityVersion | null;
  };
  tag_create: {
    p_tag_id: Uuid;
    p_name: string;
    p_color?: string;
  };
  tag_update: {
    p_tag_id: Uuid;
    p_name: string;
    p_color?: string | null;
    p_expected_tag_version: EntityVersion;
  };
  tag_delete: {
    p_tag_id: Uuid;
    p_expected_tag_version: EntityVersion;
  };
  tag_attach_to_task: {
    p_task_id: Uuid;
    p_tag_id: Uuid;
    p_expected_task_version: EntityVersion;
    p_expected_tag_version: EntityVersion;
  };
  tag_detach_from_task: {
    p_task_id: Uuid;
    p_tag_id: Uuid;
    p_expected_task_version: EntityVersion;
    p_expected_tag_version: EntityVersion;
  };
  task_create: {
    p_board_id: Uuid;
    p_column_id: Uuid;
    p_task_id: Uuid;
    p_title: string;
    p_description?: string;
    p_priority?: TaskPriority;
    p_due_date?: IsoDateOnly | null;
    p_expected_column_version: EntityVersion;
    p_tag_ids?: Uuid[] | null;
  };
  task_update: {
    p_task_id: Uuid;
    p_patch: RpcTaskUpdatePatch;
    p_expected_task_version: EntityVersion;
  };
  task_move: {
    p_task_id: Uuid;
    p_target_column_id: Uuid;
    p_target_index?: number | null;
    p_expected_task_version: EntityVersion;
    p_expected_column_version: EntityVersion;
    p_expected_target_column_version: EntityVersion;
  };
  task_reorder: {
    p_task_id: Uuid;
    p_column_id: Uuid;
    p_target_index: number;
    p_expected_task_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  task_duplicate: {
    p_source_task_id: Uuid;
    p_new_task_id: Uuid;
    p_target_column_id?: Uuid | null;
    p_expected_task_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  task_archive: {
    p_task_id: Uuid;
    p_expected_task_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  task_restore: {
    p_task_id: Uuid;
    p_target_column_id?: Uuid | null;
    p_expected_task_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  task_delete: {
    p_task_id: Uuid;
    p_expected_task_version: EntityVersion;
    p_expected_column_version: EntityVersion;
  };
  checklist_create: {
    p_task_id: Uuid;
    p_item_id: Uuid;
    p_text: string;
    p_expected_task_version: EntityVersion;
  };
  checklist_update: {
    p_task_id: Uuid;
    p_item_id: Uuid;
    p_patch: ChecklistUpdatePatch;
    p_expected_task_version: EntityVersion;
    p_expected_item_version: EntityVersion;
  };
  checklist_delete: {
    p_task_id: Uuid;
    p_item_id: Uuid;
    p_expected_task_version: EntityVersion;
    p_expected_item_version: EntityVersion;
  };
  checklist_reorder: {
    p_task_id: Uuid;
    p_item_id: Uuid;
    p_target_index: number;
    p_expected_task_version: EntityVersion;
    p_expected_item_version: EntityVersion;
  };
  comment_create: {
    p_task_id: Uuid;
    p_comment_id: Uuid;
    p_content: string;
    p_expected_task_version: EntityVersion;
  };
  comment_update: {
    p_task_id: Uuid;
    p_comment_id: Uuid;
    p_content: string;
    p_expected_task_version: EntityVersion;
  };
  comment_delete: {
    p_task_id: Uuid;
    p_comment_id: Uuid;
    p_expected_task_version: EntityVersion;
  };
  comment_list: {
    p_task_id: Uuid;
    p_limit?: number;
    p_cursor_created_at?: IsoTimestamp | null;
    p_cursor_id?: Uuid | null;
  };
  history_list: {
    p_task_id: Uuid;
    p_limit?: number;
    p_cursor_created_at?: IsoTimestamp | null;
    p_cursor_id?: Uuid | null;
  };
}

export interface PublicRpcResultMap {
  board_get: BoardGetDto | null;
  board_update: RpcMutationResult;
  column_create: RpcMutationResult;
  column_update: RpcMutationResult;
  column_set_completion: RpcMutationResult;
  column_reorder: RpcMutationResult;
  column_move_step: RpcMutationResult;
  column_delete: RpcMutationResult;
  tag_create: RpcMutationResult;
  tag_update: RpcMutationResult;
  tag_delete: RpcMutationResult;
  tag_attach_to_task: RpcMutationResult;
  tag_detach_from_task: RpcMutationResult;
  task_create: RpcMutationResult;
  task_update: RpcMutationResult;
  task_move: RpcMutationResult;
  task_reorder: RpcMutationResult;
  task_duplicate: RpcMutationResult;
  task_archive: RpcMutationResult;
  task_restore: RpcMutationResult;
  task_delete: RpcMutationResult;
  checklist_create: RpcMutationResult;
  checklist_update: RpcMutationResult;
  checklist_delete: RpcMutationResult;
  checklist_reorder: RpcMutationResult;
  comment_create: RpcMutationResult<RpcCommentDto>;
  comment_update: RpcMutationResult<RpcCommentDto>;
  comment_delete: RpcMutationResult<{ deletedCommentId: Uuid; taskId: Uuid }>;
  comment_list: RpcCommentListPage;
  history_list: RpcHistoryListPage;
}

// Garantias em tempo de compilação: nenhuma RPC esquecida ou extra nos mapas
type _AssertAllArgs = Exclude<PublicRpcName, keyof PublicRpcArgsMap> extends never
  ? Exclude<keyof PublicRpcArgsMap, PublicRpcName> extends never
    ? true
    : never
  : never;
type _AssertAllResults = Exclude<PublicRpcName, keyof PublicRpcResultMap> extends never
  ? Exclude<keyof PublicRpcResultMap, PublicRpcName> extends never
    ? true
    : never
  : never;
export const _RPC_CONTRACT_COMPLETE: _AssertAllArgs & _AssertAllResults = true;

// =============================================================================
// 4. Conversores puros DTO <-> Domínio e mapeamento de erros SQLSTATE
// =============================================================================

const VALID_ENTITIES = new Set<MutationEntityKind>([
  'board',
  'column',
  'task',
  'tag',
  'checklist',
  'comment',
  'history',
]);

export interface PostgresLikeError {
  code?: string;
  message?: string;
  details?: string | null;
  detail?: string | null;
}

/**
 * Converte erros PostgreSQL/PostgREST (`ORG01`–`ORG06`, `42501`) para `BoardMutationError`,
 * preservando metadados de conflito e nunca convertendo falhas em sucesso silencioso.
 */
export function mapSqlErrorToMutationError(err: PostgresLikeError | null | undefined): BoardMutationError {
  const sqlCode = typeof err?.code === 'string' ? err.code : '';
  const mappedCode: MutationErrorCode = SQL_ERROR_CODE_MAP[sqlCode] ?? 'unknown';
  const fallbackMessage =
    typeof err?.message === 'string' && err.message.trim().length > 0
      ? err.message
      : 'Erro desconhecido ao persistir operação no banco de dados.';

  const rawDetail = err?.details ?? err?.detail;
  let parsedDetail: Record<string, unknown> | null = null;
  if (typeof rawDetail === 'string' && rawDetail.trim().startsWith('{')) {
    try {
      const candidate = JSON.parse(rawDetail);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedDetail = candidate as Record<string, unknown>;
      }
    } catch {
      parsedDetail = null;
    }
  }

  const detailCode =
    typeof parsedDetail?.code === 'string' ? (parsedDetail.code as MutationErrorCode) : undefined;
  const resolvedCode: MutationErrorCode =
    mappedCode !== 'unknown' ? mappedCode : detailCode ?? 'unknown';

  const entity =
    typeof parsedDetail?.entity === 'string' && VALID_ENTITIES.has(parsedDetail.entity as MutationEntityKind)
      ? (parsedDetail.entity as MutationEntityKind)
      : undefined;

  return {
    code: resolvedCode,
    message: fallbackMessage,
    ...(entity ? { entity } : {}),
    ...(typeof parsedDetail?.entityId === 'string' ? { entityId: parsedDetail.entityId } : {}),
    ...(typeof parsedDetail?.expectedVersion === 'number'
      ? { expectedVersion: parsedDetail.expectedVersion }
      : {}),
    ...(typeof parsedDetail?.actualVersion === 'number'
      ? { actualVersion: parsedDetail.actualVersion }
      : {}),
  };
}

export function mapCommentDtoToDomain(dto: RpcCommentDto): TaskComment {
  return {
    id: dto.id,
    authorId: dto.authorId,
    authorName: dto.authorName,
    ...(dto.authorAvatar ? { authorAvatar: dto.authorAvatar } : {}),
    content: dto.content,
    createdAt: dto.createdAt,
    ...(dto.updatedAt ? { updatedAt: dto.updatedAt } : {}),
  };
}

export function mapHistoryEventDtoToDomain(dto: RpcHistoryEventDto): TaskHistoryEvent {
  return {
    id: dto.id,
    boardId: dto.boardId,
    actorId: dto.actorId,
    type: dto.eventType,
    message: dto.message,
    actorName: dto.actorName,
    metadata: dto.metadata ?? {},
    createdAt: dto.createdAt,
  };
}

/**
 * Mescla um envelope `RpcMutationResult` no contrato `BoardMutationResult`,
 * preservando versões granulares (`tagVersions`, `checklistVersions`) e `affectedIds.tags`.
 */
export function mapRpcMutationResultToBoardMutationResult<TData = unknown>(
  raw: RpcMutationResult<TData>,
  currentVersions: BoardVersionState
): BoardMutationResult<TData> {
  const nextVersions: BoardVersionState = {
    boardVersion: raw.versions.boardVersion ?? currentVersions.boardVersion,
    columnVersions: {
      ...currentVersions.columnVersions,
      ...(raw.versions.columnVersions ?? {}),
    },
    taskVersions: {
      ...currentVersions.taskVersions,
      ...(raw.versions.taskVersions ?? {}),
    },
    tagVersions: {
      ...(currentVersions.tagVersions ?? {}),
      ...(raw.versions.tagVersions ?? {}),
    },
    checklistVersions: {
      ...(currentVersions.checklistVersions ?? {}),
      ...(raw.versions.checklistVersions ?? {}),
    },
    revision: raw.revision ?? null,
  };

  const affectedIds: BoardMutationAffectedIds = {
    columns: raw.affectedIds?.columns ?? [],
    tasks: raw.affectedIds?.tasks ?? [],
    ...(raw.affectedIds?.tags ? { tags: raw.affectedIds.tags } : {}),
  };

  return {
    ok: raw.ok,
    status: raw.status,
    versions: nextVersions,
    revision: nextVersions.revision,
    affectedIds,
    data: raw.data,
    error: null,
  };
}
