import { useCallback, useMemo, useState } from 'react';
import { errorMessage } from '@/api/client';
import { commands } from '@/api/endpoints';
import type { AccountDevice, GithubAccount } from '@/api/types';
import { formatInteger } from '@/core/format';
import { useSession } from '@/core/session';
import { Badge, DataTable, useConfirm, useToast, type DataColumn } from '@/components/ui';
import { formatTimestamp, roleTone } from './format';

export interface DevicesSectionProps {
  devices: AccountDevice[];
  onAccountUpdated: (account: GithubAccount) => void;
  onRefresh: () => void;
}

export function DevicesSection({ devices, onAccountUpdated, onRefresh }: DevicesSectionProps) {
  const { client } = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const [revokingId, setRevokingId] = useState<string | number | null>(null);

  const revokeDevice = useCallback(
    async (device: AccountDevice) => {
      const ok = await confirm({
        title: '撤销设备授权',
        body: `确定撤销设备「${device.name}」（ID ${device.id}，角色：${device.role}，最近活跃：${formatTimestamp(device.last_used_at)}）的授权吗？撤销后该设备将立即失去访问权限，需要重新授权。`,
        confirmLabel: '确认撤销',
        cancelLabel: '取消',
        tone: 'danger',
      });
      if (!ok) return;

      setRevokingId(device.id);
      try {
        const updated = await commands.revokeDevice(client, device.id);
        onAccountUpdated(updated);
        onRefresh();
        toast.show(`已撤销设备「${device.name}」的授权`, { tone: 'success' });
      } catch (error) {
        toast.show(errorMessage(error), { tone: 'error' });
      } finally {
        setRevokingId(null);
      }
    },
    [client, confirm, toast, onAccountUpdated, onRefresh],
  );

  const columns = useMemo<Array<DataColumn<AccountDevice>>>(
    () => [
      {
        key: 'name',
        header: '设备',
        sortValue: (row) => row.name,
        render: (row) => (
          <div className="account-device-name">
            <span>{row.name}</span>
            <span className="account-device-id">ID {row.id}</span>
            <span className="account-mobile-detail">最近活跃：{formatTimestamp(row.last_used_at)}</span>
            <span className="account-mobile-detail">授权时间：{formatTimestamp(row.created_at)}</span>
          </div>
        ),
      },
      {
        key: 'role',
        header: '角色',
        sortValue: (row) => row.role,
        render: (row) => <Badge tone={roleTone(row.role)}>{row.role}</Badge>,
      },
      {
        key: 'last_used_at',
        header: '最近活跃',
        hideOnMobile: true,
        sortValue: (row) => row.last_used_at ?? 0,
        render: (row) => formatTimestamp(row.last_used_at),
      },
      {
        key: 'created_at',
        header: '授权时间',
        hideOnMobile: true,
        sortValue: (row) => row.created_at ?? 0,
        render: (row) => formatTimestamp(row.created_at),
      },
      {
        key: 'actions',
        header: '操作',
        align: 'right',
        render: (row) => {
          const busy = revokingId === row.id;
          return (
            <button
              type="button"
              className="button button-small button-quiet account-danger-outline"
              disabled={busy}
              onClick={() => void revokeDevice(row)}
            >
              {busy ? '撤销中…' : '撤销设备'}
            </button>
          );
        },
      },
    ],
    [revokingId, revokeDevice],
  );

  return (
    <section className="card account-section" aria-label="已授权设备">
      <div className="account-section-head">
        <div className="account-section-title">
          <h2>已授权设备</h2>
          <Badge tone="muted">{formatInteger(devices.length)} 台</Badge>
        </div>
      </div>
      <p className="hint">
        客户端凭据由一键安装向导自动签发并保存在本机；可在此查看各设备的最近活跃时间，或随时撤销不再使用的设备授权。
      </p>
      <DataTable
        rows={devices}
        columns={columns}
        rowKey={(row) => String(row.id)}
        label="已授权设备列表"
        pageSize={devices.length > 10 ? 10 : 0}
        empty="暂无已授权设备。可在首页通过一键接入向导连接客户端。"
      />
    </section>
  );
}
