-- =============================================================================
-- A06.4.3.1 — Fundação RPC e infraestrutura transacional interna
-- Referência: A06.3.2, A06.4.1, A06.4.2 e src/repositories/BoardMutations.ts
-- Escopo: helpers internos de erro, envelope de retorno, versão otimista,
-- autoria confiável, validação básica e locks em ordem determinística (id ASC).
-- Nenhuma RPC pública de domínio é exposta nesta subetapa.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Mapeamento padronizado de erros → SQLSTATE customizados + DETAIL JSON
-- -----------------------------------------------------------------------------
-- ORG01 -> version_conflict
-- ORG02 -> revision_conflict
-- ORG03 -> validation_failed
-- ORG04 -> not_found
-- ORG05 -> limit_exceeded
-- ORG06 -> account_deleting (também emitido por internal_assert_account_active)
-- 42501 -> unauthorized
CREATE OR REPLACE FUNCTION public.internal_raise_error(
  p_code text,
  p_message text,
  p_entity text DEFAULT NULL,
  p_entity_id uuid DEFAULT NULL,
  p_expected_version integer DEFAULT NULL,
  p_actual_version integer DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_sqlstate text;
  v_detail jsonb;
BEGIN
  v_sqlstate := CASE p_code
    WHEN 'version_conflict' THEN 'ORG01'
    WHEN 'revision_conflict' THEN 'ORG02'
    WHEN 'validation_failed' THEN 'ORG03'
    WHEN 'not_found' THEN 'ORG04'
    WHEN 'limit_exceeded' THEN 'ORG05'
    WHEN 'account_deleting' THEN 'ORG06'
    WHEN 'unauthorized' THEN '42501'
    ELSE 'ORG03'
  END;

  v_detail := pg_catalog.jsonb_strip_nulls(
    pg_catalog.jsonb_build_object(
      'code', p_code,
      'entity', p_entity,
      'entityId', p_entity_id,
      'expectedVersion', p_expected_version,
      'actualVersion', p_actual_version
    )
  );

  RAISE EXCEPTION '%', p_message
    USING ERRCODE = v_sqlstate, DETAIL = v_detail::text;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Envelope de retorno compatível com BoardMutationResult (BoardMutations.ts)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_build_mutation_result(
  p_status text,
  p_board_version integer DEFAULT NULL,
  p_column_versions jsonb DEFAULT '{}'::jsonb,
  p_task_versions jsonb DEFAULT '{}'::jsonb,
  p_tag_versions jsonb DEFAULT '{}'::jsonb,
  p_checklist_versions jsonb DEFAULT '{}'::jsonb,
  p_affected_columns uuid[] DEFAULT '{}'::uuid[],
  p_affected_tasks uuid[] DEFAULT '{}'::uuid[],
  p_affected_tags uuid[] DEFAULT '{}'::uuid[],
  p_data jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_status NOT IN ('applied', 'noop') THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Status de mutação interno inválido.'
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'status', p_status,
    'versions', pg_catalog.jsonb_build_object(
      'boardVersion', p_board_version,
      'columnVersions', COALESCE(p_column_versions, '{}'::jsonb),
      'taskVersions', COALESCE(p_task_versions, '{}'::jsonb),
      'tagVersions', COALESCE(p_tag_versions, '{}'::jsonb),
      'checklistItemVersions', COALESCE(p_checklist_versions, '{}'::jsonb)
    ),
    'affectedIds', pg_catalog.jsonb_build_object(
      'columns', COALESCE(pg_catalog.to_jsonb(p_affected_columns), '[]'::jsonb),
      'tasks', COALESCE(pg_catalog.to_jsonb(p_affected_tasks), '[]'::jsonb),
      'tags', COALESCE(pg_catalog.to_jsonb(p_affected_tags), '[]'::jsonb)
    ),
    'data', p_data
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Validação atômica de versão otimista (exige entidade já pertencente a v_uid)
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
    RETURN;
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
-- 4. Validações reutilizáveis de campos de domínio
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_validate_non_empty_text(
  p_value text,
  p_max_len integer,
  p_label text,
  p_entity text DEFAULT NULL,
  p_entity_id uuid DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_cleaned text;
BEGIN
  v_cleaned := pg_catalog.btrim(COALESCE(p_value, ''));
  IF v_cleaned = '' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      p_label || ' é obrigatório.',
      p_entity,
      p_entity_id
    );
  END IF;

  IF pg_catalog.char_length(v_cleaned) > p_max_len THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      p_label || ' excede o limite de ' || p_max_len || ' caracteres.',
      p_entity,
      p_entity_id
    );
  END IF;

  RETURN v_cleaned;
END;
$$;

CREATE OR REPLACE FUNCTION public.internal_validate_hex_color(
  p_color text,
  p_entity text DEFAULT NULL,
  p_entity_id uuid DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_cleaned text;
BEGIN
  v_cleaned := pg_catalog.btrim(COALESCE(p_color, ''));
  IF v_cleaned !~ '^#[0-9A-Fa-f]{6}$' THEN
    PERFORM public.internal_raise_error(
      'validation_failed',
      'Cor hexadecimal inválida (use #RRGGBB).',
      p_entity,
      p_entity_id
    );
  END IF;
  RETURN v_cleaned;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Resolução confiável de autoria no servidor (A06.3.1 / A06.3.2)
-- Lê apenas auth.users para o v_uid já validado pela RPC chamadora.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_resolve_actor_snapshot(p_user_id uuid)
RETURNS TABLE (display_name text, avatar_url text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_meta jsonb;
  v_email text;
  v_name text;
  v_avatar text;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN QUERY SELECT 'Usuário'::text, NULL::text;
    RETURN;
  END IF;

  SELECT u.raw_user_meta_data, u.email
    INTO v_meta, v_email
    FROM auth.users AS u
   WHERE u.id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'Conta removida'::text, NULL::text;
    RETURN;
  END IF;

  v_name := pg_catalog.btrim(
    COALESCE(
      NULLIF(pg_catalog.btrim(v_meta ->> 'full_name'), ''),
      NULLIF(pg_catalog.btrim(v_meta ->> 'name'), ''),
      NULLIF(pg_catalog.split_part(COALESCE(v_email, ''), '@', 1), ''),
      'Usuário'
    )
  );
  v_name := pg_catalog.left(v_name, 80);

  v_avatar := NULLIF(
    pg_catalog.btrim(
      COALESCE(v_meta ->> 'avatar_url', v_meta ->> 'picture', '')
    ),
    ''
  );
  IF v_avatar IS NOT NULL AND (v_avatar !~ '^https://' OR pg_catalog.char_length(v_avatar) > 500) THEN
    v_avatar := NULL;
  END IF;

  RETURN QUERY SELECT v_name, v_avatar;
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Helpers de locks na hierarquia global (Nível 0 → 3 → 4)
-- Ordem estrita crescente por id dentro de cada tabela.
-- -----------------------------------------------------------------------------
-- Nível 0 (cota global de etiquetas por usuário)
CREATE OR REPLACE FUNCTION public.internal_tag_limit_lock_key(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.hashtextextended('tag_limit:' || p_user_id::text, 0);
$$;

-- Nível 1: boards
CREATE OR REPLACE FUNCTION public.internal_lock_board(
  p_board_id uuid,
  p_owner_id uuid
)
RETURNS public.boards
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_board public.boards;
BEGIN
  SELECT b.*
    INTO v_board
    FROM public.boards AS b
   WHERE b.id = p_board_id
     AND b.owner_id = p_owner_id
   FOR UPDATE;

  IF NOT FOUND THEN
    PERFORM public.internal_raise_error(
      'not_found',
      'Quadro não encontrado.',
      'board',
      p_board_id
    );
  END IF;

  RETURN v_board;
END;
$$;

-- Nível 2: columns (id ASC)
CREATE OR REPLACE FUNCTION public.internal_lock_columns(
  p_column_ids uuid[],
  p_owner_id uuid
)
RETURNS SETOF public.columns
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.*
    FROM public.columns AS c
   WHERE c.id = ANY (COALESCE(p_column_ids, '{}'::uuid[]))
     AND c.owner_id = p_owner_id
   ORDER BY c.id ASC
   FOR UPDATE;
$$;

-- Nível 3: tags (id ASC)
CREATE OR REPLACE FUNCTION public.internal_lock_tags(
  p_tag_ids uuid[],
  p_owner_id uuid
)
RETURNS SETOF public.tags
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT tg.*
    FROM public.tags AS tg
   WHERE tg.id = ANY (COALESCE(p_tag_ids, '{}'::uuid[]))
     AND tg.owner_id = p_owner_id
   ORDER BY tg.id ASC
   FOR UPDATE;
$$;

-- Nível 4: task_identities (id ASC)
CREATE OR REPLACE FUNCTION public.internal_lock_task_identities(
  p_task_ids uuid[],
  p_owner_id uuid
)
RETURNS SETOF public.task_identities
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT ti.*
    FROM public.task_identities AS ti
   WHERE ti.id = ANY (COALESCE(p_task_ids, '{}'::uuid[]))
     AND ti.owner_id = p_owner_id
   ORDER BY ti.id ASC
   FOR UPDATE;
$$;

-- -----------------------------------------------------------------------------
-- 7. Revogação explícita de EXECUTE (todas as funções desta migration são internas)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_raise_error(text, text, text, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_build_mutation_result(text, integer, jsonb, jsonb, jsonb, jsonb, uuid[], uuid[], uuid[], jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_assert_expected_version(text, uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_validate_non_empty_text(text, integer, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_validate_hex_color(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_resolve_actor_snapshot(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_tag_limit_lock_key(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_lock_board(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_lock_columns(uuid[], uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_lock_tags(uuid[], uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_lock_task_identities(uuid[], uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_raise_error(text, text, text, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_build_mutation_result(text, integer, jsonb, jsonb, jsonb, jsonb, uuid[], uuid[], uuid[], jsonb) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_assert_expected_version(text, uuid, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_validate_non_empty_text(text, integer, text, text, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_validate_hex_color(text, text, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_resolve_actor_snapshot(uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_tag_limit_lock_key(uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_lock_board(uuid, uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_lock_columns(uuid[], uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_lock_tags(uuid[], uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_lock_task_identities(uuid[], uuid) FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_raise_error(text, text, text, uuid, integer, integer) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_build_mutation_result(text, integer, jsonb, jsonb, jsonb, jsonb, uuid[], uuid[], uuid[], jsonb) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_assert_expected_version(text, uuid, integer, integer) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_validate_non_empty_text(text, integer, text, text, uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_validate_hex_color(text, text, uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_resolve_actor_snapshot(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_tag_limit_lock_key(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_lock_board(uuid, uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_lock_columns(uuid[], uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_lock_tags(uuid[], uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_lock_task_identities(uuid[], uuid) FROM authenticated;
  END IF;
END;
$$;
