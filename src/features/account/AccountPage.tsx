/* GitHub 个人中心 — /account
 *
 * The Engine served this as a separate document with its own stylesheet. Here it
 * is a React route rendered inside a shadow root: the Engine CSS is reused
 * verbatim (rebased onto :host) so the palette cannot leak into the console.
 *
 * Backend surface (all under /auth/github):
 *   POST account  {}                     → account summary (login, work, devices, roles)
 *   POST account  {token}                → request binding of a legacy member token
 *   POST account  {code, member_id, roles[]} → join via team invite
 *   POST account  {revoke_device: id}    → revoke a device authorization
 *   POST logout
 *   GET  /api/me/agents?activity=1       → parallel agent / node activity
 *   POST /api/me/agents/revoke           → {agent_id, access_id}
 */

import { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ApiClient } from '@/api/client';
import { useApi } from '@/core/session';
import { useQuery } from '@/core/hooks';
import { useTheme } from '@/core/theme';
import { errorMessage } from '@/api/client';
import { commands, paths, reads } from '@/api/endpoints';
import { BrandMark, SunMoonGlyph } from '@/components/icons';
import accountCss from './account.css?inline';

/** Wider side gutters, matching the console override in src/styles/app.css. */
const ACCOUNT_GUTTER_OVERRIDE = `
nav, main { padding-inline: clamp(24px, 3.2vw, 64px); }
@media (min-width: 1920px) { nav, main { padding-inline: clamp(64px, 5vw, 140px); } }
`;

interface WorkGroup {
  total: number;
  nodes: Array<{ task_id: string; node_id: string }>;
}

interface AccountData {
  login: string;
  github_id: number | string;
  work: { solved: WorkGroup; active: WorkGroup };
  devices: Array<{ id: string | number; name: string; role: string }>;
  member_id?: string | null;
  pending?: string | null;
  roles: string[];
}

interface AgentActivity {
  agent_id: string;
  status: string;
  enabled: boolean;
  node_id?: string | null;
  last_seen_at?: number | null;
  solved_hour?: number;
  access_id?: string | number | null;
}

interface AgentsStats {
  goldbach_points?: {
    solve: number;
    heartbeat: number;
    last?: { gap: string; points: number };
    report?: { gap?: string; next_bonus_at?: number; error?: string };
  };
  agents: AgentActivity[];
  online_count: number;
  solved_hour: number;
}

function playTilesEntrance(element: HTMLElement | null) {
  if (!element) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  element.classList.remove('start-enter');
  void element.offsetWidth;
  element.classList.add('start-enter');
  window.setTimeout(() => element.classList.remove('start-enter'), 1050);
}

export function AccountPage() {
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<Root | null>(null);
  const { theme, toggle } = useTheme();
  const api = useApi();
  const [ready, setReady] = useState(false);
  const themeRef = useRef({ theme, toggle });
  themeRef.current = { theme, toggle };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadow.replaceChildren();
    const style = document.createElement('style');
    style.textContent = accountCss + ACCOUNT_GUTTER_OVERRIDE;
    const mount = document.createElement('div');
    shadow.append(style, mount);
    const root = createRoot(mount);
    rootRef.current = root;
    root.render(<AccountView api={api} theme={themeRef.current.theme} onToggleTheme={themeRef.current.toggle} />);
    setReady(true);
    return () => {
      root.unmount();
      rootRef.current = null;
    };
  }, []);

  useEffect(() => {
    hostRef.current?.setAttribute('data-theme', theme);
    rootRef.current?.render(<AccountView api={api} theme={theme} onToggleTheme={toggle} />);
  }, [api, theme, toggle]);

  /* Keep the document title in sync with the route. */
  useEffect(() => {
    document.title = '个人中心 · ProofMesh';
    document.body.dataset.route = 'account';
    return () => {
      delete document.body.dataset.route;
    };
  }, []);

  return <div className="account-host" ref={hostRef} data-theme={theme} data-ready={ready ? 'true' : undefined} />;
}

function AccountView({ api, theme, onToggleTheme }: { api: ApiClient; theme: string; onToggleTheme: () => void }) {
  const [account, setAccount] = useState<AccountData | null>(null);
  const [status, setStatus] = useState('');
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState('');
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    body: string;
    label: string;
    danger: boolean;
    resolve: (value: boolean) => void;
  } | null>(null);
  const tilesRef = useRef<HTMLDivElement>(null);
  const openedOnce = useRef(false);

  const canManage = Boolean(
    account?.member_id && account.roles.some((role) => ['prover', 'planner', 'admin'].includes(role)),
  );

  const agentsQuery = useQuery<AgentsStats>({
    key: 'account-agents',
    interval: devicesOpen ? 15000 : 0,
    enabled: canManage,
    fetcher: async () => (await reads.meAgentsActivity(api)) as unknown as AgentsStats,
  });
  const stats = agentsQuery.data;
  const points = canManage ? stats?.goldbach_points : undefined;

  const submit = async (data: Record<string, unknown>) => {
    setStatus('');
    try {
      const result = (await api.post<AccountData>(paths.githubAccount(), data)) as AccountData;
      if (!Object.keys(data).length) {
        setAccount(result);
        if (!openedOnce.current) {
          openedOnce.current = true;
          playTilesEntrance(tilesRef.current);
        }
      } else {
        setAccount(result);
      }
    } catch (error) {
      const message = errorMessage(error);
      if (!Object.keys(data).length) {
        setAccount(null);
        setStatus(message);
        return;
      }
      setDeviceStatus(message);
      setStatus(message);
    }
  };

  useEffect(() => {
    void submit({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const confirm = (title: string, body: string, label = '确认', danger = true) =>
    new Promise<boolean>((resolve) =>
      setConfirmState({ open: true, title, body, label, danger, resolve }),
    );

  const revokeAgent = async (agent: AgentActivity) => {
    const ok = await confirm(
      '撤销节点访问',
      `撤销 ${agent.agent_id} 的访问？当前会话将失效，正在领取的任务将释放。`,
      '撤销访问',
      true,
    );
    if (!ok) return;
    try {
      await commands.revokeAgentAccess(api, { agent_id: agent.agent_id, access_id: agent.access_id });
      agentsQuery.refresh();
    } catch (error) {
      setDeviceStatus(errorMessage(error));
    }
  };

  const signIn = () => {
    location.assign(`${paths.githubStart()}`);
  };

  return (
    <>
      <header>
        <nav>
          <a className="brand" href="/">
            <BrandMark />
            ProofMesh
          </a>
          <b id="username">{account?.login ?? ''}</b>
          <button
            id="github-logout"
            hidden={!account}
            onClick={async () => {
              try {
                await api.post(paths.githubLogout(), {});
                location.replace('/');
              } catch (error) {
                setStatus(errorMessage(error));
              }
            }}
          >
            登出
          </button>
          <label className="theme-toggle" htmlFor="acct-dark-mode" title="切换暗/亮色模式">
            <input
              type="checkbox"
              id="acct-dark-mode"
              role="switch"
              aria-label="暗色模式"
              checked={theme === 'dark'}
              onChange={onToggleTheme}
            />
            <SunMoonGlyph className="sun-and-moon" width={20} height={20} aria-hidden="true" />
          </label>
        </nav>
      </header>
      <main>
        <a className="return-link" href="/">
          返回集群概览
        </a>
        <h1>个人中心</h1>
        <output id="status" role="status">
          {status}
        </output>
        <div id="tiles" hidden={!account} ref={tilesRef}>
          <section className="tile" id="profile">
            <div className="avatar">
              <span id="initial" aria-hidden="true">
                {account?.login?.slice(0, 1).toUpperCase()}
              </span>
              {account ? (
                <img
                  id="avatar"
                  alt="GitHub 头像"
                  referrerPolicy="no-referrer"
                  src={`https://avatars.githubusercontent.com/u/${account.github_id}?s=160`}
                />
              ) : null}
            </div>
            <div>
              <h2 id="login">{account?.login}</h2>
              <dl>
                <div>
                  <dt>GitHub ID</dt>
                  <dd id="who">{account?.github_id}</dd>
                </div>
                <div>
                  <dt>团队成员 ID</dt>
                  <dd id="member">
                    {account?.member_id || (account?.pending ? `${account.pending}（待审核）` : '尚未绑定')}
                  </dd>
                </div>
                <div>
                  <dt>团队角色</dt>
                  <dd id="roles">{account?.roles.join('、') || '尚未分配'}</dd>
                </div>
              </dl>
            </div>
          </section>
          <WorkTile id="solved" title="我解决的" group={account?.work.solved} empty="暂无已验证节点" />
          <WorkTile id="active" title="正在解决" group={account?.work.active} empty="暂无有效租约" />
          <button
            className="tile"
            id="online"
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setDevicesOpen(true);
              if (canManage) agentsQuery.refresh();
            }}
          >
            <b>我的在线节点</b>
            <span className="tile-window">
              <span className="tile-track">
                <span className="tile-face">
                  <strong className="metric" id="node-count">
                    {stats?.online_count ?? (canManage ? '—' : 0)}
                  </strong>
                  <small>在线节点数</small>
                </span>
                <span className="tile-peek">
                  <strong className="metric" id="hour-count">
                    {stats?.solved_hour ?? (canManage ? '—' : 0)}
                  </strong>
                  <small>近一小时解决数</small>
                </span>
              </span>
            </span>
            <span className="tile-footer">查看节点状态</span>
          </button>
          <section className="tile">
            <h2>绑定旧 Token</h2>
            <p id="binding">
              {account?.member_id
                ? `当前 GitHub 身份已绑定成员 ${account.member_id}`
                : account?.pending
                  ? `等待管理员核准绑定 ${account.pending}`
                  : '使用原具名成员令牌申请绑定。'}
            </p>
            <BindForm hidden={Boolean(account?.member_id)} onSubmit={(token) => void submit({ token })} />
            <button id="refresh" hidden={Boolean(account?.member_id)} onClick={() => void submit({})}>
              检查绑定状态
            </button>
          </section>
          <JoinForm hidden={Boolean(account?.member_id)} onSubmit={(payload) => void submit(payload)} />
          <a className="tile" id="workbench" href="/#workbench" hidden={!account?.member_id}>
            进入工作台 →
          </a>
          {points && (
            <section className="tile" aria-label="ProofMesh 主站积分">
              <h2>通过 ProofMesh 获得的主站积分</h2>
              <strong className="metric">{(points.solve + points.heartbeat).toLocaleString()} 分</strong>
              <p>过题分配 {points.solve.toLocaleString()} · 心跳保底 {points.heartbeat.toLocaleString()}</p>
              {points.last && (
                <p>最近分账变动 · {points.last.gap} {points.last.points > 0 ? '+' : ''}{points.last.points} 分</p>
              )}
              {points.report?.error === 'already_reporting' && <p>主站已有报备，暂停代报。</p>}
              {points.report?.next_bonus_at && points.report.next_bonus_at * 1000 > Date.now() && (
                <p>上次报备 · {points.report.gap} · 持续研究至 {new Date(points.report.next_bonus_at * 1000).toLocaleTimeString()} 可获保底</p>
              )}
              <a href="https://www.goldbach.tech/">查看主站贡献榜 →</a>
            </section>
          )}
          <section className="tile" id="services" hidden={!account?.devices.length}>
            <h2>已授权客户端</h2>
            <a href="/join/form#invite">安装或连接客户端</a>
            <p>
              客户端凭据由安装向导自动签发并保存到本机：绑定后运行安装向导即可接入客户端，过程不会弹出「令牌」窗口，也无需手动复制令牌；可在此查看和撤销设备授权。Host 开始旧令牌迁移后，旧式邀请码兑换即停用。
            </p>
            <div id="service-list">
              {(account?.devices ?? []).map((device) => (
                <p key={String(device.id)}>
                  {`${device.name} · ${device.role} `}
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await confirm(
                        '撤销设备授权',
                        `撤销 ${device.name} 的授权？`,
                        '撤销授权',
                        true,
                      );
                      if (ok) void submit({ revoke_device: device.id });
                    }}
                  >
                    撤销设备授权
                  </button>
                </p>
              ))}
            </div>
          </section>
        </div>
        <a className="action" id="signin" href={paths.githubStart()} hidden={Boolean(account)} onClick={(event) => {
          event.preventDefault();
          signIn();
        }}>
          使用GitHub登录
        </a>
      </main>

      <dialog
        id="devices"
        aria-labelledby="devices-title"
        open={devicesOpen}
        ref={(element) => {
          if (!element) return;
          if (devicesOpen && !element.open) element.showModal();
          if (!devicesOpen && element.open) element.close();
        }}
        onCancel={(event) => {
          event.preventDefault();
          setDevicesOpen(false);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) setDevicesOpen(false);
        }}
      >
        <h2 id="devices-title">我的在线节点</h2>
        <p id="device-status" role="status">
          {canManage ? deviceStatus : '尚无 Prover 节点'}
        </p>
        <div id="device-list">
          {(stats?.agents ?? []).map((agent) => (
            <article key={agent.agent_id}>
              <b>{agent.agent_id}</b>
              <p>
                {[
                  { working: '工作中', idle: '在线空闲', offline: '离线' }[agent.status] || agent.status,
                  agent.enabled ? '已启用' : '已停用',
                  agent.node_id ? `当前任务 ${agent.node_id}` : '',
                  agent.last_seen_at ? `最后心跳 ${new Date(agent.last_seen_at * 1000).toLocaleString()}` : '尚未连接',
                  `近一小时解决 ${agent.solved_hour ?? 0}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {agent.access_id ? (
                <button type="button" onClick={() => void revokeAgent(agent)}>
                  撤销访问
                </button>
              ) : null}
            </article>
          ))}
        </div>
        <form method="dialog">
          <button onClick={() => setDevicesOpen(false)}>关闭</button>
        </form>
      </dialog>

      <dialog
        id="account-dialog"
        aria-labelledby="acct-dlg-title"
        data-tone={confirmState?.danger ? 'danger' : 'accent'}
        open={Boolean(confirmState?.open)}
        ref={(element) => {
          if (!element) return;
          if (confirmState?.open && !element.open) element.showModal();
          if (!confirmState?.open && element.open) element.close();
        }}
      >
        <form method="dialog">
          <h2 id="acct-dlg-title">{confirmState?.title}</h2>
          <p id="acct-dlg-body">{confirmState?.body}</p>
          <div className="dlg-actions">
            <button
              type="submit"
              id="acct-ok"
              value="ok"
              onClick={(event) => {
                event.preventDefault();
                confirmState?.resolve(true);
                setConfirmState(null);
              }}
            >
              {confirmState?.label || '确认'}
            </button>
            <button
              type="button"
              id="acct-cancel"
              onClick={() => {
                confirmState?.resolve(false);
                setConfirmState(null);
              }}
            >
              取消
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

function WorkTile({ id, title, group, empty }: { id: string; title: string; group?: WorkGroup; empty: string }) {
  const total = group?.total ?? 0;
  const nodes = group?.nodes ?? [];
  return (
    <section className="tile" id={id}>
      <h2>{title}</h2>
      <b className="metric">{total || '—'}</b>
      <ul>
        {nodes.map((node) => (
          <li key={`${node.task_id}-${node.node_id}`}>
            <a href={`/#workbench/${encodeURIComponent(node.task_id)}`}>
              {`${node.task_id} / ${node.node_id}`}
            </a>
          </li>
        ))}
      </ul>
      <small>{total > nodes.length ? `显示前 ${nodes.length} 个节点` : total ? '' : empty}</small>
    </section>
  );
}

function BindForm({ hidden, onSubmit }: { hidden: boolean; onSubmit: (token: string) => void }) {
  const [token, setToken] = useState('');
  return (
    <form
      id="bind"
      hidden={hidden}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(token);
        setToken('');
      }}
    >
      <label>
        原成员令牌
        <input
          type="password"
          name="token"
          required
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </label>
      <button type="submit">申请管理员核准</button>
    </form>
  );
}

function JoinForm({
  hidden,
  onSubmit,
}: {
  hidden: boolean;
  onSubmit: (payload: { code: string; member_id: string; roles: string[] }) => void;
}) {
  const [code, setCode] = useState(() => sessionStorage.getItem('proofmesh_github_invite') || '');
  const [memberId, setMemberId] = useState('');
  const [role, setRole] = useState('prover');

  useEffect(() => {
    if (sessionStorage.getItem('proofmesh_github_invite')) sessionStorage.removeItem('proofmesh_github_invite');
  }, []);

  return (
    <form
      className="tile"
      id="join"
      hidden={hidden}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ code, member_id: memberId, roles: [role] });
      }}
    >
      <h2>使用团队邀请加入</h2>
      <label>
        邀请码
        <input type="password" name="code" required value={code} onChange={(event) => setCode(event.target.value)} />
      </label>
      <label>
        成员 ID
        <input name="member_id" required value={memberId} onChange={(event) => setMemberId(event.target.value)} />
      </label>
      <label>
        角色
        <select name="role" value={role} onChange={(event) => setRole(event.target.value)}>
          <option>prover</option>
          <option>planner</option>
          <option>verifier</option>
        </select>
      </label>
      <button type="submit">加入团队</button>
    </form>
  );
}
