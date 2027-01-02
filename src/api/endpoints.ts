/* The Host surface consumed by the web front end.
 *
 * Every network call and every Host link goes through this module — it is the
 * frontend/backend seam and the only place that knows a URL (enforced by
 * tests/contract.test.ts). Routes mirror the ProofMesh Rust Host router
 * (`rust/crates/pm-router` v4.2+); payload shapes live in ./types and ./live.
 */

import { ApiError, type RequestOptions } from './client';
import { apiBase } from './config';
import type { LiveSnapshot } from './live';
import type { EditorIndex, TreeOverview, TreePage, TreePath, TreeScope } from './taskTree';
import type {
  AdminNodeDetail,
  AdminFeedbackPage,
  FeedbackQuery,
  FeedbackResolution,
  FeedbackSubmission,
  FeedbackTicket,
  PlannerAudit,
  PlannerStatus,
  AdminOverview,
  AdminSettingsResponse,
  AgentNoticesResponse,
  AccountPointsDetails,
  AgentsActivityReport,
  AgentsReport,
  BindProjectBenchBody,
  BindProjectBenchResult,
  BootstrapResponse,
  CataloguePolicyBody,
  ClaimProjectWorkBody,
  ClaimProjectWorkResult,
  CommandResult,
  ContributorProfileSettings,
  ContributorProfileUpdateBody,
  ContributorCorrectionBody,
  ContributorCorrectionResult,
  CreateMemberPatBody,
  CreateMemberProjectBody,
  CreateMemberProjectResult,
  CreatedMemberPat,
  CreateProjectKnowledgeBody,
  CreateProjectKnowledgeResult,
  CreateProjectWorkBody,
  CreateProjectWorkResult,
  CreateTaskBody,
  DispatchQueue,
  GithubAccount,
  GithubAdminBody,
  GithubMemberPage,
  GithubSession,
  GoldbachCatalogue,
  GoldbachGap,
  HistoricalMemberResponse,
  GoldbachPlan,
  HostHealth,
  HostRuntime,
  Json,
  Leaderboard,
  MaintenanceState,
  McpCallResponse,
  MemberPatRecord,
  ModelCatalog,
  AdminModelTiersResponse,
  AdminModelTier,
  AdminModelTierBody,
  TierReloadSummary,
  NodeAction,
  NodeActionBodies,
  NodeActionResults,
  ProposalReviewBody,
  ProposalReviewResult,
  PublicContributorProfile,
  PublishedNotice,
  PublishNoticeBody,
  ReviewProjectDeliveryBody,
  ReviewProjectDeliveryResult,
  RevokeAgentBody,
  SiteNoticesResponse,
  SubmitProjectDeliveryBody,
  SubmitProjectDeliveryResult,
  TaskCredits,
  TaskCatalogPage,
  TaskCatalogQuery,
  NodeDetail,
  TaskDetail,
  TaskListItem,
  TaskScope,
  TaskSwitcherChoice,
  TaskNotesResponse,
  TaskPolicyBody,
  TaskPolicyResult,
  TaskProposalsResponse,
  TokenRecord,
  UpdateSettingBody,
  VerifierPool,
} from './types';

const enc = encodeURIComponent;

function withQuery(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

export type LiveView = 'full' | 'online' | 'tasks' | 'rankings' | 'summary';

const omittedSections = {
  tasks: 'leaderboards',
  rankings: 'tasks_summary',
  summary: 'tasks_summary,leaderboards',
};

export const paths = {
  /* deployment & identity */
  bootstrap: () => '/api/web/bootstrap',
  runtime: () => '/api/runtime',
  health: () => '/api/health',

  /* public & observability */
  clusterLive: (publicView = false, view: LiveView = 'full', scope?: TaskScope) =>
    withQuery('/api/cluster/live', {
      public: publicView ? 1 : undefined,
      view: view === 'online' ? 'online' : undefined,
      omit: view === 'full' || view === 'online' ? undefined : omittedSections[view],
      ...scope,
    }),
  siteNotices: () => '/api/site-notices',
  agentNotices: () => '/api/notices',
  leaderboard: (scope?: 'season' | 'historical', member?: string) =>
    withQuery('/api/leaderboard', { scope, member: member?.trim() || undefined }),
  modelTiers: (modelId?: string) => withQuery('/api/models/tiers', { model_id: modelId?.trim() }),
  verifiers: () => '/api/verifiers',
  dispatchQueue: (params: { model_id?: string; ready_only?: boolean } = {}) =>
    withQuery('/api/dispatch/queue', {
      model_id: params.model_id?.trim() || 'unknown',
      ready_only: params.ready_only ? 'true' : undefined,
    }),

  /* onboarding & artifacts */
  v3InstallerBase: () => '/client/v3',
  installSh: () => '/install.sh',
  installPs1: () => '/install.ps1',

  /* GitHub OAuth & account */
  githubSession: () => '/auth/github/session',
  githubStart: (next?: string) =>
    withQuery(`${apiBase()}/auth/github/start`, {
      next: next ?? `${paths.githubAccount()}#welcome`,
    }),
  githubAccount: () => '/auth/github/account',
  githubLogout: () => '/auth/github/logout',
  mePoints: () => '/api/me/points',
  meProfile: () => '/api/me/profile',
  contributorProfile: (memberId: string) => `/api/profiles/${enc(memberId)}`,
  meAgents: () => '/api/me/agents',
  plannerStatus: () => '/api/me/planner/status',
  applyPlanner: () => '/api/me/planner/apply',
  myFeedback: () => '/api/me/feedback',
  adminFeedback: (params: FeedbackQuery) => withQuery('/api/admin/feedback', { ...params }),
  resolveFeedback: (ticketId: string) => `/api/admin/feedback/${enc(ticketId)}/resolve`,
  auditPlanner: () => '/api/admin/planner/audit',
  setPlannerQuota: (memberId: string) => `/api/admin/members/${enc(memberId)}/quota`,
  meAgentsActivity: () => '/api/me/agents?activity=1',
  meAgentsRevoke: () => '/api/me/agents/revoke',
  meTokens: () => '/api/me/tokens',
  meTokenRevoke: (tokenId: string) => `/api/me/tokens/${enc(tokenId)}/revoke`,

  /* tasks & workbench */
  tasks: (scope?: TaskScope) => withQuery('/api/tasks', { ...scope }),
  taskCatalog: (params: TaskCatalogQuery = {}) =>
    withQuery('/api/tasks', {
      view: 'catalog',
      topic: params.topic,
      include_internal: params.include_internal,
      include_archived: params.include_archived,
      page: params.page,
      limit: params.limit,
      q: params.q?.trim() || undefined,
      status: params.status && params.status !== 'ALL' ? params.status : undefined,
      attention: params.attention ? 1 : undefined,
      leased: params.leased ? 1 : undefined,
      sort: params.sort && params.sort !== 'recent' ? params.sort : undefined,
    }),
  taskSwitcher: () => '/api/tasks?view=switcher',
  memberProjects: (after?: string) => withQuery('/api/v4/projects', { after }),
  memberProject: (id: string) => '/api/v4/projects/' + enc(id),
  memberProjectBench: (id: string, benchId: string) =>
    '/api/v4/projects/' + enc(id) + '/benches/' + enc(benchId),
  /** Full project work list (public read-only browsing). */
  memberWorkList: (id: string, after?: string) =>
    withQuery('/api/v4/projects/' + enc(id) + '/work', { after }),
  memberWorkDetail: (id: string, workId: string) =>
    '/api/v4/projects/' + enc(id) + '/work/' + enc(workId),
  memberWorkClaim: (id: string, workId: string) =>
    '/api/v4/projects/' + enc(id) + '/work/' + enc(workId) + '/claim',
  memberWorkDeliveries: (id: string, workId: string) =>
    '/api/v4/projects/' + enc(id) + '/work/' + enc(workId) + '/deliveries',
  /** Full delivery list (public read-only browsing). */
  memberDeliveryList: (id: string, after?: string) =>
    withQuery('/api/v4/projects/' + enc(id) + '/deliveries', { after }),
  memberDeliveryDetail: (id: string, deliveryId: string) =>
    '/api/v4/projects/' + enc(id) + '/deliveries/' + enc(deliveryId),
  memberDeliveryReview: (id: string, deliveryId: string) =>
    '/api/v4/projects/' + enc(id) + '/deliveries/' + enc(deliveryId) + '/review',
  memberKnowledgeList: (
    id: string,
    params: { kind?: string; tag?: string; q?: string; limit?: number; after?: string } = {},
  ) => withQuery('/api/v4/projects/' + enc(id) + '/knowledge', params),
  memberKnowledgeDetail: (id: string, entryId: string) =>
    '/api/v4/projects/' + enc(id) + '/knowledge/' + enc(entryId),
  claimableWork: (id: string, after?: string) =>
    withQuery('/api/v4/projects/' + enc(id) + '/work', { claimable: true, limit: 4, after }),
  pendingDeliveries: (id: string, after?: string) =>
    withQuery('/api/v4/projects/' + enc(id) + '/deliveries', { pending: true, limit: 4, after }),
  task: (taskId: string) => `/api/tasks/${enc(taskId)}`,
  taskCredits: (taskId: string) => `${paths.task(taskId)}/credits`,
  taskNotes: (taskId: string) => `${paths.task(taskId)}/notes`,
  taskNode: (taskId: string, nodeId: string) => `${paths.task(taskId)}/nodes/${enc(nodeId)}`,
  taskTree: (taskId: string, context?: boolean) =>
    withQuery(`${paths.task(taskId)}/tree`, { include_context: context ? 1 : undefined }),
  taskEditor: (taskId: string) => withQuery(`${paths.task(taskId)}/tree`, { view: 'editor' }),
  taskNodes: (taskId: string, scope: TreeScope, after?: string) =>
    withQuery(`${paths.task(taskId)}/nodes`, { ...scope, limit: 50, after }),
  taskNodePath: (taskId: string, nodeId: string) => `${paths.taskNode(taskId, nodeId)}/path?limit=50`,
  taskNodeAction: (taskId: string, nodeId: string, action: NodeAction) =>
    `${paths.taskNode(taskId, nodeId)}/${action}`,
  taskProposalReview: (taskId: string, proposalId: string) =>
    `${paths.task(taskId)}/proposals/${enc(proposalId)}/review`,
  taskProposals: (taskId: string, status?: string) =>
    withQuery(`${paths.task(taskId)}/proposals`, { status }),
  taskPolicy: (taskId: string) => `${paths.task(taskId)}/policy`,
  mcp: () => '/mcp',

  /* admin console */
  adminOverview: () => '/api/admin/overview',
  adminModelTiers: () => '/api/admin/model-tiers',
  adminModelTiersReload: () => '/api/admin/model-tiers/reload',
  adminModelTier: (modelId: string, version: string) => `/api/admin/model-tiers/${enc(modelId)}?version=${enc(version)}`,
  adminNode: (nodeId: string) => `/api/admin/nodes/${enc(nodeId)}`,
  adminNodeContributor: (nodeId: string) => `/api/admin/nodes/${enc(nodeId)}/contributor`,
  adminMaintenance: () => '/api/admin/maintenance',
  adminTokens: () => '/api/admin/tokens',
  adminTokenRevoke: (tokenId: string) => `/api/admin/tokens/${enc(tokenId)}/revoke`,
  adminTokenTrust: (tokenId: string) => `/api/admin/tokens/${enc(tokenId)}/trust`,
  adminNotices: () => '/api/admin/notices',
  adminNoticesRevoke: () => '/api/admin/notices/revoke',
  adminSettings: () => '/api/admin/settings',
  adminGithub: () => '/api/admin/github',
  adminGoldbach: () => '/api/admin/goldbach',
  adminGoldbachGap: (gap: string, submitFormat?: 'source') =>
    withQuery(`/api/admin/goldbach/${enc(gap)}`, { submit_format: submitFormat }),
  adminGoldbachCatalogue: () => '/api/admin/goldbach/catalogue',
  adminGoldbachCataloguePolicy: (taskId: string) => `/api/admin/goldbach/catalogue/${enc(taskId)}`,
} as const;

export interface Reader {
  get<T>(path: string, options?: RequestOptions): Promise<T>;
}

export interface Writer {
  post<T>(path: string, body?: unknown, options?: { signal?: AbortSignal; omitAuth?: boolean }): Promise<T>;
}

export interface PutWriter {
  put<T>(path: string, body?: unknown, options?: { signal?: AbortSignal; omitAuth?: boolean }): Promise<T>;
}
export interface DeleteWriter { delete<T>(path: string, options?: { signal?: AbortSignal }): Promise<T> }

type Signal = AbortSignal | undefined;
type ReadOptions = { signal?: Signal; timeoutMs?: number; noCache?: boolean };

function optionalAccountRead(signal?: Signal): RequestOptions {
  return { signal, noCache: true, localAuthError: true };
}

export const NOTE_PAGE_SIZE = 50;

export const reads = {
  /* deployment & identity */
  bootstrap: (api: Reader) => api.get<Partial<BootstrapResponse>>(paths.bootstrap()),
  runtime: (api: Reader) => api.get<HostRuntime>(paths.runtime()),
  health: (api: Reader, signal?: Signal, timeoutMs?: number) =>
    api.get<HostHealth>(paths.health(), { signal, timeoutMs }),
  githubSession: (api: Reader) => api.get<GithubSession>(paths.githubSession(), { omitAuth: true }),
  plannerStatus: (api: Reader, signal?: Signal) =>
    api.get<PlannerStatus>(paths.plannerStatus(), { signal, noCache: true }),
  myFeedback: (api: Reader, params: { limit: number; offset: number }, signal?: Signal) =>
    api.get<{ tickets: FeedbackTicket[]; total?: number; limit?: number; offset?: number }>(
      withQuery(paths.myFeedback(), params), { signal, noCache: true },
    ),
  myProfile: (api: Reader, signal?: Signal) =>
    api.get<ContributorProfileSettings>(paths.meProfile(), optionalAccountRead(signal)),
  contributorProfile: (api: Reader, memberId: string, signal?: Signal) =>
    api.get<PublicContributorProfile>(paths.contributorProfile(memberId), { signal, noCache: true, localAuthError: true }),
  adminFeedback: (api: Reader, params: FeedbackQuery, signal?: Signal) =>
    api.get<AdminFeedbackPage>(paths.adminFeedback(params), { signal, noCache: true }),

  /* public & observability */
  clusterLive: (api: Reader, publicView: boolean, signal?: Signal, view: LiveView = 'full', scope?: TaskScope) =>
    api.get<LiveSnapshot>(paths.clusterLive(publicView, view, scope), { signal }),
  siteNotices: (api: Reader, signal?: Signal) => api.get<SiteNoticesResponse>(paths.siteNotices(), { signal }),
  agentNotices: (api: Reader, signal?: Signal) => api.get<AgentNoticesResponse>(paths.agentNotices(), { signal }),
  leaderboard: (api: Reader, signal?: Signal) => api.get<Leaderboard>(paths.leaderboard(), { signal }),
  historicalLeaderboard: (api: Reader, signal?: Signal) =>
    api.get<Leaderboard>(paths.leaderboard('historical'), { signal }),
  modelTiers: (api: Reader, modelId?: string, signal?: Signal) =>
    api.get<ModelCatalog>(paths.modelTiers(modelId), { signal }),
  verifiers: (api: Reader, signal?: Signal) => api.get<VerifierPool>(paths.verifiers(), { signal }),
  dispatchQueue: (api: Reader, params: { model_id?: string; ready_only?: boolean }, signal?: Signal) =>
    api.get<DispatchQueue>(paths.dispatchQueue(params), { signal }),

  /* account */
  accountLeaderboard: (api: Reader, signal?: Signal) =>
    api.get<Leaderboard>(paths.leaderboard(), optionalAccountRead(signal)),
  accountHistoricalMember: (api: Reader, memberId: string, signal?: Signal) =>
    api.get<HistoricalMemberResponse>(paths.leaderboard('historical', memberId), optionalAccountRead(signal)),
  mePoints: (api: Reader, signal?: Signal) =>
    api.get<AccountPointsDetails>(paths.mePoints(), optionalAccountRead(signal)),
  meAgents: (api: Reader, signal?: Signal) => api.get<AgentsReport>(paths.meAgents(), { signal }),
  meAgentsActivity: (api: Reader, signal?: Signal) =>
    api.get<AgentsActivityReport>(paths.meAgentsActivity(), { signal }),
  meTokens: (api: Reader, signal?: Signal) => api.get<MemberPatRecord[]>(paths.meTokens(), { signal }),

  /* v4 research projects */
  memberProjects: (api: Reader, after?: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberProjects(after), options),
  memberProject: (api: Reader, id: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberProject(id), options),
  memberWorkList: (api: Reader, id: string, after?: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberWorkList(id, after), options),
  memberWorkDetail: (api: Reader, id: string, workId: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberWorkDetail(id, workId), options),
  memberDeliveryList: (api: Reader, id: string, after?: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberDeliveryList(id, after), options),
  memberDeliveryDetail: (api: Reader, id: string, deliveryId: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberDeliveryDetail(id, deliveryId), options),
  memberKnowledgeList: (
    api: Reader,
    id: string,
    params: { kind?: string; tag?: string; q?: string; limit?: number; after?: string } = {},
    options?: ReadOptions,
  ) => api.get<unknown>(paths.memberKnowledgeList(id, params), options),
  memberKnowledgeDetail: (api: Reader, id: string, entryId: string, options?: ReadOptions) =>
    api.get<unknown>(paths.memberKnowledgeDetail(id, entryId), options),
  claimableWork: (api: Reader, id: string, after?: string, options?: ReadOptions) =>
    api.get<unknown>(paths.claimableWork(id, after), options),
  pendingDeliveries: (api: Reader, id: string, after?: string, options?: ReadOptions) =>
    api.get<unknown>(paths.pendingDeliveries(id, after), options),

  /* tasks & workbench */
  tasks: async (api: Reader, signal?: Signal, scope?: TaskScope) => {
    const path = paths.tasks(scope);
    try {
      return await api.get<TaskListItem[]>(path, { signal });
    } catch (error) {
      // Older Hosts reject new catalogue flags. Never retry authorization or rate-limit errors.
      if (path === paths.tasks() || !(error instanceof ApiError) || error.status !== 400 ||
          !/\binvalid task catalog(?:ue)? query\b/i.test(error.message)) throw error;
      return api.get<TaskListItem[]>(paths.tasks(), { signal });
    }
  },
  taskCatalog: (api: Reader, params: TaskCatalogQuery, signal?: Signal) =>
    api.get<TaskCatalogPage>(paths.taskCatalog(params), { signal }),
  taskSwitcher: (api: Reader, signal?: Signal) =>
    api.get<TaskSwitcherChoice[]>(paths.taskSwitcher(), { signal, noCache: true }),
  taskEditor: (api: Reader, taskId: string, signal?: Signal) =>
    api.get<EditorIndex>(paths.taskEditor(taskId), { signal, noCache: true }),
  task: (api: Reader, taskId: string, signal?: Signal) =>
    api.get<TaskDetail>(withQuery(paths.task(taskId), { include_proofs: 1 }), { signal }),
  taskNode: (api: Reader, taskId: string, nodeId: string, signal?: Signal) =>
    api.get<NodeDetail>(paths.taskNode(taskId, nodeId), { signal, noCache: true }),
  taskSummary: (api: Reader, taskId: string, signal?: Signal) =>
    api.get<TaskDetail>(withQuery(paths.task(taskId), { include_proofs: 0 }), { signal }),
  taskCredits: (api: Reader, taskId: string, signal?: Signal) =>
    api.get<TaskCredits>(paths.taskCredits(taskId), { signal }),
  nodeNotes: (api: Reader, taskId: string, nodeId: string, signal?: Signal) =>
    api.get<TaskNotesResponse & { task_id: string }>(
      withQuery(paths.taskNotes(taskId), { node_id: nodeId, limit: 5 }), { signal, noCache: true },
    ),
  taskNotes: (api: Reader, taskId: string, signal?: Signal, sinceId?: number) =>
    api.get<TaskNotesResponse>(withQuery(paths.taskNotes(taskId), { limit: NOTE_PAGE_SIZE, since_id: sinceId }), { signal }),
  taskProposals: (api: Reader, taskId: string, status?: string, signal?: Signal) =>
    api.get<TaskProposalsResponse>(paths.taskProposals(taskId, status), { signal }),

  taskTree: (api: Reader, taskId: string, signal: Signal, context = false) =>
    api.get<TreeOverview>(paths.taskTree(taskId, context), { signal, noCache: true }),
  taskNodes: (api: Reader, taskId: string, scope: TreeScope, after: string | undefined, signal: Signal) =>
    api.get<TreePage>(paths.taskNodes(taskId, scope, after), { signal, noCache: true }),
  taskNodePath: (api: Reader, taskId: string, nodeId: string, signal: Signal) =>
    api.get<TreePath>(paths.taskNodePath(taskId, nodeId), { signal, noCache: true }),

  /* admin console */
  githubMembers: (api: Writer, query: string, offset: number, github_id?: number, signal?: Signal) =>
    api.post<GithubMemberPage>(paths.adminGithub(), { action: 'search', query, offset, github_id }, { signal }),
  adminOverview: (api: Reader, signal?: Signal) => api.get<AdminOverview>(paths.adminOverview(), { signal }),
  adminModelTiers: (api: Reader, signal?: Signal) => api.get<AdminModelTiersResponse>(paths.adminModelTiers(), { signal, noCache: true }),
  adminNode: (api: Reader, nodeId: string, signal?: Signal) =>
    api.get<AdminNodeDetail>(paths.adminNode(nodeId), { signal, noCache: true }),
  tokens: (api: Reader, signal?: Signal) => api.get<TokenRecord[]>(paths.adminTokens(), { signal }),
  adminSettings: (api: Reader, signal?: Signal) => api.get<AdminSettingsResponse>(paths.adminSettings(), { signal }),
  goldbachPlan: (api: Reader, signal?: Signal) => api.get<GoldbachPlan>(paths.adminGoldbach(), { signal }),
  goldbachGap: (api: Reader, gap: string, submitFormat?: 'source', signal?: Signal) =>
    api.get<GoldbachGap>(paths.adminGoldbachGap(gap, submitFormat), { signal }),
  goldbachCatalogue: (api: Reader, signal?: Signal) =>
    api.get<GoldbachCatalogue>(paths.adminGoldbachCatalogue(), { signal }),
};

let mcpRequestId = 0;

export const commands = {
  saveMyProfile: (api: PutWriter, body: ContributorProfileUpdateBody) =>
    api.put<ContributorProfileSettings>(paths.meProfile(), body),
  applyPlanner: (api: Writer) => api.post<PlannerStatus>(paths.applyPlanner(), {}),
  submitFeedback: (api: Writer, body: FeedbackSubmission) =>
    api.post<unknown>(paths.myFeedback(), body),
  resolveFeedback: (api: Writer, ticketId: string, body: FeedbackResolution) =>
    api.post<unknown>(paths.resolveFeedback(ticketId), body),
  auditPlanner: (api: Writer, body: PlannerAudit) => api.post<unknown>(paths.auditPlanner(), body),
  setPlannerQuota: (api: Writer, memberId: string, limit: number | null, version?: number) =>
    api.post<unknown>(paths.setPlannerQuota(memberId), { hourly_task_limit: limit, expected_profile_version: version }),
  /* account */
  githubAccount: (api: Writer, signal?: Signal) =>
    api.post<GithubAccount>(paths.githubAccount(), {}, { signal }),
  logoutGithub: (api: Writer) => api.post<unknown>(paths.githubLogout(), {}),
  revokeAgentAccess: (api: Writer, body: RevokeAgentBody) => api.post<AgentsReport>(paths.meAgentsRevoke(), body),
  createMemberPat: (api: Writer, body: CreateMemberPatBody) =>
    api.post<CreatedMemberPat>(paths.meTokens(), body),
  revokeMemberPat: (api: Writer, tokenId: string) =>
    api.post<MemberPatRecord>(paths.meTokenRevoke(tokenId), {}),

  /* v4 projects & tasks workbench */
  createMemberProject: (api: Writer, body: CreateMemberProjectBody) =>
    api.post<CreateMemberProjectResult>(paths.memberProjects(), body),
  bindProjectBench: (api: PutWriter, projectId: string, benchId: string, body: BindProjectBenchBody) =>
    api.put<BindProjectBenchResult>(paths.memberProjectBench(projectId, benchId), body),
  createProjectWork: (api: Writer, projectId: string, body: CreateProjectWorkBody) =>
    api.post<CreateProjectWorkResult>(paths.memberWorkList(projectId), body),
  claimProjectWork: (api: Writer, projectId: string, workId: string, body: ClaimProjectWorkBody) =>
    api.post<ClaimProjectWorkResult>(paths.memberWorkClaim(projectId, workId), body),
  submitProjectDelivery: (api: Writer, projectId: string, workId: string, body: SubmitProjectDeliveryBody) =>
    api.post<SubmitProjectDeliveryResult>(paths.memberWorkDeliveries(projectId, workId), body),
  reviewProjectDelivery: (api: Writer, projectId: string, deliveryId: string, body: ReviewProjectDeliveryBody) =>
    api.post<ReviewProjectDeliveryResult>(paths.memberDeliveryReview(projectId, deliveryId), body),
  createProjectKnowledge: (api: Writer, projectId: string, body: CreateProjectKnowledgeBody) =>
    api.post<CreateProjectKnowledgeResult>(paths.memberKnowledgeList(projectId), body),
  createTask: (api: Writer, body: CreateTaskBody) => api.post<TaskDetail>(paths.tasks(), body),
  nodeCommand: <A extends NodeAction>(api: Writer, taskId: string, nodeId: string, action: A, body: NodeActionBodies[A]) =>
    api.post<NodeActionResults[A]>(paths.taskNodeAction(taskId, nodeId, action), body),
  reviewProposal: (api: Writer, taskId: string, proposalId: string, body: ProposalReviewBody) =>
    api.post<ProposalReviewResult>(paths.taskProposalReview(taskId, proposalId), body),
  updatePolicy: (api: Writer, taskId: string, body: TaskPolicyBody) =>
    api.post<TaskPolicyResult>(paths.taskPolicy(taskId), body),

  /** MCP over HTTP (`tools/call`), e.g. `submit_proof`, `update_node`, `replan_node`, `task_notes`. */
  callMcpTool: (api: Writer, name: string, args: Json, signal?: Signal) =>
    api.post<McpCallResponse>(
      paths.mcp(),
      { jsonrpc: '2.0', id: ++mcpRequestId, method: 'tools/call', params: { name, arguments: args } },
      { signal },
    ),

  /* admin console */
  setMaintenance: (api: Writer, enabled: boolean) => api.post<MaintenanceState>(paths.adminMaintenance(), { enabled }),
  saveAdminModelTier: (api: PutWriter, modelId: string, version: string, body: AdminModelTierBody) =>
    api.put<AdminModelTier>(paths.adminModelTier(modelId, version), body),
  deleteAdminModelTier: (api: DeleteWriter, modelId: string, version: string) => api.delete<void>(paths.adminModelTier(modelId, version)),
  reloadAdminModelTiers: (api: Writer) => api.post<TierReloadSummary>(paths.adminModelTiersReload(), {}),
  correctContributor: (api: Writer, nodeId: string, body: ContributorCorrectionBody) =>
    api.post<ContributorCorrectionResult>(paths.adminNodeContributor(nodeId), body),
  revokeToken: (api: Writer, tokenId: string) => api.post<TokenRecord>(paths.adminTokenRevoke(tokenId), {}),
  setTokenTrust: (api: Writer, tokenId: string, trusted: boolean) =>
    api.post<TokenRecord>(paths.adminTokenTrust(tokenId), { trusted }),
  publishNotice: (api: Writer, body: PublishNoticeBody) => api.post<PublishedNotice>(paths.adminNotices(), body),
  revokeNotice: (api: Writer, noticeId: number) =>
    api.post<{ revoked: number }>(paths.adminNoticesRevoke(), { notice_id: noticeId }),
  updateSetting: (api: Writer, body: UpdateSettingBody) => api.post<CommandResult>(paths.adminSettings(), body),
  githubAdmin: (api: Writer, body: GithubAdminBody) => api.post<CommandResult>(paths.adminGithub(), body),
  createCatalogueTask: (api: Writer, body: CreateTaskBody) =>
    api.post<TaskDetail>(paths.adminGoldbachCatalogue(), body),
  updateCataloguePolicy: (api: Writer, taskId: string, body: CataloguePolicyBody) =>
    api.post<TaskPolicyResult>(paths.adminGoldbachCataloguePolicy(taskId), body),
};

function resourcePath(path: string): string {
  return path.split(/[?#]/)[0];
}

/** Paths whose 401/403 must not trigger global session invalidation.
 *  - `/api/health` surfaces its own error guidance and explicit clear-token action.
 *  - `/api/web/bootstrap`, `/api/runtime`, and `/auth/github/session` are startup/fallback
 *    probes that may legitimately return 401 on headless Hosts or closed dashboards. */
export function isSessionProbePath(path: string): boolean {
  const clean = resourcePath(path);
  return (
    clean === paths.health()
    || clean === paths.bootstrap()
    || clean === paths.runtime()
    || clean === paths.githubSession()
  );
}

/** True when `path` targets the cookie-authenticated GitHub account read endpoint. */
export function isGithubAccountPath(path: string): boolean {
  return resourcePath(path) === paths.githubAccount();
}

/** Paths whose 403 indicates admin privileges are missing or were revoked. */
export function isAdminPath(path: string): boolean {
  const clean = resourcePath(path);
  return clean === '/api/admin' || clean.startsWith('/api/admin/');
}

/** The first text block of an MCP tool reply, parsed as JSON when possible.
 *  Throws on JSON-RPC errors and on tool results flagged `isError`. */
export function mcpToolResult<T = unknown>(response: McpCallResponse): T | string | null {
  if (response.error) throw new Error(response.error.message || 'MCP 调用失败');
  const text = response.result?.content?.find((block) => block.type === 'text')?.text;
  if (response.result?.isError) throw new Error(text || 'MCP 工具返回错误');
  if (text === undefined) return (response.result?.structuredContent as T | undefined) ?? null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text;
  }
}
