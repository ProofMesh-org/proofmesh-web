import { Link } from 'react-router-dom';
import type { HostHealth } from '@/api/types';
import { Badge } from '@/components/ui';
import { PlannerAccess } from '@/components/PlannerAccess';
import { roleTone } from './format';

export interface TokenIdentityCardProps {
  health: HostHealth | null;
  roles: string[];
  memberId: string | null;
  usingPat: boolean;
  githubLogin: string | null;
  onSignOut: () => void;
}

export function TokenIdentityCard({ health, roles, memberId, usingPat, githubLogin, onSignOut }: TokenIdentityCardProps) {
  const title = memberId ?? '未具名成员令牌';
  const initial = (memberId || 'T').slice(0, 1).toUpperCase();

  return (
    <section className="card account-card" aria-label="成员令牌身份">
      <div className="account-identity-top">
        <div className="account-head">
          <span className="avatar" aria-hidden="true">
            {initial}
          </span>
          <div className="account-identity-meta">
            <div className="account-identity-title">
              <h2>{title}</h2>
              <Badge tone="flesh">令牌会话</Badge>
            </div>
            <p className="muted">
              <span>{usingPat ? '个人访问令牌（PAT）登录' : '成员令牌登录'}</span>
              {health?.version ? (
                <>
                  <span className="dot-sep" aria-hidden="true">
                    ·
                  </span>
                  <span>Host v{health.version}</span>
                </>
              ) : null}
            </p>
            <div className="account-roles" aria-label="账号角色">
              {roles.length > 0 ? (
                roles.map((role) => (
                  <Badge key={role} tone={roleTone(role)}>
                    {role}
                  </Badge>
                ))
              ) : (
                <Badge tone="muted">{health ? '尚未分配' : '读取角色中…'}</Badge>
              )}
            </div>
          </div>
        </div>

        <div className="account-head-actions">
          <Link className="button button-small" to="/">
            返回首页
          </Link>
          <button type="button" className="button button-small button-quiet" onClick={onSignOut} aria-describedby="local-token-impact">
            退出登录
          </button>
        </div>
      </div>
      <p className="account-access-note" id="local-token-impact">
        退出登录仅清除本机保存的令牌，服务端的令牌、Agent 授权和租约仍保留。
        {githubLogin ? `此浏览器另有 GitHub 会话（${githubLogin}），当前使用令牌身份。` : null}
        {!memberId ? '管理个人令牌和Agent 授权需要具名成员身份。' : null}
      </p>
      <PlannerAccess />
    </section>
  );
}
