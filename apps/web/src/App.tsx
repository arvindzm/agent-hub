import { useCallback, useEffect, useMemo, useState } from 'react';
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
import {
  Activity,
  Bot,
  Brain,
  CheckCircle2,
  Home,
  ListTodo,
  LogOut,
  Power,
  RefreshCw,
  Settings,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { api, type SettingsResponse } from './api/client.ts';
import { ApprovalDrawer } from './components/ApprovalDrawer.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { ConfirmDialog } from './components/ConfirmDialog.tsx';
import { TaskComposer } from './components/TaskComposer.tsx';

type NavTab = 'home' | 'agents' | 'tasks' | 'memory' | 'approvals' | 'activity' | 'settings';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'approvals', label: 'Approvals', icon: ShieldAlert },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const STATUS_BADGE: Record<string, string> = {
  draft: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  queued: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  running: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  waiting_for_approval: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  completed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  cancelled: 'bg-zinc-800 text-zinc-400 border-zinc-700',
};

export function App() {
  const [booting, setBooting] = useState(true);
  const [hasOwner, setHasOwner] = useState(true);
  const [user, setUser] = useState<UserDTO | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('home');

  const [agentMode, setAgentMode] = useState<AgentModeStateDTO>({
    enabled: false,
    leaseActive: false,
    leaseExpiresAt: null,
    keepAgentsActiveOnClose: false,
    lastHeartbeatAt: null,
  });
  const [agents, setAgents] = useState<AgentDTO[]>([]);
  const [selectedAgentKey, setSelectedAgentKey] = useState<string>('manager');
  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [recentRuns, setRecentRuns] = useState<RunDTO[]>([]);
  const [approvals, setApprovals] = useState<ApprovalDTO[]>([]);
  const [memories, setMemories] = useState<MemoryDTO[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDTO[]>([]);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);

  const [selectedApproval, setSelectedApproval] = useState<ApprovalDTO | null>(null);
  const [memoryToDelete, setMemoryToDelete] = useState<MemoryDTO | null>(null);
  const [newMemoryContent, setNewMemoryContent] = useState('');
  const [newMemoryAgent, setNewMemoryAgent] = useState('manager');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    try {
      const [modeRes, agentsRes, tasksRes, approvalsRes, memoriesRes, auditRes, settingsRes] =
        await Promise.all([
          api.getAgentMode(),
          api.listAgents(),
          api.listTasks(),
          api.listApprovals(),
          api.listMemories(),
          api.listAuditLogs(),
          api.getSettings(),
        ]);
      setAgentMode(modeRes);
      setAgents(agentsRes.agents);
      setTasks(tasksRes.tasks);
      setRecentRuns(tasksRes.recentRuns);
      setApprovals(approvalsRes.approvals);
      setMemories(memoriesRes.memories);
      setAuditLogs(auditRes.logs);
      setSettings(settingsRes);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to load dashboard data');
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const status = await api.authStatus();
        if (!mounted) return;
        setHasOwner(status.hasOwner);
        try {
          const me = await api.me();
          if (!mounted) return;
          setUser(me.user);
          await refreshAll();
        } catch {
          // Not signed in yet
        }
      } finally {
        if (mounted) setBooting(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshAll]);

  // Heartbeat loop when Agent Mode is enabled
  useEffect(() => {
    if (!user || !agentMode.enabled) return;
    const timer = setInterval(() => {
      void api
        .heartbeatAgentMode()
        .then(setAgentMode)
        .catch(() => undefined);
    }, 20_000);
    return () => clearInterval(timer);
  }, [user, agentMode.enabled]);

  // Server-Sent Events stream for live task & approval updates
  useEffect(() => {
    if (!user) return;
    const es = new EventSource('/api/events', { withCredentials: true });
    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as { type?: string };
        if (parsed.type && parsed.type !== 'heartbeat') {
          void refreshAll();
        }
      } catch {
        // Ignore non-JSON frames
      }
    };
    return () => es.close();
  }, [user, refreshAll]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals],
  );

  const selectedAgent = useMemo(
    () => agents.find((a) => a.key === selectedAgentKey) ?? agents[0] ?? null,
    [agents, selectedAgentKey],
  );

  const handleToggleAgentMode = async () => {
    try {
      const next = await api.toggleAgentMode(!agentMode.enabled);
      setAgentMode(next);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to toggle Agent Mode');
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
  };

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        Loading Agent Hub...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        hasOwner={hasOwner}
        onLogin={async (email, password) => {
          const res = await api.login({ email, password });
          setUser(res.user);
          await refreshAll();
        }}
        onRegister={async (email, name, password) => {
          const res = await api.register({ email, name, password });
          setUser(res.user);
          setHasOwner(true);
          await refreshAll();
        }}
      />
    );
  }

  const modeActive = agentMode.enabled && agentMode.leaseActive;

  return (
    <div className="flex min-h-screen bg-zinc-950 text-zinc-100">
      {/* Left Navigation */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/60">
        <div className="border-b border-zinc-800 px-5 py-4">
          <div className="text-base font-semibold tracking-tight text-zinc-100">Agent Hub</div>
          <div className="text-xs text-zinc-400">Single-Owner Control Plane</div>
        </div>

        <nav aria-label="Primary" className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                  active
                    ? 'bg-indigo-600/20 text-indigo-300'
                    : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                </span>
                {item.id === 'approvals' && pendingApprovals.length > 0 && (
                  <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-amber-300">
                    {pendingApprovals.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-800 p-3">
          <div className="mb-2 truncate px-2 text-xs text-zinc-400">{user.email}</div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 bg-zinc-900/40 px-6 py-3.5">
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-semibold capitalize text-zinc-100">{activeTab}</h1>
            <button
              type="button"
              onClick={() => void refreshAll()}
              aria-label="Refresh dashboard"
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={modeActive}
              onClick={() => void handleToggleAgentMode()}
              className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                modeActive
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-zinc-700 bg-zinc-800 text-zinc-300'
              }`}
            >
              <Power className="h-3.5 w-3.5" aria-hidden="true" />
              Agent Mode: {modeActive ? 'ACTIVE' : 'PAUSED'}
            </button>
          </div>
        </header>

        {errorBanner && (
          <div
            role="alert"
            className="mx-6 mt-4 flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-sm text-rose-300"
          >
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-xs underline"
            >
              Dismiss
            </button>
          </div>
        )}

        <main className="flex-1 space-y-6 p-6">
          {activeTab === 'home' && (
            <>
              <TaskComposer
                agents={agents}
                agentMode={agentMode}
                onSubmit={async (input) => {
                  await api.createTask(input);
                  await refreshAll();
                }}
              />

              <section aria-labelledby="bot-cards-heading">
                <h2 id="bot-cards-heading" className="mb-3 text-sm font-semibold text-zinc-300">
                  Agent Team
                </h2>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {agents.map((agent) => (
                    <button
                      key={agent.key}
                      type="button"
                      onClick={() => {
                        setSelectedAgentKey(agent.key);
                        setActiveTab('agents');
                      }}
                      className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 text-left transition hover:border-indigo-500/50 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-zinc-100">{agent.name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            agent.health === 'healthy'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {agent.health}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">{agent.role}</p>
                      <div className="mt-3 flex items-center justify-between text-xs text-zinc-500">
                        <span>{agent.model}</span>
                        <span>{agent.memoryCount} memories</span>
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              <section aria-labelledby="recent-runs-heading" className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5">
                <h2 id="recent-runs-heading" className="text-sm font-semibold text-zinc-200">
                  Recent Runs
                </h2>
                {recentRuns.length === 0 ? (
                  <p className="mt-3 text-sm text-zinc-500">No runs recorded yet.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-zinc-800">
                    {recentRuns.slice(0, 6).map((run) => (
                      <li key={run.id} className="flex items-center justify-between py-2.5 text-sm">
                        <div>
                          <span className="font-medium capitalize text-zinc-200">
                            {run.agentKey}
                          </span>
                          <span className="ml-2 text-xs text-zinc-400">
                            {run.output ?? run.errorMessage ?? `Run ${run.id.slice(-6)}`}
                          </span>
                        </div>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-xs ${STATUS_BADGE[run.status] ?? ''}`}
                        >
                          {run.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}

          {activeTab === 'agents' && (
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="space-y-3">
                {agents.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    onClick={() => setSelectedAgentKey(a.key)}
                    className={`w-full rounded-xl border p-4 text-left ${
                      selectedAgent?.key === a.key
                        ? 'border-indigo-500 bg-indigo-950/20'
                        : 'border-zinc-800 bg-zinc-900/70'
                    }`}
                  >
                    <div className="font-semibold text-zinc-100">{a.name}</div>
                    <div className="text-xs text-zinc-400">{a.role}</div>
                  </button>
                ))}
              </div>

              {selectedAgent && (
                <div className="lg:col-span-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6 space-y-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <h2 className="text-lg font-semibold">{selectedAgent.name}</h2>
                      <p className="text-sm text-zinc-400">{selectedAgent.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void api.reconcileAgent(selectedAgent.key).then(() => refreshAll())
                      }
                      className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium hover:bg-zinc-700"
                    >
                      Reconcile with MausBot
                    </button>
                  </div>

                  {selectedAgent.needsSetupReason && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                      <strong>Needs Setup:</strong> {selectedAgent.needsSetupReason}
                    </div>
                  )}

                  <dl className="grid gap-3 text-sm sm:grid-cols-2">
                    <div className="rounded-lg bg-zinc-950 p-3">
                      <dt className="text-xs text-zinc-400">Provider / Model</dt>
                      <dd className="mt-1 font-mono text-xs text-zinc-200">
                        {selectedAgent.provider} / {selectedAgent.model}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-zinc-950 p-3">
                      <dt className="text-xs text-zinc-400">Memories</dt>
                      <dd className="mt-1 text-zinc-200">{selectedAgent.memoryCount}</dd>
                    </div>
                  </dl>

                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Permitted Tools
                    </h3>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {selectedAgent.permittedTools.map((tool) => (
                        <code
                          key={tool}
                          className="rounded bg-zinc-800 px-2 py-1 font-mono text-xs text-indigo-300"
                        >
                          {tool}
                        </code>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'tasks' && (
            <section className="space-y-3">
              {tasks.length === 0 ? (
                <p className="text-sm text-zinc-500">No tasks created yet.</p>
              ) : (
                tasks.map((task) => (
                  <div
                    key={task.id}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="font-semibold text-zinc-100">{task.title}</h3>
                        <p className="text-xs text-zinc-400">
                          Agent: <span className="capitalize">{task.assignedAgentKey}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-xs ${STATUS_BADGE[task.status] ?? ''}`}
                        >
                          {task.status}
                        </span>
                        {task.status === 'draft' && (
                          <button
                            type="button"
                            onClick={() => void api.dispatchTask(task.id).then(() => refreshAll())}
                            className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                          >
                            Dispatch
                          </button>
                        )}
                        {(task.status === 'draft' ||
                          task.status === 'queued' ||
                          task.status === 'running' ||
                          task.status === 'waiting_for_approval') && (
                          <button
                            type="button"
                            onClick={() => void api.cancelTask(task.id).then(() => refreshAll())}
                            className="rounded-lg border border-zinc-700 px-3 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-2 text-sm text-zinc-300">{task.prompt}</p>
                    {task.errorMessage && (
                      <p className="mt-2 text-xs text-rose-300">{task.errorMessage}</p>
                    )}
                  </div>
                ))
              )}
            </section>
          )}

          {activeTab === 'memory' && (
            <section className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newMemoryContent.trim()) return;
                  void api
                    .createMemory({
                      agentKey: newMemoryAgent,
                      content: newMemoryContent.trim(),
                      source: 'owner:manual',
                      relevance: 0.9,
                    })
                    .then(() => {
                      setNewMemoryContent('');
                      return refreshAll();
                    });
                }}
                className="flex flex-wrap gap-3 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4"
              >
                <select
                  aria-label="Memory Agent"
                  value={newMemoryAgent}
                  onChange={(e) => setNewMemoryAgent(e.target.value)}
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                >
                  {agents.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newMemoryContent}
                  onChange={(e) => setNewMemoryContent(e.target.value)}
                  placeholder="Add an explicit memory note..."
                  className="min-w-60 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
                >
                  Add Memory
                </button>
              </form>

              <div className="space-y-2">
                {memories.map((mem) => (
                  <div
                    key={mem.id}
                    className="flex items-start justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4"
                  >
                    <div>
                      <div className="flex items-center gap-2 text-xs text-zinc-400">
                        <span className="font-semibold capitalize text-indigo-300">
                          {mem.agentKey}
                        </span>
                        <span>• Source: {mem.source}</span>
                        <span>• Relevance: {Math.round(mem.relevance * 100)}%</span>
                      </div>
                      <p className="mt-1 text-sm text-zinc-200">{mem.content}</p>
                    </div>
                    <button
                      type="button"
                      aria-label="Delete memory"
                      onClick={() => setMemoryToDelete(mem)}
                      className="rounded-lg p-2 text-zinc-400 hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {activeTab === 'approvals' && (
            <section className="space-y-3">
              {approvals.length === 0 ? (
                <p className="text-sm text-zinc-500">No approval requests.</p>
              ) : (
                approvals.map((appr) => (
                  <div
                    key={appr.id}
                    className="flex items-center justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <code className="font-mono text-sm text-indigo-300">{appr.action}</code>
                        <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs uppercase text-zinc-300">
                          {appr.risk}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">{appr.reason}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedApproval(appr)}
                      className="rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                    >
                      {appr.status === 'pending' ? 'Review' : appr.status}
                    </button>
                  </div>
                ))
              )}
            </section>
          )}

          {activeTab === 'activity' && (
            <section className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/70">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                  <tr>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-4 py-2.5 text-xs text-zinc-400">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-xs capitalize text-zinc-300">
                        {log.actorType}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-indigo-300">
                        {log.action}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-zinc-400">
                        {log.targetType} {log.targetId ? `(${log.targetId.slice(-6)})` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {activeTab === 'settings' && settings && (
            <section className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-4">
                <h2 className="text-base font-semibold">Agent Mode & Profile</h2>
                <div className="text-sm text-zinc-300">
                  Owner: <strong>{settings.profile.name}</strong> ({settings.profile.email})
                </div>
                <label className="flex items-start gap-3 rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-sm">
                  <input
                    type="checkbox"
                    checked={settings.profile.keepAgentsActiveOnClose}
                    onChange={(e) =>
                      void api
                        .updateSettings({ keepAgentsActiveOnClose: e.target.checked })
                        .then(() => refreshAll())
                    }
                    className="mt-1 h-4 w-4 accent-indigo-600"
                  />
                  <span>
                    <span className="block font-medium text-zinc-100">
                      Keep agents active after browser closes
                    </span>
                    <span className="block text-xs text-zinc-400">
                      Default is off. Explicit Sign Out always disables Agent Mode and interrupts
                      active runs.
                    </span>
                  </span>
                </label>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-4">
                <h2 className="text-base font-semibold">Integrations Health</h2>
                <div className="rounded-lg bg-zinc-950 p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">MausBot ({settings.mausbot.mode})</span>
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {settings.mausbot.readiness.replaceAll('_', ' ')} ({settings.mausbot.status})
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">{settings.mausbot.message}</p>
                  {settings.mausbot.providers && (
                    <div className="mt-2 flex gap-2 text-[11px]">
                      <span
                        className={`rounded px-2 py-0.5 ${
                          settings.mausbot.providers.codex
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        Codex: {settings.mausbot.providers.codex ? 'connected' : 'not signed in'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 ${
                          settings.mausbot.providers.claude
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        Claude: {settings.mausbot.providers.claude ? 'connected' : 'not signed in'}
                      </span>
                    </div>
                  )}
                  {settings.mausbot.needsSetupReason && (
                    <p className="mt-1.5 text-xs text-amber-300">
                      {settings.mausbot.needsSetupReason}
                    </p>
                  )}
                </div>

                <div className="rounded-lg bg-zinc-950 p-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">SMTP Adapter</span>
                    <span className="text-xs text-zinc-300">
                      {settings.emailStatus.host}:{settings.emailStatus.port}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">
                    Verification required:{' '}
                    {settings.emailStatus.verificationRequired ? 'Yes' : 'No (dev default)'}
                  </p>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      <ApprovalDrawer
        approval={selectedApproval}
        onClose={() => setSelectedApproval(null)}
        onDecide={async (id, decision, note) => {
          await api.decideApproval(id, decision, note);
          await refreshAll();
        }}
      />

      <ConfirmDialog
        open={Boolean(memoryToDelete)}
        title="Delete Memory"
        description="This will permanently remove the selected memory from the agent's context."
        confirmLabel="Delete Memory"
        onCancel={() => setMemoryToDelete(null)}
        onConfirm={() => {
          if (!memoryToDelete) return;
          void api.deleteMemory(memoryToDelete.id).then(() => {
            setMemoryToDelete(null);
            return refreshAll();
          });
        }}
      />
    </div>
  );
}
