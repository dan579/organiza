-- =============================================================================
-- A06.4.1 — Fundação SQL: 1. Estrutura das 14 tabelas públicas e checks locais
-- Referência: A06.2, A06.3, A06.3.1 e A06.3.2
-- Escopo: DDL estrutural apenas (sem políticas RLS nem RPCs de domínio).
-- =============================================================================

-- Necessário em projetos PostgreSQL/Supabase onde gen_random_uuid() não esteja
-- disponível via núcleo (em PG 13+ gen_random_uuid() já é nativa em pg_catalog).

-- -----------------------------------------------------------------------------
-- 1. boards — Quadro Kanban do usuário (1 por usuário na V1)
-- -----------------------------------------------------------------------------
CREATE TABLE public.boards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  name text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_boards_name_non_empty CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  CONSTRAINT chk_boards_version_positive CHECK (version >= 1),
  CONSTRAINT chk_boards_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT uq_boards_owner_v1 UNIQUE (owner_id),
  CONSTRAINT uq_boards_id_owner UNIQUE (id, owner_id)
);

-- -----------------------------------------------------------------------------
-- 2. user_preferences — Preferências individuais independentes do quadro
-- -----------------------------------------------------------------------------
CREATE TABLE public.user_preferences (
  user_id uuid PRIMARY KEY,
  theme text NOT NULL DEFAULT 'light',
  sidebar_collapsed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_user_preferences_theme CHECK (theme IN ('light', 'dark'))
);

-- -----------------------------------------------------------------------------
-- 3. columns — Colunas do quadro
-- -----------------------------------------------------------------------------
CREATE TABLE public.columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  title text NOT NULL,
  position integer NOT NULL,
  is_completion boolean NOT NULL DEFAULT false,
  is_collapsed boolean NOT NULL DEFAULT false,
  accent_color text NOT NULL DEFAULT '#64748B',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_columns_title_non_empty CHECK (btrim(title) <> '' AND char_length(title) <= 60),
  CONSTRAINT chk_columns_position_non_negative CHECK (position >= 0),
  CONSTRAINT chk_columns_accent_color_hex CHECK (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT chk_columns_version_positive CHECK (version >= 1),
  CONSTRAINT chk_columns_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT uq_columns_id_board_owner UNIQUE (id, board_id, owner_id),
  CONSTRAINT uq_columns_board_position UNIQUE (board_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- -----------------------------------------------------------------------------
-- 4. task_identities — Identidade permanente e ciclo de vida da tarefa
-- -----------------------------------------------------------------------------
CREATE TABLE public.task_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_task_identities_status CHECK (status IN ('active', 'archived')),
  CONSTRAINT chk_task_identities_version_positive CHECK (version >= 1),
  CONSTRAINT chk_task_identities_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT uq_task_identities_id_owner UNIQUE (id, owner_id),
  CONSTRAINT uq_task_identities_id_board_owner UNIQUE (id, board_id, owner_id),
  CONSTRAINT uq_task_identities_id_board_owner_status UNIQUE (id, board_id, owner_id, status)
);

-- -----------------------------------------------------------------------------
-- 5. tasks — Tarefas operacionais ativas (fisicamente separadas das arquivadas)
-- -----------------------------------------------------------------------------
CREATE TABLE public.tasks (
  task_id uuid PRIMARY KEY,
  board_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active',
  column_id uuid NOT NULL,
  position bigint NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'media',
  due_date date NULL,
  completed_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_tasks_status_active CHECK (status = 'active'),
  CONSTRAINT chk_tasks_position_non_negative CHECK (position >= 0),
  CONSTRAINT chk_tasks_title_non_empty CHECK (btrim(title) <> '' AND char_length(title) <= 200),
  CONSTRAINT chk_tasks_description_length CHECK (char_length(description) <= 20000),
  CONSTRAINT chk_tasks_priority CHECK (priority IN ('baixa', 'media', 'alta', 'urgente')),
  CONSTRAINT uq_tasks_column_position UNIQUE (column_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- -----------------------------------------------------------------------------
-- 6. archived_tasks — Tarefas arquivadas (somente leitura na V1)
-- -----------------------------------------------------------------------------
CREATE TABLE public.archived_tasks (
  task_id uuid PRIMARY KEY,
  board_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'archived',
  original_column_id uuid NULL,
  original_column_title text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'media',
  due_date date NULL,
  completed_at timestamptz NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  archived_by uuid NULL,
  archived_reason text NULL,
  CONSTRAINT chk_archived_tasks_status_archived CHECK (status = 'archived'),
  CONSTRAINT chk_archived_tasks_original_col_title CHECK (
    btrim(original_column_title) <> '' AND char_length(original_column_title) <= 60
  ),
  CONSTRAINT chk_archived_tasks_title_non_empty CHECK (btrim(title) <> '' AND char_length(title) <= 200),
  CONSTRAINT chk_archived_tasks_description_length CHECK (char_length(description) <= 20000),
  CONSTRAINT chk_archived_tasks_priority CHECK (priority IN ('baixa', 'media', 'alta', 'urgente')),
  CONSTRAINT chk_archived_tasks_reason CHECK (
    archived_reason IS NULL OR archived_reason IN ('manual', 'column_deleted')
  )
);

-- -----------------------------------------------------------------------------
-- 7. tags — Catálogo global de etiquetas por usuário
-- -----------------------------------------------------------------------------
CREATE TABLE public.tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  name text NOT NULL,
  normalized_name text GENERATED ALWAYS AS (lower(btrim(name))) STORED,
  color text NOT NULL DEFAULT '#64748B',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_tags_name_non_empty CHECK (btrim(name) <> '' AND char_length(name) <= 40),
  CONSTRAINT chk_tags_color_hex CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT chk_tags_version_positive CHECK (version >= 1),
  CONSTRAINT chk_tags_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT uq_tags_id_owner UNIQUE (id, owner_id),
  CONSTRAINT uq_tags_owner_normalized_name UNIQUE (owner_id, normalized_name)
);

-- -----------------------------------------------------------------------------
-- 8. task_tags — Associação N:M tarefa ↔ etiqueta global
-- -----------------------------------------------------------------------------
CREATE TABLE public.task_tags (
  task_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, tag_id)
);

-- -----------------------------------------------------------------------------
-- 9. checklist_items — Itens de checklist vinculados à identidade da tarefa
-- -----------------------------------------------------------------------------
CREATE TABLE public.checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  text text NOT NULL,
  completed boolean NOT NULL DEFAULT false,
  position bigint NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_checklist_items_text_non_empty CHECK (btrim(text) <> '' AND char_length(text) <= 300),
  CONSTRAINT chk_checklist_items_position_non_negative CHECK (position >= 0),
  CONSTRAINT chk_checklist_items_version_positive CHECK (version >= 1),
  CONSTRAINT chk_checklist_items_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT uq_checklist_items_task_position UNIQUE (task_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- -----------------------------------------------------------------------------
-- 10. task_comments — Comentários com exclusão física definitiva (sem deleted_at)
-- -----------------------------------------------------------------------------
CREATE TABLE public.task_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  author_id uuid NULL,
  author_name text NOT NULL,
  author_avatar text NULL,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NULL,
  CONSTRAINT chk_task_comments_author_name CHECK (btrim(author_name) <> '' AND char_length(author_name) <= 80),
  CONSTRAINT chk_task_comments_author_avatar CHECK (
    author_avatar IS NULL OR (char_length(author_avatar) <= 500 AND author_avatar ~ '^https://')
  ),
  CONSTRAINT chk_task_comments_content_non_empty CHECK (btrim(content) <> '' AND char_length(content) <= 5000),
  CONSTRAINT chk_task_comments_updated_after_created CHECK (updated_at IS NULL OR updated_at >= created_at)
);

-- -----------------------------------------------------------------------------
-- 11. task_history_events — Histórico append-only (retenção 180d / 100 por tarefa)
-- -----------------------------------------------------------------------------
CREATE TABLE public.task_history_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  board_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  actor_id uuid NULL,
  actor_name text NOT NULL,
  event_type text NOT NULL,
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_task_history_actor_name CHECK (btrim(actor_name) <> '' AND char_length(actor_name) <= 80),
  CONSTRAINT chk_task_history_event_type CHECK (
    event_type IN (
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
      'unknown'
    )
  ),
  CONSTRAINT chk_task_history_message_non_empty CHECK (btrim(message) <> '' AND char_length(message) <= 500),
  CONSTRAINT chk_task_history_metadata_object CHECK (
    jsonb_typeof(metadata) = 'object' AND octet_length(metadata::text) <= 4096
  )
);

-- -----------------------------------------------------------------------------
-- 12. local_imports — Controle mestre persistente da migração LocalStorage → Supabase
-- -----------------------------------------------------------------------------
CREATE TABLE public.local_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  import_key text NOT NULL,
  canonicalization_version integer NOT NULL DEFAULT 1,
  hash_algorithm text NOT NULL DEFAULT 'sha256',
  manifest_hash text NOT NULL,
  source_schema_version integer NOT NULL,
  conflict_mode text NOT NULL DEFAULT 'abort_on_conflict',
  status text NOT NULL DEFAULT 'in_progress',
  total_batches integer NOT NULL,
  completed_batches integer NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text NULL,
  error_message text NULL,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_local_imports_key_non_empty CHECK (btrim(import_key) <> '' AND char_length(import_key) <= 128),
  CONSTRAINT chk_local_imports_canon_version CHECK (canonicalization_version >= 1),
  CONSTRAINT chk_local_imports_hash_algorithm CHECK (hash_algorithm = 'sha256'),
  CONSTRAINT chk_local_imports_manifest_hash CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_local_imports_source_schema CHECK (source_schema_version >= 1),
  CONSTRAINT chk_local_imports_conflict_mode CHECK (
    conflict_mode IN ('abort_on_conflict', 'skip_existing_same_owner')
  ),
  CONSTRAINT chk_local_imports_status CHECK (
    status IN ('in_progress', 'completed', 'failed_recoverable', 'failed_permanent', 'cancelled', 'expired')
  ),
  CONSTRAINT chk_local_imports_total_batches CHECK (total_batches >= 1),
  CONSTRAINT chk_local_imports_completed_batches CHECK (
    completed_batches >= 0 AND completed_batches <= total_batches
  ),
  CONSTRAINT chk_local_imports_summary_object CHECK (jsonb_typeof(summary) = 'object'),
  CONSTRAINT chk_local_imports_error_code CHECK (error_code IS NULL OR char_length(error_code) <= 64),
  CONSTRAINT chk_local_imports_error_message CHECK (error_message IS NULL OR char_length(error_message) <= 500),
  CONSTRAINT chk_local_imports_completed_after_created CHECK (
    completed_at IS NULL OR completed_at >= created_at
  ),
  CONSTRAINT chk_local_imports_updated_after_created CHECK (updated_at >= created_at),
  CONSTRAINT chk_local_imports_completed_state CHECK (
    status <> 'completed' OR (completed_batches = total_batches AND completed_at IS NOT NULL)
  ),
  CONSTRAINT uq_local_imports_owner_key UNIQUE (owner_id, import_key),
  CONSTRAINT uq_local_imports_id_owner UNIQUE (id, owner_id)
);

-- -----------------------------------------------------------------------------
-- 13. local_import_batches — Controle granular e recuperável por lote
-- -----------------------------------------------------------------------------
CREATE TABLE public.local_import_batches (
  import_id uuid NOT NULL,
  batch_index integer NOT NULL,
  owner_id uuid NOT NULL,
  expected_batch_hash text NOT NULL,
  validated_batch_hash text NULL,
  status text NOT NULL DEFAULT 'pending',
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  lease_owner text NULL,
  lease_until timestamptz NULL,
  started_at timestamptz NULL,
  last_failed_at timestamptz NULL,
  completed_at timestamptz NULL,
  last_error_code text NULL,
  last_error_message text NULL,
  batch_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (import_id, batch_index),
  CONSTRAINT chk_local_import_batches_index CHECK (batch_index >= 0),
  CONSTRAINT chk_local_import_batches_expected_hash CHECK (expected_batch_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT chk_local_import_batches_validated_hash CHECK (
    validated_batch_hash IS NULL OR validated_batch_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_local_import_batches_status CHECK (
    status IN ('pending', 'processing', 'completed', 'retryable_failed', 'failed_permanent')
  ),
  CONSTRAINT chk_local_import_batches_attempts CHECK (attempt_count >= 0 AND max_attempts >= 1),
  CONSTRAINT chk_local_import_batches_lease_owner CHECK (
    lease_owner IS NULL OR char_length(lease_owner) <= 128
  ),
  CONSTRAINT chk_local_import_batches_error_code CHECK (
    last_error_code IS NULL OR char_length(last_error_code) <= 64
  ),
  CONSTRAINT chk_local_import_batches_error_message CHECK (
    last_error_message IS NULL OR char_length(last_error_message) <= 500
  ),
  CONSTRAINT chk_local_import_batches_summary_object CHECK (jsonb_typeof(batch_summary) = 'object'),
  CONSTRAINT chk_local_import_batches_completed_integrity CHECK (
    status <> 'completed' OR (
      validated_batch_hash IS NOT NULL
      AND validated_batch_hash = expected_batch_hash
      AND completed_at IS NOT NULL
      AND lease_until IS NULL
    )
  )
);

-- -----------------------------------------------------------------------------
-- 14. account_deletion_requests — Saga persistente de exclusão de conta
-- Nota crítica (A06.3.2): NÃO possui FK ON DELETE CASCADE para auth.users,
-- pois precisa sobreviver à remoção no Auth até confirmar status 'completed'.
-- -----------------------------------------------------------------------------
CREATE TABLE public.account_deletion_requests (
  user_id uuid PRIMARY KEY,
  status text NOT NULL DEFAULT 'pending',
  initiated_by text NOT NULL DEFAULT 'user',
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  last_error_stage text NULL,
  last_error_code text NULL,
  last_error_message text NULL,
  lease_owner text NULL,
  lease_until timestamptz NULL,
  verification_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_at timestamptz NOT NULL DEFAULT now(),
  data_purged_at timestamptz NULL,
  auth_deleted_at timestamptz NULL,
  completed_at timestamptz NULL,
  next_retry_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_account_deletion_status CHECK (
    status IN (
      'pending',
      'deleting_data',
      'data_deleted',
      'deleting_auth_user',
      'completed',
      'failed_recoverable',
      'manual_review'
    )
  ),
  CONSTRAINT chk_account_deletion_initiated_by CHECK (
    initiated_by IN ('user', 'admin_external', 'reconciler')
  ),
  CONSTRAINT chk_account_deletion_attempts CHECK (attempt_count >= 0 AND max_attempts >= 1),
  CONSTRAINT chk_account_deletion_error_stage CHECK (
    last_error_stage IS NULL
    OR last_error_stage IN ('purge_data', 'revoke_sessions', 'delete_auth_user', 'finalize')
  ),
  CONSTRAINT chk_account_deletion_error_code CHECK (
    last_error_code IS NULL OR char_length(last_error_code) <= 64
  ),
  CONSTRAINT chk_account_deletion_error_message CHECK (
    last_error_message IS NULL OR char_length(last_error_message) <= 500
  ),
  CONSTRAINT chk_account_deletion_lease_owner CHECK (
    lease_owner IS NULL OR char_length(lease_owner) <= 128
  ),
  CONSTRAINT chk_account_deletion_verification_object CHECK (
    jsonb_typeof(verification_counts) = 'object'
  ),
  CONSTRAINT chk_account_deletion_completed_after_requested CHECK (
    completed_at IS NULL OR completed_at >= requested_at
  ),
  CONSTRAINT chk_account_deletion_updated_after_requested CHECK (
    updated_at >= requested_at
  ),
  CONSTRAINT chk_account_deletion_completed_fields CHECK (
    status <> 'completed' OR (
      data_purged_at IS NOT NULL
      AND auth_deleted_at IS NOT NULL
      AND completed_at IS NOT NULL
    )
  )
);
