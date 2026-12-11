/* The complete Host REST surface consumed by the console.
 *
 * Every network call in the app goes through one of these functions — that is
 * the frontend/backend seam. There is no other place that knows a URL.
 * Field-level details for each payload are documented in REPORT.md §API.
 */

import type {
  BootstrapResponse,
  GithubSession,
  HostHealth,
  HostRuntime,
  InviteRecord,
  Json,
  ModelCatalogResponse,
  RedeemResponse,
  SiteNoticesResponse,
  TaskListItem,
  TokenRecord,
} from './types';

export const paths = {
  bootstrap: () => '/api/web/bootstrap',
  runtime: () => '/api/runtime',
  health: () => '/api/health',
  siteNotices: () => '/api/site-notices',
  clusterLive: (publicView = false) => `/api/cluster/live${publicView ? '?public=1' : ''}`,
  leaderboard: () => '/api/leaderboard',
  modelTiers: (modelId?: string) =>
    modelId ? `/api/models/tiers?model_id=${encodeURIComponent(modelId)}` : '/api/models/tiers',
  tasks: () => '/api/tasks',
  task: (taskId: string) => `/api/tasks/${encodeURIComponent(taskId)}`,
  taskMerged: (taskId: string) => `${paths.task(taskId)}/merged`,
  taskCredits: (taskId: string) => `${paths.task(taskId)}/credits`,
  taskVerifications: (taskId: string) => `${paths.task(taskId)}/verifications`,
  taskNotes: (taskId: string) => `${paths.task(taskId)}/notes`,
  taskExplorations: (taskId: string, workId: string, sinceId: number) =>
    `${paths.task(taskId)}/explorations?work_id=${encodeURIComponent(workId)}&since_id=${sinceId}&limit=1`,
  taskNode: (taskId: string, nodeId: string) =>
    `${paths.task(taskId)}/nodes/${encodeURIComponent(nodeId)}`,
  taskNodeAction: (
    taskId: string,
    nodeId: string,
    action: 'replan' | 'guidance' | 'release' | 'routing' | 'review-count-counterexample',
  ) => `${paths.taskNode(taskId, nodeId)}/${action}`,
  taskProposalReview: (taskId: string, proposalId: string) =>
    `${paths.task(taskId)}/proposals/${encodeURIComponent(proposalId)}/review`,
  taskPolicy: (taskId: string) => `${paths.task(taskId)}/policy`,
  dispatchQueue: (params: { model_id?: string; ready_only?: boolean } = {}) => {
    const search = new URLSearchParams();
    search.set('model_id', params.model_id?.trim() || 'unknown');
    if (params.ready_only) search.set('ready_only', 'true');
    return `/api/dispatch/queue?${search.toString()}`;
  },
  verifiers: () => '/api/verifiers',
  meAgents: () => '/api/me/agents',
  meAgentsActivity: () => '/api/me/agents?activity=1',
  meAgentsRevoke: () => '/api/me/agents/revoke',
  invitesRedeem: () => '/api/invites/redeem',
  adminOverview: () => '/api/admin/overview',
  adminInvites: () => '/api/admin/invites',
  adminTokens: () => '/api/admin/tokens',
  adminRevoke: (group: 'invites' | 'tokens', id: string) =>
    `/api/admin/${group}/${encodeURIComponent(id)}/revoke`,
  adminTokenTrust: (id: string) => `/api/admin/tokens/${encodeURIComponent(id)}/trust`,
  adminSettings: () => '/api/admin/settings',
  adminNotices: () => '/api/admin/notices',
  adminNoticesRevoke: () => '/api/admin/notices/revoke',
  adminReload: () => '/api/admin/reload',
  adminVerifierCooldown: () => '/api/admin/verifiers/cooldown',
  adminGithub: () => '/api/admin/github',
  adminAdoptCandidate: (workId: string, candidateId: number) =>
    `/api/admin/explorations/${encodeURIComponent(workId)}/candidates/${candidateId}/adopt`,
  githubSession: () => '/auth/github/session',
  githubLogout: () => '/auth/github/logout',
  githubStart: () => '/auth/github/start',
  githubAccount: () => '/auth/github/account',
  mcp: () => '/mcp',
  clientArchive: () => '/client.pyz',
  clientArchiveDigest: () => '/client.pyz.sha256',
  clientBundle: () => '/client-bundle.json',
  installSh: () => '/install.sh',
  installPs1: () => '/install.ps1',
} as const;

/* ------------------------------- read models ------------------------------ */

export interface Reader {
  get<T>(path: string, options?: { signal?: AbortSignal; noCache?: boolean }): Promise<T>;
}

export const reads = {
  bootstrap: (api: Reader) => api.get<BootstrapResponse>(paths.bootstrap()),
  runtime: (api: Reader) => api.get<HostRuntime>(paths.runtime()),
  health: (api: Reader) => api.get<HostHealth>(paths.health()),
  siteNotices: (api: Reader) => api.get<SiteNoticesResponse>(paths.siteNotices()),
  clusterLive: (api: Reader, publicView: boolean) =>
    api.get<Json>(paths.clusterLive(publicView)),
  leaderboard: (api: Reader) => api.get<Json>(paths.leaderboard()),
  modelTiers: (api: Reader, modelId?: string) =>
    api.get<ModelCatalogResponse>(paths.modelTiers(modelId)),
  tasks: (api: Reader) => api.get<TaskListItem[]>(paths.tasks()),
  task: (api: Reader, taskId: string) => api.get<Json>(paths.task(taskId)),
  taskMerged: (api: Reader, taskId: string) => api.get<Json>(paths.taskMerged(taskId)),
  taskCredits: (api: Reader, taskId: string) => api.get<Json>(paths.taskCredits(taskId)),
  taskVerifications: (api: Reader, taskId: string) =>
    api.get<Json>(paths.taskVerifications(taskId)),
  taskNotes: (api: Reader, taskId: string) => api.get<Json>(paths.taskNotes(taskId)),
  dispatchQueue: (api: Reader, params: { model_id?: string; ready_only?: boolean }) =>
    api.get<Json>(paths.dispatchQueue(params)),
  verifiers: (api: Reader) => api.get<Json>(paths.verifiers()),
  meAgents: (api: Reader) => api.get<Json>(paths.meAgents()),
  meAgentsActivity: (api: Reader) => api.get<Json>(paths.meAgentsActivity()),
  invites: (api: Reader) => api.get<InviteRecord[]>(paths.adminInvites()),
  tokens: (api: Reader) => api.get<TokenRecord[]>(paths.adminTokens()),
  adminOverview: (api: Reader) => api.get<Json>(paths.adminOverview()),
  adminGithub: (api: Reader) => api.get<Json>(paths.adminGithub()),
  githubSession: (api: Reader, options?: { noCache?: boolean }) =>
    api.get<GithubSession>(paths.githubSession(), options),
};

/* ------------------------------- commands -------------------------------- */

export interface Writer {
  post<T>(path: string, body?: unknown, options?: { signal?: AbortSignal }): Promise<T>;
}

export const commands = {
  /** body: {count?: number, stop?: number[]} — desired parallel Prover count. */
  setAgents: (api: Writer, body: Json) => api.post<Json>(paths.meAgents(), body),
  /** body: {agent_id, access_id} — revoke a device authorization from /account. */
  revokeAgentAccess: (api: Writer, body: Json) => api.post<Json>(paths.meAgentsRevoke(), body),
  logoutGithub: (api: Writer) => api.post<Json>(paths.githubLogout(), {}),
  /** body: {code, member_id, roles[]} */
  redeemInvite: (api: Writer, body: { code: string; member_id: string; roles: string[] }) =>
    api.post<RedeemResponse>(paths.invitesRedeem(), body),
  /** body: {role, roles[], max_uses, expires_hours, note} */
  createInvite: (api: Writer, body: Json) => api.post<Json>(paths.adminInvites(), body),
  revokeInvite: (api: Writer, id: string) => api.post<Json>(paths.adminRevoke('invites', id), {}),
  revokeToken: (api: Writer, id: string) => api.post<Json>(paths.adminRevoke('tokens', id), {}),
  setTokenTrust: (api: Writer, id: string, trusted: boolean) =>
    api.post<Json>(paths.adminTokenTrust(id), { trusted }),
  /** body: {audience, public, level, action, task_id, starts_at, expires_at, deadline, body, request_key} */
  publishNotice: (api: Writer, body: Json) => api.post<Json>(paths.adminNotices(), body),
  revokeNotice: (api: Writer, noticeId: number | string) =>
    api.post<Json>(paths.adminNoticesRevoke(), { notice_id: noticeId }),
  reloadConfiguration: (api: Writer) => api.post<Json>(paths.adminReload(), {}),
  /** body: {key, expected, value} or {key, member_id, value} for advanced_worker_overrides */
  updateSetting: (api: Writer, body: Json) => api.post<Json>(paths.adminSettings(), body),
  cooldownWorker: (api: Writer, body: Json) =>
    api.post<Json>(paths.adminVerifierCooldown(), body),
  githubAdmin: (api: Writer, body: Json) => api.post<Json>(paths.adminGithub(), body),
  adoptCandidate: (api: Writer, workId: string, candidateId: number) =>
    api.post<Json>(paths.adminAdoptCandidate(workId, candidateId), {}),
  postNote: (api: Writer, taskId: string, body: { kind: string; node_id: string | null; content: string }) =>
    api.post<Json>(paths.taskNotes(taskId), body),
  /** Guidance / replan / routing / release are all node-scoped commands. */
  nodeCommand: (
    api: Writer,
    taskId: string,
    nodeId: string,
    action: 'replan' | 'guidance' | 'release' | 'routing' | 'review-count-counterexample',
    body: Json,
  ) => api.post<Json>(paths.taskNodeAction(taskId, nodeId, action), body),
  reviewProposal: (api: Writer, taskId: string, proposalId: string, body: Json) =>
    api.post<Json>(paths.taskProposalReview(taskId, proposalId), body),
  updatePolicy: (api: Writer, taskId: string, body: Json) =>
    api.post<Json>(paths.taskPolicy(taskId), body),
  /** MCP over HTTP: used by the workbench for verify_draft and counterexample review. */
  callMcpTool: (api: Writer, name: string, args: Json) =>
    api.post<Json>(paths.mcp(), {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
};
