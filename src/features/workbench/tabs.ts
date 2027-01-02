export type WorkbenchTabId =
  | 'tree'
  | 'merged'
  | 'notes'
  | 'proposals'
  | 'verifications'
  | 'draft';

const WORKBENCH_TABS = new Set<WorkbenchTabId>([
  'tree',
  'merged',
  'notes',
  'proposals',
  'verifications',
  'draft',
]);

export function parseWorkbenchTab(raw: string | null): WorkbenchTabId {
  return raw && WORKBENCH_TABS.has(raw as WorkbenchTabId) ? (raw as WorkbenchTabId) : 'tree';
}
