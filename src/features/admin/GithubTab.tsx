/* Tab 5: GitHub 团队 (github)
 *
 * Reads the GitHub report from `GET /api/admin/overview` (`.github`) and mutates
 * roles via `POST /api/admin/github` (with server-side `expected_roles` optimistic
 * concurrency & last-admin 409 protection). Quota writes are separate from roles.
 * - Searchable bound team members list (by member_id / login) with role adjustment Modal & disable/restore.
 * - Legacy credential status (token_hint only; never exposes token secrets) & audit log.
 */

import { useDeferredValue, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { hasPlannerFlowAdmin } from '@/api/config';
import { commands, reads } from '@/api/endpoints';
import type { AdminOverview, GithubBinding, GithubReport } from '@/api/types';
import { Badge, DataTable, Modal, Pager, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { useQuery } from '@/core/hooks';
import { useSession } from '@/core/session';
import { formatTimestamp, MAX_PLANNER_QUOTA, parseRoles, PLANNER_DEFAULT_KEY, validPlannerQuota } from './utils';

type LegacyRow = GithubReport['legacy'][number];
type AuditRow = GithubReport['audit'][number];

// A Planner also has Prover rights. Never infer the lower role from array order.
const PRIMARY_ROLES = ['admin', 'planner', 'prover'];
const VERIFIER_ROLES = ['verifier', 'draft_verifier', 'trusted_verifier'];
const LAST_ADMIN_MESSAGE = '这是最后一位管理员，停用后管理台将无人可用';
/** Rust Host `POST /api/admin/github` (`action="search"`) currently fixes `LIMIT 20` on the server. */
const REMOTE_GITHUB_PAGE_SIZE = 20;

function sameRoles(a: readonly string[], b: readonly string[]): boolean {
  return [...a].sort().join('\u0000') === [...b].sort().join('\u0000');
}

function describeRoles(roles: readonly string[]): string {
  return roles.length ? roles.join('、') : '空（已停用）';
}

function countActiveAdmins(members: GithubBinding[]): number {
  return members.filter((member) => {
    const roles = parseRoles(member.roles);
    return roles.length > 0 && roles.includes('admin');
  }).length;
}

/** Serializes member writes across same-origin tabs; falls back directly when Web Locks is unavailable. */
async function withGithubMemberLock<T>(githubId: number, run: () => Promise<T>): Promise<T> {
  const nav = navigator as Navigator & {
    locks?: { request<R>(name: string, callback: () => Promise<R>): Promise<R> };
  };
  if (!nav.locks || typeof nav.locks.request !== 'function') return run();
  return nav.locks.request(`pm-github-member:${githubId}`, run);
}

export interface GithubTabProps {
  overview: AdminOverview | null;
  overviewError: Error | null;
  onRefreshOverview: () => void;
}

export function GithubTab({ overview, overviewError, onRefreshOverview }: GithubTabProps) {
  const { client, bootstrap, authEpoch } = useSession();
  const confirm = useConfirm();
  const toast = useToast();

  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [quotaTarget, setQuotaTarget] = useState<{ member: GithubBinding; epoch: number } | null>(null);
  const plannerFlow = hasPlannerFlowAdmin(bootstrap);
  const editingQuota = plannerFlow && quotaTarget?.epoch === authEpoch ? quotaTarget.member : null;

  /* Role adjustment modal state */
  const [editingMember, setEditingMember] = useState<GithubBinding | null>(null);
  const [primaryRole, setPrimaryRole] = useState('');
  const [verifierRole, setVerifierRole] = useState('');
  const [roleError, setRoleError] = useState('');
  const [roleBusy, setRoleBusy] = useState(false);

  /* The Host exposes the GitHub team report only through the admin overview. */
  const report = overview?.github ?? null;
  const members = report?.members ?? [];
  const legacy = report?.legacy ?? [];
  const audit = report?.audit ?? [];

  const needle = search.trim().toLowerCase();
  const deferredSearch = useDeferredValue(search);

  // Smaller teams already fit in the overview. Only query the server at its cap.
  const remote = members.length >= 1000 && report?.member_search === true;
  const localNeedle = (!remote && members.length >= 250 ? deferredSearch : search)
    .trim()
    .toLowerCase();
  const [page, setPage] = useState(1);
  const results = useQuery({
    key: remote ? JSON.stringify([needle, page]) : null,
    fetcher: (signal) =>
      reads.githubMembers(client, needle, (page - 1) * REMOTE_GITHUB_PAGE_SIZE, undefined, signal),
  });
  const localAdminCount = useMemo(() => countActiveAdmins(members), [members]);
  const adminCount = results.data?.admin_count ?? localAdminCount;
  const searchableMembers = useMemo(
    () =>
      members.map((m) => ({
        member: m,
        searchText: `${m.member_id.toLowerCase()}\n@${m.login.toLowerCase()}\n#${m.github_id}`,
      })),
    [members],
  );
  const filteredMembers = useMemo(() => {
    if (remote) return results.data?.members ?? [];
    if (!localNeedle) return members;
    return searchableMembers
      .filter((item) => item.searchText.includes(localNeedle))
      .map((item) => item.member);
  }, [members, searchableMembers, localNeedle, remote, results.data]);

  const searchableLegacy = useMemo(
    () =>
      legacy.map((row) => ({
        row,
        searchText: `${(row.member_id ?? '').toLowerCase()}\n${row.source.toLowerCase()}`,
      })),
    [legacy],
  );
  const filteredLegacy = useMemo(() => {
    if (!localNeedle) return legacy;
    return searchableLegacy
      .filter((item) => item.searchText.includes(localNeedle))
      .map((item) => item.row);
  }, [legacy, searchableLegacy, localNeedle]);

  const bindingsByMember = useMemo(
    () => new Map(members.map((member) => [member.member_id, member])),
    [members],
  );

  const refreshAll = () => {
    onRefreshOverview();
    if (remote) results.refresh();
  };

  const originalRoles = parseRoles(editingMember?.roles);
  const originalPrimary = PRIMARY_ROLES.find((role) => originalRoles.includes(role)) ?? '';
  const originalVerifier = originalRoles.find((role) => VERIFIER_ROLES.includes(role)) ?? '';
  const unchanged = primaryRole === originalPrimary && verifierRole === originalVerifier;
  const nextSelectedRoles = [primaryRole, verifierRole].filter(Boolean);

  const openRoleModal = (member: GithubBinding) => {
    const roles = parseRoles(member.roles);
    setEditingMember(member);
    setPrimaryRole(PRIMARY_ROLES.find((role) => roles.includes(role)) ?? '');
    setVerifierRole(roles.find((r) => VERIFIER_ROLES.includes(r)) ?? '');
    setRoleError('');
  };

  /** Look up off-page members by exact ID before and after writes. */
  const readMemberRoles = async (
    githubId: number,
  ): Promise<{ status: 'found'; roles: string[]; adminCount: number } | { status: 'missing' } | { status: 'unknown' }> => {
    try {
      const latest = remote
        ? await reads.githubMembers(client, '', 0, githubId)
        : (await reads.adminOverview(client)).github;
      const list = latest?.members;
      if (!Array.isArray(list)) return { status: 'unknown' };
      const found = list.find((item) => item.github_id === githubId);
      if (!found) return { status: 'missing' };
      return { status: 'found', roles: parseRoles(found.roles), adminCount: latest && 'admin_count' in latest ? latest.admin_count : countActiveAdmins(list) };
    } catch {
      return { status: 'unknown' };
    }
  };

  /** Returns false only when a successful read-back proves the submitted roles were overwritten. */
  const verifySubmittedRoles = async (githubId: number, expected: string[]): Promise<boolean> => {
    const result = await readMemberRoles(githubId);
    if (result.status === 'unknown') return true;
    if (result.status === 'missing') return false;
    return sameRoles(result.roles, expected);
  };

  const saveMemberRoles = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingMember || roleBusy || unchanged) return;
    const target = editingMember;
    const nextRoles = nextSelectedRoles;
    if (nextRoles.length === 0) {
      setRoleError('请至少保留一项角色；如需停用成员，请使用「停用成员」操作。');
      return;
    }
    if (originalRoles.includes('admin') && !nextRoles.includes('admin') && adminCount <= 1) {
      setRoleError(LAST_ADMIN_MESSAGE);
      return;
    }

    setRoleError('');
    setRoleBusy(true);
    try {
      const outcome = await withGithubMemberLock(target.github_id, async () => {
        const pre = await readMemberRoles(target.github_id);
        if (pre.status === 'missing') return { kind: 'missing' as const };
        if (pre.status === 'found') {
          if (!sameRoles(pre.roles, originalRoles)) {
            return { kind: 'conflict' as const, currentRoles: pre.roles };
          }
          if (originalRoles.includes('admin') && !nextRoles.includes('admin') && pre.adminCount <= 1) {
            return { kind: 'last-admin' as const };
          }
        } else {
          toast.show('无法确认最新状态（概览重读失败），将按打开弹窗时的角色继续提交', { tone: 'info' });
        }
        await commands.githubAdmin(client, {
          action: 'roles',
          github_id: target.github_id,
          roles: nextRoles,
          expected_roles: originalRoles,
        });
        const verified = await verifySubmittedRoles(target.github_id, nextRoles);
        return { kind: 'written' as const, verified };
      });

      if (outcome.kind === 'missing') {
        setEditingMember(null);
        refreshAll();
        toast.show(`成员 ${target.member_id} 已不存在（可能已被移除），本次未保存`, { tone: 'info' });
        return;
      }
      if (outcome.kind === 'conflict') {
        setRoleError(`@${target.login} 的角色已被其他管理员改为 ${describeRoles(outcome.currentRoles)}，本次未保存，请刷新后再试`);
        refreshAll();
        return;
      }
      if (outcome.kind === 'last-admin') {
        setRoleError(LAST_ADMIN_MESSAGE);
        refreshAll();
        return;
      }

      setEditingMember(null);
      refreshAll();
      if (!outcome.verified) {
        toast.show('已提交角色修改，但你提交后，该成员又被其他管理员修改，请刷新概览确认最新角色', { tone: 'error' });
      } else if (originalRoles.length === 0) {
        toast.show(`已恢复 @${target.login}，对方需重新登录；旧令牌不会恢复`, { tone: 'success' });
      } else {
        toast.show(`已更新 ${target.member_id} 的角色`, { tone: 'success' });
      }
    } catch (err) {
      const msg = errorMessage(err);
      if (err instanceof ApiError && err.status === 409) {
        setRoleError(`操作冲突（409）：${msg}，已自动刷新最新成员状态。`);
        toast.show(`操作冲突（409）：${msg}`, { tone: 'error' });
        refreshAll();
      } else {
        setRoleError(msg);
        toast.show(`更新角色失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setRoleBusy(false);
    }
  };

  const handleRemoveMember = async (member: GithubBinding) => {
    const key = `remove:${member.github_id}`;
    if (busyKey) return;
    const memberRoles = parseRoles(member.roles);
    if (memberRoles.length === 0) {
      toast.show('该成员已被其他管理员停用', { tone: 'info' });
      refreshAll();
      return;
    }
    if (memberRoles.includes('admin') && adminCount <= 1) {
      toast.show(LAST_ADMIN_MESSAGE, { tone: 'error' });
      return;
    }

    let confirmedRoles = memberRoles;
    const preConfirm = await readMemberRoles(member.github_id);
    if (preConfirm.status === 'missing') {
      toast.show(`成员 ${member.member_id} 已不存在，本次未执行停用`, { tone: 'info' });
      refreshAll();
      return;
    }
    if (preConfirm.status === 'found') {
      if (preConfirm.roles.length === 0) {
        toast.show('该成员已被其他管理员停用', { tone: 'info' });
        refreshAll();
        return;
      }
      if (!sameRoles(preConfirm.roles, memberRoles)) {
        toast.show(`@${member.login} 的角色已变为 ${describeRoles(preConfirm.roles)}，本次未停用，请刷新后再试`, {
          tone: 'info',
        });
        refreshAll();
        return;
      }
      if (preConfirm.roles.includes('admin') && preConfirm.adminCount <= 1) {
        toast.show(LAST_ADMIN_MESSAGE, { tone: 'error' });
        return;
      }
      confirmedRoles = preConfirm.roles;
    } else {
      toast.show('无法确认最新状态（概览重读失败），请在确认前核对角色', { tone: 'info' });
    }

    let activeTokenCount: number | null = null;
    try {
      const tokens = await reads.tokens(client);
      if (Array.isArray(tokens)) {
        activeTokenCount = tokens.filter(
          (token) => token.member_id === member.member_id && token.active && !token.revoked_at,
        ).length;
      }
    } catch {
      activeTokenCount = null;
    }

    const ok = await confirm({
      title: `停用成员 · ${member.login}`,
      body: (
        <div className="stack">
          <p>
            确认停用 @{member.login}（成员 {member.member_id}）？其当前角色：{describeRoles(confirmedRoles)}。停用后：
          </p>
          <ul>
            <li>注销其登录会话，清空角色；</li>
            <li>
              {activeTokenCount !== null
                ? `撤销其全部成员令牌（其 ${activeTokenCount} 个活跃令牌将被永久撤销），不可恢复；`
                : '撤销其全部成员令牌，不可恢复；'}
            </li>
            <li>释放在租节点、结束进行中的贡献会话；</li>
            <li>恢复需要重新授予角色，且对方要重新登录、重新签发令牌。</li>
          </ul>
        </div>
      ),
      confirmLabel: '确认停用',
      tone: 'danger',
    });
    if (!ok) return;

    setBusyKey(key);
    try {
      const outcome = await withGithubMemberLock(member.github_id, async () => {
        const preWrite = await readMemberRoles(member.github_id);
        if (preWrite.status === 'missing') return { kind: 'missing' as const };
        if (preWrite.status === 'found') {
          if (preWrite.roles.length === 0) return { kind: 'already-disabled' as const };
          if (!sameRoles(preWrite.roles, confirmedRoles)) {
            return { kind: 'conflict' as const, currentRoles: preWrite.roles };
          }
          if (preWrite.roles.includes('admin') && preWrite.adminCount <= 1) {
            return { kind: 'last-admin' as const };
          }
        }

        await commands.githubAdmin(client, {
          action: 'remove',
          github_id: member.github_id,
          expected_roles: confirmedRoles,
        });
        const verified = await verifySubmittedRoles(member.github_id, []);
        return { kind: 'written' as const, verified };
      });

      if (outcome.kind === 'missing') {
        toast.show(`成员 ${member.member_id} 已不存在`, { tone: 'info' });
      } else if (outcome.kind === 'already-disabled') {
        toast.show('该成员已被其他管理员停用', { tone: 'info' });
      } else if (outcome.kind === 'conflict') {
        toast.show(`@${member.login} 的角色已变为 ${describeRoles(outcome.currentRoles)}，本次未停用`, { tone: 'info' });
      } else if (outcome.kind === 'last-admin') {
        toast.show(LAST_ADMIN_MESSAGE, { tone: 'error' });
      } else if (!outcome.verified) {
        toast.show('已提交停用，但你提交后，该成员又被其他管理员修改，请刷新概览确认', { tone: 'error' });
      } else {
        toast.show(`已停用成员 ${member.member_id}，对方需重新登录并重新签发令牌`, { tone: 'success' });
      }
      refreshAll();
    } catch (err) {
      const msg = errorMessage(err);
      if (err instanceof ApiError && err.status === 409) {
        toast.show(`停用冲突（409）：${msg}`, { tone: 'error' });
        refreshAll();
      } else {
        toast.show(`停用成员失败：${msg}`, { tone: 'error' });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const clearSearch = () => {
    setPage(1);
    setSearch('');
    searchRef.current?.focus();
  };

  const memberColumns: Array<DataColumn<GithubBinding>> = [
    {
      key: 'login',
      header: 'GitHub 账号',
      mono: true,
      sortValue: remote ? undefined : (row) => row.login,
      render: (row) => (
        <div>
          <span>@{row.login}</span>
          <span className="admin-cell-sub">#{row.github_id}</span>
        </div>
      ),
    },
    {
      key: 'member_id',
      header: '成员 ID',
      mono: true,
      sortValue: remote ? undefined : (row) => row.member_id,
      render: (row) => row.member_id,
    },
    {
      key: 'roles',
      header: '当前角色',
      render: (row) => {
        const list = parseRoles(row.roles);
        if (!list.length) return <Badge tone="muted">已停用</Badge>;
        return (
          <div className="admin-badge-list">
            {list.map((role) => (
              <Badge key={role} tone={role === 'admin' ? 'pit' : role === 'planner' ? 'skin' : 'flesh'}>
                {role}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: '操作',
      render: (row) => {
        const deactivated = parseRoles(row.roles).length === 0;
        return (
          <div className="admin-cell-actions">
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={busyKey !== null}
              onClick={() => openRoleModal(row)}
            >
              {deactivated ? '恢复成员' : '调整角色'}
            </button>
            {plannerFlow && !deactivated && row.hourly_task_limit !== undefined ? (
              <button
                type="button"
                className="button button-small button-quiet"
                disabled={busyKey !== null}
                aria-label={`调整 ${row.member_id} 的建题配额`}
                onClick={() => setQuotaTarget({ member: row, epoch: authEpoch })}
              >
                建题配额 · {row.hourly_task_limit === null ? '全局默认' : `${row.hourly_task_limit}/小时`}
              </button>
            ) : null}
            <button
              type="button"
              className="button button-small button-danger"
              disabled={busyKey !== null || deactivated}
              title={deactivated ? '该成员已处于停用状态，可通过恢复成员重新授予角色' : undefined}
              onClick={() => void handleRemoveMember(row)}
            >
              停用成员
            </button>
          </div>
        );
      },
    },
  ];

  const legacyColumns: Array<DataColumn<LegacyRow>> = [
    { key: 'source', header: '凭据来源', mono: true, render: (row) => row.source },
    {
      key: 'member_id',
      header: '成员 ID',
      mono: true,
      sortValue: (row) => row.member_id ?? '',
      render: (row) => row.member_id ?? '共享 Host',
    },
    { key: 'token_hint', header: '凭据提示', mono: true, render: (row) => row.token_hint },
    {
      key: 'last_used',
      header: '最近使用',
      mono: true,
      hideOnMobile: true,
      render: (row) => formatTimestamp(row.last_used_at),
    },
    {
      key: 'status',
      header: '迁移状态',
      render: (row) => {
        const bound = row.member_id ? bindingsByMember.get(row.member_id) : undefined;
        const expired = Boolean(report?.deadline && report.deadline * 1000 <= Date.now());
        const status = row.revoked_at
          ? { label: '已撤销', tone: 'muted' as const }
          : expired
            ? { label: '已截止', tone: 'pit' as const }
            : bound
              ? { label: '已绑定', tone: 'flesh' as const }
              : { label: '待迁移', tone: 'skin' as const };
        return <Badge tone={status.tone}>{status.label}</Badge>;
      },
    },
  ];

  const auditColumns: Array<DataColumn<AuditRow>> = [
    { key: 'at', header: '时间', mono: true, sortValue: (row) => row.at, render: (row) => formatTimestamp(row.at) },
    { key: 'actor', header: '操作者', mono: true, render: (row) => row.actor },
    { key: 'action', header: '动作', mono: true, render: (row) => <Badge tone="muted">{row.action}</Badge> },
    { key: 'github_id', header: 'GitHub ID', mono: true, render: (row) => (row.github_id ? `#${row.github_id}` : '—') },
    { key: 'member_id', header: '成员 ID', mono: true, render: (row) => row.member_id || '—' },
  ];

  const githubEnabled = Boolean(bootstrap.github_enabled);

  if (!githubEnabled) {
    return (
      <section className="card empty-state" role="status">
        <p>当前 Host 未启用 GitHub 登录，因此没有需要管理的 GitHub 团队成员。</p>
        <p className="hint">在 Host 启动参数中启用 GitHub 登录后，此页会显示绑定申请、团队成员与迁移状态。</p>
      </section>
    );
  }

  if (overviewError && !overview) {
    return (
      <section className="card empty-state" role="alert">
        <p>读取管理员概览失败，无法加载 GitHub 团队信息：{errorMessage(overviewError)}</p>
        <button type="button" className="button button-small" onClick={refreshAll}>
          重试
        </button>
      </section>
    );
  }

  /* `useQuery` starts with data:null/loading:false, so the first commit has no
   * overview yet. Treat every not-yet-arrived overview as loading instead of
   * briefly claiming the Host returned no GitHub report. */
  if (!overview) {
    return (
      <section className="card skeleton-card" aria-busy="true">
        <span className="sr-only">正在加载 GitHub 团队信息…</span>
      </section>
    );
  }

  if (!report) {
    return (
      <section className="card empty-state" role="status">
        <p>Host 未返回 GitHub 团队数据，可能是未启用 GitHub 团队管理。</p>
        <button type="button" className="button button-small" onClick={refreshAll}>
          重新读取
        </button>
      </section>
    );
  }

  return (
    <div className="admin-panel">
      {overviewError ? (
        <p className="field-hint" role="status">
          概览刷新失败，当前显示上次成功加载的数据：{errorMessage(overviewError)}
        </p>
      ) : null}
      {/* Status banner */}
      <div className="admin-callout">
        <div className="admin-callout-body">
          <strong>当前为 GitHub 设备流与个人访问令牌（PAT）模式</strong>
          <span className="hint">所有 GitHub 成员仅展示账号与角色信息，绝不回显任何令牌明文。</span>
        </div>
        <div className="cluster">
          <button type="button" className="button button-small button-quiet" onClick={refreshAll}>
            刷新
          </button>
        </div>
      </div>

      {/* Search bar for members & legacy */}
      <div className="admin-filter-bar" role="search" aria-label="按成员 ID 或 GitHub 用户名搜索">
        <div className="admin-filter-input-wrap">
          <input
            ref={searchRef}
            type="search"
            className="input"
            value={search}
            placeholder="按 member_id 或 GitHub 用户名搜索团队成员…"
            aria-label="搜索 GitHub 团队成员"
            onChange={(event) => { setPage(1); setSearch(event.target.value); }}
          />
          {search ? (
            <button type="button" className="button button-small button-quiet" onClick={clearSearch}>
              清空
            </button>
          ) : null}
        </div>
        <span className="admin-filter-summary" aria-live="polite">
          {remote
            ? results.data && `共 ${results.data.total} 位匹配成员`
            : members.length >= 1000
            ? `当前 Host 仅提供前 1000 位成员，搜索限于此范围，匹配 ${filteredMembers.length} 位`
            : needle
            ? `匹配 ${filteredMembers.length} / ${members.length} 位成员 · ${filteredLegacy.length} / ${legacy.length} 条旧凭据`
            : `共 ${members.length} 位已绑定成员 · ${legacy.length} 条旧凭据`}
        </span>
      </div>

      {/* Bound team members */}
      <section className="card" aria-labelledby="admin-github-members-heading">
        <div className="card-head">
          <h2 id="admin-github-members-heading">已绑定团队成员</h2>
          <span className="card-meta">{filteredMembers.length} 人</span>
        </div>
        <DataTable
          key={remote ? 'server' : 'local'}
          rows={filteredMembers}
          pageSize={remote ? 0 : 10}
          loading={remote && !results.data && !results.error}
          filterKey={needle}
          columns={memberColumns}
          rowKey={(row) => `${row.github_id}:${row.member_id}`}
          label="已绑定 GitHub 成员"
          empty={remote && results.error ? (
            <span role="alert">成员查询失败 <button className="button button-small" onClick={results.refresh}>重试</button></span>
          ) : needle ? `没有与「${search.trim()}」匹配的团队成员` : '暂无已绑定成员'}
        />
        {remote && results.data && results.data.total > REMOTE_GITHUB_PAGE_SIZE ? (
          <div className="stack" data-gap="xs" style={{ marginTop: 10 }}>
            <Pager
              page={page}
              pageCount={Math.ceil(results.data.total / REMOTE_GITHUB_PAGE_SIZE)}
              total={results.data.total}
              pageSize={REMOTE_GITHUB_PAGE_SIZE}
              onPage={setPage}
            />
            <span className="hint">远程成员搜索接口当前由服务端固定每页返回 {REMOTE_GITHUB_PAGE_SIZE} 条。</span>
          </div>
        ) : null}
      </section>

      {/* Legacy credentials */}
      <section className="card" aria-labelledby="admin-github-legacy-heading">
        <div className="card-head">
          <h2 id="admin-github-legacy-heading">旧凭据迁移状态</h2>
          <span className="card-meta">{filteredLegacy.length} 条</span>
        </div>
        <DataTable
          rows={filteredLegacy}
          columns={legacyColumns}
          rowKey={(row) => `${row.source}:${row.member_id ?? 'host'}:${row.token_hint}`}
          label="旧凭据迁移状态"
          empty={needle ? `没有与「${search.trim()}」匹配的旧凭据` : '无旧凭据记录'}
        />
      </section>

      {/* Audit log — keep entry visible and muted when 0 so admins know where audit events appear */}
      <details className="admin-details" data-empty={audit.length === 0 ? 'true' : undefined}>
        <summary>
          <span>最近团队管理审计日志</span>
          <span className="card-meta">{audit.length} 条</span>
        </summary>
        {audit.length === 0 ? (
          <p className="muted" style={{ padding: '12px 16px', margin: 0 }}>
            暂无团队管理审计日志，成员角色变更与停用记录会在此处显示。
          </p>
        ) : (
          <DataTable
            rows={audit}
            columns={auditColumns}
            rowKey={(row) => `${row.at}:${row.actor}:${row.action}:${row.github_id}:${row.member_id}`}
            label="GitHub 管理审计日志"
            pageSize={10}
          />
        )}
      </details>

      {editingQuota ? (
        <MemberQuotaDialog
          member={editingQuota}
          globalLimit={overview.config?.controls?.find((setting) => setting.key === PLANNER_DEFAULT_KEY)?.value}
          changed={!filteredMembers.some((member) =>
            member.github_id === editingQuota.github_id && member.member_id === editingQuota.member_id &&
            member.profile_version === editingQuota.profile_version &&
            member.hourly_task_limit === editingQuota.hourly_task_limit)}
          onClose={() => setQuotaTarget(null)}
          onSaved={refreshAll}
        />
      ) : null}

      {/* Role adjustment Modal */}
      <Modal
        open={Boolean(editingMember)}
        onClose={() => {
          if (!roleBusy) setEditingMember(null);
        }}
        title={editingMember ? `${originalRoles.length === 0 ? '恢复成员' : '调整角色'} · ${editingMember.member_id}` : '调整角色'}
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="button button-small button-quiet"
              disabled={roleBusy}
              onClick={() => setEditingMember(null)}
            >
              取消
            </button>
            <button type="submit" form="admin-github-role-form" className="button button-primary button-small" disabled={roleBusy || unchanged}>
              {roleBusy ? '保存中…' : '保存角色'}
            </button>
          </>
        }
      >
        {editingMember ? (
          <form id="admin-github-role-form" className="stack" onSubmit={(event) => void saveMemberRoles(event)}>
            <dl className="kv">
              <dt>GitHub</dt>
              <dd>@{editingMember.login}</dd>
              <dt>成员 ID</dt>
              <dd>{editingMember.member_id}</dd>
            </dl>
            <label className="field">
              <span className="field-label">成员主角色</span>
              <select
                className="select"
                value={primaryRole}
                disabled={roleBusy}
                onChange={(event) => setPrimaryRole(event.target.value)}
              >
                <option value="">无主角色</option>
                <option value="prover">prover</option>
                <option value="planner">planner</option>
                <option value="admin">admin</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">验证算力角色</span>
              <select
                className="select"
                value={verifierRole}
                disabled={roleBusy}
                onChange={(event) => setVerifierRole(event.target.value)}
              >
                <option value="">无验证权限</option>
                <option value="verifier">verifier</option>
                <option value="draft_verifier">draft_verifier</option>
                <option value="trusted_verifier">trusted_verifier</option>
              </select>
            </label>
            {!unchanged && (
              <p className="hint">
                {originalRoles.length === 0
                  ? '保存后将恢复该成员的团队角色；对方需重新登录并重新签发令牌，旧令牌不会恢复。'
                  : '保存后会清除 Prover 会话，释放相关节点并结束贡献会话。权限为空或与新角色不再匹配的令牌会被撤销，其他令牌保留。'}
              </p>
            )}
            {roleError ? (
              <p className="field-error" role="alert">
                {roleError}
              </p>
            ) : null}
          </form>
        ) : null}
      </Modal>
    </div>
  );
}

function MemberQuotaDialog({ member, globalLimit, changed, onClose, onSaved }: {
  member: GithubBinding;
  globalLimit: unknown;
  changed: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const toast = useToast();
  const [conflict, setConflict] = useState(false);
  const [draft, setDraft] = useState(String(member.hourly_task_limit ?? ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (limit: number | null) => {
    if (busy || changed || conflict || limit === member.hourly_task_limit) return;
    setBusy(true);
    setError('');
    try {
      await commands.setPlannerQuota(client, member.member_id, limit, member.profile_version);
      client.clearReadCache();
      toast.show(`已更新 ${member.member_id} 的建题配额`, { tone: 'success' });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        client.clearReadCache();
        onSaved();
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open title={`建题配额 · ${member.member_id}`} size="sm" onClose={() => { if (!busy) onClose(); }}>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        if (validPlannerQuota(draft)) void save(Number(draft));
      }}>
        <p className="hint">
          全局默认{typeof globalLimit === 'number' ? `每小时 ${globalLimit} 题` : '请查看公告与设置'}。
          0 表示禁止建题。修改配额不会授予 Planner 角色，管理员不受配额限制。
        </p>
        <label className="field">
          <span className="field-label">每小时建题上限</span>
          <input className="input" type="number" min={0} max={MAX_PLANNER_QUOTA} step={1} required
            placeholder="跟随全局默认" disabled={busy || changed || conflict} value={draft}
            onChange={(event) => setDraft(event.target.value)} />
        </label>
        {changed || conflict ? (
          <p className="field-error" role="alert">成员或配额已更新，请关闭后重新打开。{error}</p>
        ) : error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="cluster">
          <button className="button button-small button-primary" type="submit"
            disabled={busy || changed || conflict || !validPlannerQuota(draft) || Number(draft) === member.hourly_task_limit}>
            保存配额
          </button>
          <button className="button button-small button-quiet" type="button"
            disabled={busy || changed || conflict || member.hourly_task_limit === null} onClick={() => void save(null)}>
            恢复全局默认
          </button>
        </div>
      </form>
    </Modal>
  );
}
