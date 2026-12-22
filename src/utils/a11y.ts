import { RefObject, useEffect, useRef } from 'react';

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Calcula o próximo índice dentro de uma lista circular de elementos focáveis.
 * Retorna `null` quando não há elementos focáveis no contêiner.
 */
export function getNextTrapFocusIndex(
  currentIndex: number,
  count: number,
  shiftKey: boolean
): number | null {
  if (count <= 0) return null;
  if (currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  if (shiftKey) {
    return currentIndex === 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex === count - 1 ? 0 : currentIndex + 1;
}

export interface GlobalShortcutCheckInput {
  key: string;
  targetTagName?: string | null;
  isContentEditable?: boolean;
  defaultPrevented?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  hasOpenModalOrDrawer?: boolean;
  hasOpenMenu?: boolean;
}

/**
 * Determina se atalhos globais de tecla única (como `n` e `/`) devem ser ignorados.
 */
export function shouldIgnoreGlobalShortcut(input: GlobalShortcutCheckInput): boolean {
  if (input.defaultPrevented) return true;
  if (input.metaKey || input.ctrlKey || input.altKey) return true;

  const tag = (input.targetTagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || input.isContentEditable) {
    return true;
  }

  if (input.hasOpenModalOrDrawer || input.hasOpenMenu) {
    return true;
  }

  const normalizedKey = input.key.toLowerCase();
  if (normalizedKey !== 'n' && input.key !== '/') {
    return true;
  }

  return false;
}

export interface TitleDraftSyncInput {
  currentDraft: string;
  isEditing: boolean;
  isDirty: boolean;
  nextTaskTitle: string;
  prevTaskId: string | null;
  nextTaskId: string;
}

export interface TitleDraftSyncResult {
  draft: string;
  isEditing: boolean;
  isDirty: boolean;
}

/**
 * Decide se `titleDraft` deve ser sincronizado com `task.title` sem sobrescrever
 * uma edição em andamento ou rascunho não salvo.
 */
export function resolveTitleDraftUpdate(input: TitleDraftSyncInput): TitleDraftSyncResult {
  if (input.prevTaskId !== input.nextTaskId) {
    return {
      draft: input.nextTaskTitle,
      isEditing: false,
      isDirty: false,
    };
  }

  if (input.isEditing || input.isDirty) {
    return {
      draft: input.currentDraft,
      isEditing: input.isEditing,
      isDirty: input.isDirty,
    };
  }

  return {
    draft: input.nextTaskTitle,
    isEditing: false,
    isDirty: false,
  };
}

export interface DialogStack {
  push: (id: symbol) => void;
  remove: (id: symbol) => void;
  isTop: (id: symbol) => boolean;
  size: () => number;
}

/**
 * Pilha simples para garantir que apenas o diálogo/drawer mais ao topo
 * trate `Escape` e contenção de foco por `Tab`.
 */
export function createDialogStack(): DialogStack {
  const stack: symbol[] = [];
  return {
    push(id: symbol) {
      const idx = stack.indexOf(id);
      if (idx !== -1) stack.splice(idx, 1);
      stack.push(id);
    },
    remove(id: symbol) {
      const idx = stack.indexOf(id);
      if (idx !== -1) stack.splice(idx, 1);
    },
    isTop(id: symbol) {
      return stack.length > 0 && stack[stack.length - 1] === id;
    },
    size() {
      return stack.length;
    },
  };
}

export const activeDialogStack = createDialogStack();

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.hasAttribute('disabled')) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.offsetParent !== null) return true;
    return el.getClientRects().length > 0;
  });
}

export function hasOpenMenuInDocument(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[role="menu"], [data-dropdown-open="true"], [aria-expanded="true"][aria-haspopup="menu"]'
    )
  );
}

interface UseDialogFocusOptions {
  initialFocusRef?: RefObject<HTMLElement | null>;
  onEscape?: () => void;
  restoreFocus?: boolean;
}

/**
 * Gerencia foco inicial, contenção de Tab/Shift+Tab, Escape apenas no diálogo
 * do topo e retorno de foco ao elemento acionador ao fechar.
 */
export function useDialogFocus(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options: UseDialogFocusOptions = {}
) {
  const { initialFocusRef, onEscape, restoreFocus = true } = options;
  const onEscapeRef = useRef(onEscape);
  const restoreFocusRef = useRef(restoreFocus);
  const initialFocusRefHolder = useRef(initialFocusRef);

  onEscapeRef.current = onEscape;
  restoreFocusRef.current = restoreFocus;
  initialFocusRefHolder.current = initialFocusRef;

  useEffect(() => {
    if (!open) return;

    const dialogId = Symbol('dialog');
    const previousFocus =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    activeDialogStack.push(dialogId);

    const focusInitial = () => {
      const container = containerRef.current;
      if (!container) return;
      const preferred = initialFocusRefHolder.current?.current;
      if (preferred && container.contains(preferred)) {
        preferred.focus();
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        container.focus();
      }
    };

    const rafId = window.requestAnimationFrame(focusInitial);

    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeDialogStack.isTop(dialogId)) return;

      if (e.key === 'Escape') {
        if (onEscapeRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }

      if (e.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const currentIdx = active ? focusables.indexOf(active) : -1;

      if (currentIdx === -1) {
        e.preventDefault();
        const fallbackIdx = e.shiftKey ? focusables.length - 1 : 0;
        focusables[fallbackIdx].focus();
        return;
      }

      const nextIdx = getNextTrapFocusIndex(currentIdx, focusables.length, e.shiftKey);
      if (nextIdx === null) return;

      // Só intercepta quando sairia dos limites ou para garantir contenção estrita
      if (
        (!e.shiftKey && currentIdx === focusables.length - 1) ||
        (e.shiftKey && currentIdx === 0)
      ) {
        e.preventDefault();
        focusables[nextIdx].focus();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown, true);
      activeDialogStack.remove(dialogId);

      if (restoreFocusRef.current && previousFocus && previousFocus.isConnected) {
        window.requestAnimationFrame(() => {
          if (previousFocus.isConnected) {
            previousFocus.focus();
          }
        });
      }
    };
  }, [open, containerRef]);
}
