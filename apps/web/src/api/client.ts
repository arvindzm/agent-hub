import type {
  AgentDTO,
  AgentModeStateDTO,
  ApprovalDTO,
  AuditLogDTO,
  MemoryDTO,
  RunDTO,
  TaskDTO,
  UserDTO,
} from '@agent-hub/shared';

let inMemoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

function getCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith('agent_hub_csrf='));
  return match ? decodeURIComponent(match.split('=')[1] ?? '') : null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = inMemoryCsrfToken ?? getCsrfTokenFromCookie();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await response.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};

  if (!response.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Request failed with status ${response.status}`;
    throw new Error(msg);
  }

  return data as T;
}

export interface SettingsResponse {
  profile: {
    email: string;
    name: string;
    emailVerified: boolean;
    keepAgentsActiveOnClose: boolean;
  };
  emailStatus: {
    configured: boolean;
    host: string;
    port: number;
    verificationRequired: boolean;
  };
  mausbot: {
    mode: 'fake' | 'live';
    status: string;
    readiness:
      | 'engine_unavailable'
      | 'server_not_connected'
      | 'provider_login_missing'
      | 'codex_connected'
      | 'claude_connected'
      | 'ready';
    providers?: {
      codex: boolean;
      claude: boolean;
    };
    version?: string;
    message: string;
    needsSetupReason?: string;
  };
  agentModeConfig: {
    leaseTtlSeconds: number;
  };
}

export const api = {
  authStatus: () =>
    request<{ hasOwner: boolean; emailVerificationRequired: boolean }>('/api/auth/status'),

  me: async () => {
    const res = await request<{ user: UserDTO; csrfToken: string }>('/api/auth/me');
    setCsrfToken(res.csrfToken);
    return res;
  },

  register: async (body: { email: string; name: string; password: string }) => {
    const res = await request<{ user: UserDTO; csrfToken: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setCsrfToken(res.csrfToken);
    return res;
  },

  login: async (body: { email: string; password: string }) => {
    const res = await request<{ user: UserDTO; csrfToken: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setCsrfToken(res.csrfToken);
    return res;
  },

  logout: async () => {
    await request('/api/auth/logout', { method: 'POST' });
    setCsrfToken(null);
  },

  getAgentMode: () => request<AgentModeStateDTO>('/api/agent-mode'),
  toggleAgentMode: (enabled: boolean) =>
    request<AgentModeStateDTO>('/api/agent-mode/toggle', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  heartbeatAgentMode: () =>
    request<AgentModeStateDTO>('/api/agent-mode/heartbeat', { method: 'POST' }),

  listAgents: () => request<{ agents: AgentDTO[] }>('/api/agents'),
  reconcileAgent: (key: string) =>
    request<{ agent: AgentDTO }>(`/api/agents/${encodeURIComponent(key)}/reconcile`, {
      method: 'POST',
    }),

  listTasks: (agentKey?: string) =>
    request<{ tasks: TaskDTO[]; recentRuns: RunDTO[] }>(
      agentKey ? `/api/tasks?agentKey=${encodeURIComponent(agentKey)}` : '/api/tasks',
    ),
  createTask: (body: {
    title: string;
    prompt: string;
    assignedAgentKey: string;
    dispatchNow: boolean;
    simulateOutcome?: 'success' | 'failure' | 'approval_required' | 'cancel';
  }) =>
    request<{ task: TaskDTO; run?: RunDTO; warning?: string }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  dispatchTask: (id: string) =>
    request<{ task: TaskDTO; run: RunDTO }>(`/api/tasks/${encodeURIComponent(id)}/dispatch`, {
      method: 'POST',
    }),
  cancelTask: (id: string) =>
    request<{ task: TaskDTO }>(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),

  listApprovals: () => request<{ approvals: ApprovalDTO[] }>('/api/approvals'),
  decideApproval: (id: string, decision: 'approve_once' | 'deny', note?: string) =>
    request<{ approval: ApprovalDTO }>(`/api/approvals/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    }),

  listMemories: (agentKey?: string) =>
    request<{ memories: MemoryDTO[] }>(
      agentKey ? `/api/memories?agentKey=${encodeURIComponent(agentKey)}` : '/api/memories',
    ),
  createMemory: (body: {
    agentKey: string;
    content: string;
    source: string;
    relevance: number;
  }) =>
    request<{ memory: MemoryDTO }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteMemory: (id: string) =>
    request<{ deleted: boolean }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listAuditLogs: () => request<{ logs: AuditLogDTO[] }>('/api/audit'),

  getSettings: () => request<SettingsResponse>('/api/settings'),
  updateSettings: (body: { name?: string; keepAgentsActiveOnClose?: boolean }) =>
    request<{ profile: SettingsResponse['profile'] }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
};
