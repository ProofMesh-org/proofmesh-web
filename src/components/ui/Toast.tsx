import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './Modal';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastOptions {
  tone?: ToastTone;
  /** Milliseconds before auto-dismiss (errors default to persistent); 0 keeps it until dismissed. */
  duration?: number;
}

export interface ToastApi {
  show: (message: string, opts?: ToastOptions) => void;
}

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  duration: number;
}

const DEFAULT_DURATION = 5000;
const MAX_TOASTS = 4;

const ToastContext = createContext<ToastApi | null>(null);

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remaining = useRef(item.duration);

  useEffect(() => {
    remaining.current = item.duration;
  }, [item.duration]);

  useEffect(() => {
    if (item.duration <= 0) return;
    if (paused) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onDismiss(item.id), Math.max(0, remaining.current));
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt));
    };
  }, [item.id, item.duration, paused, onDismiss]);

  const urgent = item.tone === 'error';
  return (
    <div
      className="toast"
      data-tone={item.tone}
      role={urgent ? 'alert' : 'status'}
      aria-live={urgent ? 'assertive' : 'polite'}
      aria-atomic="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <span className="toast-mark" aria-hidden="true" />
      <p className="toast-message">{item.message}</p>
      <button
        type="button"
        className="toast-close"
        aria-label={`关闭提示：${item.message.replace(/\s+/g, ' ').slice(0, 24)}`}
        onClick={() => onDismiss(item.id)}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/** Provides `useToast()` and renders the stacked toasts into document.body. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const show = useCallback((message: string, opts?: ToastOptions) => {
    const item: ToastItem = {
      id: nextId.current++,
      message,
      tone: opts?.tone ?? 'info',
      duration: opts?.duration ?? (opts?.tone === 'error' ? 0 : DEFAULT_DURATION),
    };
    setItems((current) => {
      const next = [...current, item];
      if (next.length <= MAX_TOASTS) return next;
      // Errors stay until dismissed; evict the oldest non-error first so a new
      // error is never the toast that gets dropped.
      const oldestNonError = next.findIndex((entry) => entry.tone !== 'error');
      if (oldestNonError >= 0) next.splice(oldestNonError, 1);
      else next.shift();
      return next;
    });
  }, []);

  const api = useMemo<ToastApi>(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {items.length > 0 && typeof document !== 'undefined'
        ? createPortal(
            <div className="toast-stack">
              {items.map((item) => (
                <Toast key={item.id} item={item} onDismiss={dismiss} />
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

/** Returns `{ show(message, opts) }`; throws when used outside `<ToastProvider>`. */
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast() must be used inside <ToastProvider>.');
  return api;
}
