import { useId } from 'react';
import type { LiveCapacityTier } from '@/api/live';
import { formatInteger } from '@/core/format';
import { countOrUnknown } from '@/core/verifierCount';

interface Props {
  capacity?: Record<string, LiveCapacityTier>;
  caption?: string;
}

function invalidFlag(value: unknown) {
  return value !== undefined && typeof value !== 'boolean';
}

// Check each signal separately. A bad capacity report must not hide a valid queue.
function normalizeTier(row: LiveCapacityTier): LiveCapacityTier {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return { reported: false, queue_reported: false };
  // Only legacy rows predate the queue flag. Newer rows can carry a placeholder zero.
  const hasCoverage = typeof row.partial === 'boolean' || typeof row.free_slots_reported === 'boolean';
  const legacyQueue = row.queue_reported === undefined && !hasCoverage;
  return {
    reported: invalidFlag(row.reported) || invalidFlag(row.partial) ? false : row.reported,
    partial: row.partial === true,
    workers: countOrUnknown(row.workers),
    free_slots: invalidFlag(row.free_slots_reported) ? undefined : countOrUnknown(row.free_slots),
    free_slots_reported: row.free_slots_reported,
    queue_reported: row.queue_reported === true || legacyQueue,
    queued: countOrUnknown(row.queued),
  };
}

function tierCount(count: number | undefined, partial: boolean, unconfirmed = false) {
  if (count == null || (!partial && !unconfirmed)) return formatInteger(count);
  if (count === 0) return '待确认';
  return `${partial ? '部分' : '参考'} ${formatInteger(count)}`;
}

function CapacityRow({ tier, row }: { tier: string; row: LiveCapacityTier }) {
  const partial = row.partial === true;
  // A slot summary can have a compatibility zero for omitted workers.
  // Older hosts without the slot flag retain their original numeric display.
  const uncertainWorkers = row.workers === 0 && row.free_slots_reported !== undefined && (row.free_slots ?? 0) > 0;
  const hasQueue = row.queue_reported !== false && (row.queued ?? 0) > 0;
  const empty = !partial && row.workers === 0 && row.free_slots === 0 && row.free_slots_reported !== false;
  const idle = !hasQueue && (row.reported === false || empty);
  return (
    <tr data-idle={idle ? 'true' : undefined}>
      <th scope="row">{tier}</th>
      {row.reported === false ? (
        <td colSpan={2}>{partial ? '部分统计，未上报' : '未上报'}</td>
      ) : (
        <>
          <td>{tierCount(row.workers, partial, uncertainWorkers)}</td>
          <td>{tierCount(row.free_slots, partial, row.free_slots_reported === false)}</td>
        </>
      )}
      {row.queue_reported === false
        ? <td title="排队数未上报">—</td>
        : <td>{formatInteger(row.queued)}</td>}
    </tr>
  );
}

export function VerifierCapacityTable({ capacity, caption = '各验证档位' }: Props) {
  const hintId = useId();
  if (!capacity || typeof capacity !== 'object' || Array.isArray(capacity)) return null;
  const tiers = Object.entries(capacity).map(([tier, row]) => [tier, normalizeTier(row)] as const);
  if (!tiers.length) return null;
  const legacy = tiers.some(([, row]) => row.reported === undefined);
  const partial = tiers.some(([, row]) => row.reported === false || row.free_slots == null || row.workers == null);
  const missingQueue = tiers.some(([, row]) => row.queue_reported === false);
  const partiallyReported = tiers.some(([, row]) => row.partial);
  const mayIncludeEstimates = tiers.some(([, row]) =>
    row.reported === true && !row.partial && row.free_slots != null && row.free_slots_reported === undefined);
  return (
    <div className="stack" data-gap="sm">
      <div role="region" aria-label={`${caption}滚动区域`} tabIndex={0} style={{ overflowX: 'auto' }}>
        <table className="capacity" aria-describedby={hintId}>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">档位</th>
              <th scope="col">Worker</th>
              <th scope="col">空闲槽位</th>
              <th scope="col">排队</th>
            </tr>
          </thead>
          <tbody>
            {tiers.map(([tier, row]) => <CapacityRow key={tier} tier={tier} row={row} />)}
          </tbody>
        </table>
      </div>
      <p id={hintId} className="hint">
        各档位可能共用槽位，请勿相加。
        {partial && '部分档位数据不完整，未上报的容量无法判断。'}
        {missingQueue && '“—”表示未提供该档位的排队数。'}
        {legacy && '旧版数据未区分零值和未上报。'}
        {mayIncludeEstimates && '部分档位的空闲槽位可能含估算值。'}
        {partiallyReported && '部分统计仅供参考，无法据此判断全池余量。'}
      </p>
    </div>
  );
}
