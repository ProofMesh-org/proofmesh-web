/* Tab 3: 公告与设置 (config)
 *
 * - Site & agent broadcast notices: reads /api/site-notices + overview.broadcasts,
 *   publishes via POST /api/admin/notices (with idempotent request_key) and revokes
 *   via POST /api/admin/notices/revoke (confirmed via useConfirm()).
 * - Runtime settings: reads GET /api/admin/settings (versioned optimistic concurrency)
 *   plus overview.config.controls and dedicated advanced_worker_overrides ({ key, member_id, value }).
 *   Surfaces 409 Conflict clearly with a one-click refresh/reload action.
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands, reads } from '@/api/endpoints';
import type {
  AdminOverview,
  AdminSettingsResponse,
  BroadcastNotice,
  RuntimeSettingValue,
  SettingControl,
  SiteNotice,
  SiteNoticesResponse,
} from '@/api/types';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import {
  formatSettingValue,
  formatTimestamp,
  fromDateTimeLocal,
  generateRequestKey,
  SETTING_LABELS,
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

function noticeStatus(
  row: MergedNoticeRow,
  scheduleGeneration?: number,
): { label: string; tone: 'flesh' | 'skin' | 'pit' | 'muted'; canRevoke: boolean } {
  const nowSec = Date.now() / 1000;
  if (row.revoked_at) return { label: '已撤销', tone: 'muted', canRevoke: false };
  if (row.expires_at && row.expires_at <= nowSec) return { label: '已过期', tone: 'muted', canRevoke: false };
  if (row.action !== 'inform') {
    if (scheduleGeneration && row.id < scheduleGeneration) {
      return { label: '已替代', tone: 'muted', canRevoke: false };
    }
    if (row.starts_at && row.starts_at > nowSec) {
      return { label: '待生效', tone: 'skin', canRevoke: true };
    }
    if (row.action === 'pause' || row.action === 'focus') {
      return { label: '调度生效中', tone: 'pit', canRevoke: false };
    }
    return { label: '生效中', tone: 'flesh', canRevoke: false };
  }
  if (row.starts_at && row.starts_at > nowSec) {
    return { label: '待生效', tone: 'skin', canRevoke: true };
  }
  return { label: '生效中', tone: 'flesh', canRevoke: true };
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
  overview: AdminOverview | null;
  /** True once the overview request has settled (data or error). */
  overviewReady: boolean;
  overviewError: Error | null;
  onRefreshOverview: () => void;
}

export function ConfigTab({ overview, overviewReady, overviewError, onRefreshOverview }: ConfigTabProps) {
  const { client, authEpoch } = useSession();

  /* Track which authEpoch a payload was fetched for. `useQuery` keeps the previous
   * `data` for one render after a key change (the reset effect runs post-commit),
   * so a plain ref cache would leak the previous identity's notices for a frame. */
  const siteDataEpochRef = useRef(authEpoch);
  const siteCacheRef = useRef<{ epoch: number; notices: SiteNotice[] } | null>(null);

  const siteNoticesQuery = useQuery<SiteNoticesResponse>({
    key: `admin-site-notices:${authEpoch}`,
    fetcher: (signal) => {
      siteDataEpochRef.current = authEpoch;
      return reads.siteNotices(client, signal);
    },
  });

  const settingsQuery = useQuery<AdminSettingsResponse>({
    key: `admin-settings:${authEpoch}`,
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

  /* Identity isolation: only trust payloads fetched for the current authEpoch.
   * This hides the previous epoch's data from the very first render after a token
   * change, before the hook's key-reset effect has cleared it. */
  const siteDataForEpoch = siteDataEpochRef.current === authEpoch ? siteNoticesQuery.data : undefined;
  const rawSiteNotices = siteDataForEpoch?.notices;
  const sitePayloadInvalid = Boolean(siteDataForEpoch) && !Array.isArray(rawSiteNotices);
  const siteCache = siteCacheRef.current;
  const siteCacheMatchesEpoch = siteCache !== null && siteCache.epoch === authEpoch;

  useEffect(() => {
    if (Array.isArray(rawSiteNotices)) siteCacheRef.current = { epoch: authEpoch, notices: rawSiteNotices };
  }, [rawSiteNotices, authEpoch]);

  /* Same-identity refetch keeps the cached rows; a malformed payload surfaces an
   * explicit warning instead of silently keeping or silently dropping data. A
   * cache from another identity is never reused. */
  const siteNotices = Array.isArray(rawSiteNotices)
    ? rawSiteNotices
    : sitePayloadInvalid && siteCacheMatchesEpoch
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
      if (isRuntimeSettingValue(entry)) entries.push([key, entry]);
      else dropped += 1;
    }
    return { entries, dropped };
  }, [settingsQuery.data]);

  /* Initial `loading:false` is not enough: a request that has not settled yet has
   * `updatedAt === 0`. The epoch guard also keeps the previous identity's stale
   * payload from counting as settled. */
  const siteNoticesSettled =
    siteDataEpochRef.current === authEpoch &&
    (siteNoticesQuery.updatedAt > 0 || Boolean(siteNoticesQuery.error));
  const noticesLoading =
    mergedNotices.length === 0 && (siteNoticesQuery.loading || !siteNoticesSettled || overviewPending);
  const settingsSettled = settingsQuery.updatedAt > 0 || Boolean(settingsQuery.error);
  const settingsLoading =
    (!settingsQuery.data && !settingsQuery.error && (settingsQuery.loading || !settingsSettled || overviewPending)) ||
    /* A snapshot-only payload can only be rendered through overview.config.controls. */
    (settingsIsSnapshot && !overviewReady);

  const overviewControls = useMemo(
    () => (overview?.config?.controls ?? []).filter((ctrl) => ctrl.key !== 'advanced_worker_overrides'),
    [overview?.config?.controls],
  );

  const advancedOverrideValue = useMemo(() => {
    const fromOverview = overview?.config?.controls?.find((ctrl) => ctrl.key === 'advanced_worker_overrides')?.value;
    if (fromOverview && typeof fromOverview === 'object' && !Array.isArray(fromOverview)) {
      return fromOverview as Record<string, unknown>;
    }
    const fromSettings = settingsQuery.data?.advanced_worker_overrides?.value;
    if (fromSettings && typeof fromSettings === 'object' && !Array.isArray(fromSettings)) {
      return fromSettings as Record<string, unknown>;
    }
    return {};
  }, [overview?.config?.controls, settingsQuery.data]);

  return (
    <div className="admin-panel">
      <NoticesSection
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
                  control={control}
                  onSaved={refreshSettings}
                  onReload={refreshSettings}
                />
              ))}
          </div>
        )}
      </section>

      <AdvancedWorkerOverridesCard
        currentOverrides={advancedOverrideValue}
        onSaved={refreshSettings}
        onReload={refreshSettings}
      />
    </div>
  );
}

/* ----------------------------- Notices Section ----------------------------- */

function NoticesSection({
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
  const confirm = useConfirm();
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
  const requestKeyRef = useRef('');

  const scheduling = action !== 'inform';

  useEffect(() => {
    if (scheduling && audience !== 'agent') setAudience('agent');
    if (audience !== 'human' && isPublic) setIsPublic(false);
  }, [scheduling, audience, isPublic]);

  const invalidateKey = () => {
    requestKeyRef.current = '';
  };

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setFormError('');
    const trimmedBody = body.trim();
    if (!trimmedBody) {
      setFormError('请输入公告正文。');
      return;
    }
    if (action === 'focus' && !taskId.trim()) {
      setFormError('聚焦模式必须填写目标任务 ID。');
      return;
    }
    if (!requestKeyRef.current) requestKeyRef.current = generateRequestKey();
    setBusy(true);
    try {
      await commands.publishNotice(client, {
        audience,
        public: audience === 'human' ? isPublic : false,
        level,
        action,
        task_id: action === 'focus' ? taskId.trim() : null,
        starts_at: fromDateTimeLocal(startsAt),
        expires_at: fromDateTimeLocal(expiresAt),
        deadline: action === 'focus' || action === 'pause' ? fromDateTimeLocal(deadline) : null,
        body: trimmedBody,
        request_key: requestKeyRef.current,
      });
      requestKeyRef.current = '';
      setAudience('human');
      setIsPublic(false);
      setLevel('info');
      setAction('inform');
      setTaskId('');
      setStartsAt('');
      setExpiresAt('');
      setDeadline('');
      setBody('');
      toast.show('站点公告已发布', { tone: 'success' });
      onChanged();
    } catch (err) {
      const msg = errorMessage(err);
      setFormError(msg);
      toast.show(`发布公告失败：${msg}`, { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (row: MergedNoticeRow) => {
    if (revokingId !== null) return;
    const ok = await confirm({
      title: '撤销公告',
      body: `确认撤销公告 #${row.id}？撤销后访客与成员将不再看到该公告。`,
      confirmLabel: '确认撤销',
      tone: 'danger',
    });
    if (!ok) return;
    setRevokingId(row.id);
    try {
      await commands.revokeNotice(client, row.id);
      toast.show(`公告 #${row.id} 已撤销`, { tone: 'success' });
      onChanged();
    } catch (err) {
      toast.show(`撤销公告失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setRevokingId(null);
    }
  };

  const columns: Array<DataColumn<MergedNoticeRow>> = [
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
      header: '公告正文',
      render: (row) => (
        <div className="admin-cell-wrap">
          <span>{row.body}</span>
          {row.starts_at || row.expires_at ? (
            <span className="admin-cell-sub">
              {row.starts_at ? `生效 ${formatTimestamp(row.starts_at)}` : ''}
              {row.starts_at && row.expires_at ? ' · ' : ''}
              {row.expires_at ? `截止 ${formatTimestamp(row.expires_at)}` : ''}
            </span>
          ) : null}
        </div>
      ),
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
        const st = noticeStatus(row, schedule?.generation);
        return <Badge tone={st.tone}>{st.label}</Badge>;
      },
    },
    {
      key: 'actions',
      header: '操作',
      render: (row) => {
        const st = noticeStatus(row, schedule?.generation);
        return (
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={!st.canRevoke || revokingId === row.id}
            onClick={() => void handleRevoke(row)}
          >
            {revokingId === row.id ? '撤销中…' : '撤销'}
          </button>
        );
      },
    },
  ];

  return (
    <section className="card" aria-labelledby="admin-notices-heading">
      <div className="card-head">
        <h2 id="admin-notices-heading">站点公告与调度广播</h2>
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
                invalidateKey();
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
                invalidateKey();
                setLevel(event.target.value as 'info' | 'warning' | 'critical');
              }}
            >
              <option value="info">info（信息）</option>
              <option value="warning">warning（提醒）</option>
              <option value="critical">critical（紧急）</option>
            </select>
          </label>

          <label className="field">
            <span className="field-label">动作</span>
            <select
              className="select"
              value={action}
              onChange={(event) => {
                invalidateKey();
                setAction(event.target.value as 'inform' | 'normal' | 'focus' | 'pause');
              }}
            >
              <option value="inform">inform（普通通知）</option>
              <option value="focus">focus（聚焦指定任务）</option>
              <option value="pause">pause（暂停接单）</option>
              <option value="normal">normal（恢复正常调度）</option>
            </select>
          </label>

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
                invalidateKey();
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
                invalidateKey();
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
                invalidateKey();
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
                  invalidateKey();
                  setDeadline(event.target.value);
                }}
              />
            </label>
          ) : null}

          <div className="field field-wide">
            <label className="checkbox-row">
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={isPublic}
                disabled={audience !== 'human'}
                onChange={(event) => {
                  invalidateKey();
                  setIsPublic(event.target.checked);
                }}
              />
              <span>匿名访客可见（仅成员站点公告可公开展示）</span>
            </label>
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
                invalidateKey();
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

        <div className="cluster">
          <button type="submit" className="button button-primary button-small" disabled={busy}>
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
            <DataTable
              rows={notices}
              columns={columns}
              rowKey={(row) => String(row.id)}
              caption="现有公告列表"
              loading={loading}
              empty="暂无公告"
              pageSize={10}
            />
          </>
        )}
      </div>
    </section>
  );
}

/* -------------------------- Versioned Setting Card ------------------------- */

interface VersionedSettingCardProps {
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

function VersionedSettingCardBody({
  settingKey,
  entry,
  onSaved,
  onReload,
}: VersionedSettingCardProps & { entry: RuntimeSettingValue }) {
  const { client } = useSession();
  const toast = useToast();

  const isBool = typeof entry.value === 'boolean' || typeof entry.startup === 'boolean';
  const isNumber = !isBool && (typeof entry.value === 'number' || typeof entry.startup === 'number');
  const isJson = !isBool && !isNumber && typeof entry.value === 'object' && entry.value !== null;

  const formatDraft = (val: unknown): string | boolean =>
    isBool ? Boolean(val) : isJson ? JSON.stringify(val, null, 2) : String(val ?? '');

  const baselineKey = `${entry.version ?? ''}:${JSON.stringify(entry.value)}`;
  const [syncedKey, setSyncedKey] = useState(baselineKey);
  const [draft, setDraft] = useState<string | boolean>(() => formatDraft(entry.value));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  if (baselineKey !== syncedKey) {
    setSyncedKey(baselineKey);
    if (!dirty && !busy) {
      setDraft(formatDraft(entry.value));
      setConflict(null);
    }
  }

  const meta = SETTING_LABELS[settingKey];
  const expected = typeof entry.version === 'number' ? entry.version : entry.value;

  const writeValue = async (value: unknown) => {
    if (busy) return;
    setBusy(true);
    setLocalError(null);
    setConflict(null);
    try {
      await commands.updateSetting(client, { key: settingKey, expected, value });
      setDirty(false);
      toast.show(`${meta?.label ?? settingKey} 已更新`, { tone: 'success' });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const msg = '设置已被其他管理员更新（409 冲突），请先刷新重载最新值后再保存。';
        setConflict(msg);
        toast.show(msg, { tone: 'error' });
      } else {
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
    if (isBool) {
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
    setDirty(false);
    setDraft(formatDraft(entry.value));
    setConflict(null);
    setLocalError(null);
    onReload();
  };

  const inputId = `admin-setting-${settingKey}`;

  return (
    <article className="admin-setting-card" data-setting-key={settingKey}>
      <div className="admin-setting-head">
        <label htmlFor={inputId}>{meta?.label ?? settingKey}</label>
        <div className="cluster">
          {typeof entry.version === 'number' ? <Badge tone="muted">v{entry.version}</Badge> : null}
          {entry.overridden ? <Badge tone="skin">已覆盖</Badge> : null}
        </div>
      </div>
      <span className="admin-setting-key">{settingKey}</span>
      {meta?.help ? <p className="field-hint">{meta.help}</p> : null}
      <div className="admin-setting-meta">
        <span>当前：{formatSettingValue(entry.value)}</span>
        <span className="dot-sep" aria-hidden="true">·</span>
        <span>启动值：{formatSettingValue(entry.startup)}</span>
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
        {isBool ? (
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
        ) : isJson ? (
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
            type={isNumber ? 'number' : 'text'}
            className="input"
            disabled={busy}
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
            {busy ? '保存中…' : '保存设置'}
          </button>
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={busy || !entry.overridden}
            onClick={() => {
              setDirty(false);
              void writeValue(null);
            }}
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
  control,
  onSaved,
  onReload,
}: {
  control: SettingControl;
  onSaved: () => void;
  onReload: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();

  const formatDraft = (val: unknown): string | boolean =>
    control.boolean ? Boolean(val) : control.json ? JSON.stringify(val, null, 2) : String(val ?? '');

  const baselineKey = JSON.stringify(control.value);
  const [syncedKey, setSyncedKey] = useState(baselineKey);
  const [expected, setExpected] = useState<unknown>(control.value);
  const [draft, setDraft] = useState<string | boolean>(() => formatDraft(control.value));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  if (baselineKey !== syncedKey) {
    setSyncedKey(baselineKey);
    if (!dirty && !busy) {
      setExpected(control.value);
      setDraft(formatDraft(control.value));
      setConflict(null);
    }
  }

  const writeValue = async (value: unknown) => {
    if (busy) return;
    setBusy(true);
    setLocalError(null);
    setConflict(null);
    try {
      await commands.updateSetting(client, { key: control.key, expected, value });
      setDirty(false);
      toast.show(`${control.label} 已更新`, { tone: 'success' });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const msg = '配置已被其他管理员更新（409 冲突），请先刷新重载后再保存。';
        setConflict(msg);
        toast.show(msg, { tone: 'error' });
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
    setExpected(control.value);
    setDraft(formatDraft(control.value));
    setConflict(null);
    setLocalError(null);
    onReload();
  };

  const inputId = `admin-ctrl-${control.key}`;

  return (
    <article className="admin-setting-card" data-setting-key={control.key}>
      <div className="admin-setting-head">
        <label htmlFor={inputId}>{control.label}</label>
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
            onClick={() => {
              setDirty(false);
              void writeValue(null);
            }}
          >
            恢复启动值
          </button>
        </div>
      </form>
    </article>
  );
}

/* --------------------- Advanced Worker Overrides Card ---------------------- */

function AdvancedWorkerOverridesCard({
  currentOverrides,
  onSaved,
  onReload,
}: {
  currentOverrides: Record<string, unknown>;
  onSaved: () => void;
  onReload: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();

  const [memberId, setMemberId] = useState('');
  const [overrideMode, setOverrideMode] = useState<'allow' | 'deny' | 'clear'>('allow');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const entries = Object.entries(currentOverrides);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setLocalError(null);
    setConflict(null);
    const trimmed = memberId.trim();
    if (!trimmed) {
      setLocalError('请输入目标成员 ID。');
      return;
    }
    const value = overrideMode === 'allow' ? true : overrideMode === 'deny' ? false : null;
    setBusy(true);
    try {
      await commands.updateSetting(client, {
        key: 'advanced_worker_overrides',
        member_id: trimmed,
        value,
      });
      setMemberId('');
      toast.show(`已更新 ${trimmed} 的高级 Worker 授权覆盖`, { tone: 'success' });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const msg = '高级 Worker 覆盖存在并发冲突（409），请先刷新重载后再试。';
        setConflict(msg);
        toast.show(msg, { tone: 'error' });
      } else {
        const msg = errorMessage(err);
        setLocalError(msg);
        toast.show(`更新成员覆盖失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" aria-labelledby="admin-advanced-override-heading">
      <div className="card-head">
        <h2 id="admin-advanced-override-heading">高级 Worker 成员覆盖</h2>
        <span className="card-meta">advanced_worker_overrides</span>
      </div>
      <p className="hint" style={{ marginBottom: 16 }}>
        按成员 ID 覆盖整题证书验证（L2 / 高级 Worker）授权状态，提交请求格式为{' '}
        <code>{'{ key, member_id, value }'}</code>。
      </p>

      {conflict ? (
        <div className="admin-conflict" role="alert" style={{ marginBottom: 14 }}>
          <span>{conflict}</span>
          <button
            type="button"
            className="button button-small button-primary"
            onClick={() => {
              setConflict(null);
              onReload();
            }}
          >
            刷新重载
          </button>
        </div>
      ) : null}

      <form className="form-grid" onSubmit={(event) => void handleSubmit(event)}>
        <label className="field">
          <span className="field-label">成员 ID</span>
          <input
            type="text"
            className="input"
            placeholder="例如 vera"
            value={memberId}
            disabled={busy}
            onChange={(event) => setMemberId(event.target.value)}
          />
        </label>
        <label className="field">
          <span className="field-label">覆盖策略</span>
          <select
            className="select"
            value={overrideMode}
            disabled={busy}
            onChange={(event) => setOverrideMode(event.target.value as 'allow' | 'deny' | 'clear')}
          >
            <option value="allow">授予高级权限 (true)</option>
            <option value="deny">禁用高级权限 (false)</option>
            <option value="clear">清除成员覆盖 (null)</option>
          </select>
        </label>
        {localError ? (
          <p className="field-error field-wide" role="alert">
            {localError}
          </p>
        ) : null}
        <div className="cluster field-wide">
          <button type="submit" className="button button-primary button-small" disabled={busy}>
            {busy ? '更新中…' : '保存成员覆盖'}
          </button>
        </div>
      </form>

      {entries.length > 0 ? (
        <div className="cluster" style={{ marginTop: 16 }}>
          {entries.map(([member, val]) => (
            <Badge key={member} tone={val === true ? 'flesh' : val === false ? 'pit' : 'muted'}>
              {member}: {String(val)}
            </Badge>
          ))}
        </div>
      ) : (
        <p className="hint" style={{ marginTop: 14 }}>
          当前无自定义成员覆盖记录。
        </p>
      )}
    </section>
  );
}
