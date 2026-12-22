-- =============================================================================
-- A06.4.2 — Segurança: 3. Políticas RLS definitivas nas 14 tabelas públicas
-- Referência: A06.3.2 (isolamento estrito por auth.uid(); sem USING (true))
-- Nota: todas as consultas usam (select auth.uid()) para cache InitPlan por query.
-- Escritas diretas existem apenas em user_preferences, bloqueadas durante
-- exclusão de conta via verificação em public.account_deletion_requests.
-- =============================================================================

-- Assegura que RLS esteja habilitada nas 14 tabelas (idempotente).
ALTER TABLE public.boards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.columns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.archived_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_history_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.local_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.local_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;

-- 1. boards
CREATE POLICY boards_select_own
  ON public.boards
  FOR SELECT
  TO authenticated
  USING (owner_id = (select auth.uid()));

-- 2. user_preferences (única tabela com escrita direta autorizada sob RLS)
CREATE POLICY user_preferences_select_own
  ON public.user_preferences
  FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

CREATE POLICY user_preferences_insert_own_active
  ON public.user_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND NOT EXISTS (
      SELECT 1
      FROM public.account_deletion_requests AS adr
      WHERE adr.user_id = (select auth.uid())
    )
  );

CREATE POLICY user_preferences_update_own_active
  ON public.user_preferences
  FOR UPDATE
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (
    user_id = (select auth.uid())
    AND NOT EXISTS (
      SELECT 1
      FROM public.account_deletion_requests AS adr
      WHERE adr.user_id = (select auth.uid())
    )
  );

-- 3. columns
CREATE POLICY columns_select_own
  ON public.columns
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.boards AS b
      WHERE b.id = columns.board_id
        AND b.owner_id = (select auth.uid())
    )
  );

-- 4. task_identities
CREATE POLICY task_identities_select_own
  ON public.task_identities
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.boards AS b
      WHERE b.id = task_identities.board_id
        AND b.owner_id = (select auth.uid())
    )
  );

-- 5. tasks (ativas)
CREATE POLICY tasks_select_own
  ON public.tasks
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.task_identities AS ti
      WHERE ti.id = tasks.task_id
        AND ti.board_id = tasks.board_id
        AND ti.owner_id = (select auth.uid())
        AND ti.status = 'active'
    )
  );

-- 6. archived_tasks (arquivadas)
CREATE POLICY archived_tasks_select_own
  ON public.archived_tasks
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.task_identities AS ti
      WHERE ti.id = archived_tasks.task_id
        AND ti.board_id = archived_tasks.board_id
        AND ti.owner_id = (select auth.uid())
        AND ti.status = 'archived'
    )
  );

-- 7. tags (catálogo global por usuário)
CREATE POLICY tags_select_own
  ON public.tags
  FOR SELECT
  TO authenticated
  USING (owner_id = (select auth.uid()));

-- 8. task_tags (valida propriedade de ambos os lados da associação)
CREATE POLICY task_tags_select_own
  ON public.task_tags
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.task_identities AS ti
      WHERE ti.id = task_tags.task_id
        AND ti.owner_id = (select auth.uid())
    )
    AND EXISTS (
      SELECT 1
      FROM public.tags AS tg
      WHERE tg.id = task_tags.tag_id
        AND tg.owner_id = (select auth.uid())
    )
  );

-- 9. checklist_items
CREATE POLICY checklist_items_select_own
  ON public.checklist_items
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.task_identities AS ti
      WHERE ti.id = checklist_items.task_id
        AND ti.owner_id = (select auth.uid())
    )
  );

-- 10. task_comments
CREATE POLICY task_comments_select_own
  ON public.task_comments
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.task_identities AS ti
      WHERE ti.id = task_comments.task_id
        AND ti.owner_id = (select auth.uid())
    )
  );

-- 11. task_history_events (somente leitura; append exclusivamente via servidor na A06.4.3)
CREATE POLICY task_history_events_select_own
  ON public.task_history_events
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.task_identities AS ti
      WHERE ti.id = task_history_events.task_id
        AND ti.board_id = task_history_events.board_id
        AND ti.owner_id = (select auth.uid())
    )
  );

-- 12. local_imports
CREATE POLICY local_imports_select_own
  ON public.local_imports
  FOR SELECT
  TO authenticated
  USING (owner_id = (select auth.uid()));

-- 13. local_import_batches
CREATE POLICY local_import_batches_select_own
  ON public.local_import_batches
  FOR SELECT
  TO authenticated
  USING (
    owner_id = (select auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.local_imports AS li
      WHERE li.id = local_import_batches.import_id
        AND li.owner_id = (select auth.uid())
    )
  );

-- 14. account_deletion_requests (somente leitura do próprio estado)
CREATE POLICY account_deletion_requests_select_own
  ON public.account_deletion_requests
  FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));
