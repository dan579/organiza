import { useRef } from 'react';
import { Columns3, GripVertical, Keyboard, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { useDialogFocus } from '../utils/a11y';

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  onResetDemo: () => void;
}

export function HelpModal({ open, onClose, onResetDemo }: HelpModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useDialogFocus(open, panelRef, {
    initialFocusRef: closeBtnRef,
    onEscape: onClose,
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px] animate-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-modal-title"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl bg-app-card border border-app modal-shadow animate-modal-panel overflow-hidden outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-app">
          <div>
            <h2 id="help-modal-title" className="text-lg font-semibold text-app-fg">
              Ajuda e guia rápido do Organiza
            </h2>
            <p className="text-xs text-app-muted mt-0.5">
              Como aproveitar o quadro Kanban e os recursos desta demonstração
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-app-muted hover:text-app-fg hover:bg-app-subtle transition-colors"
            aria-label="Fechar ajuda"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto app-scroll space-y-6 text-sm">
          <section className="space-y-2.5">
            <div className="flex items-center gap-2 font-semibold text-app-fg">
              <Columns3 className="w-4 h-4 text-app-primary" />
              <h3>Regras do Kanban</h3>
            </div>
            <p className="text-app-muted leading-relaxed">
              No Organiza, a coluna define automaticamente a situação da tarefa. Ao mover um cartão
              para a coluna marcada como conclusão (por padrão, <strong>Concluído</strong>), a data
              de finalização é registrada. Mover de volta para outra coluna reabre a tarefa.
            </p>
          </section>

          <section className="space-y-2.5">
            <div className="flex items-center gap-2 font-semibold text-app-fg">
              <GripVertical className="w-4 h-4 text-app-primary" />
              <h3>Movimentação e personalização</h3>
            </div>
            <ul className="space-y-1.5 text-app-muted list-disc list-inside leading-relaxed">
              <li>Arraste cartões entre colunas ou dentro da mesma coluna para reordenar.</li>
              <li>Arraste o cabeçalho das colunas (ícone de alça) para mudar a ordem delas.</li>
              <li>
                Ao excluir uma coluna com tarefas, o sistema exige escolher entre mover para outra
                coluna ou arquivar — nada é apagado silenciosamente.
              </li>
              <li>Clique em qualquer cartão para editar tudo em um único modal central.</li>
            </ul>
          </section>

          <section className="space-y-2.5">
            <div className="flex items-center gap-2 font-semibold text-app-fg">
              <Keyboard className="w-4 h-4 text-app-primary" />
              <h3>Atalhos úteis</h3>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {[
                { key: 'N', desc: 'Abrir criação rápida de tarefa' },
                { key: '/', desc: 'Focar na pesquisa global' },
                { key: 'Esc', desc: 'Fechar modal ou menu aberto' },
                { key: 'Duplo clique', desc: 'Renomear coluna no cabeçalho' },
              ].map((s) => (
                <div
                  key={s.key}
                  className="flex items-center justify-between gap-3 py-2 px-3 rounded-lg bg-app-subtle text-xs"
                >
                  <span className="text-app-muted">{s.desc}</span>
                  <kbd className="font-mono font-medium px-2 py-0.5 rounded bg-app-card border border-app text-app-fg whitespace-nowrap shrink-0">
                    {s.key}
                  </kbd>
                </div>
              ))}
            </div>
          </section>

          <section className="pt-4 border-t border-app flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-app-muted mt-0.5 shrink-0" />
              <div>
                <p className="font-medium text-app-fg">Modo demonstração isolado</p>
                <p className="text-xs text-app-muted mt-0.5 leading-relaxed">
                  Todos os dados são fictícios e ficam salvos apenas neste navegador. Não exige
                  cadastro e você pode restaurar o estado inicial quando quiser.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onResetDemo();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-app text-xs font-medium text-app-fg hover:bg-app-subtle transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Restaurar dados iniciais</span>
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
