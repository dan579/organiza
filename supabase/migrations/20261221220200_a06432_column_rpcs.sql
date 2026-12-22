-- =============================================================================
-- A06.4.3.2 (Grupo B) — Columns RPCs (create, update, set_completion, reorder,
--                       move_step, delete seguro)
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1, BoardMutations.ts e boardOps.ts
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. column_create
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.column_create(
  p_board_id uuid,
  p_column_id uuid,
  p_title text,
  p_is_completion boolean DEFAULT false,
  p_accent_color text DEFAULT NULL,
  p_expected_board_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_max_columns CONSTANT integer := 25;
  v_uid uuid;
  v_board public.boards;
  v_title text;
  v_color text;
  v_existing public.columns;
  v_col_count integer;
  v_effective_completion boolean;
  v_now timestamptz;
  v_col_ids uuid[];
  v_old_comp public.columns;
  v_new_col public.columns;
  v_col_versions jsonb := '{}'::jsonb;
  v_affected_cols uuid[] := '{}'::uuid[];
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL OR p_column_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores do quadro e da coluna são obrigatórios.',
      'column',
      p_column_id
    );
  END IF;

  v_title := public.internal_validate_non_empty_text(
    p_title,
    60,
    'Nome da coluna',
    'column',
    p_column_id
  );

  -- Nível 1: lock exclusivo do quadro (valida propriedade)
  v_board := public.internal_lock_board(p_board_id, v_uid);

  PERFORM public.internal_assert_expected_version(
    'board',
    v_board.id,
    p_expected_board_version,
    v_board.version
  );

  -- Idempotência / proteção contra colisão cruzada de UUID
  SELECT c.*
    INTO v_existing
    FROM public.columns AS c
   WHERE c.id = p_column_id;

  IF FOUND THEN
    IF v_existing.owner_id = v_uid AND v_existing.board_id = v_board.id THEN
      RETURN public.internal_build_mutation_result(
        'noop',
        v_board.version,
        pg_catalog.jsonb_build_object(v_existing.id::text, v_existing.version),
        '{}'::jsonb,
        '{}'::jsonb,
        '{}'::jsonb,
        '{}'::uuid[],
        '{}'::uuid[],
        '{}'::uuid[],
        pg_catalog.jsonb_build_object(
          'id', v_existing.id,
          'title', v_existing.title,
          'position', v_existing.position,
          'isCompletion', v_existing.is_completion,
          'isCollapsed', v_existing.is_collapsed,
          'accentColor', v_existing.accent_color,
          'version', v_existing.version
        )
      );
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar a coluna com este identificador.',
        'column'
      );
    END IF;
  END IF;

  -- Nível 2: lock de todas as colunas do quadro em id ASC
  SELECT COALESCE(pg_catalog.array_agg(c.id ORDER BY c.id ASC), '{}'::uuid[])
    INTO v_col_ids
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_col_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_columns(v_col_ids, v_uid);
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_col_count
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF v_col_count >= c_max_columns THEN
    PERFORM public.internal_raise_error(
      'limit_exceeded',
      'Limite máximo de ' || c_max_columns || ' colunas por quadro atingido.',
      'board',
      v_board.id
    );
  END IF;

  v_effective_completion := COALESCE(p_is_completion, false) OR v_col_count = 0;

  IF p_accent_color IS NOT NULL THEN
    v_color := public.internal_validate_hex_color(p_accent_color, 'column', p_column_id);
  ELSE
    v_color := CASE WHEN v_effective_completion THEN '#10B981' ELSE '#64748B' END;
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_board.updated_at);

  -- Se a nova coluna for de conclusão, desmarca a anterior antes do INSERT
  -- para respeitar uq_columns_one_completion_per_board.
  IF v_effective_completion THEN
    UPDATE public.columns AS c
       SET is_completion = false,
           version = c.version + 1,
           updated_at = GREATEST(v_now, c.updated_at)
     WHERE c.board_id = v_board.id
       AND c.owner_id = v_uid
       AND c.is_completion = true
    RETURNING c.* INTO v_old_comp;

    IF FOUND THEN
      v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_old_comp.id::text, v_old_comp.version);
      v_affected_cols := pg_catalog.array_append(v_affected_cols, v_old_comp.id);
    END IF;
  END IF;

  INSERT INTO public.columns (
    id,
    board_id,
    owner_id,
    title,
    position,
    is_completion,
    is_collapsed,
    accent_color,
    version,
    created_at,
    updated_at
  )
  VALUES (
    p_column_id,
    v_board.id,
    v_uid,
    v_title,
    v_col_count,
    v_effective_completion,
    false,
    v_color,
    1,
    v_now,
    v_now
  )
  RETURNING * INTO v_new_col;

  v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_new_col.id::text, v_new_col.version);
  v_affected_cols := pg_catalog.array_append(v_affected_cols, v_new_col.id);

  UPDATE public.boards AS b
     SET version = v_board.version + 1,
         updated_at = v_now
   WHERE b.id = v_board.id
     AND b.owner_id = v_uid
  RETURNING b.* INTO v_board;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board.version,
    v_col_versions,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    v_affected_cols,
    '{}'::uuid[],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_new_col.id,
      'title', v_new_col.title,
      'position', v_new_col.position,
      'isCompletion', v_new_col.is_completion,
      'isCollapsed', v_new_col.is_collapsed,
      'accentColor', v_new_col.accent_color,
      'version', v_new_col.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. column_update (apenas title, isCollapsed, accentColor)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.column_update(
  p_column_id uuid,
  p_patch jsonb,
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
  v_col public.columns;
  v_next_title text;
  v_next_collapsed boolean;
  v_next_color text;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_column_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificador da coluna é obrigatório.',
      'column'
    );
  END IF;

  PERFORM public.internal_validate_patch_keys(
    p_patch,
    ARRAY['title', 'isCollapsed', 'accentColor'],
    'column',
    p_column_id
  );

  SELECT c.board_id
    INTO v_board_id
    FROM public.columns AS c
   WHERE c.id = p_column_id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Coluna não encontrada.',
      'column',
      p_column_id
    );
  END IF;

  -- Nível 1: lock compartilhado no quadro (não incrementa board.version)
  SELECT b.version
    INTO v_board_version
    FROM public.boards AS b
   WHERE b.id = v_board_id
     AND b.owner_id = v_uid
   FOR SHARE;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Quadro não encontrado.',
      'board',
      v_board_id
    );
  END IF;

  -- Nível 2: lock exclusivo da coluna (lock-then-recheck)
  SELECT c.*
    INTO v_col
    FROM public.internal_lock_columns(ARRAY[p_column_id], v_uid) AS c
   WHERE c.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Coluna não encontrada.',
      'column',
      p_column_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version(
    'column',
    v_col.id,
    p_expected_column_version,
    v_col.version
  );

  v_next_title := v_col.title;
  IF p_patch ? 'title' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'title') <> 'string' THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Nome da coluna deve ser um texto.',
        'column',
        v_col.id
      );
    END IF;
    v_next_title := public.internal_validate_non_empty_text(
      p_patch ->> 'title',
      60,
      'Nome da coluna',
      'column',
      v_col.id
    );
  END IF;

  v_next_collapsed := v_col.is_collapsed;
  IF p_patch ? 'isCollapsed' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'isCollapsed') <> 'boolean' THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Campo isCollapsed deve ser booleano.',
        'column',
        v_col.id
      );
    END IF;
    v_next_collapsed := (p_patch ->> 'isCollapsed')::boolean;
  END IF;

  v_next_color := v_col.accent_color;
  IF p_patch ? 'accentColor' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'accentColor') <> 'string' THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Cor de destaque deve ser um texto hexadecimal.',
        'column',
        v_col.id
      );
    END IF;
    v_next_color := public.internal_validate_hex_color(
      p_patch ->> 'accentColor',
      'column',
      v_col.id
    );
  END IF;

  IF v_next_title = v_col.title
     AND v_next_collapsed = v_col.is_collapsed
     AND v_next_color = v_col.accent_color THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object(
        'id', v_col.id,
        'title', v_col.title,
        'isCollapsed', v_col.is_collapsed,
        'accentColor', v_col.accent_color,
        'version', v_col.version
      )
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_col.updated_at);

  UPDATE public.columns AS c
     SET title = v_next_title,
         is_collapsed = v_next_collapsed,
         accent_color = v_next_color,
         version = v_col.version + 1,
         updated_at = v_now
   WHERE c.id = v_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_col;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    ARRAY[v_col.id],
    '{}'::uuid[],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_col.id,
      'title', v_col.title,
      'isCollapsed', v_col.is_collapsed,
      'accentColor', v_col.accent_color,
      'version', v_col.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. column_set_completion
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.column_set_completion(
  p_board_id uuid,
  p_column_id uuid,
  p_expected_board_version integer DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board public.boards;
  v_col_ids uuid[];
  v_target public.columns;
  v_old_comp public.columns;
  v_task_ids uuid[];
  v_rec record;
  v_now timestamptz;
  v_col_versions jsonb := '{}'::jsonb;
  v_task_versions jsonb := '{}'::jsonb;
  v_affected_cols uuid[] := '{}'::uuid[];
  v_affected_tasks uuid[] := '{}'::uuid[];
  v_new_ver integer;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL OR p_column_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores do quadro e da coluna são obrigatórios.',
      'column',
      p_column_id
    );
  END IF;

  -- Nível 1: board FOR UPDATE
  v_board := public.internal_lock_board(p_board_id, v_uid);

  PERFORM public.internal_assert_expected_version(
    'board',
    v_board.id,
    p_expected_board_version,
    v_board.version
  );

  -- Nível 2: todas as colunas em id ASC
  SELECT COALESCE(pg_catalog.array_agg(c.id ORDER BY c.id ASC), '{}'::uuid[])
    INTO v_col_ids
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  PERFORM 1 FROM public.internal_lock_columns(v_col_ids, v_uid);

  SELECT c.*
    INTO v_target
    FROM public.columns AS c
   WHERE c.id = p_column_id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Coluna não encontrada.',
      'column',
      p_column_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version(
    'column',
    v_target.id,
    p_expected_column_version,
    v_target.version
  );

  IF v_target.is_completion THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board.version,
      pg_catalog.jsonb_build_object(v_target.id::text, v_target.version),
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object('id', v_target.id, 'isCompletion', true)
    );
  END IF;

  -- Nível 4: todas as tarefas ativas cujo status de conclusão será alterado (id ASC)
  SELECT COALESCE(pg_catalog.array_agg(t.task_id ORDER BY t.task_id ASC), '{}'::uuid[])
    INTO v_task_ids
    FROM public.tasks AS t
   WHERE t.board_id = v_board.id
     AND t.owner_id = v_uid
     AND (
       (t.column_id = v_target.id AND t.completed_at IS NULL)
       OR (t.column_id <> v_target.id AND t.completed_at IS NOT NULL)
     );

  IF COALESCE(pg_catalog.array_length(v_task_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_task_identities(v_task_ids, v_uid);
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_board.updated_at);

  UPDATE public.columns AS c
     SET is_completion = false,
         version = c.version + 1,
         updated_at = GREATEST(v_now, c.updated_at)
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid
     AND c.is_completion = true
  RETURNING c.* INTO v_old_comp;

  IF FOUND THEN
    v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_old_comp.id::text, v_old_comp.version);
    v_affected_cols := pg_catalog.array_append(v_affected_cols, v_old_comp.id);
  END IF;

  UPDATE public.columns AS c
     SET is_completion = true,
         version = c.version + 1,
         updated_at = GREATEST(v_now, c.updated_at)
   WHERE c.id = v_target.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_target;

  v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_target.id::text, v_target.version);
  v_affected_cols := pg_catalog.array_append(v_affected_cols, v_target.id);

  FOR v_rec IN
    SELECT t.task_id, t.column_id, t.completed_at, ti.version, ti.updated_at AS ti_updated_at
      FROM public.tasks AS t
      JOIN public.task_identities AS ti
        ON ti.id = t.task_id
       AND ti.owner_id = v_uid
     WHERE t.task_id = ANY (v_task_ids)
     ORDER BY t.task_id ASC
  LOOP
    IF v_rec.column_id = v_target.id THEN
      UPDATE public.tasks AS t
         SET completed_at = v_now,
             updated_at = GREATEST(v_now, t.updated_at)
       WHERE t.task_id = v_rec.task_id
         AND t.owner_id = v_uid;

      UPDATE public.task_identities AS ti
         SET version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.task_id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_ver;

      PERFORM public.internal_append_history_event(
        v_rec.task_id,
        v_board.id,
        v_uid,
        v_uid,
        'completion_changed',
        'Marcada como concluída ao definir "' || v_target.title || '" como coluna de conclusão.',
        pg_catalog.jsonb_build_object('completed', true),
        v_now
      );
    ELSE
      UPDATE public.tasks AS t
         SET completed_at = NULL,
             updated_at = GREATEST(v_now, t.updated_at)
       WHERE t.task_id = v_rec.task_id
         AND t.owner_id = v_uid;

      UPDATE public.task_identities AS ti
         SET version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.task_id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_ver;

      PERFORM public.internal_append_history_event(
        v_rec.task_id,
        v_board.id,
        v_uid,
        v_uid,
        'completion_changed',
        'Reaberta após mudança da coluna de conclusão para "' || v_target.title || '".',
        pg_catalog.jsonb_build_object('completed', false),
        v_now
      );
    END IF;

    v_task_versions := v_task_versions || pg_catalog.jsonb_build_object(v_rec.task_id::text, v_new_ver);
    v_affected_tasks := pg_catalog.array_append(v_affected_tasks, v_rec.task_id);
  END LOOP;

  UPDATE public.boards AS b
     SET version = v_board.version + 1,
         updated_at = v_now
   WHERE b.id = v_board.id
     AND b.owner_id = v_uid
  RETURNING b.* INTO v_board;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board.version,
    v_col_versions,
    v_task_versions,
    '{}'::jsonb,
    '{}'::jsonb,
    v_affected_cols,
    v_affected_tasks,
    '{}'::uuid[],
    pg_catalog.jsonb_build_object('id', v_target.id, 'isCompletion', true)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. column_reorder (move source para a posição de target, mantendo 0..N-1)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.column_reorder(
  p_board_id uuid,
  p_source_column_id uuid,
  p_target_column_id uuid,
  p_expected_board_version integer DEFAULT NULL,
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
  v_board public.boards;
  v_col_ids uuid[];
  v_source public.columns;
  v_target public.columns;
  v_ordered uuid[];
  v_without uuid[];
  v_new_order uuid[] := '{}'::uuid[];
  v_from_idx integer;
  v_to_idx integer;
  v_idx integer;
  v_pos integer;
  v_col_rec public.columns;
  v_changed boolean := false;
  v_now timestamptz;
  v_col_versions jsonb := '{}'::jsonb;
  v_affected_cols uuid[] := '{}'::uuid[];
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL OR p_source_column_id IS NULL OR p_target_column_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Quadro e colunas de origem e destino são obrigatórios.',
      'column'
    );
  END IF;

  -- Nível 1: board FOR UPDATE
  v_board := public.internal_lock_board(p_board_id, v_uid);

  PERFORM public.internal_assert_expected_version(
    'board',
    v_board.id,
    p_expected_board_version,
    v_board.version
  );

  -- Nível 2: todas as colunas do quadro em id ASC
  SELECT COALESCE(pg_catalog.array_agg(c.id ORDER BY c.id ASC), '{}'::uuid[])
    INTO v_col_ids
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  PERFORM 1 FROM public.internal_lock_columns(v_col_ids, v_uid);

  SELECT c.* INTO v_source
    FROM public.columns AS c
   WHERE c.id = p_source_column_id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de origem não encontrada.', 'column', p_source_column_id);
  END IF;

  SELECT c.* INTO v_target
    FROM public.columns AS c
   WHERE c.id = p_target_column_id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna de destino não encontrada.', 'column', p_target_column_id);
  END IF;

  PERFORM public.internal_assert_expected_version('column', v_source.id, p_expected_column_version, v_source.version);
  PERFORM public.internal_assert_expected_version('column', v_target.id, p_expected_target_column_version, v_target.version);

  IF v_source.id = v_target.id THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board.version,
      pg_catalog.jsonb_build_object(v_source.id::text, v_source.version),
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[]
    );
  END IF;

  SELECT pg_catalog.array_agg(c.id ORDER BY c.position ASC, c.id ASC)
    INTO v_ordered
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  v_from_idx := pg_catalog.array_position(v_ordered, v_source.id);
  v_to_idx := pg_catalog.array_position(v_ordered, v_target.id);
  v_without := pg_catalog.array_remove(v_ordered, v_source.id);

  -- Reconstrói ordem exatamente como applyReorderColumn (splice(from,1) + splice(to,0,moved))
  FOR v_idx IN 1..pg_catalog.array_length(v_ordered, 1) LOOP
    IF v_idx = v_to_idx THEN
      v_new_order := pg_catalog.array_append(v_new_order, v_source.id);
    END IF;
    IF v_idx <= COALESCE(pg_catalog.array_length(v_without, 1), 0) THEN
      v_new_order := pg_catalog.array_append(v_new_order, v_without[v_idx]);
    END IF;
  END LOOP;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_board.updated_at);

  -- Atualiza posições com constraint deferível uq_columns_board_position
  FOR v_idx IN 1..pg_catalog.array_length(v_new_order, 1) LOOP
    v_pos := v_idx - 1;
    SELECT c.* INTO v_col_rec
      FROM public.columns AS c
     WHERE c.id = v_new_order[v_idx]
       AND c.owner_id = v_uid;

    IF v_col_rec.position IS DISTINCT FROM v_pos THEN
      UPDATE public.columns AS c
         SET position = v_pos,
             version = c.version + 1,
             updated_at = GREATEST(v_now, c.updated_at)
       WHERE c.id = v_col_rec.id
         AND c.owner_id = v_uid
      RETURNING c.* INTO v_col_rec;

      v_changed := true;
      v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_col_rec.id::text, v_col_rec.version);
      v_affected_cols := pg_catalog.array_append(v_affected_cols, v_col_rec.id);
    END IF;
  END LOOP;

  IF NOT v_changed THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board.version,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[]
    );
  END IF;

  UPDATE public.boards AS b
     SET version = v_board.version + 1,
         updated_at = v_now
   WHERE b.id = v_board.id
     AND b.owner_id = v_uid
  RETURNING b.* INTO v_board;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board.version,
    v_col_versions,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    v_affected_cols,
    '{}'::uuid[],
    '{}'::uuid[]
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. column_move_step (direction: -1 ou 1)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.column_move_step(
  p_board_id uuid,
  p_column_id uuid,
  p_direction integer,
  p_expected_board_version integer DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board public.boards;
  v_col_ids uuid[];
  v_ordered uuid[];
  v_idx integer;
  v_target_idx integer;
  v_col public.columns;
  v_neighbor_id uuid;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL OR p_column_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Quadro e coluna são obrigatórios.', 'column', p_column_id);
  END IF;

  IF p_direction IS NULL OR p_direction NOT IN (-1, 1) THEN
    PERFORM public.internal_raise_error('validation_failed', 'Direção inválida (use -1 ou 1).', 'column', p_column_id);
  END IF;

  -- Nível 1: board FOR UPDATE
  v_board := public.internal_lock_board(p_board_id, v_uid);
  PERFORM public.internal_assert_expected_version('board', v_board.id, p_expected_board_version, v_board.version);

  -- Nível 2: todas as colunas em id ASC
  SELECT COALESCE(pg_catalog.array_agg(c.id ORDER BY c.id ASC), '{}'::uuid[])
    INTO v_col_ids
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  PERFORM 1 FROM public.internal_lock_columns(v_col_ids, v_uid);

  SELECT c.* INTO v_col
    FROM public.columns AS c
   WHERE c.id = p_column_id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna não encontrada.', 'column', p_column_id);
  END IF;

  PERFORM public.internal_assert_expected_version('column', v_col.id, p_expected_column_version, v_col.version);

  SELECT pg_catalog.array_agg(c.id ORDER BY c.position ASC, c.id ASC)
    INTO v_ordered
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  v_idx := pg_catalog.array_position(v_ordered, p_column_id);
  v_target_idx := v_idx + p_direction;

  IF v_target_idx < 1 OR v_target_idx > pg_catalog.array_length(v_ordered, 1) THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board.version,
      pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[]
    );
  END IF;

  v_neighbor_id := v_ordered[v_target_idx];

  -- Reutiliza column_reorder na mesma transação (locks já estão detidos em ordem).
  RETURN public.column_reorder(
    p_board_id,
    p_column_id,
    v_neighbor_id,
    p_expected_board_version,
    p_expected_column_version,
    NULL
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. column_delete (estratégia explícita obrigatória: 'move' ou 'archive')
--    - Nunca exclui a única coluna do quadro
--    - Nunca deixa tarefas órfãs
--    - Não inventa política automática de realocação
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.column_delete(
  p_board_id uuid,
  p_column_id uuid,
  p_action text,
  p_target_column_id uuid DEFAULT NULL,
  p_expected_board_version integer DEFAULT NULL,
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
  v_board public.boards;
  v_col_ids uuid[];
  v_col_count integer;
  v_del_col public.columns;
  v_target_col public.columns;
  v_remaining_ids uuid[];
  v_promoted_col_id uuid := NULL;
  v_target_is_completion boolean := false;
  v_lock_task_ids uuid[];
  v_now timestamptz;
  v_rec record;
  v_new_pos bigint;
  v_next_completed_at timestamptz;
  v_new_task_ver integer;
  v_col_rec public.columns;
  v_idx integer;
  v_pos integer;
  v_col_versions jsonb := '{}'::jsonb;
  v_task_versions jsonb := '{}'::jsonb;
  v_affected_cols uuid[] := '{}'::uuid[];
  v_affected_tasks uuid[] := '{}'::uuid[];
  v_promoted_changed boolean := false;
  v_target_version integer;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL OR p_column_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Quadro e coluna são obrigatórios.', 'column', p_column_id);
  END IF;

  IF p_action IS NULL OR p_action NOT IN ('move', 'archive') THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Estratégia de exclusão de coluna obrigatória (use "move" ou "archive").',
      'column',
      p_column_id
    );
  END IF;

  IF p_action = 'move' AND (p_target_column_id IS NULL OR p_target_column_id = p_column_id) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Coluna de destino válida é obrigatória para realocação.',
      'column',
      p_target_column_id
    );
  END IF;

  -- Nível 1: board FOR UPDATE
  v_board := public.internal_lock_board(p_board_id, v_uid);
  PERFORM public.internal_assert_expected_version('board', v_board.id, p_expected_board_version, v_board.version);

  -- Nível 2: todas as colunas do quadro em id ASC
  SELECT COALESCE(pg_catalog.array_agg(c.id ORDER BY c.id ASC), '{}'::uuid[])
    INTO v_col_ids
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  PERFORM 1 FROM public.internal_lock_columns(v_col_ids, v_uid);

  SELECT c.* INTO v_del_col
    FROM public.columns AS c
   WHERE c.id = p_column_id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Coluna não encontrada.', 'column', p_column_id);
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_col_count
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid;

  IF v_col_count <= 1 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Não é possível excluir a única coluna do quadro.',
      'column',
      v_del_col.id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('column', v_del_col.id, p_expected_column_version, v_del_col.version);

  IF p_action = 'move' THEN
    SELECT c.* INTO v_target_col
      FROM public.columns AS c
     WHERE c.id = p_target_column_id
       AND c.board_id = v_board.id
       AND c.owner_id = v_uid;

    IF NOT FOUND THEN
      PERFORM public.internal_raise_error(
        'not_found',
        'Coluna de destino não encontrada neste quadro.',
        'column',
        p_target_column_id
      );
    END IF;

    PERFORM public.internal_assert_expected_version(
      'column',
      v_target_col.id,
      p_expected_target_column_version,
      v_target_col.version
    );
  END IF;

  -- Calcula as colunas restantes e eventual promoção de coluna de conclusão
  -- ANTES de processar qualquer tarefa (mesma regra de boardOps.ts).
  SELECT pg_catalog.array_agg(c.id ORDER BY c.position ASC, c.id ASC)
    INTO v_remaining_ids
    FROM public.columns AS c
   WHERE c.board_id = v_board.id
     AND c.owner_id = v_uid
     AND c.id <> v_del_col.id;

  IF NOT EXISTS (
    SELECT 1
      FROM public.columns AS c
     WHERE c.board_id = v_board.id
       AND c.owner_id = v_uid
       AND c.id <> v_del_col.id
       AND c.is_completion = true
  ) THEN
    v_promoted_col_id := v_remaining_ids[pg_catalog.array_length(v_remaining_ids, 1)];
  END IF;

  IF p_action = 'move' THEN
    v_target_is_completion := v_target_col.is_completion OR (v_promoted_col_id = v_target_col.id);
  END IF;

  -- Nível 4: trava todas as task_identities afetadas em uma única chamada id ASC
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT t.task_id ORDER BY t.task_id ASC), '{}'::uuid[])
    INTO v_lock_task_ids
    FROM public.tasks AS t
   WHERE t.board_id = v_board.id
     AND t.owner_id = v_uid
     AND (
       t.column_id = v_del_col.id
       OR (p_action = 'move' AND t.column_id = v_target_col.id)
       OR (v_promoted_col_id IS NOT NULL AND t.column_id = v_promoted_col_id AND t.completed_at IS NULL)
     );

  IF COALESCE(pg_catalog.array_length(v_lock_task_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_task_identities(v_lock_task_ids, v_uid);
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_board.updated_at);

  IF p_action = 'move' THEN
    FOR v_rec IN
      SELECT t.task_id, t.completed_at
        FROM public.tasks AS t
       WHERE t.column_id = v_del_col.id
         AND t.owner_id = v_uid
       ORDER BY t.position ASC, t.task_id ASC
    LOOP
      v_new_pos := public.internal_compute_task_insert_position(v_target_col.id, v_uid, NULL, NULL);
      v_next_completed_at := CASE
        WHEN v_target_is_completion THEN COALESCE(v_rec.completed_at, v_now)
        ELSE NULL
      END;

      UPDATE public.tasks AS t
         SET column_id = v_target_col.id,
             position = v_new_pos,
             completed_at = v_next_completed_at,
             updated_at = GREATEST(v_now, t.updated_at)
       WHERE t.task_id = v_rec.task_id
         AND t.owner_id = v_uid;

      UPDATE public.task_identities AS ti
         SET version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.task_id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_task_ver;

      PERFORM public.internal_append_history_event(
        v_rec.task_id,
        v_board.id,
        v_uid,
        v_uid,
        'column_moved',
        'Realocada de "' || v_del_col.title || '" para "' || v_target_col.title || '" após exclusão da coluna.',
        pg_catalog.jsonb_build_object(
          'fromColumnId', v_del_col.id,
          'toColumnId', v_target_col.id,
          'reason', 'column_deleted'
        ),
        v_now
      );

      IF (v_rec.completed_at IS NULL) <> (v_next_completed_at IS NULL) THEN
        PERFORM public.internal_append_history_event(
          v_rec.task_id,
          v_board.id,
          v_uid,
          v_uid,
          'completion_changed',
          CASE
            WHEN v_next_completed_at IS NOT NULL THEN 'Tarefa marcada como concluída ao ser realocada.'
            ELSE 'Tarefa reaberta ao ser realocada.'
          END,
          pg_catalog.jsonb_build_object('completed', v_next_completed_at IS NOT NULL),
          v_now
        );
      END IF;

      v_task_versions := v_task_versions || pg_catalog.jsonb_build_object(v_rec.task_id::text, v_new_task_ver);
      v_affected_tasks := pg_catalog.array_append(v_affected_tasks, v_rec.task_id);
    END LOOP;
  ELSE
    -- p_action = 'archive'
    FOR v_rec IN
      SELECT t.task_id, t.title, t.description, t.priority, t.due_date, t.completed_at
        FROM public.tasks AS t
       WHERE t.column_id = v_del_col.id
         AND t.owner_id = v_uid
       ORDER BY t.position ASC, t.task_id ASC
    LOOP
      UPDATE public.task_identities AS ti
         SET status = 'archived',
             version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.task_id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_task_ver;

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
        v_rec.task_id,
        v_board.id,
        v_uid,
        'archived',
        NULL,
        v_del_col.title,
        v_rec.title,
        v_rec.description,
        v_rec.priority,
        v_rec.due_date,
        v_rec.completed_at,
        v_now,
        v_uid,
        'column_deleted'
      );

      DELETE FROM public.tasks AS t
       WHERE t.task_id = v_rec.task_id
         AND t.owner_id = v_uid;

      PERFORM public.internal_append_history_event(
        v_rec.task_id,
        v_board.id,
        v_uid,
        v_uid,
        'archived',
        'Tarefa arquivada após exclusão da coluna "' || v_del_col.title || '".',
        pg_catalog.jsonb_build_object('reason', 'column_deleted', 'originalColumnId', v_del_col.id),
        v_now
      );

      v_task_versions := v_task_versions || pg_catalog.jsonb_build_object(v_rec.task_id::text, v_new_task_ver);
      v_affected_tasks := pg_catalog.array_append(v_affected_tasks, v_rec.task_id);
    END LOOP;
  END IF;

  -- Se outra coluna será promovida a conclusão, garante completed_at nas tarefas ativas já nela.
  IF v_promoted_col_id IS NOT NULL THEN
    FOR v_rec IN
      SELECT t.task_id
        FROM public.tasks AS t
       WHERE t.column_id = v_promoted_col_id
         AND t.owner_id = v_uid
         AND t.completed_at IS NULL
       ORDER BY t.task_id ASC
    LOOP
      UPDATE public.tasks AS t
         SET completed_at = v_now,
             updated_at = GREATEST(v_now, t.updated_at)
       WHERE t.task_id = v_rec.task_id
         AND t.owner_id = v_uid;

      UPDATE public.task_identities AS ti
         SET version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.task_id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_task_ver;

      PERFORM public.internal_append_history_event(
        v_rec.task_id,
        v_board.id,
        v_uid,
        v_uid,
        'completion_changed',
        'Marcada como concluída após promoção da coluna de conclusão.',
        pg_catalog.jsonb_build_object('completed', true),
        v_now
      );

      v_task_versions := v_task_versions || pg_catalog.jsonb_build_object(v_rec.task_id::text, v_new_task_ver);
      IF NOT (v_rec.task_id = ANY (v_affected_tasks)) THEN
        v_affected_tasks := pg_catalog.array_append(v_affected_tasks, v_rec.task_id);
      END IF;
    END LOOP;
  END IF;

  -- Exclui a coluna (archived_tasks legadas têm ON DELETE SET NULL em original_column_id).
  DELETE FROM public.columns AS c
   WHERE c.id = v_del_col.id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  v_affected_cols := pg_catalog.array_append(v_affected_cols, v_del_col.id);

  -- Reorganiza posições restantes (0..N-1) e aplica promoção de conclusão se necessário.
  FOR v_idx IN 1..pg_catalog.array_length(v_remaining_ids, 1) LOOP
    v_pos := v_idx - 1;
    SELECT c.* INTO v_col_rec
      FROM public.columns AS c
     WHERE c.id = v_remaining_ids[v_idx]
       AND c.owner_id = v_uid;

    v_promoted_changed := (v_promoted_col_id = v_col_rec.id AND NOT v_col_rec.is_completion);

    IF v_col_rec.position IS DISTINCT FROM v_pos
       OR v_promoted_changed
       OR (p_action = 'move' AND v_col_rec.id = v_target_col.id AND COALESCE(pg_catalog.array_length(v_affected_tasks, 1), 0) > 0) THEN
      UPDATE public.columns AS c
         SET position = v_pos,
             is_completion = CASE WHEN v_promoted_col_id = c.id THEN true ELSE c.is_completion END,
             version = c.version + 1,
             updated_at = GREATEST(v_now, c.updated_at)
       WHERE c.id = v_col_rec.id
         AND c.owner_id = v_uid
      RETURNING c.* INTO v_col_rec;

      v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_col_rec.id::text, v_col_rec.version);
      IF NOT (v_col_rec.id = ANY (v_affected_cols)) THEN
        v_affected_cols := pg_catalog.array_append(v_affected_cols, v_col_rec.id);
      END IF;
    END IF;
  END LOOP;

  IF p_action = 'move' AND NOT (v_col_versions ? v_target_col.id::text) THEN
    SELECT c.version INTO v_target_version
      FROM public.columns AS c
     WHERE c.id = v_target_col.id
       AND c.owner_id = v_uid;
    v_col_versions := v_col_versions || pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_version);
  END IF;

  UPDATE public.boards AS b
     SET version = v_board.version + 1,
         updated_at = v_now
   WHERE b.id = v_board.id
     AND b.owner_id = v_uid
  RETURNING b.* INTO v_board;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board.version,
    v_col_versions,
    v_task_versions,
    '{}'::jsonb,
    '{}'::jsonb,
    v_affected_cols,
    v_affected_tasks,
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'deletedColumnId', v_del_col.id,
      'action', p_action,
      'promotedCompletionColumnId', v_promoted_col_id
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Privilégios explícitos (EXECUTE somente para authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.column_create(uuid, uuid, text, boolean, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.column_update(uuid, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.column_set_completion(uuid, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.column_reorder(uuid, uuid, uuid, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.column_move_step(uuid, uuid, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.column_delete(uuid, uuid, text, uuid, integer, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.column_create(uuid, uuid, text, boolean, text, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.column_update(uuid, jsonb, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.column_set_completion(uuid, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.column_reorder(uuid, uuid, uuid, integer, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.column_move_step(uuid, uuid, integer, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.column_delete(uuid, uuid, text, uuid, integer, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.column_create(uuid, uuid, text, boolean, text, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.column_update(uuid, jsonb, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.column_set_completion(uuid, uuid, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.column_reorder(uuid, uuid, uuid, integer, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.column_move_step(uuid, uuid, integer, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.column_delete(uuid, uuid, text, uuid, integer, integer, integer) TO authenticated;
  END IF;
END;
$$;
