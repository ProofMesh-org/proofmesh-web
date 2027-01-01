import { Link } from 'react-router-dom';
import type { HostHealth } from '@/api/types';
import { Badge } from '@/components/ui';
import { PlannerAccess } from '@/components/PlannerAccess';
import { roleTone } from './format';

export interface TokenIdentityCardProps {
  health: HostHealth | null;
  roles: string[];
  memberId: string | null;
  onSignOut: () => void;
}

export function TokenIdentityCard({ health, roles, memberId, onSignOut }: TokenIdentityCardProps) {
  const title = memberId ?? (health ? '未具名成员令牌' : '令牌已连接');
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
              <span>成员令牌登录</span>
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
          <button type="button" className="button button-small button-quiet" onClick={onSignOut}>
            退出登录
          </button>
        </div>
      </div>
      <PlannerAccess />
    </section>
  );
}
