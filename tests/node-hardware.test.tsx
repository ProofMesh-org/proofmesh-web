import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import {
  hasHardware,
  NO_LIMIT_OR_UNKNOWN,
  NodeHardwarePanel,
  UNKNOWN,
} from '../src/features/workbench/NodeHardware';
import { PoolPanel } from '../src/features/workbench/Panels';
import { formatTimestamp, truncate } from '../src/core/format';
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

  it('shows hardware_at as the sample time even when it predates collected_at', () => {
    // 契约方向回归：`hardware_at` 是采样时刻（= hardware.collected_at），不是心跳
    // 到达时刻。引擎只保证回 hardware_at，所以两者不一致时必须以它为准；反方向
    // 再验一次，避免把优先级写反（这条是原用例缺失的另一半）。
    const EARLIER = STAMP - 3600;
    const skewed: WorkerHardware = { ...LIMITED, collected_at: STAMP + 7200 };
    const { container } = render(
      <NodeHardwarePanel workers={[worker({ hardware: skewed, hardware_at: EARLIER })]} />,
    );
    const section = container.querySelector('#pool-hardware');
    if (!section) throw new Error('#pool-hardware was not rendered');
    expect(section.textContent).toContain(`采集于 ${formatTimestamp(EARLIER)}`);
    expect(section.textContent).not.toContain(formatTimestamp(STAMP + 7200));
    cleanup();

    // Host 没回 hardware_at 时才退回 hardware.collected_at（兜底方向）。
    const fallback = render(
      <NodeHardwarePanel
        workers={[worker({ hardware: { ...LIMITED, collected_at: STAMP + 7200 }, hardware_at: null })]}
      />,
    );
    expect(fallback.container.querySelector('#pool-hardware')?.textContent).toContain(
      `采集于 ${formatTimestamp(STAMP + 7200)}`,
    );
    cleanup();
  });

  it('follows the pool table pagination instead of listing every worker', () => {
    // 20 个节点、表格 15 行/页时，改造前硬件块会画 20 张卡（表格 15 行）。
    const many: PoolWorker[] = Array.from({ length: 20 }, (_, index) =>
      worker({
        worker_id: `worker-${String(index + 1).padStart(2, '0')}`,
        hardware: { ...LIMITED },
        hardware_at: STAMP,
      }),
    );
    const { container } = render(<PoolPanel pool={pool(many)} />);

    const pageOf = (page: HTMLElement | null) => ({
      rows: container.querySelectorAll('#workers tr').length,
      cards: page?.querySelectorAll('#pool-hardware article').length ?? 0,
      text: page?.textContent ?? '',
    });

    const first = pageOf(container.querySelector('#pool-hardware'));
    expect(first.rows).toBe(15);
    expect(first.cards).toBe(15);
    expect(first.text).toContain('worker-15');
    expect(first.text).not.toContain('worker-16');

    const next = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === '下一页',
    );
    if (!next) throw new Error('pager did not render a 下一页 button');
    fireEvent.click(next);

    const second = pageOf(container.querySelector('#pool-hardware'));
    expect(second.rows).toBe(5);
    expect(second.cards).toBe(5);
    expect(second.text).toContain('worker-16');
    expect(second.text).not.toContain('worker-15');
    cleanup();
  });

  it('renders no section at all when hardware is missing (old Host / anonymous view)', () => {
    for (const workers of [
      [worker()],
      [worker({ hardware: null, hardware_at: null })],
      [worker({ hardware: undefined, hardware_at: undefined })],
      // 老 Host 可能返回非对象：同样不能崩，也不能渲染半截。
      [worker({ hardware: 'broken' as unknown as WorkerHardware, hardware_at: STAMP })],
      // 空对象/数组/只有空子块：渲染出来就是两张全「—」的空卡片，整节不要。
      [worker({ hardware: {} as WorkerHardware, hardware_at: STAMP })],
      [worker({ hardware: [] as unknown as WorkerHardware, hardware_at: STAMP })],
      [worker({ hardware: { cpu: {} } as WorkerHardware, hardware_at: STAMP })],
      [worker({ hardware: { memory: null, container: null } as WorkerHardware, hardware_at: STAMP })],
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

  it('keeps a cgroup v1 node whose container block is all nulls', () => {
    // 引擎在 cgroup v1 上照样发 container 对象，只是四个值全 null；那是「读不到」
    // 的真实结论，不能当成空卡片整节藏掉。
    const v1: WorkerHardware = {
      collected_at: STAMP,
      cpu: { model: 'Intel Xeon E5-2680 v4', arch: 'x86_64', logical_cores: 56 },
      memory: { total_bytes: 137_438_953_472 },
      container: { memory_max_bytes: null, cpu_quota: null, cpu_period: null, pids_max: null },
      cpu_throttle: null,
      disk: { total_bytes: 1_099_511_627_776 },
      system: { kernel: '4.19.0-27-amd64', os: 'Debian 10 (buster)' },
    };
    expect(hasHardware(v1)).toBe(true);
    const { container } = render(<NodeHardwarePanel workers={[worker({ hardware: v1, hardware_at: STAMP })]} />);
    const { containerSide } = hardwareTables(container);
    expect(rowValue(containerSide, 'memory.max')).toBe(NO_LIMIT_OR_UNKNOWN);
    expect(rowValue(containerSide, 'cpu.max')).toBe(NO_LIMIT_OR_UNKNOWN);
  });

  it('shows 未限制/未知 instead of 0 when container quotas are null or missing', () => {
    const { container } = render(
      <NodeHardwarePanel workers={[worker({ hardware: UNLIMITED_HARDWARE, hardware_at: STAMP })]} />,
    );
    const { machine, containerSide } = hardwareTables(container);

    // 引擎把 cgroup 的 max 和「读不到」都发成 null，前端无法区分，所以统一写
    // 「未限制 / 未知」——只写「未限制」会把「读不到」谎报成「无上限」。
    expect(rowValue(containerSide, 'memory.max')).toBe(NO_LIMIT_OR_UNKNOWN);
    expect(rowValue(containerSide, 'cpu.max')).toBe(NO_LIMIT_OR_UNKNOWN);
    expect(rowValue(containerSide, 'pids.max')).toBe(NO_LIMIT_OR_UNKNOWN);
    // 0 是真实计数，不是“未限制”
    expect(rowValue(containerSide, 'cpu.stat 节流次数')).toBe('0');
    expect(rowValue(containerSide, 'cpu.stat 节流时长')).toBe('0 ms');
    // 容器侧不出现机器侧数字，反之亦然
    expect(containerSide.textContent).not.toContain('GiB');
    expect(machine.textContent).not.toContain('未限制');

    // 拿不到的机器字段写「未知」而不是 0 或空白（引擎对读不到的值给 null，
    // 与「真实 0」必须能区分）；没有物理核就不显示这一行。
    expect(rowValue(machine, '内存可用')).toBe(UNKNOWN);
    expect(rowValue(machine, '磁盘可用')).toBe(UNKNOWN);
    expect(rowValue(machine, '物理核')).toBeNull();
    expect(rowValue(machine, '主频')).toBe(UNKNOWN);
    expect(container.textContent).not.toMatch(/undefined|null|\[object Object\]/);
  });

  it('shows 未知 for unreadable counters but keeps real zeros as 0', () => {
    // 引擎 HW-1 口径：cpu_throttle 与 memory.available_bytes 的键始终存在，cgroup v2
    // 不可用或读不到时值为 null。「读不到」与「真实 0」必须能区分开。
    const unreadable: WorkerHardware = {
      ...LIMITED,
      memory: { total_bytes: 68_719_476_736, available_bytes: null },
      cpu_throttle: { nr_throttled: null, throttled_usec: null },
    };
    const missing = render(
      <NodeHardwarePanel workers={[worker({ hardware: unreadable, hardware_at: STAMP })]} />,
    );
    const missingTables = hardwareTables(missing.container);
    expect(rowValue(missingTables.machine, '内存可用')).toBe(UNKNOWN);
    expect(rowValue(missingTables.machine, '内存总量')).toBe('64 GiB');
    expect(rowValue(missingTables.containerSide, 'cpu.stat 节流次数')).toBe(UNKNOWN);
    expect(rowValue(missingTables.containerSide, 'cpu.stat 节流时长')).toBe(UNKNOWN);
    // 不得把「读不到」印成 0 或 0 ms。
    expect(rowValue(missingTables.containerSide, 'cpu.stat 节流次数')).not.toBe('0');
    expect(rowValue(missingTables.machine, '内存可用')).not.toBe('0 B');
    expect(missing.container.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]/);
    cleanup();

    // 整块 cpu_throttle 为 null（老 Host）同样写未知。
    const noBlock = render(
      <NodeHardwarePanel workers={[worker({ hardware: { ...LIMITED, cpu_throttle: null }, hardware_at: STAMP })]} />,
    );
    const noBlockSide = hardwareTables(noBlock.container).containerSide;
    expect(rowValue(noBlockSide, 'cpu.stat 节流次数')).toBe(UNKNOWN);
    expect(rowValue(noBlockSide, 'cpu.stat 节流时长')).toBe(UNKNOWN);
    cleanup();

    // 同一台机器上真实的 0 次节流仍然是 0（对照组，证明上面的「未知」不是把 0 抹掉）。
    const realZero = render(
      <NodeHardwarePanel
        workers={[
          worker({
            hardware: { ...LIMITED, cpu_throttle: { nr_throttled: 0, throttled_usec: 0 } },
            hardware_at: STAMP,
          }),
        ]}
      />,
    );
    const realZeroSide = hardwareTables(realZero.container).containerSide;
    expect(rowValue(realZeroSide, 'cpu.stat 节流次数')).toBe('0');
    expect(rowValue(realZeroSide, 'cpu.stat 节流时长')).toBe('0 ms');
    cleanup();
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

    // 方向 A：有 quota、缺 period —— 额度已知，周期未知。
    expect(rowValue(containerSide, 'cpu.max')).toBe('150,000 / 未知');
    expect(rowValue(containerSide, 'pids.max')).toBe('512');
    // cpu_throttle 整块缺失时如实显示未知，不显示 0
    expect(rowValue(containerSide, 'cpu.stat 节流次数')).toBe('未知');
    expect(rowValue(containerSide, 'cpu.stat 节流时长')).toBe('未知');

    // 方向 B（原用例缺的那一半）：有 period、缺 quota —— 缺的是额度本身，
    // 不能因为周期存在就编出一个核数。
    const periodOnly: WorkerHardware = {
      ...LIMITED,
      container: { memory_max_bytes: null, cpu_quota: null, cpu_period: 100_000, pids_max: null },
      cpu_throttle: null,
    };
    const second = render(
      <NodeHardwarePanel workers={[worker({ hardware: periodOnly, hardware_at: STAMP })]} />,
    );
    const secondSide = hardwareTables(second.container).containerSide;
    expect(rowValue(secondSide, 'cpu.max')).toBe(NO_LIMIT_OR_UNKNOWN);
    expect(secondSide.textContent).not.toContain('核');

    const fractional: WorkerHardware = {
      ...LIMITED,
      container: { memory_max_bytes: 1_073_741_824, cpu_quota: 150_000, cpu_period: 100_000, pids_max: null },
    };
    const third = render(
      <NodeHardwarePanel workers={[worker({ hardware: fractional, hardware_at: STAMP })]} />,
    );
    const tables = hardwareTables(third.container);
    expect(rowValue(tables.containerSide, 'cpu.max')).toBe('150,000 / 100,000 · 1.5 核');
    expect(rowValue(tables.containerSide, 'memory.max')).toBe('1 GiB');
  });

  it('degrades dirty values through one 口径 instead of fabricating numbers', () => {
    // 回归：limitText 曾经把 "800000" 转成数字，而 cpuMaxText / countText 只认
    // number，于是 cpu_quota:"800000" + cpu_period:0 显示成「未限制」。现在所有
    // 数值字段统一走 Number() 并保留类型校验（布尔/NaN/Infinity 一律不当数字）。
    const coercible: WorkerHardware = {
      collected_at: STAMP,
      cpu: { model: 12345 as unknown as string, arch: 'x86_64', logical_cores: '8' as unknown as number },
      memory: { total_bytes: '68719476736' as unknown as number, available_bytes: Number.NaN },
      container: {
        memory_max_bytes: '34359738368' as unknown as number,
        cpu_quota: '800000' as unknown as number,
        cpu_period: 0,
        pids_max: '4096' as unknown as number,
      },
      cpu_throttle: { nr_throttled: '21736' as unknown as number, throttled_usec: Number.POSITIVE_INFINITY },
      disk: { total_bytes: Number.POSITIVE_INFINITY, free_bytes: -1 },
      system: { kernel: '6.8.0-45-generic', os: null },
    };
    const coerced = render(
      <NodeHardwarePanel workers={[worker({ hardware: coercible, hardware_at: STAMP })]} />,
    );
    const { machine, containerSide } = hardwareTables(coerced.container);

    expect(rowValue(machine, 'CPU 型号')).toBe(UNKNOWN); // 非字符串不硬转
    expect(rowValue(machine, '逻辑核')).toBe('8 核'); // 数字字符串按同一口径转换
    expect(rowValue(machine, '内存总量')).toBe('64 GiB');
    expect(rowValue(machine, '内存可用')).toBe(UNKNOWN); // NaN
    expect(rowValue(machine, '磁盘总量')).toBe(UNKNOWN); // Infinity
    expect(rowValue(machine, '磁盘可用')).toBe(UNKNOWN); // 负数
    expect(rowValue(machine, '发行版')).toBe(UNKNOWN); // null

    expect(rowValue(containerSide, 'memory.max')).toBe('32 GiB');
    // 关键一条：quota 认得出来，period=0 不合法 → 标未知，而不是整格「未限制」。
    expect(rowValue(containerSide, 'cpu.max')).toBe('800,000 / 未知');
    expect(rowValue(containerSide, 'pids.max')).toBe('4,096');
    expect(rowValue(containerSide, 'cpu.stat 节流次数')).toBe('21,736');
    expect(rowValue(containerSide, 'cpu.stat 节流时长')).toBe('未知'); // Infinity → 不印 0

    // 完全解析不动的字符串：有值但读不懂 → 「未知」，不是「未限制 / 未知」。
    const garbage: WorkerHardware = {
      ...LIMITED,
      container: {
        memory_max_bytes: 'lots' as unknown as number,
        cpu_quota: 'lots' as unknown as number,
        cpu_period: 'lots' as unknown as number,
        pids_max: 'lots' as unknown as number,
      },
      cpu_throttle: { nr_throttled: 'lots' as unknown as number, throttled_usec: 'lots' as unknown as number },
    };
    const broken = render(
      <NodeHardwarePanel workers={[worker({ hardware: garbage, hardware_at: STAMP })]} />,
    );
    const brokenSide = hardwareTables(broken.container).containerSide;
    expect(rowValue(brokenSide, 'memory.max')).toBe(UNKNOWN);
    expect(rowValue(brokenSide, 'cpu.max')).toBe(UNKNOWN);
    expect(rowValue(brokenSide, 'pids.max')).toBe(UNKNOWN);
    expect(rowValue(brokenSide, 'cpu.stat 节流次数')).toBe(UNKNOWN);
    expect(rowValue(brokenSide, 'cpu.stat 节流时长')).toBe(UNKNOWN);
    expect(brokenSide.textContent).not.toMatch(/NaN|Infinity|lots/);
  });

  it('truncates runaway text fields (defense in depth over the Engine limits)', () => {
    // 引擎已按 120/32/64/120 截断上传值，但老 Host 或中间层可能塞整段文本；
    // 4000 字符的 cpu.model 不能整段铺进表格。
    const longModel = 'AMD EPYC '.repeat(400); // 3600 字符
    const runaway: WorkerHardware = {
      ...LIMITED,
      cpu: { model: longModel, arch: 'a'.repeat(200), logical_cores: 4 },
      system: { kernel: 'k'.repeat(300), os: 'd'.repeat(300) },
    };
    const { container } = render(
      <NodeHardwarePanel workers={[worker({ hardware: runaway, hardware_at: STAMP })]} />,
    );
    const { machine } = hardwareTables(container);

    expect(rowValue(machine, 'CPU 型号')).toBe(truncate(longModel.trim(), 120));
    expect(rowValue(machine, 'CPU 型号')).toHaveLength(120);
    expect(rowValue(machine, '架构')).toHaveLength(32);
    expect(rowValue(machine, '系统内核')).toHaveLength(64);
    expect(rowValue(machine, '发行版')).toHaveLength(120);
    // 整段原文没有出现在 DOM 里。
    expect(container.textContent).not.toContain(longModel.trim());
    expect(container.textContent).not.toContain('k'.repeat(200));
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
