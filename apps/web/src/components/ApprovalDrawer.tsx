import { useEffect, useRef, useState } from 'react';
import type { ApprovalDTO } from '@agent-hub/shared';
import { ShieldAlert, X } from 'lucide-react';

interface ApprovalDrawerProps {
  approval: ApprovalDTO | null;
  onClose: () => void;
  onDecide: (id: string, decision: 'approve_once' | 'deny', note?: string) => Promise<void>;
}

export function ApprovalDrawer({ approval, onClose, onDecide }: ApprovalDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (approval && !dialog.open) {
      setNote('');
      dialog.showModal();
    } else if (!approval && dialog.open) {
      dialog.close();
    }
  }, [approval]);

  if (!approval) return null;

  const riskBadge =
    approval.risk === 'high'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : approval.risk === 'medium'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

  const handleAction = async (decision: 'approve_once' | 'deny') => {
    setBusy(true);
    try {
      await onDecide(approval.id, decision, note.trim() || undefined);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      aria-labelledby="approval-drawer-title"
      className="ml-auto mr-0 my-0 h-full max-h-none w-full max-w-md border-l border-zinc-800 bg-zinc-900 p-6 text-zinc-100 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-4">
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="h-5 w-5 text-amber-400" aria-hidden="true" />
          <h2 id="approval-drawer-title" className="text-lg font-semibold">
            Approval Request
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close approval drawer"
          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="mt-5 space-y-4 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-zinc-400">Action</span>
          <code className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-indigo-300">
            {approval.action}
          </code>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-zinc-400">Risk Level</span>
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium uppercase ${riskBadge}`}>
            {approval.risk}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-zinc-400">Agent</span>
          <span className="font-medium capitalize text-zinc-200">{approval.agentKey}</span>
        </div>

        <div>
          <span className="block text-zinc-400">Reason</span>
          <p className="mt-1 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 text-zinc-200">
            {approval.reason}
          </p>
        </div>

        <div>
          <span className="block text-zinc-400">Payload Summary</span>
          <p className="mt-1 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 font-mono text-xs text-zinc-300">
            {approval.payloadSummary}
          </p>
        </div>

        <div>
          <span className="block text-zinc-400">Idempotency Key</span>
          <code className="mt-1 block truncate rounded bg-zinc-950 p-2 font-mono text-xs text-zinc-400">
            {approval.idempotencyKey}
          </code>
        </div>

        {approval.nativeApprovalUnsupported && (
          <div
            role="alert"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200"
          >
            <strong>Unsupported in Agent Hub v1:</strong> Native OpenMausBot approvals cannot be
            granted via MCP/CLI v1. Deny or cancel this task; future custom tools will use{' '}
            <code>AgentHubOwnedAction</code>.
          </div>
        )}

        {approval.status === 'pending' ? (
          <>
            <div>
              <label htmlFor="approval-note" className="block text-zinc-400">
                Owner Note (optional)
              </label>
              <textarea
                id="approval-note"
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Reason for allowing or denying..."
                className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction('deny')}
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-700 focus:outline-none focus:ring-2 focus:ring-zinc-500 disabled:opacity-50"
              >
                Deny
              </button>
              <button
                type="button"
                disabled={busy || Boolean(approval.nativeApprovalUnsupported)}
                onClick={() => void handleAction('approve_once')}
                className="flex-1 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:opacity-50"
              >
                {busy ? 'Submitting...' : 'Allow once'}
              </button>
            </div>
          </>
        ) : (
          <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-zinc-300">
            Status: <strong className="capitalize">{approval.status}</strong>
          </div>
        )}
      </div>
    </dialog>
  );
}
