-- =============================================================================
-- A06.4.1 — Fundação SQL: 4. Índices e proteção mínima contra exposição acidental
-- Referência: A06.2, A06.3 e A06.3.2
-- Nota: índices já cobertos por PK/UNIQUE não são duplicados aqui.
-- Políticas RLS e GRANTs definitivos serão implementados na etapa A06.4.2.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- columns
-- -----------------------------------------------------------------------------
-- Garante no máximo 1 coluna de conclusão por quadro.
CREATE UNIQUE INDEX uq_columns_one_completion_per_board
  ON public.columns (board_id)
  WHERE is_completion = true;

-- Apoia filtros por proprietário (RLS e exclusão de conta).
CREATE INDEX idx_columns_owner
  ON public.columns (owner_id);

-- -----------------------------------------------------------------------------
-- task_identities
-- -----------------------------------------------------------------------------
-- Contagens e consultas por quadro e status (ativas vs. arquivadas).
CREATE INDEX idx_task_identities_board_status
  ON public.task_identities (board_id, status);

-- Limpeza por proprietário / suporte a RLS.
CREATE INDEX idx_task_identities_owner
  ON public.task_identities (owner_id);

-- -----------------------------------------------------------------------------
-- tasks (ativas)
-- -----------------------------------------------------------------------------
-- Leitura principal do Kanban ordenada por quadro, coluna e posição esparsa.
CREATE INDEX idx_tasks_board_column_position
  ON public.tasks (board_id, column_id, position);

-- Filtros de vencimento (atrasadas, hoje, semana) e visão geral.
CREATE INDEX idx_tasks_board_due_date
  ON public.tasks (board_id, due_date)
  WHERE due_date IS NOT NULL;

-- Filtros e agregações por prioridade.
CREATE INDEX idx_tasks_board_priority
  ON public.tasks (board_id, priority);

-- Relatórios de conclusão.
CREATE INDEX idx_tasks_board_completed_at
  ON public.tasks (board_id, completed_at)
  WHERE completed_at IS NOT NULL;

-- Suporte a RLS / filtros por proprietário.
CREATE INDEX idx_tasks_owner
  ON public.tasks (owner_id);

-- -----------------------------------------------------------------------------
-- archived_tasks
-- -----------------------------------------------------------------------------
-- Paginação cronológica de tarefas arquivadas por quadro.
CREATE INDEX idx_archived_tasks_board_archived_at
  ON public.archived_tasks (board_id, archived_at DESC, task_id DESC);

-- Busca eficiente ao excluir uma coluna (SET NULL em original_column_id).
CREATE INDEX idx_archived_tasks_original_column
  ON public.archived_tasks (original_column_id)
  WHERE original_column_id IS NOT NULL;

-- Suporte a RLS / filtros por proprietário.
CREATE INDEX idx_archived_tasks_owner
  ON public.archived_tasks (owner_id);

-- -----------------------------------------------------------------------------
-- task_tags
-- -----------------------------------------------------------------------------
-- Busca reversa: tarefas vinculadas a uma etiqueta e contagem de uso.
CREATE INDEX idx_task_tags_tag_owner
  ON public.task_tags (tag_id, owner_id);

-- -----------------------------------------------------------------------------
-- checklist_items
-- -----------------------------------------------------------------------------
-- Apoia filtros por proprietário (RLS). (Ordem por tarefa já coberta por uq_checklist_items_task_position.)
CREATE INDEX idx_checklist_items_owner
  ON public.checklist_items (owner_id);

-- -----------------------------------------------------------------------------
-- task_comments
-- -----------------------------------------------------------------------------
-- Timeline cronológica de comentários por tarefa.
CREATE INDEX idx_task_comments_task_created
  ON public.task_comments (task_id, created_at ASC, id ASC);

-- Suporte a RLS / exclusão por proprietário.
CREATE INDEX idx_task_comments_owner
  ON public.task_comments (owner_id);

-- -----------------------------------------------------------------------------
-- task_history_events
-- -----------------------------------------------------------------------------
-- Timeline da tarefa e corte determinístico dos 100 eventos mais recentes.
CREATE INDEX idx_task_history_task_created
  ON public.task_history_events (task_id, created_at DESC, id DESC);

-- Feed top-8 de eventos recentes da OverviewView por proprietário e quadro.
CREATE INDEX idx_task_history_owner_board_created
  ON public.task_history_events (owner_id, board_id, created_at DESC, id DESC);

-- Varredura periódica de retenção (180 dias).
CREATE INDEX idx_task_history_created_at
  ON public.task_history_events (created_at);

-- -----------------------------------------------------------------------------
-- local_imports & local_import_batches
-- -----------------------------------------------------------------------------
-- Detecção de importações in_progress/abandonadas (> 7 dias) e listagem por usuário.
CREATE INDEX idx_local_imports_owner_status_activity
  ON public.local_imports (owner_id, status, last_activity_at DESC);

-- Retomada/monitoramento de lotes pendentes, failed ou com stale lease.
CREATE INDEX idx_local_import_batches_status_lease
  ON public.local_import_batches (status, lease_until)
  WHERE status IN ('pending', 'processing', 'retryable_failed');

-- Suporte a RLS por proprietário.
CREATE INDEX idx_local_import_batches_owner
  ON public.local_import_batches (owner_id);

-- -----------------------------------------------------------------------------
-- account_deletion_requests
-- -----------------------------------------------------------------------------
-- Reconciliador: busca solicitações pendentes, failed_recoverable ou com stale lease.
CREATE INDEX idx_account_deletion_status_retry
  ON public.account_deletion_requests (status, next_retry_at, lease_until)
  WHERE status <> 'completed';

-- -----------------------------------------------------------------------------
-- Proteção mínima defensiva (default-deny, SEM criar políticas RLS incompletas):
-- revoga acesso direto de PUBLIC/anon/authenticated e ativa RLS sem políticas.
-- As políticas definitivas e GRANTs específicos pertencem à etapa A06.4.2.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'boards',
    'user_preferences',
    'columns',
    'task_identities',
    'tasks',
    'archived_tasks',
    'tags',
    'task_tags',
    'checklist_items',
    'task_comments',
    'task_history_events',
    'local_imports',
    'local_import_batches',
    'account_deletion_requests'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', v_table);
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.%I FROM anon', v_table);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.%I FROM authenticated', v_table);
    END IF;
  END LOOP;
END;
$$;
