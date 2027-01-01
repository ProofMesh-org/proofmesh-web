import type { MemberWork } from '@/api/types';
import { Badge } from '@/components/ui';
import { formatTimestamp } from './format';

export function WorkList({ work, compact = false }: { work: MemberWork[]; compact?: boolean }) {
  const verified = work.filter((item) => item.phase === 'verified').length;
  const rows = (
    <ul className="account-verifying-list" tabIndex={0} aria-label="Agent 任务明细">
      {work.map((item) => {
        const passed = item.phase === 'verified';
        return (
          <li key={`${item.phase}:${item.node_ref}`} className="account-verifying-row">
            <div className="account-verifying-node">
              <strong>{item.agent_ref ? `Agent · ${item.agent_ref}` : '默认身份'}</strong>
              <span>任务 {item.task_ref} · 节点 {item.node_ref}</span>
              {!item.claim_token_id && <span className="muted">认领令牌未知</span>}
              {item.last_activity_at && (
                <span className="hint">{passed ? '通过时间' : '最近活动'} {formatTimestamp(item.last_activity_at)}</span>
              )}
            </div>
            {passed ? <Badge tone="flesh">已通过</Badge> : item.phase === 'verifying' ? (
              <Badge tone="skin">验证中 · {item.quota_occupied ? '占名额' : '已归还名额'}</Badge>
            ) : (
              <span>解题中 · 租约至 {formatTimestamp(item.expires_at)}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
  if (compact) return rows;
  if (!work.length) return <p className="hint">暂无进行中的任务，近一小时没有通过记录。</p>;
  return (
    <details className="account-activity">
      <summary>查看任务 · 当前 {work.length - verified} 个节点 · 近一小时通过 {verified} 个</summary>
      {rows}
    </details>
  );
}
