-- =============================================================================
-- A06.4.1 — Fundação SQL: 2. Chaves estrangeiras e integridade referencial
-- Referência: A06.2, A06.3, A06.3.1 e A06.3.2
-- Nota: exige existência prévia de auth.users(id) (provida pelo Supabase Auth).
-- Nota crítica: account_deletion_requests NÃO recebe FK para auth.users.
-- =============================================================================

-- boards → auth.users
ALTER TABLE public.boards
  ADD CONSTRAINT fk_boards_owner
    FOREIGN KEY (owner_id) REFERENCES auth.users (id)
    ON DELETE CASCADE;

-- user_preferences → auth.users
ALTER TABLE public.user_preferences
  ADD CONSTRAINT fk_user_preferences_user
    FOREIGN KEY (user_id) REFERENCES auth.users (id)
    ON DELETE CASCADE;

-- columns → boards (composta com owner_id para isolamento estrutural)
ALTER TABLE public.columns
  ADD CONSTRAINT fk_columns_board_owner
    FOREIGN KEY (board_id, owner_id) REFERENCES public.boards (id, owner_id)
    ON DELETE CASCADE;

-- task_identities → boards (composta com owner_id)
ALTER TABLE public.task_identities
  ADD CONSTRAINT fk_task_identities_board_owner
    FOREIGN KEY (board_id, owner_id) REFERENCES public.boards (id, owner_id)
    ON DELETE CASCADE;

-- tasks → task_identities (composta com board_id, owner_id, status — DEFERÍVEL)
ALTER TABLE public.tasks
  ADD CONSTRAINT fk_tasks_identity_status
    FOREIGN KEY (task_id, board_id, owner_id, status)
    REFERENCES public.task_identities (id, board_id, owner_id, status)
    ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED;

-- tasks → columns (ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED:
-- bloqueia remoção direta de coluna com tarefas ativas no COMMIT, mas permite
-- cascatas legítimas de DELETE em boards ou auth.users conforme A06.3/A06.3.2.)
ALTER TABLE public.tasks
  ADD CONSTRAINT fk_tasks_column_board_owner
    FOREIGN KEY (column_id, board_id, owner_id)
    REFERENCES public.columns (id, board_id, owner_id)
    ON DELETE NO ACTION
    DEFERRABLE INITIALLY DEFERRED;

-- archived_tasks → task_identities (composta com board_id, owner_id, status — DEFERÍVEL)
ALTER TABLE public.archived_tasks
  ADD CONSTRAINT fk_archived_tasks_identity_status
    FOREIGN KEY (task_id, board_id, owner_id, status)
    REFERENCES public.task_identities (id, board_id, owner_id, status)
    ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED;

-- archived_tasks → columns (PG 15+: SET NULL somente em original_column_id,
-- preservando board_id, owner_id e original_column_title)
ALTER TABLE public.archived_tasks
  ADD CONSTRAINT fk_archived_tasks_original_column
    FOREIGN KEY (original_column_id, board_id, owner_id)
    REFERENCES public.columns (id, board_id, owner_id)
    ON DELETE SET NULL (original_column_id);

-- archived_tasks.archived_by → auth.users (preserva snapshot de arquivamento)
ALTER TABLE public.archived_tasks
  ADD CONSTRAINT fk_archived_tasks_archived_by
    FOREIGN KEY (archived_by) REFERENCES auth.users (id)
    ON DELETE SET NULL;

-- tags → auth.users (catálogo global por usuário, independente de board_id)
ALTER TABLE public.tags
  ADD CONSTRAINT fk_tags_owner
    FOREIGN KEY (owner_id) REFERENCES auth.users (id)
    ON DELETE CASCADE;

-- task_tags → task_identities & tags (ambas compostas com owner_id)
ALTER TABLE public.task_tags
  ADD CONSTRAINT fk_task_tags_task_owner
    FOREIGN KEY (task_id, owner_id) REFERENCES public.task_identities (id, owner_id)
    ON DELETE CASCADE;

ALTER TABLE public.task_tags
  ADD CONSTRAINT fk_task_tags_tag_owner
    FOREIGN KEY (tag_id, owner_id) REFERENCES public.tags (id, owner_id)
    ON DELETE CASCADE;

-- checklist_items → task_identities (composta com owner_id)
ALTER TABLE public.checklist_items
  ADD CONSTRAINT fk_checklist_items_task_owner
    FOREIGN KEY (task_id, owner_id) REFERENCES public.task_identities (id, owner_id)
    ON DELETE CASCADE;

-- task_comments → task_identities (composta com owner_id) e author_id → auth.users
ALTER TABLE public.task_comments
  ADD CONSTRAINT fk_task_comments_task_owner
    FOREIGN KEY (task_id, owner_id) REFERENCES public.task_identities (id, owner_id)
    ON DELETE CASCADE;

ALTER TABLE public.task_comments
  ADD CONSTRAINT fk_task_comments_author
    FOREIGN KEY (author_id) REFERENCES auth.users (id)
    ON DELETE SET NULL;

-- task_history_events → task_identities (composta com board_id, owner_id) e actor_id → auth.users
ALTER TABLE public.task_history_events
  ADD CONSTRAINT fk_task_history_task_board_owner
    FOREIGN KEY (task_id, board_id, owner_id)
    REFERENCES public.task_identities (id, board_id, owner_id)
    ON DELETE CASCADE;

ALTER TABLE public.task_history_events
  ADD CONSTRAINT fk_task_history_actor
    FOREIGN KEY (actor_id) REFERENCES auth.users (id)
    ON DELETE SET NULL;

-- local_imports → auth.users
ALTER TABLE public.local_imports
  ADD CONSTRAINT fk_local_imports_owner
    FOREIGN KEY (owner_id) REFERENCES auth.users (id)
    ON DELETE CASCADE;

-- local_import_batches → local_imports (composta com owner_id)
ALTER TABLE public.local_import_batches
  ADD CONSTRAINT fk_local_import_batches_import_owner
    FOREIGN KEY (import_id, owner_id) REFERENCES public.local_imports (id, owner_id)
    ON DELETE CASCADE;
