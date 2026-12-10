/* 节点硬件：机器总量 vs 容器额度并排（HW-5）。
 *
 * `GET /api/verifiers` 的 worker 对象在管理员或本人查看时会附带 `hardware` /
 * `hardware_at`（契约见 src/api/types.ts）；老 Host、无权限或匿名快照没有这两个
 * 键 —— 此时整节不渲染，既不留空表格也不打印 undefined。
 *
 * 红线：这里只展示原始配置。不参与调度决策、不做性能定级/评分、不给任何列表
 * 加权重，也不新增排序或筛选入口。
 */

import { StatusId } from '@/components/StatusId';
import { EMPTY, formatBytes, formatInteger, formatMillis, formatNumber, formatTimestamp } from '@/core/format';
import type { WorkerHardware, WorkerHardwareContainer } from '@/api/types';
import type { PoolWorker } from './types';

/** cgroup 未设置上限时是 "max"（无限制），不是 0。 */
export const UNLIMITED = '未限制';
/** 字段缺失或格式非法时如实说明，而不是编一个数。 */
export const UNKNOWN = '未知';

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function text(value: unknown): string {
  if (typeof value !== 'string') return EMPTY;
  return value.trim() || EMPTY;
}

function countText(value: unknown): string {
  return isNumber(value) ? formatInteger(value) : UNKNOWN;
}

/** `memory.max` / `pids.max`: null 表示容器没有该维度上限。 */
export function limitText(value: unknown): string {
  if (value === null || value === undefined || value === '') return UNLIMITED;
  if (isNumber(value)) return formatInteger(value);
  const coerced = Number(value);
  return Number.isFinite(coerced) ? formatInteger(coerced) : EMPTY;
}

/** `memory.max` 是字节额度：有值按 GiB 展示，null 表示不限制。 */
export function limitBytesText(value: unknown): string {
  if (value === null || value === undefined || value === '') return UNLIMITED;
  return formatBytes(value);
}

/** `cpu.max` = "<quota> / <period>"，并折算成核数；quota 为 null 即不限制 CPU。 */
export function cpuMaxText(container: WorkerHardwareContainer | null | undefined): string {
  const quota = container?.cpu_quota;
  const period = container?.cpu_period;
  if (!isNumber(quota)) return UNLIMITED;
  const quotaText = formatInteger(quota);
  if (!isNumber(period) || period <= 0) return `${quotaText} / ${UNKNOWN}`;
  return `${quotaText} / ${formatInteger(period)} · ${formatNumber(quota / period, 2)} 核`;
}

/** `throttled_usec`（微秒）→ ms，与仓里其余时长口径一致。 */
export function throttledMillisText(usec: unknown): string {
  if (!isNumber(usec)) return UNKNOWN;
  return formatMillis(usec / 1000);
}

function mhzText(value: unknown): string {
  return isNumber(value) ? `${formatInteger(value)} MHz` : EMPTY;
}

function coresText(value: unknown): string {
  return isNumber(value) ? `${formatInteger(value)} 核` : EMPTY;
}

interface HardwareRow {
  label: string;
  value: string;
}

function machineRows(hardware: WorkerHardware): HardwareRow[] {
  const cpu = hardware.cpu ?? {};
  const memory = hardware.memory ?? {};
  const disk = hardware.disk ?? {};
  const system = hardware.system ?? {};
  const rows: HardwareRow[] = [
    { label: 'CPU 型号', value: text(cpu.model) },
    { label: '架构', value: text(cpu.arch) },
    { label: '逻辑核', value: coresText(cpu.logical_cores) },
  ];
  // 有物理核才显示这一行；拿不到（null/缺失）就不展示，也不写 0。
  if (isNumber(cpu.physical_cores)) rows.push({ label: '物理核', value: coresText(cpu.physical_cores) });
  rows.push(
    { label: '主频', value: mhzText(cpu.mhz) },
    { label: '内存总量', value: formatBytes(memory.total_bytes) },
    { label: '内存可用', value: formatBytes(memory.available_bytes) },
    { label: '磁盘总量', value: formatBytes(disk.total_bytes) },
    { label: '磁盘可用', value: formatBytes(disk.free_bytes) },
    { label: '系统内核', value: text(system.kernel) },
    { label: '发行版', value: text(system.os) },
  );
  return rows;
}

function containerRows(hardware: WorkerHardware): HardwareRow[] {
  const container = hardware.container ?? {};
  const throttle = hardware.cpu_throttle ?? {};
  return [
    { label: 'memory.max', value: limitBytesText(container.memory_max_bytes) },
    { label: 'cpu.max', value: cpuMaxText(container) },
    { label: 'pids.max', value: limitText(container.pids_max) },
    { label: 'cpu.stat 节流次数', value: countText(throttle.nr_throttled) },
    { label: 'cpu.stat 节流时长', value: throttledMillisText(throttle.throttled_usec) },
  ];
}

function collectedText(worker: PoolWorker, hardware: WorkerHardware): string {
  const stamp =
    isNumber(worker.hardware_at) && worker.hardware_at > 0 ? worker.hardware_at : hardware.collected_at;
  const formatted = formatTimestamp(stamp);
  return formatted === EMPTY ? '采集时间未知' : `采集于 ${formatted}`;
}

function HardwareTable({ rows }: { rows: HardwareRow[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">指标</th>
          <th scope="col">数值</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.label}>
            <td>{row.label}</td>
            <td>{row.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function NodeHardware({ worker }: { worker: PoolWorker }) {
  const hardware = worker.hardware ?? {};
  return (
    <article>
      <p>
        <StatusId id={worker.worker_id} online={worker.status === 'ONLINE'} />
        <small>{` ${collectedText(worker, hardware)}`}</small>
      </p>
      <div className="pair">
        <div>
          <h3>机器总量（宿主机）</h3>
          <HardwareTable rows={machineRows(hardware)} />
        </div>
        <div>
          <h3>容器额度（cgroup）</h3>
          <HardwareTable rows={containerRows(hardware)} />
        </div>
      </div>
    </article>
  );
}

/** Renders nothing when no worker carries hardware (old Host / anonymous view). */
export function NodeHardwarePanel({ workers }: { workers: PoolWorker[] }) {
  const nodes = workers.filter((worker) => Boolean(worker.hardware) && typeof worker.hardware === 'object');
  if (!nodes.length) return null;
  return (
    <section id="pool-hardware">
      <h2>节点硬件 · 机器总量 vs 容器额度</h2>
      <p className="note">
        宿主机总量与容器 cgroup 额度分列展示，各自的采集时间标在节点上。仅作只读展示，不参与调度决策，也不做性能定级。
      </p>
      {nodes.map((worker) => (
        <NodeHardware key={worker.worker_id} worker={worker} />
      ))}
    </section>
  );
}
