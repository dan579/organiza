-- =============================================================================
-- A06.4.3.4.1 — Correção do cálculo temporal de retenção do History
-- Referência: A06.3.2, A06.4.3.4 (20261223140100_a06434_history_rpcs.sql)
--
-- Objetivo:
--   - Remover GREATEST(v_now, v_created_at) do cálculo de corte da retenção.
--   - Unificar a regra temporal entre internal_append_history_event e
--     internal_purge_expired_history:
--       v_now    := pg_catalog.clock_timestamp()
--       v_cutoff := v_now - interval '180 days'
--   - Fronteira inclusiva de 180 dias:
--       * Válido (preservado / inserível / visível): created_at >= v_cutoff
--       * Expirado (purgado / ignorado na inserção): created_at <  v_cutoff
--   - Timestamps não finitos ('infinity', '-infinity'): rejeitados (ORG03).
--   - Timestamps futuros: tolerância técnica de 5 minutos para acomodar drift
--     mínimo de relógio (NTP) e monotonicidade GREATEST(clock_timestamp(),
--     updated_at); valores acima de v_now + interval '5 minutes' são
--     rejeitados (ORG03) sem alterar o corte de retenção.
--   - Preserva: assinaturas, limite de 100 eventos/tarefa (sem exceção para
--     'created'), locks existentes (Nível 4 detido pelo chamador), SECURITY
--     DEFINER, SET search_path = '' e privilégios mínimos (23 internas, 30 RPCs).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Correção de public.internal_append_history_event (mesma assinatura)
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
  c_retention_interval CONSTANT interval := interval '180 days';
  c_future_tolerance   CONSTANT interval := interval '5 minutes';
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

  -- Referência temporal única baseada exclusivamente no relógio do banco
  v_now := pg_catalog.clock_timestamp();
  v_cutoff := v_now - c_retention_interval;
  v_created_at := COALESCE(p_created_at, v_now);

  -- Rejeita timestamps não finitos ('infinity', '-infinity')
  IF NOT pg_catalog.isfinite(v_created_at) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Timestamp do evento de histórico inválido ou não finito.',
      'history',
      p_task_id
    );
  END IF;

  -- Rejeita timestamps futuros além da tolerância técnica documentada (5 minutos)
  IF v_created_at > (v_now + c_future_tolerance) THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Timestamp do evento de histórico excede a tolerância futura permitida.',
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

  -- 1º: Purga eventos expirados da tarefa (fronteira inclusiva: mantém >= v_cutoff)
  DELETE FROM public.task_history_events AS he
   WHERE he.task_id = p_task_id
     AND he.owner_id = p_owner_id
     AND he.created_at < v_cutoff;

  -- 2º: Não insere evento já expirado (created_at < v_cutoff)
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

  -- 3º: Limite máximo de 100 eventos mais recentes por tarefa (sem exceção para 'created')
  -- Executado após a purga por idade para que expirados nunca desloquem eventos válidos.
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
-- 2. Alinhamento explícito de public.internal_purge_expired_history (mesma regra)
--    Referência temporal: v_now := pg_catalog.clock_timestamp();
--    Corte inclusivo:     v_cutoff := v_now - interval '180 days';
--    Expurgo:             created_at < v_cutoff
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
  c_retention_interval CONSTANT interval := interval '180 days';
  v_limit integer;
  v_now timestamptz;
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
  v_now := pg_catalog.clock_timestamp();
  v_cutoff := v_now - c_retention_interval;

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
-- 3. Defesa em profundidade: reforço explícito dos privilégios mínimos internos
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_purge_expired_history(integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_purge_expired_history(integer) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_append_history_event(uuid, uuid, uuid, uuid, text, text, jsonb, timestamptz) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_purge_expired_history(integer) FROM authenticated;
  END IF;
END;
$$;
