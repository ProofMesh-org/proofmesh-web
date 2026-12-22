/* Tab 5: GitHub 团队 (github)
 *
 * Reads the GitHub report from `GET /api/admin/overview` (`.github`) and mutates
 * via `POST /api/admin/github` / `POST /api/admin/github/promote-verifier`.
 * The Host has no `GET /api/admin/github` route, so this tab never issues that read.
 * - Highlighted pending legacy-token binding requests with approve/reject (via useConfirm()).
 * - Searchable bound team members list (by member_id / login) with role adjustment Modal & remove/unbind.
 * - Legacy credential migration status (token_hint only; never exposes token secrets) & audit log.
 */

import { useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { AdminOverview, GithubBinding, GithubReport, GithubRequest } from '@/api/types';
import { Badge, DataTable, Modal, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { useSession } from '@/core/session';
import { formatTimestamp, parseRoles } from './utils';

type LegacyRow = GithubReport['legacy'][number];
type AuditRow = GithubReport['audit'][number];

export interface GithubTabProps {
  overview: AdminOverview | null;
  overviewError: Error | null;
  onRefreshOverview: () => void;
}

export function GithubTab({ overview, overviewError, onRefreshOverview }: GithubTabProps) {
  const { client, bootstrap } = useSession();
  const confirm = useConfirm();
  const toast = useToast();

  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  /* Role adjustment modal state */
  const [editingMember, setEditingMember] = useState<GithubBinding | null>(null);
  const [primaryRole, setPrimaryRole] = useState('');
  const [verifierRole, setVerifierRole] = useState('');
  const [roleError, setRoleError] = useState('');
  const [roleBusy, setRoleBusy] = useState(false);

  /* The Host exposes the GitHub team report only through the admin overview. */
  const report = overview?.github ?? null;
  const requests = report?.requests ?? [];
  const members = report?.members ?? [];
  const legacy = report?.legacy ?? [];
  const audit = report?.audit ?? [];

  const needle = search.trim().toLowerCase();

  const filteredMembers = useMemo(() => {
    if (!needle) return members;
    return members.filter(
      (m) =>
        m.member_id.toLowerCase().includes(needle) ||
        m.login.toLowerCase().includes(needle) ||
        String(m.github_id).includes(needle),
    );
  }, [members, needle]);

  const filteredLegacy = useMemo(() => {
    if (!needle) return legacy;
    return legacy.filter(
      (row) =>
        (row.member_id ?? '').toLowerCase().includes(needle) ||
        row.source.toLowerCase().includes(needle),
    );
  }, [legacy, needle]);

  const bindingsByMember = useMemo(
    () => new Map(members.map((member) => [member.member_id, member])),
    [members],
  );

  const refreshAll = () => onRefreshOverview();

  const handleRequestAction = async (req: GithubRequest, action: 'approve' | 'reject') => {
    const key = `${req.github_id}:${action}`;
    if (busyKey) return;
    const approve = action === 'approve';
    const ok = await confirm({
      title: approve ? '批准 GitHub 绑定申请' : '拒绝 GitHub 绑定申请',
      body: approve
        ? `确认将 GitHub 账号 @${req.login}（#${req.github_id}）绑定至团队成员 ${req.member_id}？`
        : `确认拒绝 GitHub 账号 @${req.login} 绑定 ${req.member_id} 的申请？`,
      confirmLabel: approve ? '批准绑定' : '拒绝申请',
      tone: approve ? 'default' : 'danger',
    });
    if (!ok) return;
    setBusyKey(key);
    try {
      await commands.githubAdmin(client, {
        action,
        github_id: req.github_id,
        request_id: req.request_id,
        member_id: req.member_id,
      });
      toast.show(approve ? `已批准 @${req.login} 绑定 ${req.member_id}` : `已拒绝 @${req.login} 的绑定申请`, {
        tone: 'success',
      });
      refreshAll();
    } catch (err) {
      toast.show(`处理绑定申请失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setBusyKey(null);
    }
  };

  const originalRoles = parseRoles(editingMember?.roles);
  const originalPrimary = originalRoles.find((role) => ['prover', 'planner', 'admin'].includes(role)) ?? '';
  const originalVerifier = originalRoles.find((role) => ['verifier', 'draft_verifier', 'trusted_verifier'].includes(role)) ?? '';
  const unchanged = primaryRole === originalPrimary && verifierRole === originalVerifier;
  const promote = primaryRole === originalPrimary &&
    originalVerifier === 'draft_verifier' && verifierRole === 'trusted_verifier';

  const openRoleModal = (member: GithubBinding) => {
    const roles = parseRoles(member.roles);
    setEditingMember(member);
    setPrimaryRole(roles.find((r) => ['prover', 'planner', 'admin'].includes(r)) ?? '');
    setVerifierRole(roles.find((r) => ['verifier', 'draft_verifier', 'trusted_verifier'].includes(r)) ?? '');
    setRoleError('');
  };

  const saveMemberRoles = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingMember || roleBusy || unchanged) return;
    const nextRoles = [primaryRole, verifierRole].filter(Boolean);
    if (nextRoles.length === 0) {
      setRoleError('请至少保留一项角色；如需停用成员，请使用解绑/移除操作。');
      return;
    }
    setRoleError('');
    setRoleBusy(true);
    try {
      const { github_id, member_id } = editingMember;
      if (promote) {
        try {
          const result = await commands.promoteGithubVerifier(client, {
            github_id,
            member_id,
            expected_roles: originalRoles,
          });
          const count = result?.promoted_devices;
          if (!Number.isSafeInteger(count) || count < 0) {
            throw new Error('Host 未确认提升结果，请刷新成员列表并检查 Host 版本。');
          }
          toast.show(count ? '已提升验证权限，等待设备心跳' : '成员已获可信验证权限，当前没有草稿验证设备', {
            tone: 'success',
          });
        } catch (promoteErr) {
          if (!(promoteErr instanceof ApiError) || ![404, 405].includes(promoteErr.status)) {
            throw promoteErr;
          }
          await commands.githubAdmin(client, { action: 'roles', github_id, member_id, roles: nextRoles });
          toast.show(`已授予 ${member_id} 可信验证权限`, { tone: 'success' });
        }
      } else {
        await commands.githubAdmin(client, { action: 'roles', github_id, member_id, roles: nextRoles });
        toast.show(`已更新 ${member_id} 的角色`, { tone: 'success' });
      }
      setEditingMember(null);
      refreshAll();
    } catch (err) {
      const msg = errorMessage(err);
      setRoleError(msg);
      toast.show(`更新角色失败：${msg}`, { tone: 'error' });
    } finally {
      setRoleBusy(false);
    }
  };

  const handleRemoveMember = async (member: GithubBinding) => {
    const key = `remove:${member.github_id}`;
    if (busyKey) return;
    const ok = await confirm({
      title: '解绑并移除团队成员',
      body: `确认移除 @${member.login}（成员 ${member.member_id}）的团队角色并停用其全部设备凭据？`,
      confirmLabel: '确认移除',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyKey(key);
    try {
      await commands.githubAdmin(client, {
        action: 'remove',
        github_id: member.github_id,
        member_id: member.member_id,
      });
      toast.show(`已移除成员 ${member.member_id}`, { tone: 'success' });
      refreshAll();
    } catch (err) {
      toast.show(`移除成员失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleStartMigration = async () => {
    if (busyKey || report?.deadline) return;
    const ok = await confirm({
      title: '启动 30 天旧令牌过渡期',
      body: '启动后将停止旧式邀请码兑换，并在 30 天后停用所有旧成员令牌。确认开始过渡期？',
      confirmLabel: '开始迁移',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyKey('start_migration');
    try {
      await commands.githubAdmin(client, { action: 'start_migration' });
      toast.show('已启动 30 天旧令牌过渡期', { tone: 'success' });
      refreshAll();
    } catch (err) {
      toast.show(`启动迁移失败：${errorMessage(err)}`, { tone: 'error' });
    } finally {
      setBusyKey(null);
    }
  };

  const clearSearch = () => {
    setSearch('');
    searchRef.current?.focus();
  };

  const memberColumns: Array<DataColumn<GithubBinding>> = [
    {
      key: 'login',
      header: 'GitHub 账号',
      mono: true,
      sortValue: (row) => row.login,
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
      sortValue: (row) => row.member_id,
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
      render: (row) => (
        <div className="admin-cell-actions">
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={busyKey !== null}
            onClick={() => openRoleModal(row)}
          >
            调整角色
          </button>
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={busyKey !== null}
            onClick={() => void handleRemoveMember(row)}
          >
            解绑移除
          </button>
        </div>
      ),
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
      {/* Migration status & action */}
      <div className="admin-callout">
        <div className="admin-callout-body">
          <strong>
            {bootstrap.github_device_pat
              ? '当前为 GitHub 设备流与个人访问令牌（PAT）模式'
              : report?.deadline
                ? `旧令牌过渡期截止：${formatTimestamp(report.deadline)}`
                : '当前为旧令牌兼容模式'}
          </strong>
          <span className="hint">所有 GitHub 成员仅展示账号与角色信息，绝不回显任何令牌明文。</span>
        </div>
        <div className="cluster">
          <button type="button" className="button button-small button-quiet" onClick={refreshAll}>
            刷新
          </button>
          {!bootstrap.github_device_pat ? (
            <button
              type="button"
              className="button button-small button-danger"
              disabled={Boolean(report?.deadline) || busyKey !== null}
              onClick={() => void handleStartMigration()}
            >
              {report?.deadline ? '过渡期已启动' : '启动 30 天过渡期'}
            </button>
          ) : null}
        </div>
      </div>

      {/* Pending binding requests */}
      <section className="card" aria-labelledby="admin-github-requests-heading">
        <div className="card-head">
          <h2 id="admin-github-requests-heading">待审批旧令牌绑定申请</h2>
          <Badge tone={requests.length > 0 ? 'pit' : 'flesh'}>
            {requests.length > 0 ? `${requests.length} 条待审批` : '无待审批'}
          </Badge>
        </div>
        {requests.length === 0 ? (
          <p className="muted">当前没有待审批的 GitHub 绑定申请。</p>
        ) : (
          <div className="admin-request-list">
            {requests.map((req) => {
              const reqWithTime = req as GithubRequest & { created_at?: number; requested_at?: number; at?: number };
              const reqTime = reqWithTime.created_at ?? reqWithTime.requested_at ?? reqWithTime.at;
              const reqRoles = parseRoles(req.roles);
              return (
                <article key={`${req.github_id}-${req.request_id ?? req.member_id}`} className="admin-request-item">
                  <div className="admin-request-info">
                    <div className="admin-request-title">
                      <strong>@{req.login}</strong>
                      <span className="card-meta">#{req.github_id}</span>
                      <span className="muted">申请绑定</span>
                      <Badge tone="flesh">{req.member_id}</Badge>
                    </div>
                    <div className="cluster">
                      {reqRoles.map((role) => (
                        <Badge key={role} tone="muted">
                          {role}
                        </Badge>
                      ))}
                      <span className="hint">
                        {reqTime ? `申请时间：${formatTimestamp(reqTime)}` : req.request_id ? `申请单 ${req.request_id}` : '待核准'}
                      </span>
                    </div>
                  </div>
                  <div className="admin-cell-actions">
                    <button
                      type="button"
                      className="button button-primary button-small"
                      disabled={busyKey !== null}
                      onClick={() => void handleRequestAction(req, 'approve')}
                    >
                      批准
                    </button>
                    <button
                      type="button"
                      className="button button-danger button-small"
                      disabled={busyKey !== null}
                      onClick={() => void handleRequestAction(req, 'reject')}
                    >
                      拒绝
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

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
            onChange={(event) => setSearch(event.target.value)}
          />
          {search ? (
            <button type="button" className="button button-small button-quiet" onClick={clearSearch}>
              清空
            </button>
          ) : null}
        </div>
        <span className="admin-filter-summary" aria-live="polite">
          {needle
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
          rows={filteredMembers}
          filterKey={needle}
          columns={memberColumns}
          rowKey={(row) => `${row.github_id}:${row.member_id}`}
          label="已绑定 GitHub 成员"
          empty={needle ? `没有与「${search.trim()}」匹配的团队成员` : '暂无已绑定成员'}
        />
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

      {/* Audit log */}
      {audit.length > 0 ? (
        <details className="admin-details">
          <summary>
            <span>最近团队管理审计日志</span>
            <span className="card-meta">{audit.length} 条</span>
          </summary>
          <DataTable
            rows={audit}
            columns={auditColumns}
            rowKey={(row) => `${row.at}:${row.actor}:${row.action}:${row.github_id}:${row.member_id}`}
            label="GitHub 管理审计日志"
            pageSize={10}
          />
        </details>
      ) : null}

      {/* Role adjustment Modal */}
      <Modal
        open={Boolean(editingMember)}
        onClose={() => {
          if (!roleBusy) setEditingMember(null);
        }}
        title={editingMember ? `调整角色 · ${editingMember.member_id}` : '调整角色'}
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
              {roleBusy ? '保存中…' : promote ? '确认提升' : '保存角色'}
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
                {promote
                  ? '将该账号全部草稿验证设备提升为可信，保留现有设备凭据、Prover 会话和仅验证本人草稿的设置。下次心跳生效。'
                  : '保存此变更将停用该成员全部设备凭据，成员需要重新授权。'}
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
