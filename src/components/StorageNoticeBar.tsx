import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Download,
  History,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { ExternalStorageConflict } from '../hooks/useOrganizaStore';
import { BoardLoadStatus } from '../repositories/BoardRepository';

interface StorageNoticeBarProps {
  storageStatus: BoardLoadStatus;
  storageWarnings: string[];
  storageError: string | null;
  canPersist: boolean;
  saveFailed: boolean;
  backupAvailable: boolean;
  externalConflict: ExternalStorageConflict | null;
  onRequestRestoreBackup: () => void;
  onAcceptExternalChanges: () => void;
  onRequestKeepLocalChanges: () => void;
  onExportJSON: () => void;
  onRequestResetDemo: () => void;
  onDismissError: () => void;
  onDismissWarnings: () => void;
}

export function StorageNoticeBar({
  storageStatus,
  storageWarnings,
  storageError,
  canPersist,
  saveFailed,
  backupAvailable,
  externalConflict,
  onRequestRestoreBackup,
  onAcceptExternalChanges,
  onRequestKeepLocalChanges,
  onExportJSON,
  onRequestResetDemo,
  onDismissError,
  onDismissWarnings,
}: StorageNoticeBarProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  const showRecoveryNotice =
    canPersist &&
    !externalConflict &&
    (storageStatus === 'recovered' || storageStatus === 'migrated') &&
    storageWarnings.length > 0;

  if (externalConflict) {
    return (
      <div
        role="alert"
        className="px-4 lg:px-6 py-2.5 border-b border-app shrink-0 text-xs"
        style={{
          backgroundColor: 'var(--warning-soft)',
          color: 'var(--warning-text)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
            <RefreshCw className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0 leading-relaxed">
              <span className="font-semibold">Alteração detectada em outra aba.</span>{' '}
              <span>{externalConflict.reason}</span>{' '}
              <span className="font-medium">
                As edições desta aba estão apenas em memória e não estão sendo salvas.
              </span>
              {storageError && (
                <span className="block mt-1 font-semibold" style={{ color: 'var(--destructive-text)' }}>
                  {storageError}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {externalConflict.externalState && (
              <button
                type="button"
                onClick={onAcceptExternalChanges}
                className="px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
              >
                Usar versão da outra aba
              </button>
            )}
            <button
              type="button"
              onClick={onRequestKeepLocalChanges}
              className="px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
            >
              Manter esta aba
            </button>
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar JSON</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!canPersist) {
    return (
      <div
        role="alert"
        className="px-4 lg:px-6 py-2.5 border-b border-app shrink-0 text-xs"
        style={{
          backgroundColor: 'var(--destructive-soft)',
          color: 'var(--destructive-text)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0 leading-relaxed">
              <span className="font-semibold">
                Modo protegido — alterações não estão sendo salvas.
              </span>{' '}
              <span>
                {storageError ??
                  'Os dados originais foram preservados, mas não puderam ser carregados.'}
              </span>{' '}
              <span className="font-medium">
                O quadro atual está apenas em memória.
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {backupAvailable && (
              <button
                type="button"
                onClick={onRequestRestoreBackup}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5" />
                <span>Restaurar backup</span>
              </button>
            )}
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar JSON</span>
            </button>
            <button
              type="button"
              onClick={onRequestResetDemo}
              className="px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
            >
              Restaurar dados iniciais
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {(storageError || saveFailed) && (
        <div
          role="alert"
          className="px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs border-b border-app shrink-0"
          style={{
            backgroundColor: 'var(--destructive-soft)',
            color: 'var(--destructive-text)',
          }}
        >
          <span className="inline-flex items-start sm:items-center gap-2 font-medium min-w-0 flex-1">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0" />
            <span className="leading-relaxed">
              {saveFailed
                ? `${storageError ?? 'Não foi possível salvar as alterações localmente.'} As edições recentes estão apenas em memória.`
                : storageError}
            </span>
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onExportJSON}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar JSON</span>
            </button>
            {backupAvailable && (
              <button
                type="button"
                onClick={onRequestRestoreBackup}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-medium border border-current/25 hover:bg-black/5 transition-colors whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5" />
                <span>Restaurar backup</span>
              </button>
            )}
            {!saveFailed && (
              <button
                type="button"
                onClick={onDismissError}
                className="p-1 rounded hover:bg-black/5"
                aria-label="Fechar aviso"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {showRecoveryNotice && (
        <div
          role="status"
          className="px-4 lg:px-6 py-2 border-b border-app shrink-0 text-xs"
          style={{
            backgroundColor: 'var(--warning-soft)',
            color: 'var(--warning-text)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span className="font-medium leading-relaxed">
                {storageStatus === 'migrated'
                  ? `Dados atualizados automaticamente para o formato atual (${storageWarnings.length} ajuste${storageWarnings.length === 1 ? '' : 's'}).`
                  : `Dados recuperados automaticamente (${storageWarnings.length} ajuste${storageWarnings.length === 1 ? '' : 's'}).`}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setDetailsOpen((prev) => !prev)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium hover:bg-black/5 transition-colors whitespace-nowrap"
              >
                <span>{detailsOpen ? 'Ocultar detalhes' : 'Ver detalhes'}</span>
                {detailsOpen ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
              {backupAvailable && (
                <button
                  type="button"
                  onClick={onRequestRestoreBackup}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium border border-current/20 hover:bg-black/5 transition-colors whitespace-nowrap"
                >
                  <History className="w-3 h-3" />
                  <span>Restaurar backup</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDismissWarnings}
                className="p-1 rounded hover:bg-black/5"
                aria-label="Dispensar aviso de recuperação"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {detailsOpen && (
            <ul className="mt-2 ml-5.5 list-disc space-y-1 opacity-90">
              {storageWarnings.map((warning, idx) => (
                <li key={`${idx}-${warning.slice(0, 20)}`}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
