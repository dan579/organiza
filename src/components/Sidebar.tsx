import { useRef } from 'react';
import {
  BarChart3,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Columns3,
  HelpCircle,
  LayoutDashboard,
  Moon,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { UserIdentity } from '../identity/userIdentity';
import { NavPage, ThemeMode } from '../types';
import { useDialogFocus } from '../utils/a11y';
import { UserAvatar } from './PriorityIndicator';

interface SidebarProps {
  currentUser: UserIdentity;
  activePage: NavPage;
  onSelectPage: (page: NavPage) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenHelp: () => void;
  overdueCount: number;
}

const NAV_ITEMS: { id: NavPage; label: string; icon: typeof Columns3 }[] = [
  { id: 'overview', label: 'Visão geral', icon: LayoutDashboard },
  { id: 'board', label: 'Meu quadro', icon: Columns3 },
  { id: 'tasks', label: 'Minhas tarefas', icon: CheckSquare },
  { id: 'reports', label: 'Relatórios', icon: BarChart3 },
  { id: 'settings', label: 'Configurações', icon: Settings },
];

export function OrganizaLogoMark() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="28" height="28" rx="7" fill="var(--primary)" />
      <rect x="6" y="7" width="4.5" height="14" rx="1.5" fill="white" />
      <rect x="12" y="7" width="4.5" height="10" rx="1.5" fill="white" fillOpacity="0.85" />
      <rect x="18" y="7" width="4.5" height="6.5" rx="1.5" fill="white" fillOpacity="0.7" />
    </svg>
  );
}

export function Sidebar({
  currentUser,
  activePage,
  onSelectPage,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  theme,
  onToggleTheme,
  onOpenHelp,
  overdueCount,
}: SidebarProps) {
  const mobileDrawerRef = useRef<HTMLElement>(null);

  useDialogFocus(mobileOpen, mobileDrawerRef, {
    onEscape: onCloseMobile,
  });

  const renderSidebarBody = (isMobile: boolean) => {
    const isCollapsed = isMobile ? false : collapsed;

    return (
      <div className="flex flex-col h-full bg-app-sidebar border-r border-app select-none">
        {/* Brand row */}
        <div
          className={`h-14 flex items-center border-b border-app shrink-0 ${
            isCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onSelectPage('board');
              if (isMobile) onCloseMobile();
            }}
            className="flex items-center gap-2.5 min-w-0 text-left"
          >
            <OrganizaLogoMark />
            {!isCollapsed && (
              <span className="font-display font-bold text-[17px] tracking-tight text-app-navy whitespace-nowrap truncate">
                Organiza
              </span>
            )}
          </button>

          {isMobile ? (
            <button
              type="button"
              onClick={onCloseMobile}
              className="p-1.5 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
              aria-label="Fechar menu"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            !isCollapsed && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="p-1.5 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors shrink-0"
                title="Recolher barra lateral"
                aria-label="Recolher barra lateral"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )
          )}
        </div>

        {/* Main navigation */}
        <nav className="flex-1 overflow-y-auto app-scroll py-3 px-2.5 space-y-1" aria-label="Navegação principal">
          {!isMobile && isCollapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              className="w-full h-9 mb-2 flex items-center justify-center rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
              title="Expandir barra lateral"
              aria-label="Expandir barra lateral"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          )}

          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            const showOverdueCount = item.id === 'tasks' && overdueCount > 0;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectPage(item.id);
                  if (isMobile) onCloseMobile();
                }}
                title={isCollapsed ? item.label : undefined}
                className={`w-full flex items-center rounded-lg transition-colors text-sm font-medium whitespace-nowrap ${
                  isCollapsed ? 'justify-center h-10 px-0' : 'justify-between h-9.5 px-3 gap-2.5'
                } ${
                  active
                    ? 'bg-[var(--primary)]/10 text-app-primary'
                    : 'text-app-muted hover:text-app-fg hover:bg-app-subtle'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" strokeWidth={active ? 2.2 : 1.9} />
                  {!isCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!isCollapsed && showOverdueCount && (
                  <span
                    className="text-xs font-mono tabular-nums font-medium shrink-0"
                    style={{ color: 'var(--destructive-text)' }}
                    title={`${overdueCount} atrasada(s)`}
                  >
                    {overdueCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom utilities */}
        <div className="border-t border-app py-2.5 px-2.5 space-y-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              onOpenHelp();
              if (isMobile) onCloseMobile();
            }}
            title={isCollapsed ? 'Ajuda e documentação' : undefined}
            className={`w-full flex items-center rounded-lg text-sm text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap ${
              isCollapsed ? 'justify-center h-9 px-0' : 'h-9 px-3 gap-2.5'
            }`}
          >
            <HelpCircle className="w-4 h-4 shrink-0" />
            {!isCollapsed && <span className="truncate">Ajuda e documentação</span>}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={
              isCollapsed
                ? theme === 'dark'
                  ? 'Mudar para tema claro'
                  : 'Mudar para tema escuro'
                : undefined
            }
            className={`w-full flex items-center rounded-lg text-sm text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap ${
              isCollapsed ? 'justify-center h-9 px-0' : 'h-9 px-3 gap-2.5'
            }`}
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4 shrink-0" />
            ) : (
              <Moon className="w-4 h-4 shrink-0" />
            )}
            {!isCollapsed && (
              <span className="truncate">
                {theme === 'dark' ? 'Tema claro' : 'Tema escuro'}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectPage('settings');
              if (isMobile) onCloseMobile();
            }}
            title={isCollapsed ? currentUser.name : undefined}
            className={`mt-1 w-full flex items-center rounded-lg hover:bg-app-subtle transition-colors text-left ${
              isCollapsed ? 'justify-center py-2 px-0' : 'p-2 gap-2.5'
            }`}
          >
            <UserAvatar src={currentUser.avatar} name={currentUser.name} size="sm" />
            {!isCollapsed && (
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-app-fg truncate leading-tight">
                  {currentUser.name}
                </p>
                <p className="text-[11px] text-app-muted truncate leading-tight mt-0.5">
                  Modo demonstração
                </p>
              </div>
            )}
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden lg:block shrink-0 h-full transition-[width] duration-150 ${
          collapsed ? 'w-[64px]' : 'w-[232px]'
        }`}
      >
        {renderSidebarBody(false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px] animate-modal-overlay"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            ref={mobileDrawerRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Menu de navegação"
            className="relative z-10 w-[264px] max-w-[85vw] h-full modal-shadow outline-none"
          >
            {renderSidebarBody(true)}
          </aside>
        </div>
      )}
    </>
  );
}
