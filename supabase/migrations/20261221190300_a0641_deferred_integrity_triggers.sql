-- =============================================================================
-- A06.4.1 — Fundação SQL: 3. Integridade deferida de task_identities
-- Referência: A06.3 e A06.3.2 (existência obrigatória + exclusividade no COMMIT)
-- Nota: não é RPC de domínio — é exclusivamente a função interna de trigger
-- responsável por garantir que toda task_identity válida possua exatamente uma
-- representação correspondente ao seu status ao final de cada transação.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.assert_task_identity_representation(p_task_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_active_count integer;
  v_archived_count integer;
BEGIN
  IF p_task_id IS NULL THEN
    RETURN;
  END IF;

  -- Busca a identidade; se já foi excluída na transação (ex.: DELETE de tarefa,
  -- quadro ou conta com cascata), não há representação a exigir.
  SELECT ti.status
    INTO v_status
    FROM public.task_identities AS ti
   WHERE ti.id = p_task_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_active_count
    FROM public.tasks AS t
   WHERE t.task_id = p_task_id;

  SELECT pg_catalog.count(*)::integer
    INTO v_archived_count
    FROM public.archived_tasks AS a
   WHERE a.task_id = p_task_id;

  IF v_status = 'active' THEN
    IF v_active_count <> 1 OR v_archived_count <> 0 THEN
      RAISE EXCEPTION
        'Integridade violada para task_identity % (status=active): tasks=%, archived_tasks=%.',
        p_task_id, v_active_count, v_archived_count
        USING ERRCODE = '23514';
    END IF;
  ELSIF v_status = 'archived' THEN
    IF v_archived_count <> 1 OR v_active_count <> 0 THEN
      RAISE EXCEPTION
        'Integridade violada para task_identity % (status=archived): tasks=%, archived_tasks=%.',
        p_task_id, v_active_count, v_archived_count
        USING ERRCODE = '23514';
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_assert_task_identity_representation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'task_identities' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM public.assert_task_identity_representation(NEW.id);
    ELSIF TG_OP = 'UPDATE' THEN
      IF OLD.id IS DISTINCT FROM NEW.id THEN
        PERFORM public.assert_task_identity_representation(OLD.id);
      END IF;
      PERFORM public.assert_task_identity_representation(NEW.id);
    END IF;
  ELSIF TG_TABLE_NAME = 'tasks' OR TG_TABLE_NAME = 'archived_tasks' THEN
    IF TG_OP = 'DELETE' THEN
      PERFORM public.assert_task_identity_representation(OLD.task_id);
    ELSIF TG_OP = 'UPDATE' THEN
      IF OLD.task_id IS DISTINCT FROM NEW.task_id THEN
        PERFORM public.assert_task_identity_representation(OLD.task_id);
      END IF;
      PERFORM public.assert_task_identity_representation(NEW.task_id);
    ELSIF TG_OP = 'INSERT' THEN
      PERFORM public.assert_task_identity_representation(NEW.task_id);
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ctrg_task_identities_representation
  AFTER INSERT OR UPDATE ON public.task_identities
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_assert_task_identity_representation();

CREATE CONSTRAINT TRIGGER ctrg_tasks_representation
  AFTER INSERT OR UPDATE OR DELETE ON public.tasks
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_assert_task_identity_representation();

CREATE CONSTRAINT TRIGGER ctrg_archived_tasks_representation
  AFTER INSERT OR UPDATE OR DELETE ON public.archived_tasks
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_assert_task_identity_representation();

-- Evita execução direta das funções internas de trigger por clientes.
REVOKE ALL ON FUNCTION public.assert_task_identity_representation(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.trg_assert_task_identity_representation() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.assert_task_identity_representation(uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.trg_assert_task_identity_representation() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.assert_task_identity_representation(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION public.trg_assert_task_identity_representation() FROM authenticated;
  END IF;
END;
$$;
