import { describe, expect, it } from 'vitest';
import { isInternalTask, matchesTaskScope, readTaskScope, taskTopic } from '../src/core/taskCatalogue';

describe('proof catalogue compatibility', () => {
  it.each([
    ['L-erdos-p411', 'Goldbach', 'collatz', 'erdos'],
    ['L-other', 'Goldbach', 'goldbach', 'other'],
    ['x', 'Conjectures.BenGreen.P2', 'goldbach', 'ben-green'],
    ['x', 'Conjectures.Twin_Primes.A', 'collatz', 'twin-primes'],
    ['x', 'Demo', 'Erdős', 'erdos'],
    ['x', 'Demo', 'goldbach-mainline-hole', 'goldbach'],
    ['L-odd-perfect-p', '', '', 'odd-perfect'],
    ['L-triangle-log-saving-a', '', '', 'triangle-pcc'],
    ['x', 'PCC.Main', '', 'triangle-pcc'],
    ['x', 'Demo', 'collatz', 'collatz'],
  ])('maps %s %s %s to %s on older Hosts', (task_id, module_name, tag, topic) => {
    expect(taskTopic({ task_id, module_name, tags: [tag] })).toBe(topic);
  });

  it('prefers an explicit topic and never classifies internal tasks solely by id', () => {
    expect(taskTopic({ task_id: 'L-erdos-2', topic: 'collatz' })).toBe('collatz');
    expect(isInternalTask({ task_id: 'task_a' })).toBe(false);
    expect(isInternalTask({ task_id: 'task_a', tags: [' Goldbach-mainline-hole '] })).toBe(true);
    expect(isInternalTask({ task_id: 'task_a', tags: ['zuochai-note'] })).toBe(false);
  });

  it('hides legacy archived rows until the archived status is explicitly requested', () => {
    const task = { task_id: 'L-old', status: 'ARCHIVED' };
    expect(matchesTaskScope(task, {})).toBe(false);
    expect(matchesTaskScope(task, readTaskScope(new URLSearchParams('status=ARCHIVED')))).toBe(true);
  });

  it('ignores unsupported URL values and composes the two visibility flags', () => {
    const params = new URLSearchParams('topic=undefined&include_internal=no&include_archived=1');
    expect(matchesTaskScope({ task_id: 'L-collatz-p1' }, readTaskScope(params))).toBe(true);
    const row = { task_id: 'task_1', catalogue_archived: true, is_internal: true };
    expect(matchesTaskScope(row, readTaskScope(params))).toBe(false);
    expect(matchesTaskScope(row, { include_internal: true })).toBe(false);
    expect(matchesTaskScope(row, { include_archived: true })).toBe(false);
    expect(matchesTaskScope(row, { include_archived: true, include_internal: true })).toBe(true);
  });
});
