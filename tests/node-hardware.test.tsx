import { describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { NodeHardwarePanel } from '../src/features/workbench/NodeHardware';
import { PoolPanel } from '../src/features/workbench/Panels';
import { formatTimestamp } from '../src/core/format';
import type { WorkerHardware } from '../src/api/types';
import type { PoolWorker, VerifierPool } from '../src/features/workbench/types';

const STAMP = 1_767_225_600;

function worker(overrides: Partial<PoolWorker> = {}): PoolWorker {
  return {
    worker_id: 'worker-01',
    status: 'ONLINE',
    backend: 'mock',
    active_jobs: 1,
    max_concurrency: 2,
    jobs_completed: 10,
    jobs_failed: 0,
    total_compile_ms: 1200,
    trusted: true,
    ...overrides,
  };
}

function pool(workers: PoolWorker[]): VerifierPool {
  return { verifier_mode: 'remote', jobs: { QUEUED: 0 }, workers };
}

/** 一台 64 GiB 宿主机上的 32 GiB / 8 核容器。 */
const LIMITED: WorkerHardware = {
  collected_at: STAMP,
  cpu: { model: 'AMD EPYC 7B13', arch: 'x86_64', logical_cores: 16, physical_cores: 8, mhz: 2445 },
  memory: { total_bytes: 68_719_476_736, available_bytes: 44_564_480_000 },
  container: { memory_max_bytes: 34_359_738_368, cpu_quota: 800_000, cpu_period: 100_000, pids_max: 4096 },
  cpu_throttle: { nr_throttled: 21_736, throttled_usec: 48_900_000 },
  disk: { total_bytes: 549_755_813_888, free_bytes: 223_338_299_392 },
  system: { kernel: '6.8.0-45-generic', os: 'Ubuntu 24.04.1 LTS' },
};

/** 容器没有任何 cgroup 上限：null 必须显示成“未限制/未知”，不能是 0 或空。 */
const UNLIMITED_HARDWARE: WorkerHardware = {
  collected_at: STAMP,
  cpu: { model: 'Apple M3 Pro', arch: 'aarch64', logical_cores: 12, physical_cores: null, mhz: null },
  memory: { total_bytes: 38_654_705_664, available_bytes: null },
  container: { memory_max_bytes: null, cpu_quota: null, cpu_period: null, pids_max: null },
  cpu_throttle: { nr_throttled: 0, throttled_usec: 0 },
  disk: { total_bytes: 1_099_511_627_776, free_bytes: null },
  system: { kernel: '6.6.0-31-generic', os: 'Debian 12 (bookworm)' },
};

function hardwareTables(container: HTMLElement): { machine: HTMLTableElement; containerSide: HTMLTableElement } {
  const tables = Array.from(
    container.querySelectorAll<HTMLTableElement>('#pool-hardware article table'),
  );
  if (tables.length !== 2) throw new Error(`expected 2 side-by-side tables, got ${tables.length}`);
  return { machine: tables[0], containerSide: tables[1] };
}

function rowValue(table: HTMLTableElement, label: string): string | null {
  const row = Array.from(table.querySelectorAll<HTMLTableRowElement>('tbody tr')).find(
    (candidate) => candidate.cells[0]?.textContent === label,
  );
  return row ? (row.cells[1]?.textContent ?? null) : null;
}

describe('节点硬件 · 机器总量 vs 容器额度', () => {
  it('renders machine totals and container quotas side by side when hardware is present', () => {
    const { container } = render(
      <NodeHardwarePanel
        workers={[worker({ hardware: LIMITED, hardware_at: STAMP }), worker({ worker_id: 'worker-02' })]}
      />,
    );

    const section = container.querySelector('#pool-hardware');
    if (!section) throw new Error('#pool-hardware was not rendered');
    // 只有带 hardware 的节点出卡片；没有 hardware 的节点不生成空表格。
    expect(container.querySelectorAll('#pool-hardware article')).toHaveLength(1);

    const { machine, containerSide } = hardwareTables(container);
    // 机器侧：宿主机总量
    expect(rowValue(machine, 'CPU 型号')).toBe('AMD EPYC 7B13');
    expect(rowValue(machine, '架构')).toBe('x86_64');
    expect(rowValue(machine, '逻辑核')).toBe('16 核');
    expect(rowValue(machine, '物理核')).toBe('8 核');
    expect(rowValue(machine, '主频')).toBe('2,445 MHz');
    expect(rowValue(machine, '内存总量')).toBe('64 GiB');
    expect(rowValue(machine, '内存可用')).toBe('41.5 GiB');
    expect(rowValue(machine, '磁盘总量')).toBe('512 GiB');
    expect(rowValue(machine, '磁盘可用')).toBe('208 GiB');
    expect(rowValue(machine, '系统内核')).toBe('6.8.0-45-generic');
    expect(rowValue(machine, '发行版')).toBe('Ubuntu 24.04.1 LTS');

    // 容器侧：cgroup 实际额度，与机器总量分开渲染
    expect(rowValue(containerSide, 'memory.max')).toBe('32 GiB');
    expect(rowValue(containerSide, 'cpu.max')).toBe('800,000 / 100,000 · 8 核');
    expect(rowValue(containerSide, 'pids.max')).toBe('4,096');
    expect(rowValue(containerSide, 'cpu.stat 节流次数')).toBe('21,736');
    expect(rowValue(containerSide, 'cpu.stat 节流时长')).toBe('48,900 ms');

    // 两个数字口径不同：机器 64 GiB ≠ 容器 32 GiB，都出现在各自一侧。
    expect(machine.textContent).not.toContain('32 GiB');
    expect(containerSide.textContent).not.toContain('64 GiB');

    expect(section.textContent).toContain('worker-01');
    expect(section.textContent).toContain(`采集于 ${formatTimestamp(STAMP)}`);
    expect(section.textContent).not.toMatch(/undefined|null|\[object Object\]/);
  });

  it('mounts under the verifier pool and prefers hardware_at over hardware.collected_at', () => {
    const { container } = render(
      <PoolPanel
        pool={pool([
          worker({ hardware: LIMITED, hardware_at: STAMP + 60 }),
          worker({ worker_id: 'worker-02' }),
        ])}
      />,
    );

    expect(container.querySelector('#pool')).toBeTruthy();
    const section = container.querySelector('#pool-hardware');
    if (!section) throw new Error('#pool-hardware was not rendered under the pool');
    expect(container.querySelectorAll('#pool-hardware article')).toHaveLength(1);
    expect(section.textContent).toContain(`采集于 ${formatTimestamp(STAMP + 60)}`);
    expect(section.textContent).not.toContain(formatTimestamp(STAMP));
  });

  it('renders no section at all when hardware is missing (old Host / anonymous view)', () => {
    for (const workers of [
      [worker()],
      [worker({ hardware: null, hardware_at: null })],
      [worker({ hardware: undefined, hardware_at: undefined })],
      // 老 Host 可能返回非对象：同样不能崩，也不能渲染半截。
      [worker({ hardware: 'broken' as unknown as WorkerHardware, hardware_at: STAMP })],
    ]) {
      const { container, unmount } = render(<NodeHardwarePanel workers={workers} />);
      expect(container.querySelector('#pool-hardware')).toBeNull();
      expect(container.textContent).toBe('');
      unmount();
    }

    const { container } = render(<PoolPanel pool={pool([worker()])} />);
    expect(container.querySelector('#pool')).toBeTruthy();
    expect(container.querySelector('#pool-hardware')).toBeNull();
    expect(container.textContent).not.toMatch(/undefined|null|\[object Object\]/);
    cleanup();
  });

  it('shows 未限制/未知 instead of 0 when container quotas are null or missing', () => {
    const { container } = render(
      <NodeHardwarePanel workers={[worker({ hardware: UNLIMITED_HARDWARE, hardware_at: STAMP })]} />,
    );
    const { machine, containerSide } = hardwareTables(container);

    expect(rowValue(containerSide, 'memory.max')).toBe('未限制');
    expect(rowValue(containerSide, 'cpu.max')).toBe('未限制');
    expect(rowValue(containerSide, 'pids.max')).toBe('未限制');
    // 0 是真实计数，不是“未限制”
    expect(rowValue(containerSide, 'cpu.stat 节流次数')).toBe('0');
    expect(rowValue(containerSide, 'cpu.stat 节流时长')).toBe('0 ms');
    // 容器侧不出现机器侧数字，反之亦然
    expect(containerSide.textContent).not.toContain('GiB');
    expect(machine.textContent).not.toContain('未限制');

    // 拿不到的机器字段保持既有“—”占位；没有物理核就不显示这一行
    expect(rowValue(machine, '内存可用')).toBe('—');
    expect(rowValue(machine, '磁盘可用')).toBe('—');
    expect(rowValue(machine, '物理核')).toBeNull();
    expect(rowValue(machine, '主频')).toBe('—');
    expect(container.textContent).not.toMatch(/undefined|null|\[object Object\]/);
  });

  it('keeps a known cpu quota and marks the missing period unknown, and vice versa', () => {
    const hardware: WorkerHardware = {
      ...LIMITED,
      container: { memory_max_bytes: null, cpu_quota: 150_000, cpu_period: null, pids_max: 512 },
      cpu_throttle: null,
    };
    const { container } = render(
      <NodeHardwarePanel workers={[worker({ hardware, hardware_at: STAMP })]} />,
    );
    const { containerSide } = hardwareTables(container);

    expect(rowValue(containerSide, 'cpu.max')).toBe('150,000 / 未知');
    expect(rowValue(containerSide, 'pids.max')).toBe('512');
    // cpu_throttle 整块缺失时如实显示未知，不显示 0
    expect(rowValue(containerSide, 'cpu.stat 节流次数')).toBe('未知');
    expect(rowValue(containerSide, 'cpu.stat 节流时长')).toBe('未知');

    const fractional: WorkerHardware = {
      ...LIMITED,
      container: { memory_max_bytes: 1_073_741_824, cpu_quota: 150_000, cpu_period: 100_000, pids_max: null },
    };
    const second = render(
      <NodeHardwarePanel workers={[worker({ hardware: fractional, hardware_at: STAMP })]} />,
    );
    const tables = hardwareTables(second.container);
    expect(rowValue(tables.containerSide, 'cpu.max')).toBe('150,000 / 100,000 · 1.5 核');
    expect(rowValue(tables.containerSide, 'memory.max')).toBe('1 GiB');
  });

  it('is display-only: no controls, no score or weighting vocabulary', () => {
    const { container } = render(
      <NodeHardwarePanel workers={[worker({ hardware: LIMITED, hardware_at: STAMP })]} />,
    );
    const section = container.querySelector('#pool-hardware');
    if (!section) throw new Error('#pool-hardware was not rendered');
    expect(section.querySelectorAll('button, input, select, textarea')).toHaveLength(0);
    expect(section.textContent).not.toMatch(/评分|权重|排序|排名/);
  });
});
