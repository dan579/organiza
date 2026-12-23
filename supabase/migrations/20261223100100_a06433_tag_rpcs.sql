-- =============================================================================
-- A06.4.3.3 — Tags RPCs (catálogo global por usuário + associações task_tags)
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1, A06.4.3.2
-- Hierarquia de locks:
--   Nível 0: acct_lifecycle (shared) + tag_limit (exclusivo em tag_create)
--   Nível 1: boards (FOR UPDATE em tag_create/update/delete se houver quadro;
--            FOR SHARE em tag_attach_to_task/tag_detach_from_task)
--   Nível 3: tags (id ASC FOR UPDATE)
--   Nível 4: task_identities (id ASC FOR UPDATE)
-- Regras de tarefas arquivadas (A06.3.2):
--   - tag_attach_to_task / tag_detach_from_task bloqueiam tarefas arquivadas.
--   - tag_update (rename) e tag_delete propagam globalmente inclusive em arquivadas.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. tag_create (cota global de 200 etiquetas por usuário)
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

  -- Nível 0: serializa verificação da cota global de etiquetas do usuário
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

  -- Idempotência / proteção contra colisão cruzada de UUID
  SELECT tg.*
    INTO v_existing
    FROM public.tags AS tg
   WHERE tg.id = p_tag_id;

  IF FOUND THEN
    IF v_existing.owner_id = v_uid THEN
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
          'color', v_existing.color,
          'version', v_existing.version
        )
      );
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar a etiqueta com este identificador.',
        'tag'
      );
    END IF;
  END IF;

  -- Unicidade case-insensitive por usuário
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
      'color', v_new_tag.color,
      'version', v_new_tag.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. tag_update (propaga rename globalmente, inclusive para tarefas arquivadas)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tag_update(
  p_tag_id uuid,
  p_name text DEFAULT NULL,
  p_color text DEFAULT NULL,
  p_expected_tag_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board public.boards;
  v_has_board boolean := false;
  v_board_version integer := NULL;
  v_tag public.tags;
  v_prev_name text;
  v_next_name text;
  v_next_norm text;
  v_next_color text;
  v_name_changed boolean;
  v_color_changed boolean;
  v_task_ids uuid[] := '{}'::uuid[];
  v_rec record;
  v_now timestamptz;
  v_task_versions jsonb := '{}'::jsonb;
  v_affected_tasks uuid[] := '{}'::uuid[];
  v_new_task_ver integer;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_tag_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da etiqueta é obrigatório.', 'tag');
  END IF;

  IF p_name IS NULL AND p_color IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Informe ao menos nome ou cor para atualizar a etiqueta.',
      'tag',
      p_tag_id
    );
  END IF;

  -- Nível 1: board FOR UPDATE (se existir)
  SELECT b.*
    INTO v_board
    FROM public.boards AS b
   WHERE b.owner_id = v_uid
   FOR UPDATE;

  IF FOUND THEN
    v_has_board := true;
    v_board_version := v_board.version;
  END IF;

  -- Nível 3: lock exclusivo da etiqueta
  SELECT tg.*
    INTO v_tag
    FROM public.internal_lock_tags(ARRAY[p_tag_id], v_uid) AS tg;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Etiqueta não encontrada.', 'tag', p_tag_id);
  END IF;

  PERFORM public.internal_assert_expected_version('tag', v_tag.id, p_expected_tag_version, v_tag.version);

  v_next_name := v_tag.name;
  IF p_name IS NOT NULL THEN
    v_next_name := public.internal_validate_non_empty_text(
      p_name,
      40,
      'Nome da etiqueta',
      'tag',
      v_tag.id
    );
  END IF;
  v_next_norm := pg_catalog.lower(v_next_name);

  v_next_color := v_tag.color;
  IF p_color IS NOT NULL THEN
    v_next_color := public.internal_validate_hex_color(p_color, 'tag', v_tag.id);
  END IF;

  v_name_changed := (v_next_name IS DISTINCT FROM v_tag.name);
  v_color_changed := (v_next_color IS DISTINCT FROM v_tag.color);

  -- Evita colisão case-insensitive com outra etiqueta do mesmo usuário
  IF v_next_norm IS DISTINCT FROM v_tag.normalized_name AND EXISTS (
    SELECT 1
      FROM public.tags AS tg
     WHERE tg.owner_id = v_uid
       AND tg.normalized_name = v_next_norm
       AND tg.id <> v_tag.id
  ) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Já existe outra etiqueta com este nome.',
      'tag',
      v_tag.id
    );
  END IF;

  IF NOT v_name_changed AND NOT v_color_changed THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      '{}'::jsonb,
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_tag.id::text, v_tag.version),
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object(
        'id', v_tag.id,
        'name', v_tag.name,
        'color', v_tag.color,
        'version', v_tag.version
      )
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_tag.updated_at);
  IF v_has_board THEN
    v_now := GREATEST(v_now, v_board.updated_at);
  END IF;

  -- Nível 4: se houve renomeação, trava todas as tarefas associadas (ativas e arquivadas) em id ASC
  IF v_name_changed THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT tt.task_id ORDER BY tt.task_id ASC), '{}'::uuid[])
      INTO v_task_ids
      FROM public.task_tags AS tt
     WHERE tt.tag_id = v_tag.id
       AND tt.owner_id = v_uid;

    IF COALESCE(pg_catalog.array_length(v_task_ids, 1), 0) > 0 THEN
      PERFORM 1 FROM public.internal_lock_task_identities(v_task_ids, v_uid);
    END IF;
  END IF;

  v_prev_name := v_tag.name;

  UPDATE public.tags AS tg
     SET name = v_next_name,
         color = v_next_color,
         version = v_tag.version + 1,
         updated_at = v_now
   WHERE tg.id = v_tag.id
     AND tg.owner_id = v_uid
  RETURNING tg.* INTO v_tag;

  IF v_name_changed AND COALESCE(pg_catalog.array_length(v_task_ids, 1), 0) > 0 THEN
    FOR v_rec IN
      SELECT ti.id, ti.board_id, ti.status
        FROM public.task_identities AS ti
       WHERE ti.id = ANY (v_task_ids)
         AND ti.owner_id = v_uid
       ORDER BY ti.id ASC
    LOOP
      UPDATE public.task_identities AS ti
         SET version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_task_ver;

      IF v_rec.status = 'active' THEN
        UPDATE public.tasks AS t
           SET updated_at = GREATEST(v_now, t.updated_at)
         WHERE t.task_id = v_rec.id
           AND t.owner_id = v_uid;
      END IF;

      PERFORM public.internal_append_history_event(
        v_rec.id,
        v_rec.board_id,
        v_uid,
        v_uid,
        'tags_changed',
        'Etiqueta renomeada de "' || v_prev_name || '" para "' || v_next_name || '".',
        pg_catalog.jsonb_build_object('tagId', v_tag.id, 'action', 'renamed', 'from', v_prev_name, 'to', v_next_name),
        v_now
      );

      v_task_versions := v_task_versions || pg_catalog.jsonb_build_object(v_rec.id::text, v_new_task_ver);
      v_affected_tasks := pg_catalog.array_append(v_affected_tasks, v_rec.id);
    END LOOP;
  END IF;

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
    v_task_versions,
    pg_catalog.jsonb_build_object(v_tag.id::text, v_tag.version),
    '{}'::jsonb,
    '{}'::uuid[],
    v_affected_tasks,
    ARRAY[v_tag.id],
    pg_catalog.jsonb_build_object(
      'id', v_tag.id,
      'name', v_tag.name,
      'color', v_tag.color,
      'version', v_tag.version
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. tag_delete (propaga remoção globalmente, inclusive em tarefas arquivadas)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tag_delete(
  p_tag_id uuid,
  p_expected_tag_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_board public.boards;
  v_has_board boolean := false;
  v_board_version integer := NULL;
  v_tag public.tags;
  v_task_ids uuid[] := '{}'::uuid[];
  v_rec record;
  v_now timestamptz;
  v_task_versions jsonb := '{}'::jsonb;
  v_affected_tasks uuid[] := '{}'::uuid[];
  v_new_task_ver integer;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_tag_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da etiqueta é obrigatório.', 'tag');
  END IF;

  -- Nível 1: board FOR UPDATE (se existir)
  SELECT b.*
    INTO v_board
    FROM public.boards AS b
   WHERE b.owner_id = v_uid
   FOR UPDATE;

  IF FOUND THEN
    v_has_board := true;
    v_board_version := v_board.version;
  END IF;

  -- Nível 3: lock exclusivo da etiqueta
  SELECT tg.*
    INTO v_tag
    FROM public.internal_lock_tags(ARRAY[p_tag_id], v_uid) AS tg;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Etiqueta não encontrada.', 'tag', p_tag_id);
  END IF;

  PERFORM public.internal_assert_expected_version('tag', v_tag.id, p_expected_tag_version, v_tag.version);

  -- Nível 4: trava todas as tarefas associadas (ativas e arquivadas) em id ASC
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT tt.task_id ORDER BY tt.task_id ASC), '{}'::uuid[])
    INTO v_task_ids
    FROM public.task_tags AS tt
   WHERE tt.tag_id = v_tag.id
     AND tt.owner_id = v_uid;

  IF COALESCE(pg_catalog.array_length(v_task_ids, 1), 0) > 0 THEN
    PERFORM 1 FROM public.internal_lock_task_identities(v_task_ids, v_uid);
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_tag.updated_at);
  IF v_has_board THEN
    v_now := GREATEST(v_now, v_board.updated_at);
  END IF;

  IF COALESCE(pg_catalog.array_length(v_task_ids, 1), 0) > 0 THEN
    FOR v_rec IN
      SELECT ti.id, ti.board_id, ti.status
        FROM public.task_identities AS ti
       WHERE ti.id = ANY (v_task_ids)
         AND ti.owner_id = v_uid
       ORDER BY ti.id ASC
    LOOP
      UPDATE public.task_identities AS ti
         SET version = ti.version + 1,
             updated_at = GREATEST(v_now, ti.updated_at)
       WHERE ti.id = v_rec.id
         AND ti.owner_id = v_uid
      RETURNING ti.version INTO v_new_task_ver;

      IF v_rec.status = 'active' THEN
        UPDATE public.tasks AS t
           SET updated_at = GREATEST(v_now, t.updated_at)
         WHERE t.task_id = v_rec.id
           AND t.owner_id = v_uid;
      END IF;

      PERFORM public.internal_append_history_event(
        v_rec.id,
        v_rec.board_id,
        v_uid,
        v_uid,
        'tags_changed',
        'Etiqueta removida: "' || v_tag.name || '".',
        pg_catalog.jsonb_build_object('tagId', v_tag.id, 'action', 'deleted', 'name', v_tag.name),
        v_now
      );

      v_task_versions := v_task_versions || pg_catalog.jsonb_build_object(v_rec.id::text, v_new_task_ver);
      v_affected_tasks := pg_catalog.array_append(v_affected_tasks, v_rec.id);
    END LOOP;
  END IF;

  -- Remove etiqueta global (task_tags cascateia automaticamente)
  DELETE FROM public.tags AS tg
   WHERE tg.id = v_tag.id
     AND tg.owner_id = v_uid;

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
    v_task_versions,
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::uuid[],
    v_affected_tasks,
    ARRAY[v_tag.id],
    pg_catalog.jsonb_build_object('deletedTagId', v_tag.id, 'name', v_tag.name)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. tag_attach_to_task (somente tarefas ativas; hierarquia Nível 0 -> 1 -> 3 -> 4)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tag_attach_to_task(
  p_task_id uuid,
  p_tag_id uuid,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_tag_version integer DEFAULT NULL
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
  v_tag public.tags;
  v_ti public.task_identities;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_tag_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e da etiqueta são obrigatórios.',
      'tag',
      p_tag_id
    );
  END IF;

  -- Pré-leitura apenas para obter board_id (filtrado por owner_id)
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

  -- Nível 3: lock da etiqueta (antes de Nível 4!)
  SELECT tg.*
    INTO v_tag
    FROM public.internal_lock_tags(ARRAY[p_tag_id], v_uid) AS tg;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Etiqueta não encontrada.', 'tag', p_tag_id);
  END IF;

  -- Nível 4: lock da identidade da tarefa (lock-then-recheck)
  SELECT ti.*
    INTO v_ti
    FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
   WHERE ti.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  PERFORM public.internal_assert_expected_version('tag', v_tag.id, p_expected_tag_version, v_tag.version);
  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  IF v_ti.status <> 'active' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Restaure a tarefa arquivada antes de associar etiquetas.',
      'task',
      p_task_id
    );
  END IF;

  -- Idempotência
  IF EXISTS (
    SELECT 1
      FROM public.task_tags AS tt
     WHERE tt.task_id = v_ti.id
       AND tt.tag_id = v_tag.id
       AND tt.owner_id = v_uid
  ) THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
      pg_catalog.jsonb_build_object(v_tag.id::text, v_tag.version),
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object('taskId', v_ti.id, 'tagId', v_tag.id)
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_tag.updated_at);

  INSERT INTO public.task_tags (task_id, tag_id, owner_id, created_at)
  VALUES (v_ti.id, v_tag.id, v_uid, v_now);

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
    'tags_changed',
    'Etiqueta adicionada: ' || v_tag.name || '.',
    pg_catalog.jsonb_build_object('tagId', v_tag.id, 'action', 'attached', 'name', v_tag.name),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    pg_catalog.jsonb_build_object(v_tag.id::text, v_tag.version),
    '{}'::jsonb,
    '{}'::uuid[],
    ARRAY[v_ti.id],
    ARRAY[v_tag.id],
    pg_catalog.jsonb_build_object('taskId', v_ti.id, 'tagId', v_tag.id, 'taskVersion', v_ti.version)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. tag_detach_from_task (somente tarefas ativas; hierarquia Nível 0 -> 1 -> 3 -> 4)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tag_detach_from_task(
  p_task_id uuid,
  p_tag_id uuid,
  p_expected_task_version integer DEFAULT NULL,
  p_expected_tag_version integer DEFAULT NULL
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
  v_tag public.tags;
  v_ti public.task_identities;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_tag_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e da etiqueta são obrigatórios.',
      'tag',
      p_tag_id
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

  -- Nível 3: lock da etiqueta (antes de Nível 4!)
  SELECT tg.*
    INTO v_tag
    FROM public.internal_lock_tags(ARRAY[p_tag_id], v_uid) AS tg;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Etiqueta não encontrada.', 'tag', p_tag_id);
  END IF;

  -- Nível 4: lock da identidade da tarefa (lock-then-recheck)
  SELECT ti.*
    INTO v_ti
    FROM public.internal_lock_task_identities(ARRAY[p_task_id], v_uid) AS ti
   WHERE ti.board_id = v_board_id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  PERFORM public.internal_assert_expected_version('tag', v_tag.id, p_expected_tag_version, v_tag.version);
  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  IF v_ti.status <> 'active' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Restaure a tarefa arquivada antes de remover etiquetas.',
      'task',
      p_task_id
    );
  END IF;

  DELETE FROM public.task_tags AS tt
   WHERE tt.task_id = v_ti.id
     AND tt.tag_id = v_tag.id
     AND tt.owner_id = v_uid;

  IF NOT FOUND THEN
    RETURN public.internal_build_mutation_result(
      'noop',
      v_board_version,
      '{}'::jsonb,
      pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
      pg_catalog.jsonb_build_object(v_tag.id::text, v_tag.version),
      '{}'::jsonb,
      '{}'::uuid[],
      '{}'::uuid[],
      '{}'::uuid[],
      pg_catalog.jsonb_build_object('taskId', v_ti.id, 'tagId', v_tag.id)
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_tag.updated_at);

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
    'tags_changed',
    'Etiqueta removida: ' || v_tag.name || '.',
    pg_catalog.jsonb_build_object('tagId', v_tag.id, 'action', 'detached', 'name', v_tag.name),
    v_now
  );

  RETURN public.internal_build_mutation_result(
    'applied',
    v_board_version,
    '{}'::jsonb,
    pg_catalog.jsonb_build_object(v_ti.id::text, v_ti.version),
    pg_catalog.jsonb_build_object(v_tag.id::text, v_tag.version),
    '{}'::jsonb,
    '{}'::uuid[],
    ARRAY[v_ti.id],
    ARRAY[v_tag.id],
    pg_catalog.jsonb_build_object('taskId', v_ti.id, 'tagId', v_tag.id, 'taskVersion', v_ti.version)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Privilégios explícitos (EXECUTE somente para authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.tag_create(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tag_update(uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tag_delete(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tag_attach_to_task(uuid, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tag_detach_from_task(uuid, uuid, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.tag_create(uuid, text, text) FROM anon;
    REVOKE ALL ON FUNCTION public.tag_update(uuid, text, text, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.tag_delete(uuid, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.tag_attach_to_task(uuid, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.tag_detach_from_task(uuid, uuid, integer, integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.tag_create(uuid, text, text) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.tag_update(uuid, text, text, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.tag_delete(uuid, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.tag_attach_to_task(uuid, uuid, integer, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.tag_detach_from_task(uuid, uuid, integer, integer) TO authenticated;
  END IF;
END;
$$;
