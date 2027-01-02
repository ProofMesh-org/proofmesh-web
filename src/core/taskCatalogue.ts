import type { TaskCatalogueFields, TaskScope } from '@/api/types';

export const TOPICS = [
  ['goldbach', 'Goldbach 主线'],
  ['erdos', 'Erdős'],
  ['twin-primes', 'Twin Primes'],
  ['collatz', 'Collatz'],
  ['ben-green', 'Ben Green'],
  ['triangle-pcc', 'Triangle / PCC'],
  ['odd-perfect', 'Odd Perfect'],
  ['other', '其他'],
] as const;

type Topic = typeof TOPICS[number][0];

function validTopic(value?: string | null): value is Topic {
  return TOPICS.some(([id]) => id === value);
}

export function readTaskScope(params: URLSearchParams): TaskScope {
  const topic = params.get('topic');
  return {
    topic: validTopic(topic) ? topic : undefined,
    include_internal: params.get('include_internal') === 'true' || undefined,
    include_archived: params.get('include_archived') === 'true' || params.get('status') === 'ARCHIVED' || undefined,
  };
}

export function setTaskScope(params: URLSearchParams, scope: TaskScope) {
  const next = new URLSearchParams(params);
  for (const key of ['topic', 'include_internal', 'include_archived'] as const) {
    const value = scope[key];
    if (value) next.set(key, String(value));
    else next.delete(key);
  }
  if (!scope.include_archived && next.get('status') === 'ARCHIVED') next.delete('status');
  return next;
}

export function scoped(scope: TaskScope) {
  return Boolean(scope.topic || scope.include_internal || scope.include_archived);
}

type Task = TaskCatalogueFields & {
  task_id: string;
  status?: string;
  module_name?: string;
  tags?: string[];
};

// Legacy Hosts have no calculated topic and may mix Goldbach mirrors with other desks.
function classify(value: string): Topic | undefined {
  const key = value.toLowerCase().normalize('NFD').replace(/\p{M}|[-_\s.]/gu, '');
  if (key.startsWith('erdos')) return 'erdos';
  if (key.startsWith('twinprime')) return 'twin-primes';
  if (key.startsWith('collatz')) return 'collatz';
  if (key.startsWith('bengreen')) return 'ben-green';
  if (key.startsWith('triangle') || key.startsWith('pcc')) return 'triangle-pcc';
  if (key.startsWith('oddperfect')) return 'odd-perfect';
  if (key.startsWith('goldbach')) return 'goldbach';
}

export function taskTopic(task: Task): Topic {
  if (validTopic(task.topic)) return task.topic;
  if (task.task_id.startsWith('L-')) return classify(task.task_id.slice(2)) ?? 'other';
  return classify(task.module_name?.replace(/^Conjectures\./i, '') ?? '')
    ?? task.tags?.map(classify).find(Boolean)
    ?? 'other';
}

export function isInternalTask(task: Task): boolean {
  return Boolean(task.is_internal || task.parent_task_id?.trim()
    || task.tags?.some((tag) => /^(zuochai|goldbach-mainline-hole)$/i.test(tag.trim())));
}

export function matchesTaskScope(task: Task, scope: TaskScope) {
  return (scope.include_internal || !isInternalTask(task))
    && (scope.include_archived || (!task.catalogue_archived && task.status !== 'ARCHIVED'))
    && (!scope.topic || scope.topic === taskTopic(task));
}

// Only known static mirrors are folded. Keep new experiment IDs, even if they
// happen to mention a theorem topic. Historical deep links remain readable.
const MIRRORS = new Set(['goldbach', 'erdos', 'twin-primes', 'collatz', 'ben-green', 'triangle-log-saving']);
export function isProofMirror(id: string) {
  return MIRRORS.has(id);
}
