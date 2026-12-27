// Shared by the HTTP mock tests and the opt-in pm-router probe. "mounted"
// checks routing only. The in-process Rust services are stubs and a routed
// request can still be denied, invalid, or need a configured backend.
export const routeCases = [];
for (const profile of ['core-read', 'core', 'full']) {
  const add = (method, path, expected) => routeCases.push({ profile, method, path, expected });
  const full = profile === 'full';
  const planner = profile !== 'core-read';
  const missing = 'route_not_taken_over';
  const task = '/api/tasks/L-task-001';
  const goldbach = '/api/admin/goldbach';

  for (const path of ['/api/runtime', '/api/web/bootstrap', '/api/verifiers', task, task + '/notes']) {
    add('GET', path, 'mounted');
  }
  add('POST', task + '/notes', missing);
  add('POST', task + '/nodes/child-1/replan', missing);
  add('POST', '/api/tasks', planner ? 'mounted' : missing);
  add('GET', task + '/credits', planner ? 'mounted' : missing);
  add('GET', task + '/proposals', planner ? 'mounted' : missing);
  add('POST', task + '/policy', planner ? 'mounted' : missing);
  add('POST', task + '/nodes/child-1/review-count-counterexample', planner ? 'mounted' : missing);
  add('POST', '/mcp', planner ? 'mounted' : missing);
  add('GET', '/mcp', planner ? 'method_not_allowed' : missing);
  add('GET', '/api/v4/projects', full ? 'mounted' : 'project_route_not_found');
  add('GET', '/api/me/agents?activity=1', full ? 'mounted' : missing);
  add('GET', '/api/me/tokens', full ? 'mounted' : missing); // WebFlow off
  add('GET', '/api/admin/overview', full ? 'mounted' : missing);
  add('GET', '/api/admin/github', full ? 'method_not_allowed' : missing);
  add('GET', '/api/admin/maintenance', missing);
  add('POST', '/api/invites/redeem', 'route_retired');
  add('GET', '/api/invites/redeem', missing);
  add('POST', '/api/github/join', 'route_retired');
  add('GET', '/api/github/join', 'route_retired');
  for (const path of [task + '/merged', task + '/explorations', task + '/verifications',
    goldbach, goldbach + '/catalogue', goldbach + '/L-task-001?submit_format=source']) {
    add('GET', path, 'route_retired');
  }
  add('POST', task + '/merged', missing);
  add('POST', '/api/admin/explorations/12/candidates/3/adopt', 'route_retired');
  add('POST', goldbach + '/catalogue', 'route_retired');
  add('POST', goldbach + '/catalogue/L-task-001', 'route_retired');
}
