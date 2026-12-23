-- =============================================================================
-- A06.4.3.4 — History: retenção 180d + limite 100/tarefa e RPC history_list
-- Referência: A06.3.2, A06.4.1, A06.4.2, A06.4.3.1–A06.4.3.3.2
--
-- Regras preservadas:
--   - Nenhuma RPC pública genérica para inserir eventos (sem history_append).
--   - Retenção máxima de 180 dias e limite de 100 eventos por tarefa (sem
--     exceção para 'created'), aplicados consistentemente sob o lock de Nível 4
--     (task_identities FOR UPDATE) já detido pelas RPCs de domínio chamadoras.
--   - Preserva histórico de tarefas arquivadas em history_list.
--   - Autoria sempre resolvida no servidor via internal_resolve_actor_snapshot.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Upgrade de public.internal_append_history_event (mesma assinatura)
--    Adiciona validação de task_identities e retenção de 180 dias + 100/tarefa.
--    Pré-condição obrigatória: o chamador JÁ detém lock Nível 4 na task_identity.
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
  v_event_id uuid := NULL;
  v_now timestamptz;
  v_created_at timestamptz;
  v_cutoff timestamptz;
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

  -- Valida identidade consistente da tarefa (task_id, board_id, owner_id)
  IF NOT EXISTS (
    SELECT 1
      FROM public.task_identities AS ti
     WHERE ti.id = p_task_id
       AND ti.board_id = p_board_id
       AND ti.owner_id = p_owner_id
  ) THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Identidade da tarefa não encontrada para registro de histórico.',
      'task',
      p_task_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_created_at := COALESCE(p_created_at, v_now);
  v_cutoff := GREATEST(v_now, v_created_at) - interval '180 days';

  -- Retenção de 180 dias: purga eventos expirados da tarefa antes/após o append
  DELETE FROM public.task_history_events AS he
   WHERE he.task_id = p_task_id
     AND he.owner_id = p_owner_id
     AND he.created_at < v_cutoff;

  -- Não insere evento já expirado (> 180 dias)
  IF v_created_at >= v_cutoff THEN
    SELECT s.display_name, s.avatar_url
      INTO v_actor_name, v_actor_avatar
      FROM public.internal_resolve_actor_snapshot(p_actor_id) AS s;

    v_actor_name := COALESCE(NULLIF(pg_catalog.btrim(v_actor_name), ''), 'Usuário');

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
  END IF;

  -- Limite máximo de 100 eventos mais recentes por tarefa (sem exceção para 'created')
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
-- 2. Limpeza global interna de eventos expirados (> 180 dias), em lotes
--    (Exclusivamente interna; uso futuro por manutenção/cron/service_role.)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_purge_expired_history(
  p_batch_limit integer DEFAULT 1000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer;
  v_cutoff timestamptz;
  v_deleted integer := 0;
BEGIN
  IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 10000 THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Tamanho do lote de expurgo deve estar entre 1 e 10000.',
      'history'
    );
  END IF;

  v_limit := p_batch_limit;
  v_cutoff := pg_catalog.clock_timestamp() - interval '180 days';

  WITH doomed AS (
    SELECT he.id
      FROM public.task_history_events AS he
     WHERE he.created_at < v_cutoff
     ORDER BY he.created_at ASC, he.id ASC
     LIMIT v_limit
  )
  DELETE FROM public.task_history_events AS he
   USING doomed AS d
   WHERE he.id = d.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. RPC pública somente leitura: public.history_list
--    - Autorizada via auth.uid() + validação de owner_id em task_identities
--    - Preserva eventos de tarefas arquivadas
--    - Respeita janela de retenção de 180 dias e máximo de 100 eventos/página
--    - Ordenação determinística: created_at DESC, id DESC + keyset pagination
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.history_list(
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
  v_cutoff timestamptz;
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
      'history',
      p_task_id
    );
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Cursor de paginação deve informar created_at e id em conjunto.',
      'history',
      p_task_id
    );
  END IF;

  -- Verifica existência e propriedade (permite tarefas ativas e arquivadas)
  IF NOT EXISTS (
    SELECT 1
      FROM public.task_identities AS ti
     WHERE ti.id = p_task_id
       AND ti.owner_id = v_uid
  ) THEN
    PERFORM public.internal_raise_error('not_found', 'Tarefa não encontrada.', 'task', p_task_id);
  END IF;

  v_cutoff := pg_catalog.clock_timestamp() - interval '180 days';

  FOR v_rec IN
    SELECT he.id,
           he.task_id,
           he.board_id,
           he.actor_id,
           he.actor_name,
           he.event_type,
           he.message,
           he.metadata,
           he.created_at
      FROM public.task_history_events AS he
     WHERE he.task_id = p_task_id
       AND he.owner_id = v_uid
       AND he.created_at >= v_cutoff
       AND (
         p_cursor_created_at IS NULL
         OR (he.created_at, he.id) < (p_cursor_created_at, p_cursor_id)
       )
     ORDER BY he.created_at DESC, he.id DESC
     LIMIT p_limit + 1
  LOOP
    v_count := v_count + 1;
    IF v_count <= p_limit THEN
      v_rows := v_rows || pg_catalog.jsonb_build_object(
        'id', v_rec.id,
        'taskId', v_rec.task_id,
        'boardId', v_rec.board_id,
        'actorId', v_rec.actor_id,
        'actorName', v_rec.actor_name,
        'eventType', v_rec.event_type,
        'message', v_rec.message,
        'metadata', v_rec.metadata,
        'createdAt', v_rec.created_at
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
-- 4. Privilégios mínimos (internas fechadas; history_list somente authenticated)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_purge_expired_history(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.history_list(uuid, integer, timestamptz, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_purge_expired_history(integer) FROM anon;
    REVOKE ALL ON FUNCTION public.history_list(uuid, integer, timestamptz, uuid) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_purge_expired_history(integer) FROM authenticated;
    GRANT EXECUTE ON FUNCTION public.history_list(uuid, integer, timestamptz, uuid) TO authenticated;
  END IF;
END;
$$;
