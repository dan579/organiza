-- =============================================================================
-- A06.4.3.3.1 — Correção complementar: tag_ids em task_create/task_update,
-- task_duplicate com tags e checklist, revisão de idempotência de tag_create
-- e obrigatoriedade de p_expected_*_version nas RPCs mutáveis.
--
-- Preserva integralmente as 15 migrations anteriores, RLS, privilégios mínimos,
-- SECURITY DEFINER, search_path = '' e hierarquia global de locks (0->1->2->3->4->5).
--
-- Decisões arquiteturais registradas:
-- 1) internal_assert_expected_version passa a rejeitar NULL com ORG03
--    (validation_failed), impedindo que a omissão de p_expected_*_version ignore
--    silenciosamente o controle otimista de concorrência.
-- 2) tag_create mantém idempotência por p_tag_id (quando normalized_name coincide)
--    e rejeita explicitamente com ORG03 nomes duplicados com p_tag_id diferente
--    (bem como reutilização de p_tag_id para nome divergente), preservando UX
--    explícita, integridade de cor/nome e coerência de UUID no cliente.
-- 3) task_create recebe p_tag_ids uuid[] DEFAULT NULL (remove overload de 8 args).
--    task_update aceita 'tag_ids' (array de UUIDs) no p_patch (rejeita null e 'tags').
-- 4) task_duplicate copia task_tags e checklist_items (novos UUIDs, completed=false,
--    posições 1024*n), preservando a não cópia de task_comments e task_history_events.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Controle otimista estrito: rejeita versão esperada nula ou < 1
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_assert_expected_version(
  p_entity text,
  p_entity_id uuid,
  p_expected_version integer,
  p_actual_version integer
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_expected_version IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada é obrigatória para controle otimista de concorrência.',
      p_entity,
      p_entity_id
    );
  END IF;

  IF p_expected_version < 1 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada deve ser um inteiro maior ou igual a 1.',
      p_entity,
      p_entity_id
    );
  END IF;

  IF p_actual_version IS DISTINCT FROM p_expected_version THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'Este registro foi alterado por outra operação. Recarregue antes de salvar.',
      p_entity,
      p_entity_id,
      p_expected_version,
      p_actual_version
    );
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Delegações internas: eliminar passagem de NULL para column_reorder/task_move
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
  v_neighbor_version integer;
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

  SELECT c.version
    INTO v_neighbor_version
    FROM public.columns AS c
   WHERE c.id = v_neighbor_id
     AND c.board_id = v_board.id
     AND c.owner_id = v_uid;

  -- Reutiliza column_reorder na mesma transação passando a versão já travada do vizinho.
  RETURN public.column_reorder(
    p_board_id,
    p_column_id,
    v_neighbor_id,
    p_expected_board_version,
    p_expected_column_version,
    v_neighbor_version
  );
END;
$$;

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

  -- Reordenação ocorre na mesma coluna: propaga p_expected_column_version para origem e destino.
  RETURN public.task_move(
    p_task_id,
    p_column_id,
    p_target_index,
    p_expected_task_version,
    p_expected_column_version,
    p_expected_column_version
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. tag_create — idempotência estrita por p_tag_id + normalized_name
--    - Mesmo p_tag_id + mesmo owner + mesmo normalized_name => noop
--    - Mesmo p_tag_id + mesmo owner + normalized_name diferente => ORG03
--    - Mesmo p_tag_id + outro owner => ORG03 (sem vazamento)
--    - p_tag_id novo + normalized_name já existente para owner => ORG03
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tag_create(
  p_tag_id uuid,
  p_name text,
  p_color text DEFAULT '#64748B'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_max_tags CONSTANT integer := 200;
  v_uid uuid;
  v_name text;
  v_norm text;
  v_color text;
  v_existing public.tags;
  v_board public.boards;
  v_has_board boolean := false;
  v_tag_count integer;
  v_new_tag public.tags;
  v_now timestamptz;
  v_board_version integer := NULL;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_tag_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificador da etiqueta é obrigatório.',
      'tag'
    );
  END IF;

  v_name := public.internal_validate_non_empty_text(
    p_name,
    40,
    'Nome da etiqueta',
    'tag',
    p_tag_id
  );
  v_norm := pg_catalog.lower(v_name);

  IF p_color IS NULL THEN
    v_color := '#64748B';
  ELSE
    v_color := public.internal_validate_hex_color(p_color, 'tag', p_tag_id);
  END IF;

  -- Nível 0: serializa verificação da cota global e unicidade por usuário
  PERFORM pg_catalog.pg_advisory_xact_lock(public.internal_tag_limit_lock_key(v_uid));

  -- Nível 1: trava quadro do usuário se existir (para atualizar board.version)
  SELECT b.*
    INTO v_board
    FROM public.boards AS b
   WHERE b.owner_id = v_uid
   FOR UPDATE;

  IF FOUND THEN
    v_has_board := true;
    v_board_version := v_board.version;
  END IF;

  -- Idempotência por p_tag_id alinhada a normalized_name / proteção contra colisão cruzada
  SELECT tg.*
    INTO v_existing
    FROM public.tags AS tg
   WHERE tg.id = p_tag_id;

  IF FOUND THEN
    IF v_existing.owner_id = v_uid THEN
      IF v_existing.normalized_name = v_norm THEN
        RETURN public.internal_build_mutation_result(
          'noop',
          v_board_version,
          '{}'::jsonb,
          '{}'::jsonb,
          pg_catalog.jsonb_build_object(v_existing.id::text, v_existing.version),
          '{}'::jsonb,
          '{}'::uuid[],
          '{}'::uuid[],
          '{}'::uuid[],
          pg_catalog.jsonb_build_object(
            'id', v_existing.id,
            'name', v_existing.name,
            'normalizedName', v_existing.normalized_name,
            'color', v_existing.color,
            'version', v_existing.version
          )
        );
      ELSE
        PERFORM public.internal_raise_error(
          'validation_failed',
          'Identificador da etiqueta já está associado a outro nome.',
          'tag',
          p_tag_id
        );
      END IF;
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar a etiqueta com este identificador.',
        'tag'
      );
    END IF;
  END IF;

  -- Unicidade case-insensitive por usuário (rejeição explícita para manter UX e UUID coerentes)
  IF EXISTS (
    SELECT 1
      FROM public.tags AS tg
     WHERE tg.owner_id = v_uid
       AND tg.normalized_name = v_norm
  ) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Já existe uma etiqueta com este nome.',
      'tag',
      p_tag_id
    );
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_tag_count
    FROM public.tags AS tg
   WHERE tg.owner_id = v_uid;

  IF v_tag_count >= c_max_tags THEN
    PERFORM public.internal_raise_error(
      'limit_exceeded',
      'Limite máximo de ' || c_max_tags || ' etiquetas por usuário atingido.',
      'tag',
      p_tag_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_has_board THEN
    v_now := GREATEST(v_now, v_board.updated_at);
  END IF;

  INSERT INTO public.tags (
    id,
    owner_id,
    name,
    color,
    version,
    created_at,
    updated_at
  )
  VALUES (
    p_tag_id,
    v_uid,
    v_name,
    v_color,
    1,
    v_now,
    v_now
  )
  RETURNING * INTO v_new_tag;

  IF v_has_board THEN
    UPDATE public.boards AS b
       SET version = v_board.version + 1,
           updated_at = v_now
     WHERE b.id = v_board.id
       AND b.owner_id = v_uid
    RETURNING b.version INTO v_board_version;
  END IF;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_new_tag.id::text, v_new_tag.version),
    '{}'::jsonb,
    '{}'::uuid[],
    '{}'::uuid[],
    ARRAY[v_new_tag.id],
    pg_catalog.jsonb_build_object(
      'id', v_new_tag.id,
      'name', v_new_tag.name,
      'normalizedName', v_new_tag.normalized_name,
      'color', v_new_tag.color,
      'version', v_new_tag.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. task_create com p_tag_ids uuid[] DEFAULT NULL (remove overload de 8 args)
--    Hierarquia de locks: 0 -> 1 (board SHARE) -> 2 (column) -> 3 (tags) -> 4 (tasks)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.task_create(uuid, uuid, uuid, text, text, text, date, integer);

CREATE OR REPLACE FUNCTION public.task_create(
  p_board_id uuid,
  p_column_id uuid,
  p_task_id uuid,
  p_title text,
  p_description text DEFAULT '',
  p_priority text DEFAULT 'media',
  p_due_date date DEFAULT NULL,
  p_expected_column_version integer DEFAULT NULL,
  p_tag_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_step CONSTANT bigint := 65536;
  c_max_safe CONSTANT bigint := 9223372036854700000;
  c_max_tags CONSTANT integer := 200;
  v_uid uuid;
  v_board_version integer;
  v_col public.columns;
  v_title text;
  v_desc text;
  v_priority text;
  v_tag_ids uuid[] := '{}'::uuid[];
  v_locked_tag_count integer := 0;
  v_tag_versions jsonb := '{}'::jsonb;
  v_existing_ti public.task_identities;
  v_existing_task public.tasks;
  v_existing_tags uuid[] := '{}'::uuid[];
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

  IF p_expected_column_version IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada da coluna é obrigatória para controle otimista de concorrência.',
      'column',
      p_column_id
    );
  END IF;

  IF p_expected_column_version < 1 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada deve ser um inteiro maior ou igual a 1.',
      'column',
      p_column_id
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

  -- Validação e deduplicação determinística de p_tag_ids
  IF p_tag_ids IS NOT NULL AND COALESCE(pg_catalog.array_length(p_tag_ids, 1), 0) > 0 THEN
    IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_tag_ids) AS x WHERE x IS NULL) THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'A lista de etiquetas contém um identificador nulo.',
        'task',
        p_task_id
      );
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
      INTO v_tag_ids
      FROM pg_catalog.unnest(p_tag_ids) AS x;

    IF COALESCE(pg_catalog.array_length(v_tag_ids, 1), 0) > c_max_tags THEN
      PERFORM public.internal_raise_error(
        'limit_exceeded',
        'Limite máximo de ' || c_max_tags || ' etiquetas por tarefa excedido.',
        'task',
        p_task_id
      );
    END IF;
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

  -- Idempotência / proteção contra colisão cruzada de UUID (antes de checar versão atual da coluna)
  SELECT ti.*
    INTO v_existing_ti
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id;

  IF FOUND THEN
    IF v_existing_ti.owner_id = v_uid AND v_existing_ti.board_id = p_board_id THEN
      SELECT t.* INTO v_existing_task FROM public.tasks AS t WHERE t.task_id = p_task_id;
      SELECT COALESCE(pg_catalog.array_agg(tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
        INTO v_existing_tags
        FROM public.task_tags AS tt
       WHERE tt.task_id = p_task_id
         AND tt.owner_id = v_uid;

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
          'position', CASE WHEN v_existing_task.position IS NOT NULL THEN v_existing_task.position::text ELSE NULL END,
          'tagIds', pg_catalog.to_jsonb(v_existing_tags)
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

  -- Controle otimista da coluna para criação efetiva
  PERFORM public.internal_assert_expected_version('column', v_col.id, p_expected_column_version, v_col.version);

  -- Nível 3: trava todas as tags solicitadas em id ASC e valida propriedade
  IF COALESCE(pg_catalog.array_length(v_tag_ids, 1), 0) > 0 THEN
    SELECT pg_catalog.count(*)::integer,
           COALESCE(pg_catalog.jsonb_object_agg(tg.id::text, tg.version), '{}'::jsonb)
      INTO v_locked_tag_count, v_tag_versions
      FROM public.internal_lock_tags(v_tag_ids, v_uid) AS tg;

    IF v_locked_tag_count <> pg_catalog.array_length(v_tag_ids, 1) THEN
      PERFORM public.internal_raise_error(
        'not_found',
        'Uma ou mais etiquetas não foram encontradas.',
        'tag'
      );
    END IF;
  END IF;

  -- Nível 4: verifica se precisa rebalancear por proximidade do teto bigint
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
    id, board_id, owner_id, status, version, created_at, updated_at
  )
  VALUES (
    p_task_id, p_board_id, v_uid, 'active', 1, v_now, v_now
  );

  INSERT INTO public.tasks (
    task_id, board_id, owner_id, status, column_id, position,
    title, description, priority, due_date, completed_at, updated_at
  )
  VALUES (
    p_task_id, p_board_id, v_uid, 'active', v_col.id, v_pos,
    v_title, v_desc, v_priority, p_due_date, v_completed_at, v_now
  );

  IF COALESCE(pg_catalog.array_length(v_tag_ids, 1), 0) > 0 THEN
    INSERT INTO public.task_tags (task_id, tag_id, owner_id, created_at)
    SELECT p_task_id, tid, v_uid, v_now
      FROM pg_catalog.unnest(v_tag_ids) AS tid;
  END IF;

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
    CASE
      WHEN COALESCE(pg_catalog.array_length(v_tag_ids, 1), 0) > 0 THEN
        pg_catalog.jsonb_build_object('columnId', v_col.id, 'tagIds', pg_catalog.to_jsonb(v_tag_ids))
      ELSE
        pg_catalog.jsonb_build_object('columnId', v_col.id)
    END,
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_col.id::text, v_col.version),
    pg_catalog.jsonb_build_object(p_task_id::text, 1),
    v_tag_versions,
    '{}'::jsonb,
    ARRAY[v_col.id],
    ARRAY[p_task_id],
    v_tag_ids,
    pg_catalog.jsonb_build_object(
      'id', p_task_id,
      'columnId', v_col.id,
      'position', v_pos::text,
      'title', v_title,
      'description', v_desc,
      'priority', v_priority,
      'dueDate', p_due_date,
      'completedAt', v_completed_at,
      'tagIds', pg_catalog.to_jsonb(v_tag_ids),
      'version', 1
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. task_update com suporte atômico a 'tag_ids' em p_patch
--    Hierarquia de locks: 0 -> 1 (board SHARE) -> 3 (tags) -> 4 (task_identity)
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
  c_max_tags CONSTANT integer := 200;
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
  v_tag_ids_provided boolean := false;
  v_raw_tag_elem jsonb;
  v_raw_tag_str text;
  v_requested_tag_ids uuid[] := '{}'::uuid[];
  v_existing_tag_ids uuid[] := '{}'::uuid[];
  v_lock_tag_ids uuid[] := '{}'::uuid[];
  v_found_requested_tags integer := 0;
  v_tags_to_add uuid[] := '{}'::uuid[];
  v_tags_to_remove uuid[] := '{}'::uuid[];
  v_affected_tags uuid[] := '{}'::uuid[];
  v_tag_versions jsonb := '{}'::jsonb;
  v_final_tag_ids uuid[] := '{}'::uuid[];
  v_changed_title boolean := false;
  v_changed_desc boolean := false;
  v_changed_priority boolean := false;
  v_changed_due boolean := false;
  v_changed_tags boolean := false;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da tarefa é obrigatório.', 'task');
  END IF;

  -- Aceita apenas title, description, priority, dueDate e tag_ids (UUIDs)
  PERFORM public.internal_validate_patch_keys(
    p_patch,
    ARRAY['title', 'description', 'priority', 'dueDate', 'tag_ids'],
    'task',
    p_task_id
  );

  IF p_patch ? 'tag_ids' THEN
    v_tag_ids_provided := true;
    IF pg_catalog.jsonb_typeof(p_patch -> 'tag_ids') <> 'array' THEN
      PERFORM public.internal_raise_error(
        'validation_failed',
        'O campo tag_ids deve ser um array de UUIDs.',
        'task',
        p_task_id
      );
    END IF;

    IF pg_catalog.jsonb_array_length(p_patch -> 'tag_ids') > c_max_tags THEN
      PERFORM public.internal_raise_error(
        'limit_exceeded',
        'Limite máximo de ' || c_max_tags || ' etiquetas por tarefa excedido.',
        'task',
        p_task_id
      );
    END IF;

    FOR v_raw_tag_elem IN SELECT pg_catalog.jsonb_array_elements(p_patch -> 'tag_ids')
    LOOP
      IF pg_catalog.jsonb_typeof(v_raw_tag_elem) <> 'string' THEN
        PERFORM public.internal_raise_error(
          'validation_failed',
          'Cada item de tag_ids deve ser um UUID válido.',
          'task',
          p_task_id
        );
      END IF;
      v_raw_tag_str := pg_catalog.btrim(v_raw_tag_elem #>> '{}');
      IF v_raw_tag_str !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        PERFORM public.internal_raise_error(
          'validation_failed',
          'Cada item de tag_ids deve ser um UUID válido.',
          'task',
          p_task_id
        );
      END IF;
      v_requested_tag_ids := pg_catalog.array_append(v_requested_tag_ids, v_raw_tag_str::uuid);
    END LOOP;

    IF COALESCE(pg_catalog.array_length(v_requested_tag_ids, 1), 0) > 0 THEN
      SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
        INTO v_requested_tag_ids
        FROM pg_catalog.unnest(v_requested_tag_ids) AS x;
    END IF;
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

  -- Nível 3: trava união de tags atuais + solicitadas em id ASC ANTES de Nível 4
  IF v_tag_ids_provided THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
      INTO v_lock_tag_ids
      FROM (
        SELECT tt.tag_id AS x
          FROM public.task_tags AS tt
         WHERE tt.task_id = p_task_id
           AND tt.owner_id = v_uid
        UNION
        SELECT u.x
          FROM pg_catalog.unnest(v_requested_tag_ids) AS u(x)
      ) AS all_t;

    IF COALESCE(pg_catalog.array_length(v_lock_tag_ids, 1), 0) > 0 THEN
      PERFORM 1 FROM public.internal_lock_tags(v_lock_tag_ids, v_uid);
    END IF;

    IF COALESCE(pg_catalog.array_length(v_requested_tag_ids, 1), 0) > 0 THEN
      SELECT pg_catalog.count(*)::integer
        INTO v_found_requested_tags
        FROM public.tags AS tg
       WHERE tg.id = ANY (v_requested_tag_ids)
         AND tg.owner_id = v_uid;

      IF v_found_requested_tags <> pg_catalog.array_length(v_requested_tag_ids, 1) THEN
        PERFORM public.internal_raise_error(
          'not_found',
          'Uma ou mais etiquetas não foram encontradas.',
          'tag'
        );
      END IF;
    END IF;
  END IF;

  -- Nível 4: lock da identidade da tarefa (lock-then-recheck)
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
      'Restaure a tarefa arquivada antes de editá-la.',
      'task',
      p_task_id
    );
  END IF;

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

  -- Re-lê tags atuais sob lock Nível 4 (lock-then-recheck)
  SELECT COALESCE(pg_catalog.array_agg(tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_existing_tag_ids
    FROM public.task_tags AS tt
   WHERE tt.task_id = p_task_id
     AND tt.owner_id = v_uid;

  IF v_tag_ids_provided THEN
    SELECT COALESCE(pg_catalog.array_agg(x ORDER BY x ASC), '{}'::uuid[])
      INTO v_tags_to_add
      FROM (
        SELECT x FROM pg_catalog.unnest(v_requested_tag_ids) AS x
        EXCEPT
        SELECT x FROM pg_catalog.unnest(v_existing_tag_ids) AS x
      ) AS d_add;

    SELECT COALESCE(pg_catalog.array_agg(x ORDER BY x ASC), '{}'::uuid[])
      INTO v_tags_to_remove
      FROM (
        SELECT x FROM pg_catalog.unnest(v_existing_tag_ids) AS x
        EXCEPT
        SELECT x FROM pg_catalog.unnest(v_requested_tag_ids) AS x
      ) AS d_rem;

    v_changed_tags := (
      COALESCE(pg_catalog.array_length(v_tags_to_add, 1), 0) > 0
      OR COALESCE(pg_catalog.array_length(v_tags_to_remove, 1), 0) > 0
    );
    v_final_tag_ids := v_requested_tag_ids;
  ELSE
    v_final_tag_ids := v_existing_tag_ids;
  END IF;

  IF NOT (v_changed_title OR v_changed_desc OR v_changed_priority OR v_changed_due OR v_changed_tags) THEN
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
        'tagIds', pg_catalog.to_jsonb(v_final_tag_ids),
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

  IF v_changed_tags THEN
    IF COALESCE(pg_catalog.array_length(v_tags_to_remove, 1), 0) > 0 THEN
      DELETE FROM public.task_tags AS tt
       WHERE tt.task_id = p_task_id
         AND tt.owner_id = v_uid
         AND tt.tag_id = ANY (v_tags_to_remove);
    END IF;

    IF COALESCE(pg_catalog.array_length(v_tags_to_add, 1), 0) > 0 THEN
      INSERT INTO public.task_tags (task_id, tag_id, owner_id, created_at)
      SELECT p_task_id, tid, v_uid, v_now
        FROM pg_catalog.unnest(v_tags_to_add) AS tid;
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
      INTO v_affected_tags
      FROM pg_catalog.unnest(v_tags_to_add || v_tags_to_remove) AS x;

    SELECT COALESCE(pg_catalog.jsonb_object_agg(tg.id::text, tg.version), '{}'::jsonb)
      INTO v_tag_versions
      FROM public.tags AS tg
     WHERE tg.id = ANY (v_affected_tags)
       AND tg.owner_id = v_uid;
  END IF;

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

  IF v_changed_tags THEN
    PERFORM public.internal_append_history_event(
      p_task_id, v_board_id, v_uid, v_uid, 'tags_changed',
      'Etiquetas da tarefa atualizadas.',
      pg_catalog.jsonb_build_object(
        'action', 'synced',
        'addedTagIds', pg_catalog.to_jsonb(v_tags_to_add),
        'removedTagIds', pg_catalog.to_jsonb(v_tags_to_remove)
      ),
      v_now
    );
  END IF;

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    v_tag_versions,
    '{}'::jsonb,
    '{}'::uuid[],
    ARRAY[v_ti.id],
    v_affected_tags,
    pg_catalog.jsonb_build_object(
      'id', v_ti.id,
      'title', v_next_title,
      'description', v_next_desc,
      'priority', v_next_priority,
      'dueDate', v_next_due,
      'tagIds', pg_catalog.to_jsonb(v_final_tag_ids),
      'version', v_ti.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. task_duplicate — copia tags e checklist (novos UUIDs, completed = false)
--    NÃO copia comentários nem histórico anterior.
--    Hierarquia de locks: 0 -> 1 -> 2 -> 3 (tags) -> 4 (tasks) -> 5 (checklist)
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
  c_chk_step CONSTANT bigint := 1024;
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
  v_source_tag_ids uuid[] := '{}'::uuid[];
  v_final_tag_ids uuid[] := '{}'::uuid[];
  v_tag_versions jsonb := '{}'::jsonb;
  v_source_chk_ids uuid[] := '{}'::uuid[];
  v_chk_rec record;
  v_new_chk_id uuid;
  v_chk_idx bigint := 0;
  v_copied_chk_ids uuid[] := '{}'::uuid[];
  v_chk_versions jsonb := '{}'::jsonb;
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

  IF p_expected_task_version IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada da tarefa de origem é obrigatória para controle otimista de concorrência.',
      'task',
      p_source_task_id
    );
  END IF;

  IF p_expected_task_version < 1 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada deve ser um inteiro maior ou igual a 1.',
      'task',
      p_source_task_id
    );
  END IF;

  IF p_expected_column_version IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada da coluna de destino é obrigatória para controle otimista de concorrência.',
      'column',
      p_target_column_id
    );
  END IF;

  IF p_expected_column_version < 1 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada deve ser um inteiro maior ou igual a 1.',
      'column',
      p_target_column_id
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

  -- Idempotência / proteção contra colisão cruzada de UUID (permite retry seguro)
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

  -- Nível 3: pré-lê e trava tags vinculadas à tarefa de origem ANTES de Nível 4
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_source_tag_ids
    FROM public.task_tags AS tt
   WHERE tt.task_id = p_source_task_id
     AND tt.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_source_tag_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_tags(v_source_tag_ids, v_uid);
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

  -- Re-lê tags efetivamente existentes sob locks Nível 3 + 4 (seguro contra tag_delete concorrente)
  SELECT COALESCE(pg_catalog.array_agg(tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_final_tag_ids
    FROM public.task_tags AS tt
    JOIN public.tags AS tg
      ON tg.id = tt.tag_id
     AND tg.owner_id = v_uid
   WHERE tt.task_id = p_source_task_id
     AND tt.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_final_tag_ids, 1), 0) > 0 THEN
    SELECT COALESCE(pg_catalog.jsonb_object_agg(tg.id::text, tg.version), '{}'::jsonb)
      INTO v_tag_versions
      FROM public.tags AS tg
     WHERE tg.id = ANY (v_final_tag_ids)
       AND tg.owner_id = v_uid;
  END IF;

  -- Nível 5: trava checklist da origem em id ASC
  SELECT COALESCE(pg_catalog.array_agg(ci.id ORDER BY ci.id ASC), '{}'::uuid[])
    INTO v_source_chk_ids
    FROM public.checklist_items AS ci
   WHERE ci.task_id = p_source_task_id
     AND ci.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_source_chk_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_checklist_items(v_source_chk_ids, v_uid);
  END IF;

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

  -- Copia associações de tags (sem alterar as tags globais)
  IF COALESCE(pg_catalog.array_length(v_final_tag_ids, 1), 0) > 0 THEN
    INSERT INTO public.task_tags (task_id, tag_id, owner_id, created_at)
    SELECT p_new_task_id, tid, v_uid, v_now
      FROM pg_catalog.unnest(v_final_tag_ids) AS tid;
  END IF;

  -- Copia itens de checklist com novos UUIDs, completed = false e posições 1024*n
  FOR v_chk_rec IN
    SELECT ci.text
      FROM public.checklist_items AS ci
     WHERE ci.task_id = p_source_task_id
       AND ci.owner_id = v_uid
     ORDER BY ci.position ASC, ci.id ASC
  LOOP
    v_chk_idx := v_chk_idx + 1;
    v_new_chk_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.checklist_items (
      id, task_id, owner_id, text, completed, position, version, created_at, updated_at
    )
    VALUES (
      v_new_chk_id, p_new_task_id, v_uid, v_chk_rec.text, false,
      v_chk_idx * c_chk_step, 1, v_now, v_now
    );

    v_copied_chk_ids := pg_catalog.array_append(v_copied_chk_ids, v_new_chk_id);
    v_chk_versions := v_chk_versions || pg_catalog.jsonb_build_object(v_new_chk_id::text, 1);
  END LOOP;

  UPDATE public.columns AS c
     SET version = c.version + 1,
         updated_at = v_now
   WHERE c.id = v_target_col.id
     AND c.owner_id = v_uid
  RETURNING c.* INTO v_target_col;

  -- NÃO copia comentários nem histórico anterior: apenas evento 'created' fresco
  PERFORM public.internal_append_history_event(
    p_new_task_id,
    v_board_id,
    v_uid,
    v_uid,
    'created',
    'Duplicada a partir de "' || v_source_task.title || '".',
    pg_catalog.jsonb_build_object(
      'sourceTaskId', p_source_task_id,
      'columnId', v_target_col.id,
      'copiedTagCount', COALESCE(pg_catalog.array_length(v_final_tag_ids, 1), 0),
      'copiedChecklistCount', COALESCE(pg_catalog.array_length(v_copied_chk_ids, 1), 0)
    ),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    pg_catalog.jsonb_build_object(v_target_col.id::text, v_target_col.version),
    pg_catalog.jsonb_build_object(p_new_task_id::text, 1),
    v_tag_versions,
    v_chk_versions,
    ARRAY[v_target_col.id],
    ARRAY[p_new_task_id],
    v_final_tag_ids,
    pg_catalog.jsonb_build_object(
      'id', p_new_task_id,
      'sourceTaskId', p_source_task_id,
      'columnId', v_target_col.id,
      'position', v_pos::text,
      'title', v_new_title,
      'completedAt', v_completed_at,
      'tagIds', pg_catalog.to_jsonb(v_final_tag_ids),
      'copiedChecklistItemIds', pg_catalog.to_jsonb(v_copied_chk_ids),
      'copiedTagCount', COALESCE(pg_catalog.array_length(v_final_tag_ids, 1), 0),
      'copiedChecklistCount', COALESCE(pg_catalog.array_length(v_copied_chk_ids, 1), 0),
      'version', 1
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Privilégios explícitos (internas fechadas; RPCs públicas somente authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_assert_expected_version(text, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.column_move_step(uuid, uuid, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_reorder(uuid, uuid, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tag_create(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_create(uuid, uuid, uuid, text, text, text, date, integer, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_update(uuid, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_assert_expected_version(text, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.column_move_step(uuid, uuid, integer, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_reorder(uuid, uuid, integer, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.tag_create(uuid, text, text) FROM anon;
    REVOKE ALL ON FUNCTION public.task_create(uuid, uuid, uuid, text, text, text, date, integer, uuid[]) FROM anon;
    REVOKE ALL ON FUNCTION public.task_update(uuid, jsonb, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_assert_expected_version(text, uuid, integer, integer) FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.column_move_step(uuid, uuid, integer, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_reorder(uuid, uuid, integer, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.tag_create(uuid, text, text) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_create(uuid, uuid, uuid, text, text, text, date, integer, uuid[]) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_update(uuid, jsonb, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) TO authenticated;
  END IF;
END;
$$;
