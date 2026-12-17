# Agent Hub — Architecture

## Overview

Agent Hub exposes **one** public web application at `https://agent.<YOUR_DOMAIN>` behind Caddy (`infra/proxy/Caddyfile`). All internal services (`web`, `api`, `worker`, `mongo`, `redis`, `mausbot`) run on a private internal Docker network (`agent_hub_internal`) with no host port bindings.

```text
Browser (HTTPS)
   │
   ▼
[ Caddy Proxy :80/:443 ]
   ├── /api/* , /health ──▶ [ Express API :4000 ] ◀──SSE──▶ [ Redis Pub/Sub ]
   └── /*               ──▶ [ React SPA (Nginx :8080) ]        ▲
                                 │                               │
                            BullMQ Enqueue                       │
                                 ▼                               │
                            [ Redis :6379 ] ──▶ [ BullMQ Worker ]┘
                                                       │
                                                       ▼
                                               [ MausBotClient ]
                                                ├── FakeMausBotClient (default)
                                                └── LiveMausBotClient (feature-flagged)
```

## Security & Authorization

- **Single-Owner Auth**: Argon2id password hashing (`argon2`), HTTP-only `SameSite` session cookies (`agent_hub_session`), and session-bound HMAC-SHA256 CSRF protection (`X-CSRF-Token` + `agent_hub_csrf`).
- **Owner Scoping**: Every MongoDB query on `agents`, `memories`, `tasks`, `runs`, `approvals`, and `audit_logs` filters by `ownerId`.
- **Log Redaction**: `redactSensitive()` in `@agent-hub/shared` strips passwords, tokens, cookies, API keys, and `Bearer` headers before writing logs or audit metadata.
- **Least-Privilege MongoDB**: `infra/mongo/init-app-user.js` creates `agenthub_app` with `readWrite` on `agent_hub` only.

## Agent Mode & Short-Lived Lease

1. Owner explicitly turns **Agent Mode** on via `POST /api/agent-mode/toggle`.
2. API sets `enabled = true` and `leaseExpiresAt = now + AGENT_LEASE_TTL_SECONDS`.
3. Dashboard sends heartbeats (`POST /api/agent-mode/heartbeat`) every 20s to renew the lease.
4. Worker verifies `isOwnerLeaseValid(ownerId)` before dispatching and during polling. If the lease expires (and `keepAgentsActiveOnClose` is `false`), new jobs are skipped and active work is interrupted.
5. Explicit **Sign Out** (`POST /api/auth/logout`) always disables Agent Mode, removes queued BullMQ jobs for the owner, and calls `mausbotClient.interruptTask()` on active runs.

## Task State Machine & Approval Idempotency

```text
draft ──▶ queued ──▶ running ──▶ waiting_for_approval ──▶ running ──▶ completed
  │         │           │                  │
  └─────────┴───────────┴──────────────────┴──▶ cancelled | failed
```

- Side-effecting actions pause at `waiting_for_approval` and create an `Approval` record with a unique `idempotencyKey`.
- When the owner clicks **Allow once**, the worker atomically claims the approval (`approved -> executed` via `findOneAndUpdate`). Retries of the same BullMQ job see `status === 'executed'` and skip re-executing the external action.

## MausBot Adapter Boundary

`MausBotClient` (`packages/mausbot-client`) decouples Agent Hub from OpenMausBot:
- `FakeMausBotClient`: Full local/test implementation supporting streamed progress logs, success, failure, approval-required, idempotent resume, and interruption.
- `LiveMausBotClient`: Feature-flagged client (`MAUSBOT_MODE=live` & `MAUSBOT_LIVE_ENABLED=true`) that uses only documented OpenMausBot CLI commands (`openmausbot --version`, `openmausbot account status`, `openmausbot mcp`) and provider CLI status checks. It reports 6 explicit readiness states (`engine_unavailable`, `server_not_connected`, `provider_login_missing`, `codex_connected`, `claude_connected`, `ready`) and retains a safe `needs_setup` state when cross-container MCP dispatch is not yet attached.

### Private OpenMausBot Server Container (Option 1 Unix-Socket Architecture)

In `docker-compose.yml`, the `mausbot` service runs the pinned official OpenMausBot image (`ghcr.io/milind-soni/openmausbot:v0.1.209@sha256:4374bcc2084d11084c99707cdc7703a7ff02d1b2dd0c2c489ee538ecdef21c06`, Node 24+ runtime, `init: true`, `shm_size: 512m`) on the private `agent_hub_internal` Docker network with no host port bindings.

- `mausbot` listens on `127.0.0.1:8799` inside its container and exposes `OMB_TUNNEL_SOCKET=/run/openmausbot/http.sock` via the shared `tmpfs` volume `mausbot_edge`.
- Public `proxy` (Caddy) serves **only** Agent Hub ports `80/443` and does not mount `mausbot_edge`.
- A separate `mausbot-proxy` sidecar (Caddy) connected **only** to `agent_hub_internal` mounts `mausbot_edge:/run/openmausbot` and proxies `http://mausbot-proxy:8799` to `unix//run/openmausbot/http.sock` with no published host ports.
- `api` and `worker` invoke the pinned `openmausbot@0.1.209` headless CLI against `OPENMAUSBOT_URL=http://mausbot-proxy:8799` using a read-only Docker secret token file (`OPENMAUSBOT_TOKEN_FILE=/run/secrets/openmausbot_token`).
- **Durable Lifecycle & Recovery:** `worker` dispatches non-blocking `openmausbot send --task new --send-id ... --json`, persists `mausbotBotTarget`, `mausbotThreadId`, `mausbotSinceMs`, and `mausbotSendId` in MongoDB on the `Run` record, polls via `openmausbot wait --thread ... --since ... --timeout ... --json` (separate long task timeout `MAUSBOT_TASK_TIMEOUT_MS`), and interrupts via `openmausbot interrupt --thread ... --tree --json`. On restart, `worker` recovers in-flight `running` runs from MongoDB.
- **Single App Only (v1) & `AgentHubOwnedAction`:** Because OpenMausBot MCP/CLI v1 cannot grant native MausBot approvals, v1 tasks are scoped to safe/read-only text, planning, research, and summarisation. Native approval cards (`exitCode === 3` / `needs-input`) are saved as `waiting_for_approval` with `nativeApprovalUnsupported: true` and never auto-resumed. Future custom external tools (Email, Sheets, File) will implement `AgentHubOwnedAction` (`packages/shared/src/ownedActions.ts`).
