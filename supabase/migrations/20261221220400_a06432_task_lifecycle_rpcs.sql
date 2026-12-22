-- =============================================================================
-- A06.4.3.2 (Grupo D) — Ciclo de vida de Tasks (archive, restore, delete)
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1, BoardMutations.ts e boardOps.ts
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. task_archive (transição active -> archived preservando UUID e relações)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_archive(
  p_task_id uuid,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board_id uuid;
  v_board_version integer;
  v_status text;
  v_col_id uuid;
  v_col public.columns;
  v_ti public.task_identities;
  v_task public.tasks;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da tarefa é obrigatório.', 'task');
  END IF;

  -- Pré-leitura sem lock para definir hierarquia Level 1 -> Level 2 -> Level 4
  SELECT ti.board_id, ti.status
    INTO v_board_id, v_status
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  IF v_status = 'active' THEN
    SELECT t.column_id
      INTO v_col_id
      FROM public.tasks AS t
     WHERE t.task_id = p_task_id
       AND t.owner_id = v_uid;
  END IF;

  -- Nível 1: board FOR SHARE
  SELECT b.version
    INTO v_board_version
    FROM public.boards AS b
   WHERE b.id = v_board_id
     AND b.owner_id = v_uid
   FOR SHARE;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Quadro não encontrado.', 'board', v_board_id);
  END IF;

  -- Nível 2: coluna de origem FOR UPDATE (quando ativa)
  IF v_col_id IS NOT NULL THEN
    SELECT c.*
      INTO v_col
      FROM public.internal_lock_columns(ARRAY[v_col_id], v_uid) AS c
     WHERE c.board_id = v_board_id;

    IF NOT FOUND THEN
      PERFORM public.internal_raise_error('not_found', 'Coluna da tarefa não encontrada.', 'column', v_col_id);
    END IF;
  END IF;

  -- Nível 4: lock da identidade da tarefa
  SELECT ti.*
    INTO v_ti
    FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
   WHERE ti.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  -- Já arquivada: idempotente (respeita checagem de versão esperada primeiro)
  IF v_ti.status = 'archived' THEN
    PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object('id', v_ti.id, 'status', 'archived', 'version', v_ti.version)
    );
  END IF;

  -- Lock-then-recheck: se a tarefa mudou de coluna ou deixou de ser ativa antes do lock
  SELECT t.*
    INTO v_task
    FROM public.tasks AS t
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND OR v_col_id IS NULL OR v_task.column_id <> v_col_id THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'A tarefa foi alterada por outra operação. Recarregue antes de arquivar.',
      'task',
      p_task_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  PERFORM public.internal_assert_expected_version('column', v_col.id, p_expected_column_version, v_col.version);

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_col.updated_at);

  UPDATE public.task_identities AS ti
     SET status = 'archived',
         version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  INSERT INTO public.archived_tasks (
    task_id,
    board_id,
    owner_id,
    status,
    original_column_id,
    original_column_title,
    title,
    description,
    priority,
    due_date,
    completed_at,
    archived_at,
    archived_by,
    archived_reason
  )
  VALUES (
    v_task.task_id,
    v_task.board_id,
    v_uid,
    'archived',
    v_col.id,
    v_col.title,
    v_task.title,
    v_task.description,
    v_task.priority,
    v_task.due_date,
    v_task.completed_at,
    v_now,
    v_uid,
    'manual'
  );

  DELETE FROM public.tasks AS t
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  UPDATE public.columns AS c
     SET version = c.version + 1,
         updated_at = v_now
   WHERE c.id = v_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_col;

  PERFORM public.internal_append_history_event(
    p_task_id,
    v_board_id,
    v_uid,
    v_uid,
    'archived',
    'Tarefa arquivada.',
    pg_catalog.jsonb_build_object('reason', 'manual', 'originalColumnId', v_col.id),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    '{}'::jsonb,
    ARRAY[v_col.id],
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_ti.id,
      'status', 'archived',
      'originalColumnId', v_col.id,
      'archivedAt', v_now,
      'version', v_ti.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. task_restore (transição archived -> active preservando checklist, comentários,
--    etiquetas e histórico)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_restore(
  p_task_id uuid,
  p_target_column_id uuid DEFAULT NULL,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_step CONSTANT bigint := 65536;
  c_max_safe CONSTANT bigint := 9223372036854700000;
  v_uid uuid;
  v_board_id uuid;
  v_board_version integer;
  v_status text;
  v_orig_col_id uuid;
  v_target_col_id uuid;
  v_target_col public.columns;
  v_max_pos bigint;
  v_lock_task_ids uuid[];
  v_ti public.task_identities;
  v_arch public.archived_tasks;
  v_pos bigint;
  v_now timestamptz;
  v_completed_at timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da tarefa é obrigatório.', 'task');
  END IF;

  SELECT ti.board_id, ti.status
    INTO v_board_id, v_status
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  IF v_status = 'archived' THEN
    SELECT a.original_column_id
      INTO v_orig_col_id
      FROM public.archived_tasks AS a
     WHERE a.task_id = p_task_id
       AND a.owner_id = v_uid;
  END IF;

  -- Nível 1: board FOR SHARE
  SELECT b.version
    INTO v_board_version
    FROM public.boards AS b
   WHERE b.id = v_board_id
     AND b.owner_id = v_uid
   FOR SHARE;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Quadro não encontrado.', 'board', v_board_id);
  END IF;

  -- Resolve coluna de destino: explícita -> original existente -> primeira coluna do quadro
  IF p_target_column_id IS NOT NULL THEN
    SELECT c.id
      INTO v_target_col_id
      FROM public.columns AS c
     WHERE c.id = p_target_column_id
       AND c.board_id = v_board_id
       AND c.owner_id = v_uid;

    IF NOT FOUND THEN
      PERFORM public.internal_raise_error(
        'not_found',
        'Coluna de destino não encontrada neste quadro.',
        'column',
        p_target_column_id
      );
    END IF;
  ELSIF v_orig_col_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.columns AS c
     WHERE c.id = v_orig_col_id
       AND c.board_id = v_board_id
       AND c.owner_id = v_uid
  ) THEN
    v_target_col_id := v_orig_col_id;
  ELSE
    SELECT c.id
      INTO v_target_col_id
      FROM public.columns AS c
     WHERE c.board_id = v_board_id
       AND c.owner_id = v_uid
     ORDER BY c.position ASC, c.id ASC
     LIMIT 1;
  END IF;

  -- Se já estiver ativa, valida versão e retorna noop
  IF v_status = 'active' THEN
    SELECT ti.*
      INTO v_ti
      FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
     WHERE ti.board_id = v_board_id;

    IF NOT FOUND THEN
      PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
    END IF;

    PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

    IF v_ti.status = 'active' THEN
      RETURN public.internal_build_mutation_result(
        'noop',
        v_board_version,
        '{}'::jsonb,
        pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
        '{}'::jsonb,
        '{}'::jsonb,
        '{}'::uuid[],
        '{}'::uuid[],
        '{}'::uuid[],
        pg_catalog.jsonb_build_object('id', v_ti.id, 'status', 'active', 'version', v_ti.version)
      );
    END IF;

    -- Caso raríssimo: mudou para archived entre pré-leitura e lock -> pede retry limpo
    PERFORM public.internal_raise_error(
      'version_conflict',
      'O estado da tarefa foi alterado por outra operação. Recarregue antes de restaurar.',
      'task',
      p_task_id
    );
  END IF;

  IF v_target_col_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Não existe coluna ativa disponível para restaurar a tarefa.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 2: trava coluna de destino FOR UPDATE
  SELECT c.*
    INTO v_target_col
    FROM public.internal_lock_columns(ARRAY[v_target_col_id], v_uid) AS c
   WHERE c.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'A coluna de destino foi alterada por outra operação. Recarregue antes de restaurar.',
      'column',
      v_target_col_id
    );
  END IF;

  -- Nível 4: trava identidade (e tarefas da coluna caso haja risco de overflow bigint) em id ASC
  SELECT pg_catalog.max(t.position)
    INTO v_max_pos
    FROM public.tasks AS t
   WHERE t.column_id = v_target_col.id
     AND t.owner_id = v_uid;

  IF v_max_pos IS NOT NULL AND v_max_pos > c_max_safe - c_step THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
      INTO v_lock_task_ids
      FROM (
        SELECT p_task_id AS x
        UNION
        SELECT t.task_id AS x
          FROM public.tasks AS t
         WHERE t.column_id = v_target_col.id
           AND t.owner_id = v_uid
      ) AS u;
  ELSE
    v_lock_task_ids := ARRAY[p_task_id];
  END IF;

  PERFORM 1 FROM public.internal_lock_task_identities(v_lock_task_ids, v_uid);

  SELECT ti.*
    INTO v_ti
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.board_id = v_board_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  PERFORM public.internal_assert_expected_version('column', v_target_col.id, p_expected_column_version, v_target_col.version);

  IF v_ti.status = 'active' THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_col.version),
      pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object('id', v_ti.id, 'status', 'active', 'version', v_ti.version)
    );
  END IF;

  SELECT a.*
    INTO v_arch
    FROM public.archived_tasks AS a
   WHERE a.task_id = p_task_id
     AND a.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Registro arquivado da tarefa não encontrado.', 'task', p_task_id);
  END IF;

  v_pos := public.internal_compute_task_insert_position(v_target_col.id, v_uid, NULL, NULL);
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_target_col.updated_at);
  v_completed_at := CASE
    WHEN v_target_col.is_completion THEN COALESCE(v_arch.completed_at, v_now)
    ELSE NULL
  END;

  UPDATE public.task_identities AS ti
     SET status = 'active',
         version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  INSERT INTO public.tasks (
    task_id,
    board_id,
    owner_id,
    status,
    column_id,
    position,
    title,
    description,
    priority,
    due_date,
    completed_at,
    updated_at
  )
  VALUES (
    v_arch.task_id,
    v_arch.board_id,
    v_uid,
    'active',
    v_target_col.id,
    v_pos,
    v_arch.title,
    v_arch.description,
    v_arch.priority,
    v_arch.due_date,
    v_completed_at,
    v_now
  );

  DELETE FROM public.archived_tasks AS a
   WHERE a.task_id = p_task_id
     AND a.owner_id = v_uid;

  UPDATE public.columns AS c
     SET version = c.version + 1,
         updated_at = v_now
   WHERE c.id = v_target_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_target_col;

  PERFORM public.internal_append_history_event(
    p_task_id,
    v_board_id,
    v_uid,
    v_uid,
    'restored',
    'Tarefa restaurada na coluna "' || v_target_col.title || '".',
    pg_catalog.jsonb_build_object('columnId', v_target_col.id),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_col.version),
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    '{}'::jsonb,
    ARRAY[v_target_col.id],
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_ti.id,
      'status', 'active',
      'columnId', v_target_col.id,
      'position', v_pos::text,
      'completedAt', v_completed_at,
      'version', v_ti.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. task_delete (exclusão definitiva de tarefa ativa ou arquivada; cascata limpa)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_delete(
  p_task_id uuid,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board_id uuid;
  v_board_version integer;
  v_pre_status text;
  v_pre_col_id uuid;
  v_col public.columns;
  v_ti public.task_identities;
  v_task_col_id uuid;
  v_now timestamptz;
  v_col_versions jsonb := '{}'::jsonb;
  v_affected_cols uuid[] := '{}'::uuid[];
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da tarefa é obrigatório.', 'task');
  END IF;

  SELECT ti.board_id, ti.status
    INTO v_board_id, v_pre_status
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  IF v_pre_status = 'active' THEN
    SELECT t.column_id
      INTO v_pre_col_id
      FROM public.tasks AS t
     WHERE t.task_id = p_task_id
       AND t.owner_id = v_uid;
  END IF;

  -- Nível 1: board FOR SHARE
  SELECT b.version
    INTO v_board_version
    FROM public.boards AS b
   WHERE b.id = v_board_id
     AND b.owner_id = v_uid
   FOR SHARE;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Quadro não encontrado.', 'board', v_board_id);
  END IF;

  -- Nível 2: coluna de origem FOR UPDATE (quando ativa)
  IF v_pre_col_id IS NOT NULL THEN
    SELECT c.*
      INTO v_col
      FROM public.internal_lock_columns(ARRAY[v_pre_col_id], v_uid) AS c
     WHERE c.board_id = v_board_id;

    IF NOT FOUND THEN
      PERFORM public.internal_raise_error('not_found', 'Coluna da tarefa não encontrada.', 'column', v_pre_col_id);
    END IF;
  END IF;

  -- Nível 4: lock da identidade da tarefa
  SELECT ti.*
    INTO v_ti
    FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
   WHERE ti.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  -- Lock-then-recheck: impede race se status/coluna mudou antes do lock
  IF v_ti.status IS DISTINCT FROM v_pre_status THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'O estado da tarefa foi alterado por outra operação. Recarregue antes de excluir.',
      'task',
      p_task_id
    );
  END IF;

  IF v_ti.status = 'active' THEN
    SELECT t.column_id
      INTO v_task_col_id
      FROM public.tasks AS t
     WHERE t.task_id = p_task_id
       AND t.owner_id = v_uid;

    IF v_pre_col_id IS NULL OR v_task_col_id IS DISTINCT FROM v_pre_col_id THEN
      PERFORM public.internal_raise_error(
        'version_conflict',
        'A tarefa foi movida por outra operação. Recarregue antes de excluir.',
        'task',
        p_task_id
      );
    END IF;
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  IF v_ti.status = 'active' THEN
    PERFORM public.internal_assert_expected_version('column', v_col.id, p_expected_column_version, v_col.version);
  END IF;

  -- DELETE na identidade cascateia tasks/archived_tasks, task_tags, checklist_items,
  -- task_comments e task_history_events sem deixar órfãos nem afetar outras tarefas.
  DELETE FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid;

  IF v_ti.status = 'active' THEN
    v_now := GREATEST(pg_catalog.clock_timestamp(), v_col.updated_at);
    UPDATE public.columns AS c
       SET version = c.version + 1,
           updated_at = v_now
     WHERE c.id = v_col.id
       AND c.owner_id = v_uid
    RETURNING c.* INTO v_col;

    v_col_versions := pg_catalog.jsonb_build_object(v_col.id::text, v_col.version);
    v_affected_cols := ARRAY[v_col.id];
  END IF;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    v_col_versions,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    v_affected_cols,
    ARRAY[p_task_id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'deletedTaskId', p_task_id,
      'previousStatus', v_ti.status
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Privilégios explícitos (EXECUTE somente para authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.task_archive(uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_restore(uuid, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_delete(uuid, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.task_archive(uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_restore(uuid, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_delete(uuid, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.task_archive(uuid, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_restore(uuid, uuid, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_delete(uuid, integer, integer) TO authenticated;
  END IF;
END;
$$;
