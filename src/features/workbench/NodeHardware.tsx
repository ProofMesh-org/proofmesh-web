/* 节点硬件：机器总量 vs 容器额度并排（HW-5）。
 *
 * `GET /api/verifiers` 的 worker 对象在管理员或本人查看时会附带 `hardware` /
 * `hardware_at`（契约见 src/api/types.ts）；老 Host、无权限或匿名快照没有这两个
 * 键 —— 此时整节不渲染，既不留空表格也不打印 undefined。
 *
 * 采集时间用 `hardware_at`：它是这一份快照的**采样时刻**（与
 * `hardware.collected_at` 同义），不是心跳到达时刻；引擎的 15 秒心跳不会刷新它。
 * 只有 Host 没回 `hardware_at` 时才退回 `hardware.collected_at`。
 *
 * 红线：这里只展示原始配置。不参与调度决策、不做性能定级/评分、不给任何列表
 * 加权重，也不新增排序或筛选入口。
 */

import { StatusId } from '@/components/StatusId';
import { EMPTY, formatBytes, formatInteger, formatMillis, formatNumber, formatTimestamp, truncate } from '@/core/format';
import type { WorkerHardware, WorkerHardwareContainer } from '@/api/types';
import type { PoolWorker } from './types';

/** cgroup 的 `max`（无上限）和「读不到」在引擎里都映射成 null，两者无法区分。
 * 所以 null 不能写成「未限制」，只能写成「未限制 / 未知」。 */
export const NO_LIMIT_OR_UNKNOWN = '未限制 / 未知';
/** 有值但格式/类型不对时如实说明，而不是编一个数。 */
export const UNKNOWN = '未知';

/** 长文本上限，与引擎 hardware.py 的 TEXT_LIMITS 一致（前端再兜一层）。 */
const TEXT_LIMITS = { model: 120, arch: 32, kernel: 64, os: 120 } as const;

/** 数字或数字字符串 → 有限数；其余（null/undefined/''/布尔/NaN/Infinity）→ null。
 *
 * 引擎只发 JSON 整数，但整包也可能来自老 Host 或中间层，所以所有数值字段统一走
 * 这一条口径：能确定是数就格式化，不能确定就不编数。 */
function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 缺失（null/undefined/''）→「未限制 / 未知」；有值但不是有限数 →「未知」。 */
function absentLabelOrUnknown(value: unknown): string {
  return value === null || value === undefined || value === '' ? NO_LIMIT_OR_UNKNOWN : UNKNOWN;
}

/** 机器侧的文本字段：读不到（引擎给 null）或类型不对，都写「未知」而不是空白。 */
function text(value: unknown, limit: number): string {
  if (typeof value !== 'string') return UNKNOWN;
  const trimmed = value.trim();
  return trimmed ? truncate(trimmed, limit) : UNKNOWN;
}

/** 机器侧字节数：null 表示读不到（例如 meminfo 没有 MemAvailable），显示「未知」。
 * 「真实可用 0 字节」必须仍显示 `0 B`，两者不能混。 */
function bytesText(value: unknown): string {
  const n = toFiniteNumber(value);
  return n === null || n < 0 ? UNKNOWN : formatBytes(n);
}

function countText(value: unknown): string {
  const n = toFiniteNumber(value);
  return n === null ? UNKNOWN : formatInteger(n);
}

/** `memory.max` / `pids.max`: null 表示「未限制或读不到」，引擎两者都发 null。 */
export function limitText(value: unknown): string {
  const n = toFiniteNumber(value);
  return n === null ? absentLabelOrUnknown(value) : formatInteger(n);
}

/** `memory.max` 是字节额度：有值按 GiB 展示，null 表示不限制（或读不到）。 */
export function limitBytesText(value: unknown): string {
  const bytes = toFiniteNumber(value);
  if (bytes === null) return absentLabelOrUnknown(value);
  if (bytes < 0) return UNKNOWN;
  return formatBytes(bytes);
}

/** `cpu.max` = "<quota> / <period>"，并折算成核数；quota 为 null 即不限制或读不到。 */
export function cpuMaxText(container: WorkerHardwareContainer | null | undefined): string {
  const quota = toFiniteNumber(container?.cpu_quota);
  if (quota === null) return absentLabelOrUnknown(container?.cpu_quota);
  const quotaText = formatInteger(quota);
  const period = toFiniteNumber(container?.cpu_period);
  if (period === null || period <= 0) return `${quotaText} / ${UNKNOWN}`;
  return `${quotaText} / ${formatInteger(period)} · ${formatNumber(quota / period, 2)} 核`;
}

/** `throttled_usec`（微秒）→ ms，与仓里其余时长口径一致。 */
export function throttledMillisText(usec: unknown): string {
  const micros = toFiniteNumber(usec);
  return micros === null ? UNKNOWN : formatMillis(micros / 1000);
}

function mhzText(value: unknown): string {
  const n = toFiniteNumber(value);
  return n === null ? UNKNOWN : `${formatInteger(n)} MHz`;
}

function coresText(value: unknown): string {
  const n = toFiniteNumber(value);
  return n === null ? UNKNOWN : `${formatInteger(n)} 核`;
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
    // 引擎已按 TEXT_LIMITS 截断上传值（model 120 / arch 32 / kernel 64 / os 120），
    // 这里再截一次是纵深防御：老 Host 或中间层可能把整段 /proc/cpuinfo 塞进来。
    { label: 'CPU 型号', value: text(cpu.model, TEXT_LIMITS.model) },
    { label: '架构', value: text(cpu.arch, TEXT_LIMITS.arch) },
    { label: '逻辑核', value: coresText(cpu.logical_cores) },
  ];
  // 有物理核才显示这一行；拿不到（null/缺失）就不展示，也不写 0。
  if (toFiniteNumber(cpu.physical_cores) !== null) {
    rows.push({ label: '物理核', value: coresText(cpu.physical_cores) });
  }
  rows.push(
    { label: '主频', value: mhzText(cpu.mhz) },
    // 这四个字节数都可能是 null（读不到），统一写「未知」而不是 0 或空白。
    { label: '内存总量', value: bytesText(memory.total_bytes) },
    { label: '内存可用', value: bytesText(memory.available_bytes) },
    { label: '磁盘总量', value: bytesText(disk.total_bytes) },
    { label: '磁盘可用', value: bytesText(disk.free_bytes) },
    { label: '系统内核', value: text(system.kernel, TEXT_LIMITS.kernel) },
    { label: '发行版', value: text(system.os, TEXT_LIMITS.os) },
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
  // `hardware_at` 是采样时刻，优先用它；Host 没回时退回 hardware.collected_at。
  const preferred = toFiniteNumber(worker.hardware_at);
  const stamp = preferred !== null && preferred > 0 ? preferred : hardware.collected_at;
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

/** 判断「这块 hardware 值不值得渲染」时看的四个块。 */
const HARDWARE_BLOCKS = ['cpu', 'memory', 'container', 'disk'] as const;

/** 真的带内容的硬件块：cpu / memory / container / disk 至少有一个带字段。
 *
 * `hardware: {}`、`hardware: []`、整块 null（老 Host / 匿名快照）都不算 —— 否则
 * 会渲染出两张全是「—」「未知」的空卡片。注意 cgroup v1 节点的 `container` 是
 * 「四个键全为 null」的对象：键在，值读不到，所以仍然渲染（那是真实结论）。 */
export function hasHardware(hardware: unknown): hardware is WorkerHardware {
  if (!hardware || typeof hardware !== 'object' || Array.isArray(hardware)) return false;
  const blocks = hardware as Record<string, unknown>;
  return HARDWARE_BLOCKS.some((key) => {
    const block = blocks[key];
    return (
      typeof block === 'object' &&
      block !== null &&
      !Array.isArray(block) &&
      Object.keys(block).length > 0
    );
  });
}

/** Renders nothing when no worker carries hardware (old Host / anonymous view). */
export function NodeHardwarePanel({ workers }: { workers: PoolWorker[] }) {
  const nodes = workers.filter((worker) => hasHardware(worker.hardware));
  if (!nodes.length) return null;
  return (
    <section id="pool-hardware">
      <h2>节点硬件 · 机器总量 vs 容器额度</h2>
      <p className="note">
        宿主机总量与容器 cgroup 额度分列展示，各自的采集时间标在节点上。本块与上方表格同页展示。仅作只读展示，不参与调度决策，也不做性能定级。
        <br />
        容器额度里的「未限制 / 未知」是同一个格子：cgroup 的 <code>max</code>（无上限）和「读不到」在引擎里都归一成空值，
        前端无法区分，所以不写成「未限制」。机器侧读不到的字段写「未知」，真实计数 0 仍显示 0。
      </p>
      {nodes.map((worker) => (
        <NodeHardware key={worker.worker_id} worker={worker} />
      ))}
    </section>
  );
}
