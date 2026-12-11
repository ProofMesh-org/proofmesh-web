/* UI primitives that the Engine implemented imperatively:
 *   - showToast()      → the #copy-banner pill
 *   - el('message')    → the single status line under the nav
 *   - openMetroDialog()→ the promise-based <dialog> confirm/prompt
 *
 * React owns the state here; the DOM ids/classes are preserved so the Metro
 * stylesheet applies unchanged.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type ToastTone = 'accent' | 'danger' | 'warn' | 'ok';

export interface DialogFieldSpec {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'password' | 'url' | 'email' | 'datetime-local' | 'textarea' | 'select';
  value?: string;
  placeholder?: string;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  rangeError?: string;
  trim?: boolean;
  rows?: number;
  options?: Array<[value: string, text: string]>;
}

export interface DialogRequest {
  title: string;
  body?: string;
  fields?: DialogFieldSpec[];
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** `confirm` resolves boolean, `prompt` resolves a field map, `alert` resolves void. */
  kind: 'confirm' | 'prompt' | 'alert';
  resolve: (value: unknown) => void;
}

export interface UIContextValue {
  toast: (text: string, tone?: ToastTone, durationMs?: number) => void;
  status: string;
  setStatus: (text: string) => void;
  confirm: (title: string, body?: string, options?: { confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;
  prompt: (options: Omit<DialogRequest, 'kind' | 'resolve'>) => Promise<Record<string, string> | null>;
  alert: (title: string, body?: string, confirmLabel?: string) => Promise<void>;
}

const UIContext = createContext<UIContextValue | null>(null);

export function useUI(): UIContextValue {
  const value = useContext(UIContext);
  if (!value) throw new Error('useUI must be used inside <UIProvider>');
  return value;
}

export function useOptionalUI(): UIContextValue | null {
  return useContext(UIContext);
}

export function useDialog() {
  const { confirm, prompt, alert } = useUI();
  return { confirm, prompt, alert };
}

export function UIProvider({ children }: { children: ReactNode }) {
  const [banner, setBanner] = useState<{ text: string; tone: ToastTone; visible: boolean }>({
    text: '',
    tone: 'accent',
    visible: false,
  });
  const [status, setStatusState] = useState('');
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const toast = useCallback((text: string, tone: ToastTone = 'accent', durationMs = 2000) => {
    window.clearTimeout(timer.current);
    setBanner({ text, tone, visible: true });
    timer.current = window.setTimeout(() => {
      setBanner((current) => ({ ...current, visible: false }));
    }, durationMs);
  }, []);

  const setStatus = useCallback((text: string) => setStatusState(text), []);

  const open = useCallback((request: Omit<DialogRequest, 'resolve'>): Promise<unknown> => {
    return new Promise((resolve) => {
      setDialog((previous) => {
        previous?.resolve(null);
        return { ...request, resolve };
      });
    });
  }, []);

  const confirm = useCallback(
    async (title: string, body = '', options: { confirmLabel?: string; cancelLabel?: string; danger?: boolean } = {}) => {
      const result = await open({
        kind: 'confirm',
        title,
        body,
        confirmLabel: options.confirmLabel || '确认',
        cancelLabel: options.cancelLabel || '取消',
        danger: options.danger,
      });
      return result !== null;
    },
    [open],
  );

  const prompt = useCallback(
    (options: Omit<DialogRequest, 'kind' | 'resolve'>) =>
      open({ ...options, kind: 'prompt' }) as Promise<Record<string, string> | null>,
    [open],
  );

  const alert = useCallback(
    async (title: string, body = '', confirmLabel = '知道了') => {
      await open({ kind: 'alert', title, body, confirmLabel, cancelLabel: '关闭' });
    },
    [open],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const value = useMemo<UIContextValue>(
    () => ({ toast, status, setStatus, confirm, prompt, alert }),
    [toast, status, setStatus, confirm, prompt, alert],
  );

  return (
    <UIContext.Provider value={value}>
      {children}
      <div
        id="copy-banner"
        role="status"
        aria-atomic="true"
        data-tone={banner.tone}
        className={banner.visible ? 'visible' : undefined}
      >
        {banner.text}
      </div>
      <MetroDialog request={dialog} onDone={() => setDialog(null)} />
    </UIContext.Provider>
  );
}

function MetroDialog({ request, onDone }: { request: DialogRequest | null; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (request && !node.open) {
      setError('');
      const initial: Record<string, string> = {};
      for (const field of request.fields || []) initial[field.name] = field.value ?? '';
      setValues(initial);
      node.showModal();
      window.setTimeout(() => {
        const first = node.querySelector<HTMLElement>('input,select,textarea');
        (first || node.querySelector<HTMLElement>('#metro-dialog-ok'))?.focus();
      }, 0);
    } else if (!request && node.open) {
      node.close();
    }
  }, [request]);

  const finish = (value: unknown) => {
    request?.resolve(value);
    onDone();
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!request) return;
    if (request.kind === 'confirm' || request.kind === 'alert') {
      finish(request.kind === 'alert' ? true : {});
      return;
    }
    const out: Record<string, string> = {};
    for (const field of request.fields || []) {
      const raw = values[field.name] ?? '';
      const trimmed = raw.trim();
      if (field.required && !trimmed) {
        setError(`请填写${field.label}`);
        return;
      }
      if (field.type === 'number') {
        const num = Number(trimmed);
        if (
          !Number.isFinite(num) ||
          (field.integer && !Number.isInteger(num)) ||
          (field.min != null && num < field.min) ||
          (field.max != null && num > field.max)
        ) {
          setError(field.rangeError || '请输入有效数值');
          return;
        }
      }
      out[field.name] = field.trim === false ? raw : trimmed;
    }
    finish(out);
  };

  if (!request) return null;
  const fields = request.fields || [];
  return (
    <dialog id="metro-dialog" aria-labelledby="metro-dialog-title" data-tone={request.danger ? 'danger' : 'accent'} ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        finish(request.kind === 'confirm' ? null : null);
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) finish(null);
      }}
    >
      <form id="metro-dialog-form" method="dialog" onSubmit={submit}>
        <h2 id="metro-dialog-title">{request.title}</h2>
        <p id="metro-dialog-body" className="note" hidden={!request.body}>
          {request.body}
        </p>
        <div id="metro-dialog-fields" hidden={!fields.length}>
          {fields.map((field) => (
            <label key={field.name}>
              {field.label}
              {field.type === 'textarea' ? (
                <textarea
                  name={field.name}
                  rows={field.rows || 4}
                  value={values[field.name] ?? ''}
                  placeholder={field.placeholder}
                  onChange={(event) => setValues((v) => ({ ...v, [field.name]: event.target.value }))}
                />
              ) : field.type === 'select' ? (
                <select
                  name={field.name}
                  value={values[field.name] ?? ''}
                  onChange={(event) => setValues((v) => ({ ...v, [field.name]: event.target.value }))}
                >
                  {(field.options || []).map(([value, text]) => (
                    <option key={value} value={value}>
                      {text}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  name={field.name}
                  type={field.type || 'text'}
                  value={values[field.name] ?? ''}
                  placeholder={field.placeholder}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  onChange={(event) => setValues((v) => ({ ...v, [field.name]: event.target.value }))}
                />
              )}
            </label>
          ))}
        </div>
        <output id="metro-dialog-error" aria-live="polite">
          {error}
        </output>
        <div className="row metro-dialog-actions">
          <button type="submit" id="metro-dialog-ok" value="ok">
            {request.confirmLabel || '确认'}
          </button>
          <button type="button" id="metro-dialog-cancel" value="cancel" onClick={() => finish(null)}>
            {request.cancelLabel || '取消'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** The single status line under the navigation (`<output id="message">`). */
export function StatusMessage() {
  const { status } = useUI();
  return <output id="message" aria-live="polite">{status}</output>;
}
