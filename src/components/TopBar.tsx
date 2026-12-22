import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Clock,
  Menu,
  Moon,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { UserIdentity } from '../identity/userIdentity';
import { KanbanColumn, NavPage, Task, ThemeMode } from '../types';
import { activeDialogStack } from '../utils/a11y';
import { formatShortDate, isDueToday, isTaskOverdue } from '../utils/date';
import { UserAvatar } from './PriorityIndicator';

interface TopBarProps {
  currentUser: UserIdentity;
  activePage: NavPage;
  tasks: Task[];
  columns: KanbanColumn[];
  theme: ThemeMode;
  globalSearchRef: React.RefObject<HTMLInputElement | null>;
  onOpenMobileMenu: () => void;
  onOpenCreateTask: () => void;
  onOpenTask: (taskId: string) => void;
  onNavigate: (page: NavPage) => void;
  onToggleTheme: () => void;
  onResetDemo: () => void;
}

const PAGE_TITLES: Record<NavPage, string> = {
  overview: 'Visão geral',
  board: 'Meu quadro',
  tasks: 'Minhas tarefas',
  reports: 'Relatórios',
  settings: 'Configurações',
};

export function TopBar({
  currentUser,
  activePage,
  tasks,
  columns,
  theme,
  globalSearchRef,
  onOpenMobileMenu,
  onOpenCreateTask,
  onOpenTask,
  onNavigate,
  onToggleTheme,
  onResetDemo,
}: TopBarProps) {
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const searchContainerRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const notifButtonRef = useRef<HTMLButtonElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const profileButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (activeDialogStack.size() > 0) return;

      if (profileOpen) {
        e.preventDefault();
        setProfileOpen(false);
        profileButtonRef.current?.focus();
        return;
      }
      if (notifOpen) {
        e.preventDefault();
        setNotifOpen(false);
        notifButtonRef.current?.focus();
        return;
      }
      if (searchFocused) {
        e.preventDefault();
        setSearchFocused(false);
        globalSearchRef.current?.blur();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [profileOpen, notifOpen, searchFocused, globalSearchRef]);

  const columnMap = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return tasks
      .filter((t) => !t.isArchived)
      .filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.tags.some((tg) => tg.toLowerCase().includes(q))
      )
      .slice(0, 6);
  }, [tasks, query]);

  const alerts = useMemo(() => {
    return tasks
      .filter((t) => {
        if (t.isArchived) return false;
        const completed = Boolean(columnMap.get(t.columnId)?.isCompletion);
        if (completed) return false;
        return isTaskOverdue(t.dueDate, false) || isDueToday(t.dueDate);
      })
      .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  }, [tasks, columnMap]);

  return (
    <header className="h-14 shrink-0 bg-app-surface border-b border-app px-4 lg:px-6 flex items-center justify-between gap-4 z-30">
      {/* Left: Mobile drawer button + Page Title */}
      <div className="flex items-center gap-3 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 -ml-2 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
          aria-label="Abrir menu de navegação"
        >
          <Menu className="w-5 h-5" />
        </button>
        <h1 className="text-base font-semibold text-app-fg whitespace-nowrap truncate">
          {PAGE_TITLES[activePage]}
        </h1>
      </div>

      {/* Center: Global Search */}
      <div ref={searchContainerRef} className="relative flex-1 max-w-md hidden sm:block">
        <div className="relative">
          <Search className="w-4 h-4 text-app-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={globalSearchRef}
            type="text"
            value={query}
            onFocus={() => setSearchFocused(true)}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchFocused) {
                e.preventDefault();
                e.stopPropagation();
                setSearchFocused(false);
                e.currentTarget.blur();
              }
            }}
            placeholder="Buscar tarefas no Organiza..."
            className="w-full h-9 pl-9 pr-8 rounded-lg bg-app-subtle border border-transparent focus:border-[var(--primary)] focus:bg-app-card text-sm text-app-fg placeholder:text-app-muted transition-colors"
            aria-label="Pesquisa global de tarefas"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-app-muted hover:text-app-fg"
              aria-label="Limpar busca"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {searchFocused && query.trim().length > 0 && (
          <div className="absolute left-0 right-0 mt-1.5 rounded-xl bg-app-card border border-app modal-shadow overflow-hidden z-40">
            {searchResults.length === 0 ? (
              <div className="px-4 py-5 text-center text-xs text-app-muted">
                Nenhuma tarefa encontrada para &ldquo;{query.trim()}&rdquo;.
              </div>
            ) : (
              <ul className="py-1.5 divide-y divide-[var(--border)]">
                {searchResults.map((task) => {
                  const col = columnMap.get(task.columnId);
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenTask(task.id);
                          setSearchFocused(false);
                          setQuery('');
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-app-subtle transition-colors"
                      >
                        <p className="text-sm font-medium text-app-fg truncate">{task.title}</p>
                        <p className="text-xs text-app-muted mt-0.5 truncate">
                          {col?.title ?? 'Sem coluna'}
                          {task.dueDate ? ` · ${formatShortDate(task.dueDate)}` : ''}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Right: Quick Create + Notifications + Profile */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenCreateTask}
          className="inline-flex items-center gap-1.5 h-9 px-3 sm:px-3.5 rounded-lg bg-app-primary text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
          aria-label="Nova tarefa"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Nova tarefa</span>
        </button>

        {/* Notifications popover */}
        <div ref={notifRef} className="relative">
          <button
            ref={notifButtonRef}
            type="button"
            onClick={() => {
              setNotifOpen((v) => !v);
              setProfileOpen(false);
            }}
            className="relative w-9 h-9 rounded-lg flex items-center justify-center text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
            aria-label="Notificações e prazos próximos"
            aria-haspopup="dialog"
            aria-expanded={notifOpen}
            title="Prazos e alertas"
          >
            <Bell className="w-4.5 h-4.5" />
            {alerts.length > 0 && (
              <span
                className="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full text-[9px] font-mono font-semibold text-white flex items-center justify-center tabular-nums"
                style={{ backgroundColor: 'var(--destructive)' }}
              >
                {alerts.length}
              </span>
            )}
          </button>

          {notifOpen && (
            <div
              data-dropdown-open="true"
              className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl bg-app-card border border-app modal-shadow overflow-hidden z-40"
            >
              <div className="px-4 py-3 border-b border-app flex items-center justify-between">
                <span className="text-sm font-semibold text-app-fg">Prazos e lembretes</span>
                <span className="text-xs text-app-muted tabular-nums">
                  {alerts.length} {alerts.length === 1 ? 'alerta' : 'alertas'}
                </span>
              </div>
              {alerts.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-app-muted">
                  Nenhuma tarefa atrasada ou com vencimento hoje.
                </div>
              ) : (
                <ul className="max-h-72 overflow-y-auto app-scroll divide-y divide-[var(--border)]">
                  {alerts.map((task) => {
                    const overdue = isTaskOverdue(task.dueDate, false);
                    return (
                      <li key={task.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setNotifOpen(false);
                            onOpenTask(task.id);
                          }}
                          className="w-full px-4 py-3 text-left hover:bg-app-subtle transition-colors"
                        >
                          <p className="text-sm font-medium text-app-fg line-clamp-1">
                            {task.title}
                          </p>
                          <p
                            className="mt-1 inline-flex items-center gap-1 text-xs font-medium"
                            style={{
                              color: overdue ? 'var(--destructive-text)' : 'var(--warning-text)',
                            }}
                          >
                            <Clock className="w-3 h-3" />
                            <span>
                              {overdue
                                ? `Atrasada · ${formatShortDate(task.dueDate!)}`
                                : 'Vence hoje'}
                            </span>
                          </p>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Profile popover */}
        <div ref={profileRef} className="relative">
          <button
            ref={profileButtonRef}
            type="button"
            onClick={() => {
              setProfileOpen((v) => !v);
              setNotifOpen(false);
            }}
            className="flex items-center gap-2 p-1 rounded-lg hover:bg-app-subtle transition-colors"
            aria-label="Menu do perfil"
            aria-haspopup="menu"
            aria-expanded={profileOpen}
          >
            <UserAvatar src={currentUser.avatar} name={currentUser.name} size="sm" />
          </button>

          {profileOpen && (
            <div
              role="menu"
              data-dropdown-open="true"
              className="absolute right-0 mt-2 w-64 rounded-xl bg-app-card border border-app modal-shadow overflow-hidden z-40"
            >
              <div className="px-4 py-3 border-b border-app">
                <p className="text-sm font-semibold text-app-fg truncate">{currentUser.name}</p>
                <p className="text-xs text-app-muted truncate mt-0.5">
                  Ambiente de demonstração local
                </p>
              </div>
              <div className="py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onToggleTheme();
                    setProfileOpen(false);
                  }}
                  className="w-full px-4 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2.5 text-left transition-colors"
                >
                  {theme === 'dark' ? <Sun className="w-4 h-4 text-app-muted" /> : <Moon className="w-4 h-4 text-app-muted" />}
                  <span>{theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('settings');
                    setProfileOpen(false);
                  }}
                  className="w-full px-4 py-2 text-sm text-app-fg hover:bg-app-subtle flex items-center gap-2.5 text-left transition-colors"
                >
                  <Settings className="w-4 h-4 text-app-muted" />
                  <span>Configurações do quadro</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen(false);
                    onResetDemo();
                  }}
                  className="w-full px-4 py-2 text-sm hover:bg-app-subtle flex items-center gap-2.5 text-left transition-colors"
                  style={{ color: 'var(--destructive-text)' }}
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Restaurar demonstração</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
