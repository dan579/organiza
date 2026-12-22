-- =============================================================================
-- A06.4.3.2 (Grupo C) — Tasks básicas (create, update, move, reorder, duplicate)
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1, BoardMutations.ts e boardOps.ts
-- Nota: tags e checklist permanecem fora deste escopo (A06.4.3.3).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. task_create (sem p_tags — associação de etiquetas pertence à A06.4.3.3)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_create(
  p_board_id uuid,
  p_column_id uuid,
  p_task_id uuid,
  p_title text,
  p_description text DEFAULT '',
  p_priority text DEFAULT 'media',
  p_due_date date DEFAULT NULL,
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
  v_board_version integer;
  v_col public.columns;
  v_title text;
  v_desc text;
  v_priority text;
  v_existing_ti public.task_identities;
  v_existing_task public.tasks;
  v_max_pos bigint;
  v_lock_task_ids uuid[];
  v_pos bigint;
  v_now timestamptz;
  v_completed_at timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL OR p_column_id IS NULL OR p_task_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores do quadro, coluna e tarefa são obrigatórios.',
      'task',
      p_task_id
    );
  END IF;

  v_title := public.internal_validate_non_empty_text(p_title, 200, 'Título da tarefa', 'task', p_task_id);

  v_desc := COALESCE(p_description, '');
  IF pg_catalog.char_length(v_desc) > 20000 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Descrição da tarefa excede o limite de 20000 caracteres.',
      'task',
      p_task_id
    );
  END IF;

  v_priority := COALESCE(NULLIF(pg_catalog.btrim(p_priority), ''), 'media');
  IF v_priority NOT IN ('baixa', 'media', 'alta', 'urgente') THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Prioridade inválida para a tarefa.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 1: board FOR SHARE
  SELECT b.version
    INTO v_board_version
    FROM public.boards AS b
   WHERE b.id = p_board_id
     AND b.owner_id = v_uid
   FOR SHARE;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Quadro não encontrado.', 'board', p_board_id);
  END IF;

  -- Nível 2: coluna de destino FOR UPDATE
  SELECT c.*
    INTO v_col
    FROM public.internal_lock_columns(ARRAY[p_column_id], v_uid) AS c
   WHERE c.board_id = p_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de destino não encontrada.', 'column', p_column_id);
  END IF;

  PERFORM public.internal_assert_expected_version('column', v_col.id, p_expected_column_version, v_col.version);

  -- Idempotência / proteção contra colisão cruzada de UUID
  SELECT ti.*
    INTO v_existing_ti
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id;

  IF FOUND THEN
    IF v_existing_ti.owner_id = v_uid AND v_existing_ti.board_id = p_board_id THEN
      SELECT t.* INTO v_existing_task FROM public.tasks AS t WHERE t.task_id = p_task_id;
      RETURN public.internal_build_mutation_result(
        'noop',
        v_board_version,
        pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
        pg_catalog.jsonb_build_object(v_existing_ti.id::text, v_existing_ti.version),
        '{}'::jsonb,
        '{}'::jsonb,
        '{}'::uuid[],
        '{}'::uuid[],
        '{}'::uuid[],
        pg_catalog.jsonb_build_object(
          'id', v_existing_ti.id,
          'status', v_existing_ti.status,
          'version', v_existing_ti.version,
          'columnId', v_existing_task.column_id,
          'position', CASE WHEN v_existing_task.position IS NOT NULL THEN v_existing_task.position::text ELSE NULL END
        )
      );
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar a tarefa com este identificador.',
        'task'
      );
    END IF;
  END IF;

  -- Verifica se precisa rebalancear por proximidade do teto bigint (travando Nível 4 em id ASC antes)
  SELECT pg_catalog.max(t.position)
    INTO v_max_pos
    FROM public.tasks AS t
   WHERE t.column_id = v_col.id
     AND t.owner_id = v_uid;

  IF v_max_pos IS NOT NULL AND v_max_pos > c_max_safe - c_step THEN
    SELECT COALESCE(pg_catalog.array_agg(t.task_id ORDER BY t.task_id ASC), '{}'::uuid[])
      INTO v_lock_task_ids
      FROM public.tasks AS t
     WHERE t.column_id = v_col.id
       AND t.owner_id = v_uid;

    IF COALESCE(pg_catalog.array_length(v_lock_task_ids, 1), 0) > 0 THEN
      PERFORM 1 FROM public.internal_lock_task_identities(v_lock_task_ids, v_uid);
    END IF;
  END IF;

  v_pos := public.internal_compute_task_insert_position(v_col.id, v_uid, NULL, NULL);
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_col.updated_at);
  v_completed_at := CASE WHEN v_col.is_completion THEN v_now ELSE NULL END;

  INSERT INTO public.task_identities (
    id,
    board_id,
    owner_id,
    status,
    version,
    created_at,
    updated_at
  )
  VALUES (
    p_task_id,
    p_board_id,
    v_uid,
    'active',
    1,
    v_now,
    v_now
  );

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
    p_task_id,
    p_board_id,
    v_uid,
    'active',
    v_col.id,
    v_pos,
    v_title,
    v_desc,
    v_priority,
    p_due_date,
    v_completed_at,
    v_now
  );

  UPDATE public.columns AS c
     SET version = c.version + 1,
         updated_at = v_now
   WHERE c.id = v_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_col;

  PERFORM public.internal_append_history_event(
    p_task_id,
    p_board_id,
    v_uid,
    v_uid,
    'created',
    'Tarefa criada na coluna "' || v_col.title || '".',
    pg_catalog.jsonb_build_object('columnId', v_col.id),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
    pg_catalog.jsonb_build_object(p_task_id::text, 1),
    '{}'::jsonb,
    '{}'::jsonb,
    ARRAY[v_col.id],
    ARRAY[p_task_id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', p_task_id,
      'columnId', v_col.id,
      'position', v_pos::text,
      'title', v_title,
      'description', v_desc,
      'priority', v_priority,
      'dueDate', p_due_date,
      'completedAt', v_completed_at,
      'version', 1
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. task_update (apenas title, description, priority, dueDate; sem tags/controle)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_update(
  p_task_id uuid,
  p_patch jsonb,
  p_expected_task_version integer DEFAULT NULL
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
  v_ti public.task_identities;
  v_task public.tasks;
  v_next_title text;
  v_next_desc text;
  v_next_priority text;
  v_next_due date;
  v_raw_due text;
  v_changed_title boolean := false;
  v_changed_desc boolean := false;
  v_changed_priority boolean := false;
  v_changed_due boolean := false;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da tarefa é obrigatório.', 'task');
  END IF;

  -- Rejeita 'tags' (A06.4.3.3) e qualquer campo de controle (owner_id, status, position, version, etc.)
  PERFORM public.internal_validate_patch_keys(
    p_patch,
    ARRAY['title', 'description', 'priority', 'dueDate'],
    'task',
    p_task_id
  );

  SELECT ti.board_id
    INTO v_board_id
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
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

  -- Nível 4: lock da identidade da tarefa (lock-then-recheck)
  SELECT ti.*
    INTO v_ti
    FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
   WHERE ti.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  IF v_ti.status <> 'active' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Restaure a tarefa arquivada antes de editá-la.',
      'task',
      p_task_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  SELECT t.*
    INTO v_task
    FROM public.tasks AS t
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa ativa não encontrada.', 'task', p_task_id);
  END IF;

  v_next_title := v_task.title;
  IF p_patch ? 'title' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'title') <> 'string' THEN
      PERFORM public.internal_raise_error('validation_failed', 'Título da tarefa deve ser texto.', 'task', p_task_id);
    END IF;
    v_next_title := public.internal_validate_non_empty_text(
      p_patch ->> 'title',
      200,
      'Título da tarefa',
      'task',
      p_task_id
    );
    v_changed_title := (v_next_title IS DISTINCT FROM v_task.title);
  END IF;

  v_next_desc := v_task.description;
  IF p_patch ? 'description' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'description') <> 'string' THEN
      PERFORM public.internal_raise_error('validation_failed', 'Descrição da tarefa deve ser texto.', 'task', p_task_id);
    END IF;
    v_next_desc := p_patch ->> 'description';
    IF pg_catalog.char_length(v_next_desc) > 20000 THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Descrição da tarefa excede o limite de 20000 caracteres.',
        'task',
        p_task_id
      );
    END IF;
    v_changed_desc := (v_next_desc IS DISTINCT FROM v_task.description);
  END IF;

  v_next_priority := v_task.priority;
  IF p_patch ? 'priority' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'priority') <> 'string' THEN
      PERFORM public.internal_raise_error('validation_failed', 'Prioridade inválida para a tarefa.', 'task', p_task_id);
    END IF;
    v_next_priority := p_patch ->> 'priority';
    IF v_next_priority NOT IN ('baixa', 'media', 'alta', 'urgente') THEN
      PERFORM public.internal_raise_error('validation_failed', 'Prioridade inválida para a tarefa.', 'task', p_task_id);
    END IF;
    v_changed_priority := (v_next_priority IS DISTINCT FROM v_task.priority);
  END IF;

  v_next_due := v_task.due_date;
  IF p_patch ? 'dueDate' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'dueDate') = 'null' THEN
      v_next_due := NULL;
    ELSIF pg_catalog.jsonb_typeof(p_patch -> 'dueDate') = 'string' THEN
      v_raw_due := pg_catalog.btrim(p_patch ->> 'dueDate');
      IF v_raw_due = '' THEN
        v_next_due := NULL;
      ELSE
        IF v_raw_due !~ '^\d{4}-\d{2}-\d{2}$' THEN
          PERFORM public.internal_raise_error(
            'validation_failed',
            'Data de vencimento inválida (use YYYY-MM-DD).',
            'task',
            p_task_id
          );
        END IF;
        BEGIN
          v_next_due := v_raw_due::date;
        EXCEPTION WHEN OTHERS THEN
          PERFORM public.internal_raise_error(
            'validation_failed',
            'Data de vencimento inválida (use YYYY-MM-DD).',
            'task',
            p_task_id
          );
        END;
        IF v_next_due::text <> v_raw_due THEN
          PERFORM public.internal_raise_error(
            'validation_failed',
            'Data de vencimento inválida (use YYYY-MM-DD).',
            'task',
            p_task_id
          );
        END IF;
      END IF;
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Data de vencimento inválida (use YYYY-MM-DD ou null).',
        'task',
        p_task_id
      );
    END IF;
    v_changed_due := (v_next_due IS DISTINCT FROM v_task.due_date);
  END IF;

  IF NOT (v_changed_title OR v_changed_desc OR v_changed_priority OR v_changed_due) THEN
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
      pg_catalog.jsonb_build_object(
        'id', v_ti.id,
        'title', v_task.title,
        'description', v_task.description,
        'priority', v_task.priority,
        'dueDate', v_task.due_date,
        'version', v_ti.version
      )
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at);

  UPDATE public.tasks AS t
     SET title = v_next_title,
         description = v_next_desc,
         priority = v_next_priority,
         due_date = v_next_due,
         updated_at = GREATEST(v_now, t.updated_at)
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  UPDATE public.task_identities AS ti
     SET version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  IF v_changed_title THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'title_changed',
      'Título alterado para "' || v_next_title || '".',
      '{}'::jsonb, v_now
    );
  END IF;

  IF v_changed_desc THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'description_changed',
      'Descrição atualizada.',
      '{}'::jsonb, v_now
    );
  END IF;

  IF v_changed_priority THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'priority_changed',
      'Prioridade alterada de "' || v_task.priority || '" para "' || v_next_priority || '".',
      pg_catalog.jsonb_build_object('from', v_task.priority, 'to', v_next_priority),
      v_now
    );
  END IF;

  IF v_changed_due THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'due_date_changed',
      CASE
        WHEN v_next_due IS NULL THEN 'Data de vencimento removida.'
        WHEN v_task.due_date IS NULL THEN 'Prazo definido para ' || pg_catalog.to_char(v_next_due, 'DD/MM/YYYY') || '.'
        ELSE 'Prazo alterado de ' || pg_catalog.to_char(v_task.due_date, 'DD/MM/YYYY') || ' para ' || pg_catalog.to_char(v_next_due, 'DD/MM/YYYY') || '.'
      END,
      pg_catalog.jsonb_build_object('from', v_task.due_date, 'to', v_next_due),
      v_now
    );
  END IF;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::uuid[],
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_ti.id,
      'title', v_next_title,
      'description', v_next_desc,
      'priority', v_next_priority,
      'dueDate', v_next_due,
      'version', v_ti.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. task_move (entre colunas ou reordenação na mesma coluna; step bigint 65536)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_move(
  p_task_id uuid,
  p_target_column_id uuid,
  p_target_index integer DEFAULT NULL,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL,
  p_expected_target_column_version integer DEFAULT NULL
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
  v_source_col_id uuid;
  v_target_board_id uuid;
  v_col_ids_to_lock uuid[];
  v_source_col public.columns;
  v_target_col public.columns;
  v_lock_task_ids uuid[];
  v_ti public.task_identities;
  v_task public.tasks;
  v_same_column boolean;
  v_current_idx integer;
  v_target_count integer;
  v_clamped_idx integer;
  v_new_pos bigint;
  v_next_completed_at timestamptz;
  v_now timestamptz;
  v_col_versions jsonb := '{}'::jsonb;
  v_affected_cols uuid[] := '{}'::uuid[];
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_target_column_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Tarefa e coluna de destino são obrigatórias.',
      'task',
      p_task_id
    );
  END IF;

  IF p_target_index IS NOT NULL AND p_target_index < 0 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Índice de destino inválido.',
      'task',
      p_task_id
    );
  END IF;

  -- Pré-leitura sem lock apenas para descobrir o quadro e as colunas a travar na ordem certa
  SELECT t.board_id, t.column_id
    INTO v_board_id, v_source_col_id
    FROM public.tasks AS t
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.task_identities AS ti
       WHERE ti.id = p_task_id AND ti.owner_id = v_uid AND ti.status = 'archived'
    ) THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Restaure a tarefa arquivada antes de movê-la.',
        'task',
        p_task_id
      );
    END IF;
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  SELECT c.board_id
    INTO v_target_board_id
    FROM public.columns AS c
   WHERE c.id = p_target_column_id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de destino não encontrada.', 'column', p_target_column_id);
  END IF;

  IF v_target_board_id <> v_board_id THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Coluna de destino pertence a outro quadro.',
      'column',
      p_target_column_id
    );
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

  -- Nível 2: colunas origem e destino em id ASC FOR UPDATE
  v_col_ids_to_lock := CASE
    WHEN v_source_col_id = p_target_column_id THEN ARRAY[v_source_col_id]
    ELSE ARRAY[v_source_col_id, p_target_column_id]
  END;
  PERFORM 1 FROM public.internal_lock_columns(v_col_ids_to_lock, v_uid);

  SELECT c.* INTO v_source_col
    FROM public.columns AS c
   WHERE c.id = v_source_col_id
     AND c.board_id = v_board_id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de origem não encontrada.', 'column', v_source_col_id);
  END IF;

  SELECT c.* INTO v_target_col
    FROM public.columns AS c
   WHERE c.id = p_target_column_id
     AND c.board_id = v_board_id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de destino não encontrada.', 'column', p_target_column_id);
  END IF;

  -- Nível 4: trava a tarefa alvo E todas as tarefas da coluna de destino em UMA chamada id ASC
  -- (garante zero deadlock caso um rebalanceamento interno de posições seja necessário).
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

  PERFORM 1 FROM public.internal_lock_task_identities(v_lock_task_ids, v_uid);

  -- Lock-then-recheck: garante que estado/coluna não mudaram antes do lock
  SELECT ti.* INTO v_ti
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  IF v_ti.status <> 'active' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Restaure a tarefa arquivada antes de movê-la.',
      'task',
      p_task_id
    );
  END IF;

  SELECT t.* INTO v_task
    FROM public.tasks AS t
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND OR v_task.column_id <> v_source_col.id THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'A tarefa foi movida por outra operação. Recarregue antes de tentar novamente.',
      'task',
      p_task_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  PERFORM public.internal_assert_expected_version('column', v_source_col.id, p_expected_column_version, v_source_col.version);
  PERFORM public.internal_assert_expected_version('column', v_target_col.id, p_expected_target_column_version, v_target_col.version);

  v_same_column := (v_source_col.id = v_target_col.id);
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_source_col.updated_at, v_target_col.updated_at);
  v_next_completed_at := CASE
    WHEN v_target_col.is_completion THEN COALESCE(v_task.completed_at, v_now)
    ELSE NULL
  END;

  -- Verifica no-op em movimentação na mesma coluna
  IF v_same_column THEN
    SELECT pg_catalog.count(*)::integer
      INTO v_target_count
      FROM public.tasks AS t
     WHERE t.column_id = v_target_col.id
       AND t.owner_id = v_uid
       AND t.task_id <> p_task_id;

    SELECT (ord.rn - 1)::integer
      INTO v_current_idx
      FROM (
        SELECT t.task_id,
               pg_catalog.row_number() OVER (ORDER BY t.position ASC, t.task_id ASC) AS rn
          FROM public.tasks AS t
         WHERE t.column_id = v_target_col.id
           AND t.owner_id = v_uid
      ) AS ord
     WHERE ord.task_id = p_task_id;

    v_clamped_idx := CASE
      WHEN p_target_index IS NULL THEN v_target_count
      ELSE GREATEST(0, LEAST(p_target_index, v_target_count))
    END;

    IF v_current_idx = v_clamped_idx AND (v_task.completed_at IS NOT DISTINCT FROM v_next_completed_at) THEN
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
        pg_catalog.jsonb_build_object(
          'id', v_ti.id,
          'columnId', v_task.column_id,
          'position', v_task.position::text,
          'completedAt', v_task.completed_at,
          'version', v_ti.version
        )
      );
    END IF;
  END IF;

  v_new_pos := public.internal_compute_task_insert_position(
    v_target_col.id,
    v_uid,
    p_target_index,
    p_task_id
  );

  UPDATE public.tasks AS t
     SET column_id = v_target_col.id,
         position = v_new_pos,
         completed_at = v_next_completed_at,
         updated_at = CASE WHEN v_same_column THEN t.updated_at ELSE GREATEST(v_now, t.updated_at) END
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  UPDATE public.task_identities AS ti
     SET version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = p_task_id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  IF NOT v_same_column THEN
    UPDATE public.columns AS c
       SET version = c.version + 1,
           updated_at = v_now
     WHERE c.id = v_source_col.id
       AND c.owner_id = v_uid
    RETURNING c.* INTO v_source_col;

    v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_source_col.id::text, v_source_col.version);
    v_affected_cols := pg_catalog.array_append(v_affected_cols, v_source_col.id);
  END IF;

  UPDATE public.columns AS c
     SET version = c.version + 1,
         updated_at = v_now
   WHERE c.id = v_target_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_target_col;

  v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_col.version);
  v_affected_cols := pg_catalog.array_append(v_affected_cols, v_target_col.id);

  IF NOT v_same_column THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'column_moved',
      'Movida de "' || v_source_col.title || '" para "' || v_target_col.title || '".',
      pg_catalog.jsonb_build_object('fromColumnId', v_source_col.id, 'toColumnId', v_target_col.id),
      v_now
    );
  END IF;

  IF (v_task.completed_at IS NULL) <> (v_next_completed_at IS NULL) THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'completion_changed',
      CASE
        WHEN v_next_completed_at IS NOT NULL THEN 'Tarefa marcada como concluída.'
        ELSE 'Tarefa reaberta.'
      END,
      pg_catalog.jsonb_build_object('completed', v_next_completed_at IS NOT NULL),
      v_now
    );
  END IF;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    v_col_versions,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    '{}'::jsonb,
    v_affected_cols,
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_ti.id,
      'columnId', v_target_col.id,
      'position', v_new_pos::text,
      'completedAt', v_next_completed_at,
      'version', v_ti.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. task_reorder (mesma coluna; exige column_id coincidente)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_reorder(
  p_task_id uuid,
  p_column_id uuid,
  p_target_index integer,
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
  v_actual_col_id uuid;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_column_id IS NULL OR p_target_index IS NULL OR p_target_index < 0 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Tarefa, coluna e índice de reordenação válidos são obrigatórios.',
      'task',
      p_task_id
    );
  END IF;

  SELECT t.column_id
    INTO v_actual_col_id
    FROM public.tasks AS t
   WHERE t.task_id = p_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.task_identities AS ti
       WHERE ti.id = p_task_id AND ti.owner_id = v_uid AND ti.status = 'archived'
    ) THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Restaure a tarefa arquivada antes de reordená-la.',
        'task',
        p_task_id
      );
    END IF;
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  IF v_actual_col_id <> p_column_id THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Use task_move para mover uma tarefa entre colunas diferentes.',
      'task',
      p_task_id
    );
  END IF;

  RETURN public.task_move(
    p_task_id,
    p_column_id,
    p_target_index,
    p_expected_task_version,
    p_expected_column_version,
    NULL
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. task_duplicate (somente campos básicos; NÃO duplica checklist, tags,
--    comentários nem histórico como se fossem da nova tarefa)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.task_duplicate(
  p_source_task_id uuid,
  p_new_task_id uuid,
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
  v_source_col_id uuid;
  v_target_col_id uuid;
  v_target_board_id uuid;
  v_col_ids_to_lock uuid[];
  v_target_col public.columns;
  v_existing_ti public.task_identities;
  v_existing_task public.tasks;
  v_max_pos bigint;
  v_lock_task_ids uuid[];
  v_source_ti public.task_identities;
  v_source_task public.tasks;
  v_new_title text;
  v_pos bigint;
  v_now timestamptz;
  v_completed_at timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_source_task_id IS NULL OR p_new_task_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'IDs de origem e nova tarefa são obrigatórios.',
      'task'
    );
  END IF;

  IF p_source_task_id = p_new_task_id THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'A nova tarefa duplicada deve possuir um ID diferente.',
      'task',
      p_new_task_id
    );
  END IF;

  -- Pré-leitura da origem para descobrir quadro/coluna
  SELECT t.board_id, t.column_id
    INTO v_board_id, v_source_col_id
    FROM public.tasks AS t
   WHERE t.task_id = p_source_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.task_identities AS ti
       WHERE ti.id = p_source_task_id AND ti.owner_id = v_uid AND ti.status = 'archived'
    ) THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Restaure a tarefa arquivada antes de duplicá-la.',
        'task',
        p_source_task_id
      );
    END IF;
    PERFORM public.internal_raise_error('not_found', 'Tarefa de origem não encontrada.', 'task', p_source_task_id);
  END IF;

  v_target_col_id := COALESCE(p_target_column_id, v_source_col_id);

  SELECT c.board_id
    INTO v_target_board_id
    FROM public.columns AS c
   WHERE c.id = v_target_col_id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de destino não encontrada.', 'column', v_target_col_id);
  END IF;

  IF v_target_board_id <> v_board_id THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Coluna de destino pertence a outro quadro.',
      'column',
      v_target_col_id
    );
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

  -- Nível 2: coluna(s) em id ASC FOR UPDATE
  v_col_ids_to_lock := CASE
    WHEN v_source_col_id = v_target_col_id THEN ARRAY[v_target_col_id]
    ELSE ARRAY[v_source_col_id, v_target_col_id]
  END;
  PERFORM 1 FROM public.internal_lock_columns(v_col_ids_to_lock, v_uid);

  SELECT c.* INTO v_target_col
    FROM public.columns AS c
   WHERE c.id = v_target_col_id
     AND c.board_id = v_board_id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de destino não encontrada.', 'column', v_target_col_id);
  END IF;

  -- Idempotência / proteção contra colisão cruzada de UUID
  SELECT ti.* INTO v_existing_ti
    FROM public.task_identities AS ti
   WHERE ti.id = p_new_task_id;

  IF FOUND THEN
    IF v_existing_ti.owner_id = v_uid AND v_existing_ti.board_id = v_board_id THEN
      SELECT t.* INTO v_existing_task FROM public.tasks AS t WHERE t.task_id = p_new_task_id;
      RETURN public.internal_build_mutation_result(
        'noop',
        v_board_version,
        pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_col.version),
        pg_catalog.jsonb_build_object(v_existing_ti.id::text, v_existing_ti.version),
        '{}'::jsonb,
        '{}'::jsonb,
        '{}'::uuid[],
        '{}'::uuid[],
        '{}'::uuid[],
        pg_catalog.jsonb_build_object(
          'id', v_existing_ti.id,
          'columnId', v_existing_task.column_id,
          'version', v_existing_ti.version
        )
      );
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar a tarefa com este identificador.',
        'task'
      );
    END IF;
  END IF;

  -- Nível 4: trava tarefa de origem (e demais da coluna se houver risco de overflow bigint) em id ASC
  SELECT pg_catalog.max(t.position)
    INTO v_max_pos
    FROM public.tasks AS t
   WHERE t.column_id = v_target_col.id
     AND t.owner_id = v_uid;

  IF v_max_pos IS NOT NULL AND v_max_pos > c_max_safe - c_step THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
      INTO v_lock_task_ids
      FROM (
        SELECT p_source_task_id AS x
        UNION
        SELECT t.task_id AS x
          FROM public.tasks AS t
         WHERE t.column_id = v_target_col.id
           AND t.owner_id = v_uid
      ) AS u;
  ELSE
    v_lock_task_ids := ARRAY[p_source_task_id];
  END IF;

  PERFORM 1 FROM public.internal_lock_task_identities(v_lock_task_ids, v_uid);

  -- Lock-then-recheck da tarefa de origem
  SELECT ti.* INTO v_source_ti
    FROM public.task_identities AS ti
   WHERE ti.id = p_source_task_id
     AND ti.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa de origem não encontrada.', 'task', p_source_task_id);
  END IF;

  IF v_source_ti.status <> 'active' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Restaure a tarefa arquivada antes de duplicá-la.',
      'task',
      p_source_task_id
    );
  END IF;

  SELECT t.* INTO v_source_task
    FROM public.tasks AS t
   WHERE t.task_id = p_source_task_id
     AND t.owner_id = v_uid;

  IF NOT FOUND OR v_source_task.column_id <> v_source_col_id THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'A tarefa de origem foi alterada por outra operação. Recarregue antes de duplicar.',
      'task',
      p_source_task_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_source_ti.id, p_expected_task_version, v_source_ti.version);
  PERFORM public.internal_assert_expected_version('column', v_target_col.id, p_expected_column_version, v_target_col.version);

  v_pos := public.internal_compute_task_insert_position(v_target_col.id, v_uid, NULL, NULL);
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_target_col.updated_at, v_source_ti.updated_at);
  v_completed_at := CASE WHEN v_target_col.is_completion THEN v_now ELSE NULL END;

  v_new_title := CASE
    WHEN pg_catalog.char_length(v_source_task.title) + 8 <= 200 THEN v_source_task.title || ' (cópia)'
    ELSE pg_catalog.left(v_source_task.title, 192) || ' (cópia)'
  END;

  INSERT INTO public.task_identities (
    id, board_id, owner_id, status, version, created_at, updated_at
  )
  VALUES (
    p_new_task_id, v_board_id, v_uid, 'active', 1, v_now, v_now
  );

  INSERT INTO public.tasks (
    task_id, board_id, owner_id, status, column_id, position,
    title, description, priority, due_date, completed_at, updated_at
  )
  VALUES (
    p_new_task_id, v_board_id, v_uid, 'active', v_target_col.id, v_pos,
    v_new_title, v_source_task.description, v_source_task.priority,
    v_source_task.due_date, v_completed_at, v_now
  );

  UPDATE public.columns AS c
     SET version = c.version + 1,
         updated_at = v_now
   WHERE c.id = v_target_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_target_col;

  PERFORM public.internal_append_history_event(
    p_new_task_id, v_board_id, v_uid, v_uid, 'created',
    'Duplicada a partir de "' || v_source_task.title || '".',
    pg_catalog.jsonb_build_object('sourceTaskId', p_source_task_id, 'columnId', v_target_col.id),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_col.version),
    pg_catalog.jsonb_build_object(p_new_task_id::text, 1),
    '{}'::jsonb,
    '{}'::jsonb,
    ARRAY[v_target_col.id],
    ARRAY[p_new_task_id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', p_new_task_id,
      'sourceTaskId', p_source_task_id,
      'columnId', v_target_col.id,
      'position', v_pos::text,
      'title', v_new_title,
      'completedAt', v_completed_at,
      'version', 1
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Privilégios explícitos (EXECUTE somente para authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.task_create(uuid, uuid, uuid, text, text, text, date, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_update(uuid, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_move(uuid, uuid, integer, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_reorder(uuid, uuid, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.task_create(uuid, uuid, uuid, text, text, text, date, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_update(uuid, jsonb, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_move(uuid, uuid, integer, integer, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_reorder(uuid, uuid, integer, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.task_create(uuid, uuid, uuid, text, text, text, date, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_update(uuid, jsonb, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_move(uuid, uuid, integer, integer, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_reorder(uuid, uuid, integer, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) TO authenticated;
  END IF;
END;
$$;
