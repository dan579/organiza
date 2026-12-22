-- =============================================================================
-- A06.4.2 — Segurança: 4. Funções internas essenciais de segurança e bloqueio
-- Referência: A06.3.2 (Nível 0 advisory lock + bloqueio de conta em exclusão)
-- Escopo: somente funções internas base para as RPCs da A06.4.3.
-- Todas as funções possuem EXECUTE revogado de PUBLIC, anon e authenticated.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. internal_require_auth_uid()
-- Resolve a identidade autenticada via auth.uid() sem aceitar parâmetros do cliente.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_require_auth_uid()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sessão autenticada obrigatória.'
      USING ERRCODE = '42501';
  END IF;
  RETURN v_uid;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. internal_account_lifecycle_lock_key(p_user_id uuid)
-- Chave determinística de Nível 0 para serialização do ciclo de vida da conta:
-- - operações normais adquirem pg_advisory_xact_lock_shared(key)
-- - início da exclusão / limpeza adquirem pg_advisory_xact_lock(key) (exclusivo)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_account_lifecycle_lock_key(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.hashtextextended('acct_lifecycle:' || p_user_id::text, 0);
$$;

-- -----------------------------------------------------------------------------
-- 3. internal_assert_account_active()
-- Guarda obrigatória para futuras RPCs de domínio (A06.4.3).
-- - NÃO aceita user_id do cliente: deriva sempre de auth.uid().
-- - Adquire lock compartilhado de Nível 0 (permite RPCs normais em paralelo e
--   aguarda/bloqueia diante do lock exclusivo de exclusão de conta).
-- - Consulta public.account_deletion_requests sob SECURITY DEFINER filtrado por v_uid.
-- - Retorna v_uid validado para uso imediato pela RPC chamadora.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.internal_assert_account_active()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_lock_key bigint;
BEGIN
  v_uid := public.internal_require_auth_uid();
  v_lock_key := public.internal_account_lifecycle_lock_key(v_uid);

  -- Lock compartilhado de Nível 0 (compatível com outras RPCs normais do mesmo
  -- usuário, porém mutuamente exclusivo com o início/limpeza da exclusão).
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(v_lock_key);

  IF EXISTS (
    SELECT 1
    FROM public.account_deletion_requests AS adr
    WHERE adr.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'Conta em processo de exclusão. Operação bloqueada.'
      USING ERRCODE = 'ORG06';
  END IF;

  RETURN v_uid;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Restrição explícita de EXECUTE (somente uso interno pelas RPCs/servidor)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.internal_require_auth_uid() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_account_lifecycle_lock_key(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.internal_assert_account_active() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.internal_require_auth_uid() FROM anon;
    REVOKE ALL ON FUNCTION public.internal_account_lifecycle_lock_key(uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.internal_assert_account_active() FROM anon;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.internal_require_auth_uid() FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_account_lifecycle_lock_key(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.internal_assert_account_active() FROM authenticated;
  END IF;
END;
$$;
