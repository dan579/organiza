-- =============================================================================
-- A06.4.3.2 (Grupo A) — Histórico interno, helpers de posição esparsa e Board RPCs
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1 e src/repositories/BoardMutations.ts
-- Escopo:
--   - internal_append_history_event (sem RPC pública de histórico; teto 100 eventos/tarefa)
--   - internal_rebalance_column_tasks (step bigint 65536)
--   - internal_compute_column_insert_position (step bigint 65536)
--   - internal_validate_patch_keys (rejeita campos não permitidos / de controle)
--   - board_get()
--   - board_update(...)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Validação de chaves permitidas em patches JSONB (bloqueia campos de controle)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_validate_patch_keys(
  p_patch jsonb,
  p_allowed_keys text[],
  p_entity text DEFAULT NULL,
  p_entity_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key text;
BEGIN
  IF p_patch IS NULL OR pg_catalog.jsonb_typeof(p_patch) <> 'object' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Payload de atualização deve ser um objeto JSON válido.',
      p_entity,
      p_entity_id
    );
  END IF;

  FOR v_key IN SELECT pg_catalog.jsonb_object_keys(p_patch) LOOP
    IF NOT (v_key = ANY (p_allowed_keys)) THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Campo não permitido na atualização: ' || v_key || '.',
        p_entity,
        p_entity_id
      );
    END IF;
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Histórico append-only EXCLUSIVAMENTE interno (A06.3.1 / A06.3.2)
--    - Catálogo fechado de 15 eventos (incluindo 'completion_changed' canônico)
--    - Autoria sempre resolvida no servidor via internal_resolve_actor_snapshot
--    - Mantém no máximo os 100 eventos mais recentes por tarefa (sem exceção para 'created')
--    - Retenção global de 180 dias será executada pela rotina dedicada (fora desta etapa)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_append_history_event(
  p_task_id uuid,
  p_board_id uuid,
  p_owner_id uuid,
  p_actor_id uuid,
  p_event_type text,
  p_message text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_created_at timestamptz DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_allowed_events text[] := ARRAY[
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
  ];
  v_actor_name text;
  v_actor_avatar text;
  v_msg text;
  v_meta jsonb;
  v_event_id uuid;
  v_created_at timestamptz;
BEGIN
  IF p_task_id IS NULL OR p_board_id IS NULL OR p_owner_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores obrigatórios ausentes para registro de histórico.',
      'history',
      p_task_id
    );
  END IF;

  IF p_event_type IS NULL OR NOT (p_event_type = ANY (v_allowed_events)) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Tipo de evento de histórico inválido.',
      'history',
      p_task_id
    );
  END IF;

  v_msg := pg_catalog.btrim(COALESCE(p_message, ''));
  IF v_msg = '' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Mensagem do evento de histórico é obrigatória.',
      'history',
      p_task_id
    );
  END IF;
  v_msg := pg_catalog.left(v_msg, 500);

  v_meta := COALESCE(p_metadata, '{}'::jsonb);
  IF pg_catalog.jsonb_typeof(v_meta) <> 'object' OR pg_catalog.octet_length(v_meta::text) > 4096 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Metadados do evento de histórico inválidos.',
      'history',
      p_task_id
    );
  END IF;

  SELECT s.display_name, s.avatar_url
    INTO v_actor_name, v_actor_avatar
    FROM public.internal_resolve_actor_snapshot(p_actor_id) AS s;

  v_actor_name := COALESCE(NULLIF(pg_catalog.btrim(v_actor_name), ''), 'Usuário');
  v_created_at := COALESCE(p_created_at, pg_catalog.clock_timestamp());

  INSERT INTO public.task_history_events (
    task_id,
    board_id,
    owner_id,
    actor_id,
    actor_name,
    event_type,
    message,
    metadata,
    created_at
  )
  VALUES (
    p_task_id,
    p_board_id,
    p_owner_id,
    p_actor_id,
    v_actor_name,
    p_event_type,
    v_msg,
    v_meta,
    v_created_at
  )
  RETURNING id INTO v_event_id;

  -- Impõe o limite máximo de 100 eventos mais recentes por tarefa (sem exceção para 'created').
  DELETE FROM public.task_history_events AS he
   WHERE he.id IN (
     SELECT h.id
       FROM public.task_history_events AS h
      WHERE h.task_id = p_task_id
        AND h.owner_id = p_owner_id
      ORDER BY h.created_at DESC, h.id DESC
      OFFSET 100
   );

  RETURN v_event_id;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Helpers internos de ordenação bigint esparsa para tasks (step = 65536)
--    Pré-condição obrigatória: o chamador JÁ deve deter lock na coluna (Nível 2)
--    e nas task_identities afetadas em id ASC (Nível 4).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_rebalance_column_tasks(
  p_column_id uuid,
  p_owner_id uuid,
  p_step bigint DEFAULT 65536
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH ordered AS (
    SELECT t.task_id,
           (pg_catalog.row_number() OVER (ORDER BY t.position ASC, t.task_id ASC) - 1) * p_step AS new_pos
      FROM public.tasks AS t
     WHERE t.column_id = p_column_id
       AND t.owner_id = p_owner_id
  )
  UPDATE public.tasks AS t
     SET position = o.new_pos
    FROM ordered AS o
   WHERE t.task_id = o.task_id
     AND t.owner_id = p_owner_id
     AND t.position IS DISTINCT FROM o.new_pos;
END;
$$;

-- Calcula posição esparsa para inserção em uma coluna considerando as demais tarefas
-- (excluindo p_exclude_task_id se fornecida). Assume que o chamador já detém locks.
CREATE OR REPLACE FUNCTION public.internal_compute_task_insert_position(
  p_column_id uuid,
  p_owner_id uuid,
  p_target_index integer DEFAULT NULL,
  p_exclude_task_id uuid DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_step CONSTANT bigint := 65536;
  c_max_safe CONSTANT bigint := 9223372036854700000;
  v_positions bigint[];
  v_len integer;
  v_idx integer;
  v_prev bigint;
  v_next bigint;
  v_gap bigint;
  v_candidate bigint;
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(t.position ORDER BY t.position ASC, t.task_id ASC), '{}'::bigint[])
    INTO v_positions
    FROM public.tasks AS t
   WHERE t.column_id = p_column_id
     AND t.owner_id = p_owner_id
     AND (p_exclude_task_id IS NULL OR t.task_id <> p_exclude_task_id);

  v_len := COALESCE(pg_catalog.array_length(v_positions, 1), 0);

  IF v_len = 0 THEN
    RETURN 0;
  END IF;

  IF p_target_index IS NULL OR p_target_index >= v_len THEN
    v_prev := v_positions[v_len];
    IF v_prev > c_max_safe - c_step THEN
      PERFORM public.internal_rebalance_column_tasks(p_column_id, p_owner_id, c_step);
      SELECT COALESCE(pg_catalog.max(t.position), -c_step) + c_step
        INTO v_candidate
        FROM public.tasks AS t
       WHERE t.column_id = p_column_id
         AND t.owner_id = p_owner_id
         AND (p_exclude_task_id IS NULL OR t.task_id <> p_exclude_task_id);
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
      -- Sem espaço antes de v_next (0 ou 1): rebalanceia com folga inicial
      -- reservando o slot 0 para a tarefa inserida (ou após rebalance calcula 0 vs c_step).
      WITH ordered AS (
        SELECT t.task_id,
               pg_catalog.row_number() OVER (ORDER BY t.position ASC, t.task_id ASC) * c_step AS new_pos
          FROM public.tasks AS t
         WHERE t.column_id = p_column_id
           AND t.owner_id = p_owner_id
           AND (p_exclude_task_id IS NULL OR t.task_id <> p_exclude_task_id)
      )
      UPDATE public.tasks AS t
         SET position = o.new_pos
        FROM ordered AS o
       WHERE t.task_id = o.task_id
         AND t.owner_id = p_owner_id
         AND t.position IS DISTINCT FROM o.new_pos;
      RETURN 0;
    END IF;
  END IF;

  v_prev := v_positions[v_idx];
  v_next := v_positions[v_idx + 1];
  v_gap := v_next - v_prev;

  IF v_gap >= 2 THEN
    RETURN v_prev + (v_gap / 2);
  END IF;

  -- Sem espaço entre vizinhos adjacentes: rebalanceia as demais tarefas com step 65536
  -- e posiciona exatamente no ponto médio entre v_idx e v_idx + 1.
  WITH ordered AS (
    SELECT t.task_id,
           (pg_catalog.row_number() OVER (ORDER BY t.position ASC, t.task_id ASC) - 1) * c_step AS new_pos
      FROM public.tasks AS t
     WHERE t.column_id = p_column_id
       AND t.owner_id = p_owner_id
       AND (p_exclude_task_id IS NULL OR t.task_id <> p_exclude_task_id)
  )
  UPDATE public.tasks AS t
     SET position = o.new_pos
    FROM ordered AS o
   WHERE t.task_id = o.task_id
     AND t.owner_id = p_owner_id
     AND t.position IS DISTINCT FROM o.new_pos;

  SELECT COALESCE(pg_catalog.array_agg(t.position ORDER BY t.position ASC, t.task_id ASC), '{}'::bigint[])
    INTO v_positions
    FROM public.tasks AS t
   WHERE t.column_id = p_column_id
     AND t.owner_id = p_owner_id
     AND (p_exclude_task_id IS NULL OR t.task_id <> p_exclude_task_id);

  v_prev := v_positions[v_idx];
  v_next := v_positions[v_idx + 1];
  RETURN v_prev + ((v_next - v_prev) / 2);
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Grupo A — Board RPCs
-- -----------------------------------------------------------------------------
-- Consulta o quadro pessoal do usuário autenticado (sem aceitar owner_id/board_id).
CREATE OR REPLACE FUNCTION public.board_get()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board public.boards;
BEGIN
  v_uid := public.internal_require_auth_uid();

  SELECT b.*
    INTO v_board
    FROM public.boards AS b
   WHERE b.owner_id = v_uid
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_board.id,
    'name', v_board.name,
    'version', v_board.version,
    'createdAt', v_board.created_at,
    'updatedAt', v_board.updated_at
  );
END;
$$;

-- Atualiza apenas campos permitidos do quadro (V1: nome), com controle otimista.
CREATE OR REPLACE FUNCTION public.board_update(
  p_board_id uuid,
  p_name text,
  p_expected_board_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board public.boards;
  v_name text;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_board_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificador do quadro é obrigatório.',
      'board'
    );
  END IF;

  v_name := public.internal_validate_non_empty_text(
    p_name,
    100,
    'Nome do quadro',
    'board',
    p_board_id
  );

  -- Nível 1: lock exclusivo no quadro filtrado pelo proprietário.
  v_board := public.internal_lock_board(p_board_id, v_uid);

  PERFORM public.internal_assert_expected_version(
    'board',
    v_board.id,
    p_expected_board_version,
    v_board.version
  );

  IF v_name = v_board.name THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board.version,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object(
        'id', v_board.id,
        'name', v_board.name,
        'version', v_board.version,
        'updatedAt', v_board.updated_at
      )
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_board.updated_at);

  UPDATE public.boards AS b
     SET name = v_name,
         version = v_board.version + 1,
         updated_at = v_now
   WHERE b.id = v_board.id
     AND b.owner_id = v_uid
  RETURNING b.* INTO v_board;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board.version,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::uuid[],
    '{}'::uuid[],
    '{}'::uuid[],
    pg_catalog.jsonb_build_object(
      'id', v_board.id,
      'name', v_board.name,
      'version', v_board.version,
      'updatedAt', v_board.updated_at
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Privilégios explícitos (internas fechadas; RPCs públicas apenas authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_validate_patch_keys(jsonb, text[], text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_rebalance_column_tasks(uuid, uuid, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_compute_task_insert_position(uuid, uuid, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.board_get() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.board_update(uuid, text, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_validate_patch_keys(jsonb, text[], text, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_rebalance_column_tasks(uuid, uuid, bigint) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_compute_task_insert_position(uuid, uuid, integer, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.board_get() FROM anon;
    REVOKE ALL ON FUNCTION public.board_update(uuid, text, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_validate_patch_keys(jsonb, text[], text, uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_rebalance_column_tasks(uuid, uuid, bigint) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_compute_task_insert_position(uuid, uuid, integer, uuid) FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.board_get() TO authenticated;
    GRANT EXECUTE ON FUNCTION public.board_update(uuid, text, integer) TO authenticated;
  END IF;
END;
$$;
