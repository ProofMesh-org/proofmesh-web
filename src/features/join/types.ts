/* Join / member-onboarding payloads. */

export interface ClientAdapter {
  id: string;
  label: string;
  harness: string;
  path: string;
  path_note: string;
  scope: 'user' | 'project' | string;
  transport: 'command' | 'stdio' | string;
  kind: 'command' | 'snippet' | string;
  argv?: string[];
  snippet?: string;
  format?: string;
}

export interface AgentSlot {
  slot: number;
  agent_id: string;
  status: 'idle' | 'working' | 'offline' | string;
  node_id?: string | null;
  enabled: boolean;
}

export interface AgentsReport {
  desired_count: number;
  max_instances: number;
  active_leases: number;
  lease_limit: number;
  agents: AgentSlot[];
}

export interface RedeemResult {
  token: string;
  member_id: string;
  role: string;
  roles: string[];
  issuer?: string | null;
  admission?: string | null;
  verifier_admission?: boolean | null;
  invite?: { invite_id?: string } | null;
}

export interface CreateInviteResult {
  code: string;
  url: string;
}

export interface AdminInvite {
  invite_id: string;
  role: string;
  roles: string[];
  remaining: number;
  expires_at: number;
  note?: string | null;
  issuer?: string | null;
}

export interface AdminToken {
  token_id: string;
  member_id: string;
  roles: string[];
  active: boolean;
  source: string;
  created_at?: number;
}
