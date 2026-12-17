import { useState, type FormEvent } from 'react';
import type { AgentDTO, AgentModeStateDTO } from '@agent-hub/shared';
import { AlertTriangle, Send } from 'lucide-react';

interface TaskComposerProps {
  agents: AgentDTO[];
  agentMode: AgentModeStateDTO;
  onSubmit: (input: {
    title: string;
    prompt: string;
    assignedAgentKey: string;
    dispatchNow: boolean;
    simulateOutcome?: 'success' | 'failure' | 'approval_required' | 'cancel';
  }) => Promise<void>;
}

export function TaskComposer({ agents, agentMode, onSubmit }: TaskComposerProps) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [assignedAgentKey, setAssignedAgentKey] = useState('manager');
  const [simulateOutcome, setSimulateOutcome] = useState<
    'auto' | 'success' | 'failure' | 'approval_required' | 'cancel'
  >('auto');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isModeActive = agentMode.enabled && agentMode.leaseActive;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      await onSubmit({
        title: title.trim(),
        prompt: prompt.trim(),
        assignedAgentKey,
        dispatchNow: isModeActive,
        simulateOutcome: simulateOutcome === 'auto' ? undefined : simulateOutcome,
      });
      setTitle('');
      setPrompt('');
      setFeedback(
        isModeActive
          ? 'Task queued for execution.'
          : 'Saved as draft (Agent Mode is off).',
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to create task');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="task-composer-heading"
      className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="task-composer-heading" className="text-base font-semibold text-zinc-100">
          Task Composer
        </h2>
        <span className="text-xs text-zinc-400">Assign to Manager or specialist</span>
      </div>

      {!isModeActive && (
        <div
          role="status"
          className="mt-3 flex items-center gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span>
            Agent Mode is paused. Tasks submitted now will be saved as <strong>draft</strong> and
            will not run until you enable Agent Mode.
          </span>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="task-title" className="block text-xs font-medium text-zinc-400">
              Task Title
            </label>
            <input
              id="task-title"
              type="text"
              required
              minLength={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Summarize Q4 vendor emails"
              className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div>
            <label htmlFor="task-agent" className="block text-xs font-medium text-zinc-400">
              Assign Agent
            </label>
            <select
              id="task-agent"
              value={assignedAgentKey}
              onChange={(e) => setAssignedAgentKey(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            >
              {agents.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.name} ({a.key})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="task-prompt" className="block text-xs font-medium text-zinc-400">
            Instructions
          </label>
          <textarea
            id="task-prompt"
            rows={3}
            required
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe what the agent should accomplish..."
            className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="sim-outcome" className="text-xs text-zinc-400">
              Dev Simulation:
            </label>
            <select
              id="sim-outcome"
              value={simulateOutcome}
              onChange={(e) =>
                setSimulateOutcome(
                  e.target.value as
                    | 'auto'
                    | 'success'
                    | 'failure'
                    | 'approval_required'
                    | 'cancel',
                )
              }
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="auto">Auto</option>
              <option value="success">Success</option>
              <option value="approval_required">Require Approval</option>
              <option value="failure">Failure</option>
              <option value="cancel">Cancel</option>
            </select>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:opacity-50"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            {busy ? 'Submitting...' : isModeActive ? 'Dispatch Task' : 'Save Draft'}
          </button>
        </div>

        {feedback && (
          <p aria-live="polite" className="text-xs text-zinc-300">
            {feedback}
          </p>
        )}
      </form>
    </section>
  );
}
