-- =============================================================================
-- A06.4.3.3.2 — Correção de concorrência (lock-then-recheck de etiquetas)
-- Funções alteradas: public.task_update e public.task_duplicate
--
-- Objetivo:
--   Garantir que nenhuma operação utilize associações de etiquetas (task_tags)
--   que não tenham sido contempladas na aquisição dos locks de Nível 3 (tags)
--   antes da aquisição do lock de Nível 4 (task_identities).
--
-- Hierarquia global preservada:
--   0 (advisory) -> 1 (boards) -> 2 (columns) -> 3 (tags) -> 4 (task_identities)
--   -> 5 (checklist_items) -> 6 (task_comments)
--
-- Estratégia de conflito:
--   Divergência detectada na revalidação após Nível 4 interrompe a transação
--   com SQLSTATE ORG01 (version_conflict), garantindo rollback integral para
--   nova tentativa do cliente. Nenhuma tabela, política RLS, assinatura ou
--   privilégio é ampliado.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. public.task_update — lock-then-recheck estrito de task_tags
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
  v_initial_task_tag_ids uuid[] := '{}'::uuid[];
  v_lock_tag_ids uuid[] := '{}'::uuid[];
  v_locked_tag_ids uuid[] := '{}'::uuid[];
  v_existing_tag_ids uuid[] := '{}'::uuid[];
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

  -- Nível 3: consulta associações iniciais, trava união em id ASC e registra conjunto efetivamente bloqueado
  IF v_tag_ids_provided THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
      INTO v_initial_task_tag_ids
      FROM public.task_tags AS tt
     WHERE tt.task_id = p_task_id
       AND tt.owner_id = v_uid;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x ORDER BY x ASC), '{}'::uuid[])
      INTO v_lock_tag_ids
      FROM (
        SELECT x FROM pg_catalog.unnest(v_initial_task_tag_ids) AS x
        UNION
        SELECT x FROM pg_catalog.unnest(v_requested_tag_ids) AS x
      ) AS all_t;

    IF COALESCE(pg_catalog.array_length(v_lock_tag_ids, 1), 0) > 0 THEN
      SELECT COALESCE(pg_catalog.array_agg(tg.id ORDER BY tg.id ASC), '{}'::uuid[])
        INTO v_locked_tag_ids
        FROM public.internal_lock_tags(v_lock_tag_ids, v_uid) AS tg;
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

  -- Revalidação de associações de etiquetas sob lock de Nível 4 (sem adquirir Nível 3 depois de Nível 4)
  SELECT COALESCE(pg_catalog.array_agg(tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_existing_tag_ids
    FROM public.task_tags AS tt
   WHERE tt.task_id = p_task_id
     AND tt.owner_id = v_uid;

  IF v_tag_ids_provided THEN
    IF NOT (v_existing_tag_ids <@ v_locked_tag_ids)
       OR v_existing_tag_ids IS DISTINCT FROM v_initial_task_tag_ids THEN
      PERFORM public.internal_raise_error(
        'version_conflict',
        'As etiquetas da tarefa foram alteradas por outra operação. Tente novamente.',
        'task',
        p_task_id
      );
    END IF;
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
-- 2. public.task_duplicate — lock-then-recheck estrito de task_tags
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
  v_locked_tag_ids uuid[] := '{}'::uuid[];
  v_raw_final_tag_ids uuid[] := '{}'::uuid[];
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

  -- Nível 3: pré-lê tags vinculadas à origem, trava em id ASC e registra conjunto efetivamente bloqueado
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_source_tag_ids
    FROM public.task_tags AS tt
   WHERE tt.task_id = p_source_task_id
     AND tt.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_source_tag_ids, 1), 0) > 0 THEN
    SELECT COALESCE(pg_catalog.array_agg(tg.id ORDER BY tg.id ASC), '{}'::uuid[])
      INTO v_locked_tag_ids
      FROM public.internal_lock_tags(v_source_tag_ids, v_uid) AS tg;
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

  -- Revalidação estrita das associações de tags sob lock de Nível 4 (sem adquirir Nível 3 depois de Nível 4)
  SELECT COALESCE(pg_catalog.array_agg(tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_raw_final_tag_ids
    FROM public.task_tags AS tt
   WHERE tt.task_id = p_source_task_id
     AND tt.owner_id = v_uid;

  SELECT COALESCE(pg_catalog.array_agg(tt.tag_id ORDER BY tt.tag_id ASC), '{}'::uuid[])
    INTO v_final_tag_ids
    FROM public.task_tags AS tt
    JOIN public.tags AS tg
      ON tg.id = tt.tag_id
     AND tg.owner_id = v_uid
   WHERE tt.task_id = p_source_task_id
     AND tt.owner_id = v_uid;

  IF NOT (v_raw_final_tag_ids <@ v_locked_tag_ids)
     OR v_raw_final_tag_ids IS DISTINCT FROM v_locked_tag_ids
     OR v_final_tag_ids IS DISTINCT FROM v_locked_tag_ids THEN
    PERFORM public.internal_raise_error(
      'version_conflict',
      'As etiquetas da tarefa de origem foram alteradas por outra operação. Tente novamente.',
      'task',
      p_source_task_id
    );
  END IF;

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
-- 3. Reafirmação de privilégios mínimos (sem ampliação)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.task_update(uuid, jsonb, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.task_update(uuid, jsonb, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.task_update(uuid, jsonb, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.task_duplicate(uuid, uuid, uuid, integer, integer) TO authenticated;
  END IF;
END;
$$;
