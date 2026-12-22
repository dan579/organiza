-- =============================================================================
-- A06.4.2 — Segurança: 2. Privilégios mínimos explícitos por tabela
-- Referência: A06.3.2 (leitura via RLS; escritas de domínio somente por RPCs)
-- Exceção prevista em especificação: user_preferences (SECURITY INVOKER).
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    RAISE NOTICE 'Papel authenticated não encontrado; GRANTs seletivos ignorados neste ambiente.';
    RETURN;
  END IF;

  -- Tabelas de domínio e controle de importação: somente leitura para authenticated
  -- (filtrada obrigatoriamente por RLS). Escritas permanecem bloqueadas até RPCs (A06.4.3).
  GRANT SELECT ON TABLE
    public.boards,
    public.columns,
    public.task_identities,
    public.tasks,
    public.archived_tasks,
    public.tags,
    public.task_tags,
    public.checklist_items,
    public.task_comments,
    public.task_history_events,
    public.local_imports,
    public.local_import_batches
  TO authenticated;

  -- account_deletion_requests: leitura restrita às colunas seguras voltadas ao usuário
  -- (oculta metadados operacionais internos como lease_owner/lease_until/last_error_*).
  GRANT SELECT (
    user_id,
    status,
    requested_at,
    data_purged_at,
    auth_deleted_at,
    completed_at,
    updated_at
  ) ON TABLE public.account_deletion_requests TO authenticated;

  -- user_preferences: única tabela com escrita direta controlada (compatível com
  -- user_preferences_update como SECURITY INVOKER). UPDATE impede alterar user_id.
  GRANT SELECT ON TABLE public.user_preferences TO authenticated;
  GRANT INSERT (user_id, theme, sidebar_collapsed, updated_at)
    ON TABLE public.user_preferences TO authenticated;
  GRANT UPDATE (theme, sidebar_collapsed, updated_at)
    ON TABLE public.user_preferences TO authenticated;
END;
$$;
