import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { ToastMessage } from '../types';

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const icon =
          toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--success)' }} />
          ) : toast.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" style={{ color: 'var(--destructive)' }} />
          ) : (
            <Info className="w-4 h-4 shrink-0" style={{ color: 'var(--primary)' }} />
          );

        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg bg-app-card border border-app modal-shadow text-sm text-app-fg animate-toast-in"
          >
            {icon}
            <span className="flex-1 min-w-0 leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              className="p-1 rounded text-app-muted hover:text-app-fg transition-colors shrink-0"
              aria-label="Fechar notificação"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
