-- =============================================================================
-- A06.4.3.4 — Comments: helper interno Nível 6 + RPCs de comentários
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1–A06.4.3.3.2
--
-- Hierarquia global de locks preservada:
--   Nível 0: acct_lifecycle (shared)
--   Nível 1: boards (FOR SHARE)
--   Nível 4: task_identities (FOR UPDATE)
--   Nível 6: task_comments (id ASC FOR UPDATE)
--
-- Regras:
--   - Autor sempre derivado de auth.uid() (nunca do cliente).
--   - Tarefas arquivadas são somente leitura para mutações (ORG03), mas
--     comment_list permite leitura autorizada de tarefas arquivadas.
--   - Edição e exclusão permitidas somente pelo autor (author_id = auth.uid()).
--   - Exclusão física definitiva; histórico NÃO armazena conteúdo do comentário.
--   - Sem coluna version em task_comments: concorrência otimista ancorada em
--     task_identities.version (p_expected_task_version obrigatório).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Helper interno Nível 6: lock em task_comments (id ASC FOR UPDATE)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_lock_task_comments(
  p_comment_ids uuid[],
  p_owner_id uuid
)
RETURNS SETOF public.task_comments
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT tc.*
    FROM public.task_comments AS tc
   WHERE tc.id = ANY (COALESCE(p_comment_ids, '{}'::uuid[]))
     AND tc.owner_id = p_owner_id
   ORDER BY tc.id ASC
   FOR UPDATE;
$$;

-- -----------------------------------------------------------------------------
-- 2. public.comment_create
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.comment_create(
  p_task_id uuid,
  p_comment_id uuid,
  p_content text,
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
  v_content text;
  v_existing public.task_comments;
  v_author_name text;
  v_author_avatar text;
  v_new_comment public.task_comments;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_comment_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e do comentário são obrigatórios.',
      'comment',
      p_comment_id
    );
  END IF;

  IF p_expected_task_version IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada da tarefa é obrigatória para controle otimista de concorrência.',
      'task',
      p_task_id
    );
  END IF;

  IF p_expected_task_version < 1 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Versão esperada deve ser um inteiro maior ou igual a 1.',
      'task',
      p_task_id
    );
  END IF;

  v_content := public.internal_validate_non_empty_text(
    p_content,
    5000,
    'Conteúdo do comentário',
    'comment',
    p_comment_id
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
      'Restaure a tarefa arquivada antes de adicionar comentários.',
      'task',
      p_task_id
    );
  END IF;

  -- Idempotência / proteção contra colisão cruzada de UUID (antes de checar versão atual)
  SELECT tc.*
    INTO v_existing
    FROM public.task_comments AS tc
   WHERE tc.id = p_comment_id;

  IF FOUND THEN
    IF v_existing.owner_id = v_uid
       AND v_existing.task_id = v_ti.id
       AND v_existing.author_id = v_uid
       AND v_existing.content = v_content THEN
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
          'id', v_existing.id,
          'taskId', v_existing.task_id,
          'authorId', v_existing.author_id,
          'authorName', v_existing.author_name,
          'authorAvatar', v_existing.author_avatar,
          'content', v_existing.content,
          'createdAt', v_existing.created_at,
          'updatedAt', v_existing.updated_at
        )
      );
    ELSE
      PERFORM public.internal_raise_error(
        'validation_failed',
        'Não foi possível criar o comentário com este identificador.',
        'comment'
      );
    END IF;
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  SELECT s.display_name, s.avatar_url
    INTO v_author_name, v_author_avatar
    FROM public.internal_resolve_actor_snapshot(v_uid) AS s;

  v_author_name := COALESCE(NULLIF(pg_catalog.btrim(v_author_name), ''), 'Usuário');
  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at);

  INSERT INTO public.task_comments (
    id,
    task_id,
    owner_id,
    author_id,
    author_name,
    author_avatar,
    content,
    created_at,
    updated_at
  )
  VALUES (
    p_comment_id,
    v_ti.id,
    v_uid,
    v_uid,
    v_author_name,
    v_author_avatar,
    v_content,
    v_now,
    NULL
  )
  RETURNING * INTO v_new_comment;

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
    'comment_added',
    'Comentário adicionado.',
    pg_catalog.jsonb_build_object('commentId', v_new_comment.id),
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
    pg_catalog.jsonb_build_object(
      'id', v_new_comment.id,
      'taskId', v_new_comment.task_id,
      'authorId', v_new_comment.author_id,
      'authorName', v_new_comment.author_name,
      'authorAvatar', v_new_comment.author_avatar,
      'content', v_new_comment.content,
      'createdAt', v_new_comment.created_at,
      'updatedAt', v_new_comment.updated_at
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. public.comment_update (somente o autor; Nível 0 -> 1 -> 4 -> 6)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.comment_update(
  p_task_id uuid,
  p_comment_id uuid,
  p_content text,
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
  v_comment public.task_comments;
  v_content text;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_comment_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e do comentário são obrigatórios.',
      'comment',
      p_comment_id
    );
  END IF;

  v_content := public.internal_validate_non_empty_text(
    p_content,
    5000,
    'Conteúdo do comentário',
    'comment',
    p_comment_id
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
      'Restaure a tarefa arquivada antes de editar comentários.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 6: lock do comentário em id ASC (verifica pertencimento à tarefa e ao owner)
  SELECT tc.*
    INTO v_comment
    FROM public.internal_lock_task_comments(ARRAY[p_comment_id], v_uid) AS tc
   WHERE tc.task_id = v_ti.id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Comentário não encontrado.', 'comment', p_comment_id);
  END IF;

  IF v_comment.author_id IS DISTINCT FROM v_uid THEN
    PERFORM public.internal_raise_error(
      'unauthorized',
      'Somente o autor pode editar este comentário.',
      'comment',
      p_comment_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  IF v_comment.content = v_content THEN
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
        'id', v_comment.id,
        'taskId', v_comment.task_id,
        'authorId', v_comment.author_id,
        'authorName', v_comment.author_name,
        'authorAvatar', v_comment.author_avatar,
        'content', v_comment.content,
        'createdAt', v_comment.created_at,
        'updatedAt', v_comment.updated_at
      )
    );
  END IF;

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_comment.created_at);

  UPDATE public.task_comments AS tc
     SET content = v_content,
         updated_at = v_now
   WHERE tc.id = v_comment.id
     AND tc.task_id = v_ti.id
     AND tc.owner_id = v_uid
     AND tc.author_id = v_uid
  RETURNING tc.* INTO v_comment;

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
    'comment_updated',
    'Comentário editado.',
    pg_catalog.jsonb_build_object('commentId', v_comment.id),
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
    pg_catalog.jsonb_build_object(
      'id', v_comment.id,
      'taskId', v_comment.task_id,
      'authorId', v_comment.author_id,
      'authorName', v_comment.author_name,
      'authorAvatar', v_comment.author_avatar,
      'content', v_comment.content,
      'createdAt', v_comment.created_at,
      'updatedAt', v_comment.updated_at
    )
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. public.comment_delete (exclusão física definitiva; somente o autor)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.comment_delete(
  p_task_id uuid,
  p_comment_id uuid,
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
  v_comment public.task_comments;
  v_now timestamptz;
BEGIN
  v_uid := public.internal_assert_account_active();

  IF p_task_id IS NULL OR p_comment_id IS NULL THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Identificadores da tarefa e do comentário são obrigatórios.',
      'comment',
      p_comment_id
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
      'Restaure a tarefa arquivada antes de excluir comentários.',
      'task',
      p_task_id
    );
  END IF;

  -- Nível 6: lock do comentário em id ASC
  SELECT tc.*
    INTO v_comment
    FROM public.internal_lock_task_comments(ARRAY[p_comment_id], v_uid) AS tc
   WHERE tc.task_id = v_ti.id;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error('not_found', 'Comentário não encontrado.', 'comment', p_comment_id);
  END IF;

  IF v_comment.author_id IS DISTINCT FROM v_uid THEN
    PERFORM public.internal_raise_error(
      'unauthorized',
      'Somente o autor pode excluir este comentário.',
      'comment',
      p_comment_id
    );
  END IF;

  PERFORM public.internal_assert_expected_version('task', v_ti.id, p_expected_task_version, v_ti.version);

  v_now := GREATEST(pg_catalog.clock_timestamp(), v_ti.updated_at, v_comment.created_at);

  -- Exclusão física definitiva
  DELETE FROM public.task_comments AS tc
   WHERE tc.id = v_comment.id
     AND tc.task_id = v_ti.id
     AND tc.owner_id = v_uid
     AND tc.author_id = v_uid;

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

  -- Histórico registra apenas metadado do comentário excluído (sem preservar conteúdo)
  PERFORM public.internal_append_history_event(
    v_ti.id,
    v_board_id,
    v_uid,
    v_uid,
    'comment_deleted',
    'Comentário excluído.',
    pg_catalog.jsonb_build_object('commentId', v_comment.id),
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
    pg_catalog.jsonb_build_object('deletedCommentId', v_comment.id, 'taskId', v_ti.id)
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. RPC pública somente leitura: public.comment_list
--    - Ordenação cronológica determinística: created_at ASC, id ASC
--    - Keyset pagination estável
--    - Permite leitura autorizada em tarefas ativas e arquivadas
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.comment_list(
  p_task_id uuid,
  p_limit integer DEFAULT 50,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_rows jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_next_cursor jsonb := NULL;
  v_count integer := 0;
  v_last_created_at timestamptz := NULL;
  v_last_id uuid := NULL;
  v_rec record;
BEGIN
  v_uid := public.internal_require_auth_uid();

  IF p_task_id IS NULL THEN
    PERFORM public.internal_raise_error('validation_failed', 'Identificador da tarefa é obrigatório.', 'task');
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'O limite de paginação deve estar entre 1 e 100.',
      'comment',
      p_task_id
    );
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Cursor de paginação deve informar created_at e id em conjunto.',
      'comment',
      p_task_id
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.task_identities AS ti
     WHERE ti.id = p_task_id
       AND ti.owner_id = v_uid
  ) THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  FOR v_rec IN
    SELECT tc.id,
           tc.task_id,
           tc.author_id,
           tc.author_name,
           tc.author_avatar,
           tc.content,
           tc.created_at,
           tc.updated_at
      FROM public.task_comments AS tc
     WHERE tc.task_id = p_task_id
       AND tc.owner_id = v_uid
       AND (
         p_cursor_created_at IS NULL
         OR (tc.created_at, tc.id) > (p_cursor_created_at, p_cursor_id)
       )
     ORDER BY tc.created_at ASC, tc.id ASC
     LIMIT p_limit + 1
  LOOP
    v_count := v_count + 1;
    IF v_count <= p_limit THEN
      v_rows := v_rows || pg_catalog.jsonb_build_object(
        'id', v_rec.id,
        'taskId', v_rec.task_id,
        'authorId', v_rec.author_id,
        'authorName', v_rec.author_name,
        'authorAvatar', v_rec.author_avatar,
        'content', v_rec.content,
        'createdAt', v_rec.created_at,
        'updatedAt', v_rec.updated_at
      );
      v_last_created_at := v_rec.created_at;
      v_last_id := v_rec.id;
    ELSE
      v_has_more := true;
    END IF;
  END LOOP;

  IF v_has_more AND v_last_created_at IS NOT NULL AND v_last_id IS NOT NULL THEN
    v_next_cursor := pg_catalog.jsonb_build_object(
      'createdAt', v_last_created_at,
      'id', v_last_id
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'items', v_rows,
    'hasMore', v_has_more,
    'nextCursor', v_next_cursor
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Privilégios mínimos (interna fechada; RPCs públicas somente authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_lock_task_comments(uuid[], uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.comment_create(uuid, uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.comment_update(uuid, uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.comment_delete(uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.comment_list(uuid, integer, timestamptz, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_lock_task_comments(uuid[], uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.comment_create(uuid, uuid, text, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.comment_update(uuid, uuid, text, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.comment_delete(uuid, uuid, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.comment_list(uuid, integer, timestamptz, uuid) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_lock_task_comments(uuid[], uuid) FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.comment_create(uuid, uuid, text, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.comment_update(uuid, uuid, text, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.comment_delete(uuid, uuid, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION public.comment_list(uuid, integer, timestamptz, uuid) TO authenticated;
  END IF;
END;
$$;
