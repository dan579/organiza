-- =============================================================================
-- A06.4.3.3 — Checklist helpers internos e RPCs (create, update, delete, reorder)
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1, A06.4.3.2
-- Hierarquia de locks:
--   Nível 0: acct_lifecycle (shared)
--   Nível 1: boards (FOR SHARE)
--   Nível 4: task_identities (FOR UPDATE)
--   Nível 5: checklist_items (id ASC FOR UPDATE)
-- Regras:
--   - Máximo de 100 itens por tarefa (ORG05 limit_exceeded).
--   - Tarefas arquivadas são somente leitura (rejeita mutação com ORG03).
--   - Ordenação bigint esparsa com step 1024 e rebalanceamento automático.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Helpers internos de Checklist (REVOKE ALL para PUBLIC/anon/authenticated)
-- -----------------------------------------------------------------------------
-- Nível 5: checklist_items (id ASC)
CREATE OR REPLACE FUNCTION public.internal_lock_checklist_items(
  p_item_ids uuid[],
  p_owner_id uuid
)
RETURNS SETOF public.checklist_items
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT ci.*
    FROM public.checklist_items AS ci
   WHERE ci.id = ANY (COALESCE(p_item_ids, '{}'::uuid[]))
     AND ci.owner_id = p_owner_id
   ORDER BY ci.id ASC
   FOR UPDATE;
$$;

CREATE OR REPLACE FUNCTION public.internal_rebalance_checklist_items(
  p_task_id uuid,
  p_owner_id uuid,
  p_step bigint DEFAULT 1024,
  p_exclude_item_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH ordered AS (
    SELECT ci.id,
           (pg_catalog.row_number() OVER (ORDER BY ci.position ASC, ci.id ASC) - 1) * p_step AS new_pos
      FROM public.checklist_items AS ci
     WHERE ci.task_id = p_task_id
       AND ci.owner_id = p_owner_id
       AND (p_exclude_item_id IS NULL OR ci.id <> p_exclude_item_id)
  )
  UPDATE public.checklist_items AS ci
     SET position = o.new_pos
    FROM ordered AS o
   WHERE ci.id = o.id
     AND ci.owner_id = p_owner_id
     AND ci.position IS DISTINCT FROM o.new_pos;
END;
$$;

CREATE OR REPLACE FUNCTION public.internal_compute_checklist_insert_position(
  p_task_id uuid,
  p_owner_id uuid,
  p_target_index integer DEFAULT NULL,
  p_exclude_item_id uuid DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_step CONSTANT bigint := 1024;
  c_max_safe CONSTANT bigint := 9223372036854700000;
  v_positions bigint[];
  v_len integer;
  v_idx integer;
  v_prev bigint;
  v_next bigint;
  v_gap bigint;
  v_candidate bigint;
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(ci.position ORDER BY ci.position ASC, ci.id ASC), '{}'::bigint[])
    INTO v_positions
    FROM public.checklist_items AS ci
   WHERE ci.task_id = p_task_id
     AND ci.owner_id = p_owner_id
     AND (p_exclude_item_id IS NULL OR ci.id <> p_exclude_item_id);

  v_len := COALESCE(pg_catalog.array_length(v_positions, 1), 0);

  IF v_len = 0 THEN
    RETURN c_step;
  END IF;

  IF p_target_index IS NULL OR p_target_index >= v_len THEN
    v_prev := v_positions[v_len];
    IF v_prev > c_max_safe - c_step THEN
      PERFORM public.internal_rebalance_checklist_items(p_task_id, p_owner_id, c_step, p_exclude_item_id);
      SELECT COALESCE(pg_catalog.max(ci.position), 0) + c_step
        INTO v_candidate
        FROM public.checklist_items AS ci
       WHERE ci.task_id = p_task_id
         AND ci.owner_id = p_owner_id
         AND (p_exclude_item_id IS NULL OR ci.id <> p_exclude_item_id);
      RETURN v_candidate;
    END IF;
    RETURN v_prev + c_step;
  END IF;

  v_idx := GREATEST(0, LEAST(p_target_index, v_len));

  IF v_idx = 0 THEN
    v_next := v_positions[1];
    IF v_next >= c_step THEN
      RETURN v_next - c_step;
    ELSIF v_next >= 2 THEN
      RETURN v_next / 2;
    ELSE
      WITH ordered AS (
        SELECT ci.id,
               pg_catalog.row_number() OVER (ORDER BY ci.position ASC, ci.id ASC) * c_step AS new_pos
          FROM public.checklist_items AS ci
         WHERE ci.task_id = p_task_id
           AND ci.owner_id = p_owner_id
           AND (p_exclude_item_id IS NULL OR ci.id <> p_exclude_item_id)
      )
      UPDATE public.checklist_items AS ci
         SET position = o.new_pos
        FROM ordered AS o
       WHERE ci.id = o.id
         AND ci.owner_id = p_owner_id
         AND ci.position IS DISTINCT FROM o.new_pos;
      RETURN 0;
    END IF;
  END IF;

  v_prev := v_positions[v_idx];
  v_next := v_positions[v_idx + 1];
  v_gap := v_next - v_prev;

  IF v_gap >= 2 THEN
    RETURN v_prev + (v_gap / 2);
  END IF;

  PERFORM public.internal_rebalance_checklist_items(p_task_id, p_owner_id, c_step, p_exclude_item_id);

  SELECT COALESCE(pg_catalog.array_agg(ci.position ORDER BY ci.position ASC, ci.id ASC), '{}'::bigint[])
    INTO v_positions
    FROM public.checklist_items AS ci
   WHERE ci.task_id = p_task_id
     AND ci.owner_id = p_owner_id
     AND (p_exclude_item_id IS NULL OR ci.id <> p_exclude_item_id);

  v_prev := v_positions[v_idx];
  v_next := v_positions[v_idx + 1];
  RETURN v_prev + ((v_next - v_prev) / 2);
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. checklist_create (teto de 100 itens/tarefa; step bigint 1024)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checklist_create(
  p_task_id uuid,
  p_item_id uuid,
  p_text text,
  p_expected_task_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_max_items CONSTANT integer := 100;
  v_uid uuid;
  v_board_id uuid;
  v_board_version integer;
  v_ti public.task_identities;
  v_text text;
  v_existing public.checklist_items;
  v_item_ids uuid[];
  v_item_count integer;
  v_pos bigint;
  v_new_item public.checklist_items;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_item_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e do item são obrigatórios.',
      'checklist',
      p_item_id
    );
  END IF;

  v_text := public.internal_validate_non_empty_text(
    p_text,
    300,
    'Texto do item do checklist',
    'checklist',
    p_item_id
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

  -- Nível 4: lock da identidade da tarefa
  SELECT ti.*
    INTO v_ti
    FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
   WHERE ti.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  IF v_ti.status <> 'active' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Restaure a tarefa arquivada antes de alterar o checklist.',
      'task',
      p_task_id
    );
  END IF;

  -- Idempotência / proteção contra colisão cruzada de UUID
  SELECT ci.*
    INTO v_existing
    FROM public.checklist_items AS ci
   WHERE ci.id = p_item_id;

  IF FOUND THEN
    IF v_existing.owner_id = v_uid AND v_existing.task_id = v_ti.id THEN
      RETURN public.internal_build_mutation_result(
        'noop',
        v_board_version,
        '{}'::jsonb,
        pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
        '{}'::jsonb,
        pg_catalog.jsonb_build_object(v_existing.id::text, v_existing.version),
        '{}'::uuid[],
        '{}'::uuid[],
        '{}'::uuid[],
        pg_catalog.jsonb_build_object(
          'id', v_existing.id,
          'taskId', v_existing.task_id,
          'text', v_existing.text,
          'completed', v_existing.completed,
          'position', v_existing.position::text,
          'version', v_existing.version
        )
      );
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar o item do checklist com este identificador.',
        'checklist'
      );
    END IF;
  END IF;

  -- Nível 5: lock dos itens da tarefa em id ASC (seguro para cota e eventual rebalanceamento)
  SELECT COALESCE(pg_catalog.array_agg(ci.id ORDER BY ci.id ASC), '{}'::uuid[])
    INTO v_item_ids
    FROM public.checklist_items AS ci
   WHERE ci.task_id = v_ti.id
     AND ci.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_item_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_checklist_items(v_item_ids, v_uid);
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_item_count
    FROM public.checklist_items AS ci
   WHERE ci.task_id = v_ti.id
     AND ci.owner_id = v_uid;

  IF v_item_count >= c_max_items THEN
    PERFORM public.internal_raise_error(
      'limit_exceeded',
      'Limite máximo de ' || c_max_items || ' itens no checklist por tarefa atingido.',
      'checklist',
      p_task_id
    );
  END IF;

  v_pos := public.internal_compute_checklist_insert_position(v_ti.id, v_uid, NULL, NULL);
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at);

  INSERT INTO public.checklist_items (
    id,
    task_id,
    owner_id,
    text,
    completed,
    position,
    version,
    created_at,
    updated_at
  )
  VALUES (
    p_item_id,
    v_ti.id,
    v_uid,
    v_text,
    false,
    v_pos,
    1,
    v_now,
    v_now
  )
  RETURNING * INTO v_new_item;

  UPDATE public.tasks AS t
     SET updated_at = GREATEST(v_now, t.updated_at)
   WHERE t.task_id = v_ti.id
     AND t.owner_id = v_uid;

  UPDATE public.task_identities AS ti
     SET version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = v_ti.id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  PERFORM public.internal_append_history_event(
    v_ti.id,
    v_board_id,
    v_uid,
    v_uid,
    'checklist_updated',
    'Item adicionado ao checklist: "' || v_text || '".',
    pg_catalog.jsonb_build_object('itemId', v_new_item.id, 'action', 'created'),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_new_item.id::text, v_new_item.version),
    '{}'::uuid[],
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_new_item.id,
      'taskId', v_new_item.task_id,
      'text', v_new_item.text,
      'completed', v_new_item.completed,
      'position', v_new_item.position::text,
      'version', v_new_item.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. checklist_update (somente text e completed; rejeita campos de controle)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checklist_update(
  p_task_id uuid,
  p_item_id uuid,
  p_patch jsonb,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_item_version integer DEFAULT NULL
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
  v_item public.checklist_items;
  v_next_text text;
  v_next_completed boolean;
  v_text_changed boolean := false;
  v_completed_changed boolean := false;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_item_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e do item são obrigatórios.',
      'checklist',
      p_item_id
    );
  END IF;

  PERFORM public.internal_validate_patch_keys(
    p_patch,
    ARRAY['text', 'completed'],
    'checklist',
    p_item_id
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

  -- Nível 4: lock da identidade da tarefa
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
      'Restaure a tarefa arquivada antes de editar o checklist.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 5: lock do item de checklist (verifica task_id = p_task_id)
  SELECT ci.*
    INTO v_item
    FROM public.internal_lock_checklist_items(ARRAY[p_item_id], v_uid) AS ci
   WHERE ci.task_id = v_ti.id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Item do checklist não encontrado.',
      'checklist',
      p_item_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  PERFORM public.internal_assert_expected_version('checklist', v_item.id, p_expected_item_version, v_item.version);

  v_next_text := v_item.text;
  IF p_patch ? 'text' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'text') <> 'string' THEN
      PERFORM public.internal_raise_error('validation_failed', 'Texto do item deve ser string.', 'checklist', v_item.id);
    END IF;
    v_next_text := public.internal_validate_non_empty_text(
      p_patch ->> 'text',
      300,
      'Texto do item do checklist',
      'checklist',
      v_item.id
    );
    v_text_changed := (v_next_text IS DISTINCT FROM v_item.text);
  END IF;

  v_next_completed := v_item.completed;
  IF p_patch ? 'completed' THEN
    IF pg_catalog.jsonb_typeof(p_patch -> 'completed') <> 'boolean' THEN
      PERFORM public.internal_raise_error('validation_failed', 'Campo completed deve ser booleano.', 'checklist', v_item.id);
    END IF;
    v_next_completed := (p_patch ->> 'completed')::boolean;
    v_completed_changed := (v_next_completed IS DISTINCT FROM v_item.completed);
  END IF;

  IF NOT v_text_changed AND NOT v_completed_changed THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_item.id::text, v_item.version),
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object(
        'id', v_item.id,
        'taskId', v_item.task_id,
        'text', v_item.text,
        'completed', v_item.completed,
        'position', v_item.position::text,
        'version', v_item.version
      )
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_item.updated_at);

  UPDATE public.checklist_items AS ci
     SET text = v_next_text,
         completed = v_next_completed,
         version = v_item.version + 1,
         updated_at = v_now
   WHERE ci.id = v_item.id
     AND ci.task_id = v_ti.id
     AND ci.owner_id = v_uid
  RETURNING ci.* INTO v_item;

  UPDATE public.tasks AS t
     SET updated_at = GREATEST(v_now, t.updated_at)
   WHERE t.task_id = v_ti.id
     AND t.owner_id = v_uid;

  UPDATE public.task_identities AS ti
     SET version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = v_ti.id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  IF v_text_changed THEN
    PERFORM public.internal_append_history_event(
      v_ti.id,
      v_board_id,
      v_uid,
      v_uid,
      'checklist_updated',
      'Item do checklist editado para "' || v_next_text || '".',
      pg_catalog.jsonb_build_object('itemId', v_item.id, 'action', 'edited'),
      v_now
    );
  END IF;

  IF v_completed_changed THEN
    PERFORM public.internal_append_history_event(
      v_ti.id,
      v_board_id,
      v_uid,
      v_uid,
      'checklist_updated',
      CASE
        WHEN v_next_completed THEN 'Checklist marcado como concluído: "' || v_next_text || '".'
        ELSE 'Checklist reaberto: "' || v_next_text || '".'
      END,
      pg_catalog.jsonb_build_object('itemId', v_item.id, 'action', 'toggled', 'completed', v_next_completed),
      v_now
    );
  END IF;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_item.id::text, v_item.version),
    '{}'::uuid[],
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_item.id,
      'taskId', v_item.task_id,
      'text', v_item.text,
      'completed', v_item.completed,
      'position', v_item.position::text,
      'version', v_item.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. checklist_delete (exclusão física do item; bloqueado em tarefa arquivada)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checklist_delete(
  p_task_id uuid,
  p_item_id uuid,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_item_version integer DEFAULT NULL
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
  v_item public.checklist_items;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_item_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e do item são obrigatórios.',
      'checklist',
      p_item_id
    );
  END IF;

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

  -- Nível 4: lock da identidade da tarefa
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
      'Restaure a tarefa arquivada antes de remover itens do checklist.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 5: lock do item de checklist
  SELECT ci.*
    INTO v_item
    FROM public.internal_lock_checklist_items(ARRAY[p_item_id], v_uid) AS ci
   WHERE ci.task_id = v_ti.id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Item do checklist não encontrado.',
      'checklist',
      p_item_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  PERFORM public.internal_assert_expected_version('checklist', v_item.id, p_expected_item_version, v_item.version);

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_item.updated_at);

  DELETE FROM public.checklist_items AS ci
   WHERE ci.id = v_item.id
     AND ci.task_id = v_ti.id
     AND ci.owner_id = v_uid;

  UPDATE public.tasks AS t
     SET updated_at = GREATEST(v_now, t.updated_at)
   WHERE t.task_id = v_ti.id
     AND t.owner_id = v_uid;

  UPDATE public.task_identities AS ti
     SET version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = v_ti.id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  PERFORM public.internal_append_history_event(
    v_ti.id,
    v_board_id,
    v_uid,
    v_uid,
    'checklist_updated',
    'Item removido do checklist: "' || v_item.text || '".',
    pg_catalog.jsonb_build_object('itemId', v_item.id, 'action', 'deleted'),
    v_now
  );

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
    pg_catalog.jsonb_build_object('deletedItemId', v_item.id, 'taskId', v_ti.id)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. checklist_reorder (step bigint 1024 + rebalanceamento automático)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.checklist_reorder(
  p_task_id uuid,
  p_item_id uuid,
  p_target_index integer,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_item_version integer DEFAULT NULL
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
  v_item_ids uuid[];
  v_item public.checklist_items;
  v_other_count integer;
  v_current_idx integer;
  v_clamped_idx integer;
  v_new_pos bigint;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_item_id IS NULL OR p_target_index IS NULL OR p_target_index < 0 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Tarefa, item e índice de reordenação válidos são obrigatórios.',
      'checklist',
      p_item_id
    );
  END IF;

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

  -- Nível 4: lock da identidade da tarefa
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
      'Restaure a tarefa arquivada antes de reordenar o checklist.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 5: lock de todos os itens da tarefa em id ASC (seguro para rebalanceamento)
  SELECT COALESCE(pg_catalog.array_agg(ci.id ORDER BY ci.id ASC), '{}'::uuid[])
    INTO v_item_ids
    FROM public.checklist_items AS ci
   WHERE ci.task_id = v_ti.id
     AND ci.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_item_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_checklist_items(v_item_ids, v_uid);
  END IF;

  SELECT ci.*
    INTO v_item
    FROM public.checklist_items AS ci
   WHERE ci.id = p_item_id
     AND ci.task_id = v_ti.id
     AND ci.owner_id = v_uid;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Item do checklist não encontrado.',
      'checklist',
      p_item_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);
  PERFORM public.internal_assert_expected_version('checklist', v_item.id, p_expected_item_version, v_item.version);

  SELECT pg_catalog.count(*)::integer
    INTO v_other_count
    FROM public.checklist_items AS ci
   WHERE ci.task_id = v_ti.id
     AND ci.owner_id = v_uid
     AND ci.id <> p_item_id;

  SELECT (ord.rn - 1)::integer
    INTO v_current_idx
    FROM (
      SELECT ci.id,
             pg_catalog.row_number() OVER (ORDER BY ci.position ASC, ci.id ASC) AS rn
        FROM public.checklist_items AS ci
       WHERE ci.task_id = v_ti.id
         AND ci.owner_id = v_uid
    ) AS ord
   WHERE ord.id = p_item_id;

  v_clamped_idx := GREATEST(0, LEAST(p_target_index, v_other_count));

  IF v_current_idx = v_clamped_idx THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_item.id::text, v_item.version),
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object(
        'id', v_item.id,
        'taskId', v_item.task_id,
        'position', v_item.position::text,
        'version', v_item.version
      )
    );
  END IF;

  v_new_pos := public.internal_compute_checklist_insert_position(
    v_ti.id,
    v_uid,
    p_target_index,
    p_item_id
  );
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_item.updated_at);

  UPDATE public.checklist_items AS ci
     SET position = v_new_pos,
         version = v_item.version + 1,
         updated_at = v_now
   WHERE ci.id = v_item.id
     AND ci.task_id = v_ti.id
     AND ci.owner_id = v_uid
  RETURNING ci.* INTO v_item;

  UPDATE public.tasks AS t
     SET updated_at = GREATEST(v_now, t.updated_at)
   WHERE t.task_id = v_ti.id
     AND t.owner_id = v_uid;

  UPDATE public.task_identities AS ti
     SET version = ti.version + 1,
         updated_at = v_now
   WHERE ti.id = v_ti.id
     AND ti.owner_id = v_uid
  RETURNING ti.* INTO v_ti;

  PERFORM public.internal_append_history_event(
    v_ti.id,
    v_board_id,
    v_uid,
    v_uid,
    'checklist_updated',
    'Checklist reordenado.',
    pg_catalog.jsonb_build_object('itemId', v_item.id, 'action', 'reordered', 'targetIndex', v_clamped_idx),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_item.id::text, v_item.version),
    '{}'::uuid[],
    ARRAY[v_ti.id],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_item.id,
      'taskId', v_item.task_id,
      'position', v_item.position::text,
      'version', v_item.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Privilégios explícitos (internas fechadas; RPCs públicas somente authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_lock_checklist_items(uuid[], uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_rebalance_checklist_items(uuid, uuid, bigint, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_compute_checklist_insert_position(uuid, uuid, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checklist_create(uuid, uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checklist_update(uuid, uuid, jsonb, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checklist_delete(uuid, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checklist_reorder(uuid, uuid, integer, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_lock_checklist_items(uuid[], uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_rebalance_checklist_items(uuid, uuid, bigint, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_compute_checklist_insert_position(uuid, uuid, integer, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.checklist_create(uuid, uuid, text, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.checklist_update(uuid, uuid, jsonb, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.checklist_delete(uuid, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.checklist_reorder(uuid, uuid, integer, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_lock_checklist_items(uuid[], uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_rebalance_checklist_items(uuid, uuid, bigint, uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_compute_checklist_insert_position(uuid, uuid, integer, uuid) FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.checklist_create(uuid, uuid, text, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.checklist_update(uuid, uuid, jsonb, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.checklist_delete(uuid, uuid, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.checklist_reorder(uuid, uuid, integer, integer, integer) TO authenticated;
  END IF;
END;
$$;
