/* Tab 3: 公告与设置 (config)
 *
 * - Site & agent broadcast notices: reads /api/site-notices + overview.broadcasts,
 *   publishes via POST /api/admin/notices (with idempotent request_key) and revokes
 *   via POST /api/admin/notices/revoke (confirmed via useConfirm()).
 * - Runtime settings: reads GET /api/admin/settings (versioned optimistic concurrency)
 *   plus overview.config.controls, and only submits the Host contract
 *   `{ key, expected, value }`. A legacy member-override form is intentionally
 *   absent because Engine 3.1.0 no longer implements that setting.
 *   Surfaces 409 Conflict clearly with a one-click refresh/reload action.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { hasPlannerFlowAdmin } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type {
  AdminOverview,
  AdminSettingsResponse,
  BroadcastNotice,
  PublishNoticeBody,
  RuntimeSettingValue,
  SettingControl,
  SiteNotice,
} from '@/api/types';
import { Badge, DataTable, Modal, useToast, type DataColumn } from '@/components/ui';
import { useSiteNoticesQuery } from '@/core/notices';
import { useSession } from '@/core/session';
import { AdminPreview, uncertainWrite, useAdminConfirm } from './AdminPreview';
import { useAdminRead } from './useAdminRead';
import { useUnsavedDraft } from './configDrafts';
import {
  formatSettingValue,
  formatTimestamp,
  fromDateTimeLocal,
  generateRequestKey,
  MAX_PLANNER_QUOTA,
  PLANNER_DEFAULT_KEY,
  SETTING_LABELS,
  validPlannerQuota,
} from './utils';

interface MergedNoticeRow {
  id: number;
  publisher: string;
  body: string;
  audience: string;
  level: string;
  public: boolean;
  action: string;
  delivered: number | null;
  acknowledged: number | null;
  starts_at: number | null;
  expires_at: number | null;
  revoked_at: number | null;
}

function noticeLevelTone(level: string): 'flesh' | 'skin' | 'pit' | 'muted' {
  if (level === 'critical' || level === 'warning') return 'pit';
  if (level === 'info') return 'flesh';
  return 'muted';
}

const NOTICE_SUMMARY_MAX_CHARS = 72;

function summarizeNoticeBody(body: string): { summary: string; truncated: boolean } {
  const trimmed = body.trim();
  const lines = trimmed.split(/\r?\n/);
  const firstLine = lines[0]?.trim() ?? '';
  const hasMultipleLines = lines.length > 1;
  if (!hasMultipleLines && firstLine.length <= NOTICE_SUMMARY_MAX_CHARS) {
    return { summary: trimmed, truncated: false };
  }
  const clipped =
    firstLine.length > NOTICE_SUMMARY_MAX_CHARS
      ? `${firstLine.slice(0, NOTICE_SUMMARY_MAX_CHARS).trimEnd()}…`
      : `${firstLine}…`;
  return { summary: clipped, truncated: true };
}

function SettingHelpTip({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="admin-help-inline">
      <button
        type="button"
        className="admin-help-btn"
        aria-expanded={open}
        aria-label={`查看${label}效果说明`}
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? '收起说明' : '说明'}
      </button>
      {open ? (
        <span className="admin-help-box" role="note">
          {text}
        </span>
      ) : null}
    </span>
  );
}

function noticeStatus(
  row: MergedNoticeRow,
  scheduleGeneration?: number,
  nowSec: number = Date.now() / 1000,
): { label: string; tone: 'flesh' | 'skin' | 'pit' | 'muted'; canRevoke: boolean; isHistory: boolean } {
  if (row.revoked_at) return { label: '已撤销', tone: 'muted', canRevoke: false, isHistory: true };
  if (row.expires_at && row.expires_at <= nowSec) return { label: '已过期', tone: 'muted', canRevoke: false, isHistory: true };
  if (row.action !== 'inform') {
    if (scheduleGeneration && row.id < scheduleGeneration) {
      return { label: '已替代', tone: 'muted', canRevoke: false, isHistory: true };
    }
    if (row.starts_at && row.starts_at > nowSec) {
      return { label: '待生效', tone: 'skin', canRevoke: false, isHistory: false };
    }
    if (row.action === 'pause' || row.action === 'focus') {
      return { label: '调度生效中', tone: 'pit', canRevoke: false, isHistory: false };
    }
    return { label: '生效中', tone: 'flesh', canRevoke: false, isHistory: false };
  }
  if (row.starts_at && row.starts_at > nowSec) {
    return { label: '待生效', tone: 'skin', canRevoke: true, isHistory: false };
  }
  return { label: '生效中', tone: 'flesh', canRevoke: true, isHistory: false };
}

function useNoticeBoundaryNowSec(notices: MergedNoticeRow[]): number {
  const [, setTick] = useState(0);
  const boundariesMs = useMemo(() => {
    const set = new Set<number>();
    for (const row of notices) {
      if (row.revoked_at) continue;
      if (typeof row.starts_at === 'number' && Number.isFinite(row.starts_at) && row.starts_at > 0) {
        set.add(Math.ceil(row.starts_at * 1000));
      }
      if (typeof row.expires_at === 'number' && Number.isFinite(row.expires_at) && row.expires_at > 0) {
        set.add(Math.ceil(row.expires_at * 1000));
      }
    }
    return [...set].sort((a, b) => a - b);
  }, [notices]);

  const now = Date.now();
  let phase = 0;
  while (phase < boundariesMs.length && boundariesMs[phase] <= now) {
    phase += 1;
  }
  const nextBoundaryMs = phase < boundariesMs.length ? boundariesMs[phase] : null;

  useEffect(() => {
    if (nextBoundaryMs === null) return;
    const delay = Math.min(2_147_483_647, Math.max(0, nextBoundaryMs - Date.now() + 10));
    const timer = window.setTimeout(() => setTick((v) => v + 1), delay);
    return () => window.clearTimeout(timer);
  }, [nextBoundaryMs]);

  return useMemo(() => Date.now() / 1000, [boundariesMs, phase]);
}

function mergeNotices(broadcasts: BroadcastNotice[] | undefined, siteNotices: SiteNotice[] | undefined): MergedNoticeRow[] {
  const byId = new Map<number, MergedNoticeRow>();
  for (const item of Array.isArray(broadcasts) ? broadcasts : []) {
    if (!item || typeof item !== 'object') continue;
    const numericId = typeof item.id === 'number' ? item.id : Number(item.id);
    if (!Number.isFinite(numericId)) continue;
    const ext = item as BroadcastNotice & { audience?: string; level?: string; public?: boolean };
    byId.set(numericId, {
      id: numericId,
      publisher: item.publisher,
      body: item.body,
      audience: ext.audience ?? (item.action !== 'inform' ? 'agent' : 'human'),
      level: ext.level ?? 'info',
      public: Boolean(ext.public),
      action: item.action ?? 'inform',
      delivered: item.delivered,
      acknowledged: item.acknowledged,
      starts_at: item.starts_at ?? null,
      expires_at: item.expires_at ?? null,
      revoked_at: item.revoked_at ?? null,
    });
  }
  for (const item of Array.isArray(siteNotices) ? siteNotices : []) {
    if (!item || typeof item !== 'object') continue;
    const numericId = typeof item.id === 'number' ? item.id : Number(item.id);
    if (!Number.isFinite(numericId) || byId.has(numericId)) continue;
    byId.set(numericId, {
      id: numericId,
      publisher: 'host',
      body: item.body,
      audience: item.audience ?? 'human',
      level: item.level ?? 'info',
      public: Boolean(item.public),
      action: 'inform',
      delivered: null,
      acknowledged: null,
      starts_at: item.starts_at ?? item.created_at ?? null,
      expires_at: item.expires_at ?? null,
      revoked_at: null,
    });
  }
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

/** Top-level keys the Host `AdminSettings.snapshot()` config payload adds next to
 *  the versioned settings. They are only treated as snapshot evidence when their
 *  value is not itself a valid versioned setting (a Host may legitimately expose
 *  a setting with one of these names). */
const SNAPSHOT_SETTING_KEYS = [
  'goldbach_focus',
  'metacognition',
  'persistent',
  'advanced_worker_authorization',
] as const;

const RETIRED_SETTING_KEYS = new Set(['advanced_worker_overrides']);
const POINTS_META_SETTING_KEYS = new Set([
  'scoring_mode',
  'scoring_mode_version',
  'points_service_configured',
]);

/** A `Record<string, RuntimeSettingValue>` entry always carries the versioned
 *  `value` + `startup` + `overridden` fields. Snapshot fields such as
 *  `goldbach_focus` (no `startup`) or `version: null` do not. */
function isRuntimeSettingValue(value: unknown): value is RuntimeSettingValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return 'value' in record && 'startup' in record && 'overridden' in record;
}

/**
 * Some Hosts answer `GET /api/admin/settings` with `AdminSettings.snapshot()`
 * (`{goldbach_focus, metacognition, persistent, version, controls, deployment}`)
 * instead of the versioned `Record<string, RuntimeSettingValue>` map. Rendering
 * the snapshot as settings produced fake cards and crashed on `version: null`.
 * Detect that shape so callers can fall back to `overview.config.controls`.
 */
function isConfigSnapshot(data: AdminSettingsResponse | null | undefined): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const record = data as Record<string, unknown>;
  if (Array.isArray(record.controls) || Array.isArray(record.deployment)) return true;
  if ('version' in record && !isRuntimeSettingValue(record.version)) return true;
  return SNAPSHOT_SETTING_KEYS.some((key) => key in record && !isRuntimeSettingValue(record[key]));
}

export interface ConfigTabProps {
  active?: boolean;
  overview: AdminOverview | null;
  /** True once the overview request has settled (data or error). */
  overviewReady: boolean;
  overviewError: Error | null;
  onRefreshOverview: () => void;
}

export function ConfigTab({ active = true, overview, overviewReady, overviewError, onRefreshOverview }: ConfigTabProps) {
  const { client, authEpoch, bootstrap } = useSession();
  const plannerFlow = hasPlannerFlowAdmin(bootstrap);

  const siteNoticesQuery = useSiteNoticesQuery(active);
  const siteCacheRef = useRef<{ scope: string; notices: SiteNotice[] } | null>(null);

  const settingsQuery = useAdminRead<AdminSettingsResponse>({
    key: `admin-settings:${authEpoch}`,
    enabled: active,
    fetcher: (signal) => reads.adminSettings(client, signal),
  });

  const refreshNotices = () => {
    siteNoticesQuery.refresh();
    onRefreshOverview();
  };

  const refreshSettings = () => {
    settingsQuery.refresh();
    onRefreshOverview();
  };

  const { scope, error: siteError } = siteNoticesQuery;
  const withdrawn = siteError instanceof ApiError && (siteError.unauthorized || siteError.status === 404);
  const rawSiteNotices = !withdrawn && scope != null ? siteNoticesQuery.data?.notices : undefined;
  const sitePayloadInvalid = !withdrawn && Boolean(siteNoticesQuery.data) && !Array.isArray(rawSiteNotices);
  const siteCache = siteCacheRef.current;
  const siteCacheMatchesScope = siteCache !== null && siteCache.scope === scope;

  useEffect(() => {
    if (withdrawn || scope == null) siteCacheRef.current = null;
    else if (Array.isArray(rawSiteNotices)) siteCacheRef.current = { scope, notices: rawSiteNotices };
    else if (siteCacheRef.current?.scope !== scope) siteCacheRef.current = null;
  }, [rawSiteNotices, scope, withdrawn]);

  /* Same-identity refetch keeps the cached rows; a malformed payload surfaces an
   * explicit warning instead of silently keeping or silently dropping data. A
   * cache from another identity is never reused. */
  const siteNotices = Array.isArray(rawSiteNotices)
    ? rawSiteNotices
    : sitePayloadInvalid && siteCacheMatchesScope
      ? siteCache.notices
      : undefined;
  const siteRowsPresent = Array.isArray(siteNotices) && siteNotices.length > 0;

  const overviewPending = !overviewReady;

  const mergedNotices = useMemo(
    () => mergeNotices(overview?.broadcasts?.notices, siteNotices),
    [overview?.broadcasts?.notices, siteNotices],
  );

  const settingsIsSnapshot = isConfigSnapshot(settingsQuery.data);
  const { entries: settingsEntries, dropped: settingsDroppedCount } = useMemo(() => {
    const data = settingsQuery.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { entries: [] as Array<[string, RuntimeSettingValue]>, dropped: 0 };
    }
    /* A config snapshot is rendered through overview.config.controls, never as settings cards. */
    if (isConfigSnapshot(data)) return { entries: [] as Array<[string, RuntimeSettingValue]>, dropped: 0 };
    const entries: Array<[string, RuntimeSettingValue]> = [];
    let dropped = 0;
    for (const [key, entry] of Object.entries(data)) {
      if (RETIRED_SETTING_KEYS.has(key) || (key === PLANNER_DEFAULT_KEY && !plannerFlow)) continue;
      if (POINTS_META_SETTING_KEYS.has(key) && !isRuntimeSettingValue(entry)) continue;
      if (isRuntimeSettingValue(entry)) entries.push([key, entry]);
      else dropped += 1;
    }
    return { entries, dropped };
  }, [settingsQuery.data, plannerFlow]);

  /* Initial `loading:false` is not enough: a request that has not settled yet has
   * `updatedAt === 0`. The epoch guard also keeps the previous identity's stale
   * payload from counting as settled. */
  const siteNoticesSettled = siteNoticesQuery.updatedAt > 0 || Boolean(siteNoticesQuery.error);
  const noticesLoading =
    mergedNotices.length === 0 && (siteNoticesQuery.loading || !siteNoticesSettled || overviewPending);
  const settingsSettled = settingsQuery.updatedAt > 0 || Boolean(settingsQuery.error);
  const settingsLoading =
    (!settingsQuery.data && !settingsQuery.error && (settingsQuery.loading || !settingsSettled || overviewPending)) ||
    /* A snapshot-only payload can only be rendered through overview.config.controls. */
    (settingsIsSnapshot && !overviewReady);

  /* Engine 3.1.0 removed this key. Ignore it even if an older snapshot still
     advertises it, so the console can never submit the retired payload shape. */
  const overviewControls = useMemo(
    () => (overview?.config?.controls ?? []).filter((control) =>
      !RETIRED_SETTING_KEYS.has(control.key) && (control.key !== PLANNER_DEFAULT_KEY || plannerFlow)),
    [overview?.config?.controls, plannerFlow],
  );

  return (
    <div className="admin-panel">
      <NoticesSection
        active={active}
        refreshing={siteNoticesQuery.loading}
        notices={mergedNotices}
        schedule={overview?.broadcasts?.schedule}
        loading={noticesLoading}
        error={siteNoticesQuery.error}
        overviewError={overviewError}
        hasOverviewData={overview !== null}
        siteRowsPresent={siteRowsPresent}
        sitePayloadInvalid={sitePayloadInvalid}
        onChanged={refreshNotices}
      />

      <section className="card" aria-labelledby="admin-settings-heading">
        <div className="card-head">
          <h2 id="admin-settings-heading">运行时设置</h2>
          <div className="cluster">
            <span className="card-meta">
              {overview?.config?.persistent ? '持久化生效' : '本次运行生效'}
            </span>
            <button type="button" className="button button-small button-quiet" onClick={refreshSettings}>
              刷新设置
            </button>
          </div>
        </div>

        {settingsQuery.error ? (
          <p className="field-error" role="alert" style={{ marginBottom: 14 }}>
            读取运行时设置失败：{errorMessage(settingsQuery.error)}
          </p>
        ) : null}

        {overviewError && (settingsEntries.length > 0 || overviewControls.length > 0) ? (
          <p className="field-hint" role="status" style={{ marginBottom: 14 }}>
            管理员概览读取失败，当前显示上次成功加载或独立可用的运行时设置：{errorMessage(overviewError)}
          </p>
        ) : null}

        {settingsDroppedCount > 0 ? (
          <p className="field-hint" role="status" style={{ marginBottom: 14 }}>
            已跳过 {settingsDroppedCount} 项数据格式异常的运行时设置。
          </p>
        ) : null}

        {settingsEntries.length === 0 && overviewControls.length === 0 ? (
          overviewError ? (
            <p className="field-error" role="alert">
              读取管理员概览失败，运行时设置可能不完整：{errorMessage(overviewError)}
            </p>
          ) : (
            <p className="muted">{settingsLoading ? '正在加载设置…' : '暂无可在线编辑的运行时设置。'}</p>
          )
        ) : (
          <div className="admin-settings-grid">
            {settingsEntries.map(([settingKey, entry]) => (
              <VersionedSettingCard
                key={settingKey}
                active={active}
                settingKey={settingKey}
                entry={entry}
                onSaved={refreshSettings}
                onReload={refreshSettings}
              />
            ))}
            {overviewControls
              .filter((ctrl) => !settingsEntries.some(([k]) => k === ctrl.key))
              .map((control) => (
                <ControlSettingCard
                  key={control.key}
                  active={active}
                  control={control}
                  onSaved={refreshSettings}
                  onReload={refreshSettings}
                />
              ))}
          </div>
        )}
      </section>

    </div>
  );
}

/* ----------------------------- Notices Section ----------------------------- */

function NoticesSection({
  active,
  refreshing,
  notices,
  schedule,
  loading,
  error,
  overviewError,
  hasOverviewData,
  siteRowsPresent,
  sitePayloadInvalid,
  onChanged,
}: {
  active: boolean;
  refreshing: boolean;
  notices: MergedNoticeRow[];
  schedule?: { mode: string; generation: number; task_id?: string | null; deadline?: number | null };
  loading: boolean;
  error: Error | null;
  overviewError: Error | null;
  hasOverviewData: boolean;
  siteRowsPresent: boolean;
  sitePayloadInvalid: boolean;
  onChanged: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();

  const [audience, setAudience] = useState<'human' | 'agent'>('human');
  const [isPublic, setIsPublic] = useState(false);
  const [level, setLevel] = useState<'info' | 'warning' | 'critical'>('info');
  const [action, setAction] = useState<'inform' | 'normal' | 'focus' | 'pause'>('inform');
  const [taskId, setTaskId] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [deadline, setDeadline] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [revokingId, setRevokingId] = useState<number | null>(null);
  const [viewingNotice, setViewingNotice] = useState<MergedNoticeRow | null>(null);
  const requestKeyRef = useRef<{ draft: string; key: string } | null>(null);
  const [receipt, setReceipt] = useState<number | null>(null);
  const [uncertain, setUncertain] = useState(false);

  const boundaryNowSec = useNoticeBoundaryNowSec(notices);

  const { activeNotices, historyNotices } = useMemo(() => {
    const activeList: MergedNoticeRow[] = [];
    const historyList: MergedNoticeRow[] = [];
    for (const row of notices) {
      const st = noticeStatus(row, schedule?.generation, boundaryNowSec);
      if (st.isHistory) historyList.push(row);
      else activeList.push(row);
    }
    return { activeNotices: activeList, historyNotices: historyList };
  }, [notices, schedule?.generation, boundaryNowSec]);

  useUnsavedDraft(Boolean(
    body || taskId || startsAt || expiresAt || deadline || isPublic ||
    audience !== 'human' || level !== 'info' || action !== 'inform'
  ));

  const scheduling = action !== 'inform';
  const draft: Omit<PublishNoticeBody, 'request_key'> = {
    audience: scheduling ? 'agent' : audience,
    public: !scheduling && audience === 'human' && isPublic,
    level,
    action,
    task_id: action === 'focus' ? taskId.trim() : null,
    starts_at: fromDateTimeLocal(startsAt),
    expires_at: fromDateTimeLocal(expiresAt),
    deadline: action === 'focus' || action === 'pause' ? fromDateTimeLocal(deadline) : null,
    body: body.trim(),
  };
  const fingerprint = JSON.stringify(draft);
  const latestDraft = useRef(fingerprint);
  latestDraft.current = fingerprint;
  const { review } = useAdminConfirm(JSON.stringify([active, fingerprint, scheduling && schedule?.generation]));

  useEffect(() => {
    if (scheduling && audience !== 'agent') setAudience('agent');
    if (audience !== 'human' && isPublic) setIsPublic(false);
  }, [scheduling, audience, isPublic]);

  const clearFeedback = () => {
    setFormError('');
    setReceipt(null);
  };

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active || busy || (uncertain && refreshing)) return;
    setFormError('');
    if (!draft.body) {
      setFormError('请输入公告正文。');
      return;
    }
    if (action === 'focus' && !taskId.trim()) {
      setFormError('聚焦模式必须填写目标任务 ID。');
      return;
    }
    if (draft.starts_at != null && draft.expires_at != null && draft.expires_at <= draft.starts_at) {
      setFormError('过期时间需晚于生效时间。');
      return;
    }
    const confirmed = await review({
      title: action === 'pause' ? '发布暂停接单调度广播' : scheduling ? '发布调度广播' : '发布公告',
      body: (
        <AdminPreview rows={[
          ['受众', draft.audience === 'agent' ? '所有已接入智能体' : draft.public ? '匿名访客与全体成员' : '全体登录成员'],
          ['级别与动作', `${level} · ${action}`],
          ['目标任务', draft.task_id || '不限定任务'],
          ['生效时间', draft.starts_at == null ? '立即' : formatTimestamp(draft.starts_at)],
          ['过期时间', draft.expires_at == null ? '未设置' : formatTimestamp(draft.expires_at)],
          ...(action === 'pause' || action === 'focus'
            ? [['交接截止', draft.deadline == null ? '未设置' : formatTimestamp(draft.deadline)] as [string, string]]
            : []),
        ]}>
          <div className="admin-notice-full-body" tabIndex={0} aria-label="待发布正文">{draft.body}</div>
          <p>{action === 'pause'
            ? '智能体将暂停领取新的证明节点，现有租约按截止时间完成或交接。发布 normal 广播可恢复常规调度。'
            : action === 'focus'
              ? '智能体将优先领取目标任务。发布 normal 广播可恢复常规调度。'
              : action === 'normal'
                ? '本次广播将结束当前暂停或聚焦调度，恢复常规接单。需要时可发布新的调度广播。'
                : '发布后可在公告列表撤销，已读内容无法收回。'}</p>
        </AdminPreview>
      ),
      confirmLabel: action === 'pause' ? '确认发布暂停广播' : '确认发布',
    });
    if (!confirmed) return;
    if (requestKeyRef.current?.draft !== fingerprint) {
      requestKeyRef.current = { draft: fingerprint, key: generateRequestKey() };
    }
    const requestKey = requestKeyRef.current.key;
    setBusy(true);
    setReceipt(null);
    setUncertain(false);
    try {
      const result = await commands.publishNotice(client, { ...draft, request_key: requestKey });
      if (!Number.isSafeInteger(result?.id) || result.id <= 0 || (result.request_key && result.request_key !== requestKey)) {
        throw new Error('未收到匹配的公告回执。');
      }
      setReceipt(result.id);
      toast.show(`Host 已接收公告 #${result.id}`, { tone: 'success' });
      onChanged();
      requestKeyRef.current = null;
      if (latestDraft.current !== fingerprint) return;
      setAudience('human');
      setIsPublic(false);
      setLevel('info');
      setAction('inform');
      setTaskId('');
      setStartsAt('');
      setExpiresAt('');
      setDeadline('');
      setBody('');
    } catch (err) {
      const msg = errorMessage(err);
      if (uncertainWrite(err)) {
        setUncertain(true);
        onChanged();
      } else {
        setFormError(msg);
        toast.show(`发布公告失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  const onChangedRef = useRef(onChanged);
  useLayoutEffect(() => {
    onChangedRef.current = onChanged;
  }, [onChanged]);

  const handleRevoke = useCallback(async (row: MergedNoticeRow) => {
    if (revokingId !== null) return;
    const targetScope =
      row.audience === 'agent'
        ? '所有已接入智能体将不再接收该广播'
        : row.public
          ? '首页匿名访客与全体团队成员都将不再看到该公告'
          : '全体登录成员将不再看到该公告';
    const preview = summarizeNoticeBody(row.body).summary;
    const ok = await review({
      title: '撤销公告',
      body: `确认撤销公告 #${row.id}（「${preview}」）？撤销后${targetScope}，该记录会归入历史公告区且不可恢复。`,
      confirmLabel: '确认撤销',
      tone: 'danger',
    });
    if (!ok) return;
    setRevokingId(row.id);
    try {
      const result = await commands.revokeNotice(client, row.id);
      if (!result?.revoked) throw new Error('未收到撤销回执。');
      toast.show(`公告 #${row.id} 已撤销`, { tone: 'success' });
      onChangedRef.current();
    } catch (err) {
      if (uncertainWrite(err)) {
        toast.show(`公告 #${row.id} 撤销结果待确认，正在重新读取公告列表。`, { tone: 'error' });
        onChangedRef.current();
      } else {
        toast.show(`撤销公告失败：${errorMessage(err)}`, { tone: 'error' });
      }
    } finally {
      setRevokingId(null);
    }
  }, [client, review, revokingId, toast]);

  const scheduleGeneration = schedule?.generation;
  const columns = useMemo<Array<DataColumn<MergedNoticeRow>>>(
    () => [
      { key: 'id', header: 'ID', mono: true, sortValue: (row) => row.id, render: (row) => `#${row.id}` },
      {
        key: 'scope',
        header: '受众与级别',
        render: (row) => (
          <div className="admin-badge-list">
            <Badge tone={noticeLevelTone(row.level)}>{row.level}</Badge>
            <Badge tone="muted">{row.audience === 'agent' ? '智能体' : '成员'}</Badge>
            {row.public ? <Badge tone="skin">公开</Badge> : null}
          </div>
        ),
      },
      { key: 'action', header: '动作', mono: true, render: (row) => row.action },
      {
        key: 'body',
        header: '公告摘要',
        render: (row) => {
          const { summary, truncated } = summarizeNoticeBody(row.body);
          return (
            <div className="admin-cell-wrap admin-notice-summary-cell">
              <span>{summary}</span>
              {truncated ? (
                <button
                  type="button"
                  className="admin-link-button"
                  onClick={() => setViewingNotice(row)}
                >
                  查看全文
                </button>
              ) : null}
              {row.starts_at || row.expires_at ? (
                <span className="admin-cell-sub">
                  {row.starts_at ? `生效 ${formatTimestamp(row.starts_at)}` : ''}
                  {row.starts_at && row.expires_at ? ' · ' : ''}
                  {row.expires_at ? `截止 ${formatTimestamp(row.expires_at)}` : ''}
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'stats',
        header: '送达 / 确认',
        mono: true,
        hideOnMobile: true,
        render: (row) =>
          row.delivered !== null && row.acknowledged !== null ? `${row.delivered} / ${row.acknowledged}` : '—',
      },
      {
        key: 'status',
        header: '状态',
        render: (row) => {
          const st = noticeStatus(row, scheduleGeneration, boundaryNowSec);
          return <Badge tone={st.tone}>{st.label}</Badge>;
        },
      },
      {
        key: 'actions',
        header: '操作',
        render: (row) => {
          const st = noticeStatus(row, scheduleGeneration, boundaryNowSec);
          return (
            <div className="admin-cell-actions">
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => setViewingNotice(row)}
              >
                详情
              </button>
              <button
                type="button"
                className="button button-small button-danger"
                disabled={!st.canRevoke || revokingId === row.id}
                onClick={() => void handleRevoke(row)}
              >
                {revokingId === row.id ? '撤销中…' : '撤销'}
              </button>
            </div>
          );
        },
      },
    ],
    [boundaryNowSec, handleRevoke, revokingId, scheduleGeneration],
  );

  return (
    <section className="card" aria-labelledby="admin-notices-heading">
      <div className="card-head">
        <h2 id="admin-notices-heading">站点公告与调度广播</h2>
        <button type="button" className="button button-small button-quiet" disabled={refreshing || busy} onClick={onChanged}>
          刷新公告
        </button>
        {schedule ? (
          <span className="card-meta">
            当前调度：{schedule.mode} · 代次 {schedule.generation}
            {schedule.task_id ? ` · ${schedule.task_id}` : ''}
          </span>
        ) : null}
      </div>

      <form className="stack" onSubmit={(event) => void handlePublish(event)}>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">受众</span>
            <select
              className="select"
              value={audience}
              disabled={scheduling}
              onChange={(event) => {
                clearFeedback();
                setAudience(event.target.value as 'human' | 'agent');
              }}
            >
              <option value="human">成员（站点公告）</option>
              <option value="agent">智能体（调度广播）</option>
            </select>
          </label>

          <label className="field">
            <span className="field-label">级别</span>
            <select
              className="select"
              value={level}
              onChange={(event) => {
                clearFeedback();
                setLevel(event.target.value as 'info' | 'warning' | 'critical');
              }}
            >
              <option value="info">info（信息）</option>
              <option value="warning">warning（提醒）</option>
              <option value="critical">critical（紧急）</option>
            </select>
          </label>

          <div className="field">
            <div className="admin-field-label-row">
              <label className="field-label" htmlFor="admin-notice-action">动作</label>
              <SettingHelpTip
                label="广播动作"
                text="inform 仅发布文字通知；focus 引导所有已接入智能体优先聚焦目标任务；pause 暂停智能体领取新节点（需随后发 normal 恢复）；normal 恢复常规调度。"
              />
            </div>
            <select
              id="admin-notice-action"
              className="select"
              value={action}
              onChange={(event) => {
                clearFeedback();
                setAction(event.target.value as 'inform' | 'normal' | 'focus' | 'pause');
              }}
            >
              <option value="inform">inform（普通通知）</option>
              <option value="focus">focus（聚焦指定任务）</option>
              <option value="pause">pause（暂停接单）</option>
              <option value="normal">normal（恢复正常调度）</option>
            </select>
          </div>

          <label className="field">
            <span className="field-label">目标任务 ID（仅 focus）</span>
            <input
              type="text"
              className="input"
              placeholder="例如 L-task-001"
              disabled={action !== 'focus'}
              required={action === 'focus'}
              value={taskId}
              onChange={(event) => {
                clearFeedback();
                setTaskId(event.target.value);
              }}
            />
          </label>

          <label className="field">
            <span className="field-label">生效时间（可选）</span>
            <input
              type="datetime-local"
              className="input"
              value={startsAt}
              onChange={(event) => {
                clearFeedback();
                setStartsAt(event.target.value);
              }}
            />
          </label>

          <label className="field">
            <span className="field-label">过期时间（可选）</span>
            <input
              type="datetime-local"
              className="input"
              value={expiresAt}
              onChange={(event) => {
                clearFeedback();
                setExpiresAt(event.target.value);
              }}
            />
          </label>

          {action === 'focus' || action === 'pause' ? (
            <label className="field">
              <span className="field-label">交接截止时间（可选）</span>
              <input
                type="datetime-local"
                className="input"
                value={deadline}
                onChange={(event) => {
                  clearFeedback();
                  setDeadline(event.target.value);
                }}
              />
            </label>
          ) : null}

          <div className="field field-wide">
            <div className="admin-field-label-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={isPublic}
                  disabled={audience !== 'human'}
                  onChange={(event) => {
                    clearFeedback();
                    setIsPublic(event.target.checked);
                  }}
                />
                <span>匿名访客可见（仅成员站点公告可公开展示）</span>
              </label>
              <SettingHelpTip
                label="匿名访客可见"
                text="开启后公告将展示在公开首页顶部与 /notices 页面，未登录访客也可阅读；关闭时仅登录成员可见。调度广播（agent）不支持公开。"
              />
            </div>
          </div>

          <label className="field field-wide">
            <span className="field-label">公告正文</span>
            <textarea
              className="textarea"
              required
              maxLength={4096}
              placeholder="输入要向成员或智能体发布的公告内容…"
              value={body}
              onChange={(event) => {
                clearFeedback();
                setBody(event.target.value);
              }}
            />
          </label>
        </div>

        {formError ? (
          <p className="field-error" role="alert">
            {formError}
          </p>
        ) : null}
        {uncertain && (
          <p className="field-error" role="alert">
            发布结果尚未确认。{refreshing ? '正在重新读取公告列表。' : '请先核对下方公告记录。'}
            {requestKeyRef.current?.draft === fingerprint ? '重试原稿将复用同一请求编号。' : '内容已变更，再次提交会创建新公告。'}
          </p>
        )}
        {receipt !== null && (
          <p className="hint" role="status">
            Host 已接收公告 #{receipt}。{notices.some((item) => item.id === receipt)
              ? '已在公告列表中核对。' : '当前列表尚未返回该记录。'}
          </p>
        )}

        <div className="cluster">
          <button
            type="submit"
            className={`button button-small ${scheduling || draft.public ? 'button-danger' : 'button-primary'}`}
            disabled={busy || (uncertain && refreshing)}
          >
            {busy ? '发布中…' : '发布公告'}
          </button>
        </div>
      </form>

      <div style={{ marginTop: 22 }}>
        {notices.length === 0 && (error || overviewError) ? (
          <p className="field-error" role="alert">
            {error && overviewError
              ? `读取公告失败：站点公告（${errorMessage(error)}）；管理员概览（${errorMessage(overviewError)}）`
              : error
                ? `读取公告失败：${errorMessage(error)}`
                : `读取管理员概览失败，无法加载公告：${errorMessage(overviewError)}`}
          </p>
        ) : (
          <>
            {sitePayloadInvalid ? (
              <p className="field-hint" role="status" style={{ marginBottom: 10 }}>
                站点公告响应格式异常，
                {siteRowsPresent ? '显示上次成功加载的站点公告。' : '已忽略本次数据。'}
              </p>
            ) : null}
            {error ? (
              <p className="field-hint" role="status" style={{ marginBottom: 10 }}>
                {siteRowsPresent
                  ? '站点公告刷新失败，显示上次成功加载的站点公告（可能不是最新）：'
                  : overviewError
                    ? '站点公告读取失败，且管理员概览读取失败，当前公告可能不是最新：'
                    : '站点公告读取失败，当前仅显示管理员概览中的公告：'}
                {errorMessage(error)}
              </p>
            ) : null}
            {overviewError ? (
              <p className="field-hint" role="status" style={{ marginBottom: 10 }}>
                {hasOverviewData
                  ? '管理员概览读取失败，显示上次成功加载的概览数据（可能不是最新）：'
                  : '管理员概览读取失败，当前仅显示站点公告，公告可能不完整：'}
                {errorMessage(overviewError)}
              </p>
            ) : null}
            <NoticeTables
              activeNotices={activeNotices}
              historyNotices={historyNotices}
              columns={columns}
              loading={loading}
            />
          </>
        )}
      </div>

      <Modal
        open={Boolean(viewingNotice)}
        onClose={() => setViewingNotice(null)}
        title={viewingNotice ? `公告详情 #${viewingNotice.id}` : '公告详情'}
        size="md"
        footer={
          <button type="button" className="button button-small button-primary" onClick={() => setViewingNotice(null)}>
            关闭
          </button>
        }
      >
        {viewingNotice ? (() => {
          const st = noticeStatus(viewingNotice, schedule?.generation, boundaryNowSec);
          return (
            <div className="stack">
              <div className="admin-badge-list">
                <Badge tone={noticeLevelTone(viewingNotice.level)}>{viewingNotice.level}</Badge>
                <Badge tone="muted">{viewingNotice.audience === 'agent' ? '智能体' : '成员'}</Badge>
                {viewingNotice.public ? <Badge tone="skin">公开</Badge> : null}
                <Badge tone="muted">动作：{viewingNotice.action}</Badge>
                <Badge tone={st.tone}>{st.label}</Badge>
              </div>
              <dl className="kv">
                <dt>发布者</dt>
                <dd>{viewingNotice.publisher}</dd>
                <dt>生效时间</dt>
                <dd>{formatTimestamp(viewingNotice.starts_at)}</dd>
                <dt>过期时间</dt>
                <dd>{viewingNotice.expires_at ? formatTimestamp(viewingNotice.expires_at) : '未设置'}</dd>
                {viewingNotice.revoked_at ? (
                  <>
                    <dt>撤销时间</dt>
                    <dd>{formatTimestamp(viewingNotice.revoked_at)}</dd>
                  </>
                ) : null}
                {viewingNotice.delivered !== null && viewingNotice.acknowledged !== null ? (
                  <>
                    <dt>送达 / 确认</dt>
                    <dd>{`${viewingNotice.delivered} / ${viewingNotice.acknowledged}`}</dd>
                  </>
                ) : null}
              </dl>
              <div className="admin-notice-full-body">{viewingNotice.body}</div>
            </div>
          );
        })() : null}
      </Modal>
    </section>
  );
}

const NoticeTables = memo(function NoticeTables({
  activeNotices,
  historyNotices,
  columns,
  loading,
}: {
  activeNotices: MergedNoticeRow[];
  historyNotices: MergedNoticeRow[];
  columns: Array<DataColumn<MergedNoticeRow>>;
  loading: boolean;
}) {
  return (
    <>
      <DataTable
        rows={activeNotices}
        columns={columns}
        rowKey={(row) => String(row.id)}
        caption="现有公告列表"
        loading={loading}
        empty={historyNotices.length > 0 ? '当前无生效中的公告（下方历史区有历史记录）' : '暂无公告'}
        pageSize={10}
      />
      <details
        className="admin-details"
        style={{ marginTop: 14 }}
        data-empty={historyNotices.length === 0 ? 'true' : undefined}
        open={activeNotices.length === 0 && historyNotices.length > 0}
      >
        <summary>
          <span>历史公告（已过期 / 已撤销 / 已替代）</span>
          <span className="card-meta">{historyNotices.length} 条</span>
        </summary>
        {historyNotices.length === 0 ? (
          <p className="muted" style={{ padding: '12px 16px', margin: 0 }}>
            暂无已过期、已撤销或被新调度替代的历史公告。
          </p>
        ) : (
          <DataTable
            rows={historyNotices}
            columns={columns}
            rowKey={(row) => String(row.id)}
            label="历史公告列表"
            pageSize={10}
          />
        )}
      </details>
    </>
  );
});

/** Compute the next CAS `expected` token (and resolved value for resets) immediately
 *  after a successful `POST /api/admin/settings`, without waiting for the async
 *  `onSaved()` refetch to deliver updated props. */
function resolveWriteOutcome(
  updated: unknown,
  hasVersion: boolean,
  startup: unknown,
  submittedValue: unknown,
): { hasExpected: boolean; expected: unknown; resolvedValue: unknown; version?: number } {
  const record =
    updated && typeof updated === 'object' ? (updated as Record<string, unknown>) : null;
  if (!record || record.ok === false || (!('value' in record) && record.ok !== true)) {
    throw new Error('Host 未确认设置已更新。');
  }
  const resolvedValue =
    record && 'value' in record ? record.value : submittedValue === null ? startup : submittedValue;
  if (record && typeof record.version === 'number') {
    return { hasExpected: true, expected: record.version, resolvedValue, version: record.version };
  }
  if (!hasVersion) {
    return { hasExpected: true, expected: resolvedValue, resolvedValue };
  }
  return { hasExpected: false, expected: undefined, resolvedValue };
}

/* -------------------------- Versioned Setting Card ------------------------- */

/** Only known permission, backend, sandbox and capacity controls require a second step. */
function useSettingReview(active: boolean, key: string, current: RuntimeSettingValue, expected: unknown, draft: unknown) {
  const { review } = useAdminConfirm(JSON.stringify([active, key, current, expected, draft]));
  const meta = SETTING_LABELS[key];
  return (value: unknown) => {
    if (!active) return false;
    if (!meta) return true;
    const reset = value === null;
    return review({
      title: reset ? '恢复启动值' : '修改运行时设置',
      confirmLabel: reset ? '确认恢复启动值' : '确认保存设置',
      body: (
        <AdminPreview rows={[
          ['设置', `${meta.label}（${key}）`],
          ['当前值', formatSettingValue(current.value)],
          [typeof current.version === 'number' ? '提交版本' : '预期原值',
            typeof current.version === 'number' ? `v${expected}` : formatSettingValue(expected)],
          ['目标值', formatSettingValue(reset ? current.startup : value)],
        ]}>
          <p>{meta.effect}</p>
          <p className="hint">生效后可再次修改。{reset ? '恢复启动值会替换当前覆盖值和未保存草稿。' : '可用「恢复启动值」撤去覆盖。'}</p>
        </AdminPreview>
      ),
    });
  };
}

interface VersionedSettingCardProps {
  active: boolean;
  settingKey: string;
  entry: RuntimeSettingValue | null | undefined;
  onSaved: () => void;
  onReload: () => void;
}

/** Defensive shell: a malformed settings entry must render nothing instead of
 *  throwing while reading `entry.value` (e.g. Host snapshot `version: null`). */
function VersionedSettingCard(props: VersionedSettingCardProps) {
  if (!isRuntimeSettingValue(props.entry)) return null;
  return <VersionedSettingCardBody {...props} entry={props.entry} />;
}

function describeSetting({ value, version }: RuntimeSettingValue) {
  return typeof version === 'number' ? `v${version}（${formatSettingValue(value)}）` : formatSettingValue(value);
}

function VersionedSettingCardBody({
  active,
  settingKey,
  entry,
  onSaved,
  onReload,
}: VersionedSettingCardProps & { entry: RuntimeSettingValue }) {
  const { client } = useSession();
  const toast = useToast();

  // Keep the original value and version together, even if a refetch observes
  // the same value at a newer version. Only an explicit reapply changes the base.
  const [edit, setEdit] = useState<{ base: RuntimeSettingValue; draft: string | boolean } | null>(null);
  // A read started before the write may return a fresh copy of the old version.
  const baseline = entry.version ?? entry;
  const [saved, setSaved] = useState<{ previous: typeof baseline; next: RuntimeSettingValue } | null>(null);
  const current = saved?.previous === baseline ? saved.next : entry;
  useUnsavedDraft(edit !== null);
  const base = edit?.base ?? current;
  const changed =
    edit !== null &&
    (base.version !== current.version || JSON.stringify(base.value) !== JSON.stringify(current.value));
  const isBool = typeof base.value === 'boolean' || typeof base.startup === 'boolean';
  const isNumber = !isBool && (typeof base.value === 'number' || typeof base.startup === 'number');
  const isJson = !isBool && !isNumber && typeof base.value === 'object' && base.value !== null;

  const formatDraft = (val: unknown): string | boolean =>
    isBool ? Boolean(val) : isJson ? JSON.stringify(val, null, 2) : String(val ?? '');

  const draft = edit?.draft ?? formatDraft(current.value);
  const setDraft = (draft: string | boolean) => setEdit({ base, draft });
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const meta = SETTING_LABELS[settingKey];
  const plannerQuota = settingKey === PLANNER_DEFAULT_KEY;
  const expected = typeof base.version === 'number' ? base.version : base.value;
  const reviewSetting = useSettingReview(active, settingKey, current, expected, draft);

  const writeValue = async (value: unknown) => {
    if (busy || !await reviewSetting(value)) return;
    // Even a reset without a draft needs a frozen base through a 409 refresh.
    if (!edit) setEdit({ base, draft });
    setBusy(true);
    setLocalError(null);
    setConflict(null);
    try {
      const updated = await commands.updateSetting(client, { key: settingKey, expected, value });
      const outcome = resolveWriteOutcome(updated, typeof base.version === 'number', base.startup, value);
      // A follow-up edit may begin before the post-save GET completes.
      setSaved({
        previous: baseline,
        next: {
          ...base,
          value: outcome.resolvedValue,
          version: outcome.version ?? base.version,
        },
      });
      setEdit(null);
      toast.show(`${meta?.label ?? settingKey} 已提交，正在刷新设置`, { tone: 'success' });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const msg = '设置已被其他管理员更新（409 冲突）。';
        setConflict(msg);
        toast.show(msg, { tone: 'error' });
        // Refresh the comparison without discarding the draft. The server
        // may already have moved on from the last version shown in the card.
        onReload();
      } else if (uncertainWrite(err)) {
        setLocalError('设置保存结果尚未确认。已请求重新读取设置，请核对当前值和版本后再操作。');
        onReload();
      } else {
        if (!edit) setEdit(null);
        const msg = errorMessage(err);
        setLocalError(msg);
        toast.show(`保存设置失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    let parsed: unknown;
    if (plannerQuota) {
      if (!validPlannerQuota(draft)) {
        setLocalError(`请输入 0 到 ${MAX_PLANNER_QUOTA} 之间的整数。`);
        return;
      }
      parsed = Number(draft);
    } else if (isBool) {
      parsed = Boolean(draft);
    } else if (isNumber) {
      parsed = Number(draft);
      if (!Number.isFinite(parsed)) {
        setLocalError('请输入有效的数值。');
        return;
      }
    } else if (isJson) {
      try {
        parsed = JSON.parse(String(draft));
      } catch {
        setLocalError('请输入有效的 JSON。');
        return;
      }
    } else {
      parsed = String(draft);
    }
    void writeValue(parsed);
  };

  const handleReload = () => {
    setEdit(null);
    setSaved(null);
    setConflict(null);
    setLocalError(null);
    onReload();
  };

  const handleReapply = () => {
    setEdit({ base: current, draft });
    setConflict(null);
    setLocalError(null);
  };

  const inputId = `admin-setting-${settingKey}`;

  return (
    <article className="admin-setting-card" data-setting-key={settingKey}>
      <div className="admin-setting-head">
        <div className="admin-field-label-row">
          <label htmlFor={inputId}>{meta?.label ?? settingKey}</label>
          <SettingHelpTip
            label={meta?.label ?? settingKey}
            text={
              meta?.effect ??
              meta?.help ??
              '修改后立即提交至当前 Host 运行时配置（带乐观锁并发保护），可随时点击「恢复启动值」回到启动默认参数。'
            }
          />
        </div>
        <div className="cluster">
          {typeof current.version === 'number' ? <Badge tone="muted">v{current.version}</Badge> : null}
          {entry.overridden ? <Badge tone="skin">已覆盖</Badge> : null}
        </div>
      </div>
      <span className="admin-setting-key">{settingKey}</span>
      {meta?.help ? <p className="field-hint">{meta.help}</p> : null}
      <div className="admin-setting-meta">
        <span>当前：{formatSettingValue(current.value)}</span>
        <span className="dot-sep" aria-hidden="true">·</span>
        <span>启动值：{formatSettingValue(entry.startup)}</span>
      </div>

      {conflict || changed ? (
        <div className="admin-conflict" role="alert">
          {conflict ? <span>{conflict}</span> : null}
          {changed ? (
            <span className="admin-cell-wrap">
              编辑时 {describeSetting(base)}，当前 {describeSetting(current)}，草稿为{formatSettingValue(draft)}。
              重新应用后仍需保存。
            </span>
          ) : null}
          {edit ? <span>刷新重载会放弃草稿。</span> : null}
          <button type="button" className="button button-small button-quiet" disabled={busy} onClick={handleReload}>
            刷新重载
          </button>
          {changed ? (
            <button type="button" className="button button-small button-primary" disabled={busy} onClick={handleReapply}>
              重新应用草稿
            </button>
          ) : null}
        </div>
      ) : null}

      <form className="admin-setting-form" onSubmit={handleSubmit}>
        {isBool ? (
          <label className="checkbox-row">
            <input
              id={inputId}
              type="checkbox"
              role="switch"
              className="switch"
              disabled={busy}
              checked={Boolean(draft)}
              onChange={(event) => setDraft(event.target.checked)}
            />
            <span>{Boolean(draft) ? '开启' : '关闭'}</span>
          </label>
        ) : isJson ? (
          <textarea
            id={inputId}
            className="textarea admin-mono-textarea"
            rows={4}
            disabled={busy}
            value={String(draft)}
            onChange={(event) => setDraft(event.target.value)}
          />
        ) : (
          <input
            id={inputId}
            type={isNumber ? 'number' : 'text'}
            {...(plannerQuota ? { min: 0, max: MAX_PLANNER_QUOTA, step: 1, required: true } : {})}
            className="input"
            disabled={busy}
            value={String(draft)}
            onChange={(event) => setDraft(event.target.value)}
          />
        )}

        {localError ? (
          <p className="field-error" role="alert">
            {localError}
          </p>
        ) : null}

        <div className="cluster">
          <button type="submit" className="button button-primary button-small" disabled={busy}>
            {busy ? '保存中…' : '保存设置'}
          </button>
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={busy || !entry.overridden}
            onClick={() => void writeValue(null)}
          >
            恢复启动值
          </button>
        </div>
      </form>
    </article>
  );
}

/* ------------------------- Overview Control Card --------------------------- */

function ControlSettingCard({
  active,
  control,
  onSaved,
  onReload,
}: {
  active: boolean;
  control: SettingControl;
  onSaved: () => void;
  onReload: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();

  const formatDraft = (val: unknown): string | boolean =>
    control.boolean ? Boolean(val) : control.json ? JSON.stringify(val, null, 2) : String(val ?? '');

  const expectedToken = typeof control.version === 'number' ? control.version : control.value;
  const baselineKey = JSON.stringify([control.value, control.version ?? null, Boolean(control.overridden)]);
  const [syncedKey, setSyncedKey] = useState(baselineKey);
  const [expected, setExpected] = useState<unknown>(expectedToken);
  const [draft, setDraft] = useState<string | boolean>(() => formatDraft(control.value));
  const [dirty, setDirty] = useState(false);
  useUnsavedDraft(dirty);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const reviewSetting = useSettingReview(active, control.key, control, expected, draft);

  if (!dirty && !busy && !conflict && baselineKey !== syncedKey) {
    setSyncedKey(baselineKey);
    setExpected(expectedToken);
    setDraft(formatDraft(control.value));
    setConflict(null);
  }

  const writeValue = async (value: unknown) => {
    if (busy || !await reviewSetting(value)) return;
    setBusy(true);
    setLocalError(null);
    setConflict(null);
    try {
      const updated = await commands.updateSetting(client, { key: control.key, expected, value });
      const outcome = resolveWriteOutcome(
        updated,
        typeof control.version === 'number',
        control.startup,
        value,
      );
      if (outcome.hasExpected) setExpected(outcome.expected);
      setDirty(false);
      if (value === null) setDraft(formatDraft(outcome.resolvedValue));
      toast.show(`${control.label} 已提交，正在刷新设置`, { tone: 'success' });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const msg = '配置已被其他管理员更新（409 冲突），请先刷新重载后再保存。';
        setConflict(msg);
        toast.show(msg, { tone: 'error' });
      } else if (uncertainWrite(err)) {
        setLocalError('配置保存结果尚未确认。已请求重新读取配置，请核对当前值和版本后再操作。');
        onReload();
      } else {
        const msg = errorMessage(err);
        setLocalError(msg);
        toast.show(`保存配置失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (control.key === PLANNER_DEFAULT_KEY && !validPlannerQuota(draft)) {
      setLocalError(`请输入 0 到 ${MAX_PLANNER_QUOTA} 之间的整数。`);
      return;
    }
    try {
      const parsed = control.json
        ? JSON.parse(String(draft))
        : control.choices || control.text
          ? String(draft)
          : control.boolean
            ? Boolean(draft)
            : Number(draft);
      if (control.json && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
        throw new TypeError('invalid');
      }
      void writeValue(parsed);
    } catch {
      setLocalError('请输入有效的 JSON 对象。');
    }
  };

  const handleReload = () => {
    setDirty(false);
    setSyncedKey(baselineKey);
    setExpected(expectedToken);
    setDraft(formatDraft(control.value));
    setConflict(null);
    setLocalError(null);
    onReload();
  };

  const inputId = `admin-ctrl-${control.key}`;

  const knownMeta = SETTING_LABELS[control.key];

  return (
    <article className="admin-setting-card" data-setting-key={control.key}>
      <div className="admin-setting-head">
        <div className="admin-field-label-row">
          <label htmlFor={inputId}>{control.label}</label>
          <SettingHelpTip
            label={control.label}
            text={
              knownMeta?.effect ??
              control.help ??
              '修改后按当前 Host 策略即时生效，可随时点击「恢复启动值」回到启动默认配置。'
            }
          />
        </div>
        {control.overridden ? <Badge tone="skin">已覆盖</Badge> : null}
      </div>
      <span className="admin-setting-key">{control.key}</span>
      {control.help ? <p className="field-hint">{control.help}</p> : null}
      <div className="admin-setting-meta">
        <span>当前：{formatSettingValue(control.value, control.choices)}</span>
        <span className="dot-sep" aria-hidden="true">·</span>
        <span>启动值：{formatSettingValue(control.startup, control.choices)}</span>
      </div>

      {conflict ? (
        <div className="admin-conflict" role="alert">
          <span>{conflict}</span>
          <button type="button" className="button button-small button-primary" onClick={handleReload}>
            刷新重载
          </button>
        </div>
      ) : null}

      <form className="admin-setting-form" onSubmit={handleSubmit}>
        {control.choices ? (
          <select
            id={inputId}
            className="select"
            disabled={busy}
            value={String(draft)}
            onChange={(event) => {
              setDirty(true);
              setDraft(event.target.value);
            }}
          >
            {Object.entries(control.choices).map(([val, title]) => (
              <option key={val} value={val} disabled={(control.disabled_choices ?? []).includes(val)}>
                {title}
              </option>
            ))}
          </select>
        ) : control.boolean ? (
          <label className="checkbox-row">
            <input
              id={inputId}
              type="checkbox"
              role="switch"
              className="switch"
              disabled={busy}
              checked={Boolean(draft)}
              onChange={(event) => {
                setDirty(true);
                setDraft(event.target.checked);
              }}
            />
            <span>{Boolean(draft) ? '开启' : '关闭'}</span>
          </label>
        ) : control.json ? (
          <textarea
            id={inputId}
            className="textarea admin-mono-textarea"
            rows={4}
            disabled={busy}
            value={String(draft)}
            onChange={(event) => {
              setDirty(true);
              setDraft(event.target.value);
            }}
          />
        ) : (
          <input
            id={inputId}
            type={control.text ? 'text' : 'number'}
            className="input"
            disabled={busy}
            min={control.min}
            max={control.max}
            step={control.integer ? 1 : 'any'}
            required={!control.text}
            value={String(draft)}
            onChange={(event) => {
              setDirty(true);
              setDraft(event.target.value);
            }}
          />
        )}

        {localError ? (
          <p className="field-error" role="alert">
            {localError}
          </p>
        ) : null}

        <div className="cluster">
          <button type="submit" className="button button-primary button-small" disabled={busy}>
            {busy ? '应用中…' : '应用'}
          </button>
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={busy || !control.overridden}
            onClick={() => void writeValue(null)}
          >
            恢复启动值
          </button>
        </div>
      </form>
    </article>
  );
}
