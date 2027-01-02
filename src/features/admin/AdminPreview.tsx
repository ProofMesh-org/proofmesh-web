import { Fragment, useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { ApiError } from '@/api/client';
import { apiBase } from '@/api/config';
import { useConfirm, useToast, type ConfirmOptions } from '@/components/ui';
import { useSession } from '@/core/session';

export function adminTarget(): string {
  if (typeof window === 'undefined') return '当前站点';
  try {
    const url = new URL(apiBase() || '/', window.location.href);
    return url.host + url.pathname.replace(/\/$/, '');
  } catch {
    return '当前站点';
  }
}

export function AdminPreview({ rows, children }: {
  rows: [string, ReactNode][];
  children: ReactNode;
}) {
  return (
    <div className="admin-confirm-preview stack" data-gap="sm">
      <dl className="kv">
        <dt>目标站点</dt>
        <dd><bdi>{adminTarget()}</bdi></dd>
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
      {children}
    </div>
  );
}

/** Esc closes through the standard dialog. A changed scope also retires pending consent. */
export function useAdminConfirm(scope: string) {
  const { authEpoch, memberId } = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const revision = useMemo(() => ({}), [authEpoch, memberId, scope]);
  const generation = useRef<object | null>(revision);
  useEffect(() => {
    generation.current = revision;
    return () => { generation.current = null; };
  }, [revision]);
  const isCurrent = useCallback(() => revision === generation.current, [revision]);
  const review = useCallback(async (options: ConfirmOptions) => {
    if (!await confirm({ tone: 'danger', ...options })) return false;
    if (isCurrent()) return true;
    toast.show('操作对象或内容已变更，本次未提交。请重新核对。', { tone: 'error' });
    return false;
  }, [confirm, isCurrent, toast]);
  return { review, isCurrent };
}

/** Transport failures and unreadable success responses cannot prove a write failed. */
export function uncertainWrite(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status < 400 || error.status === 408 || error.status >= 500;
}
