/* 在线/离线状态内联到实体 ID 上，替代单独的"状态"列。
 *
 * 颜色 + 下划线双编码：在线为绿色 + 下划线，离线为红色且无下划线，因此红绿色盲
 * 用户仍能靠下划线区分；title 与 aria-label 同时给出文本状态，避免只靠颜色。
 * 样式定义在 src/styles/app.css（dashboard.css 保持与 Engine 逐字节一致）。
 */

export interface StatusIdProps {
  /** 实体 ID（成员名、节点 ID 等）。 */
  id: string;
  /** true = 在线 / ONLINE；false = 离线 / STALE / 已过期。 */
  online: boolean;
  className?: string;
}

export function StatusId({ id, online, className }: StatusIdProps) {
  const status = online ? '在线' : '离线';
  return (
    <span
      className={`status-id ${online ? 'is-online' : 'is-offline'}${className ? ` ${className}` : ''}`}
      data-status={online ? 'online' : 'offline'}
      title={`${id} · ${status}`}
      aria-label={`${id}（${status}）`}
    >
      {id}
    </span>
  );
}
