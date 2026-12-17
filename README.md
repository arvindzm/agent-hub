# Agent Hub

Self-hosted, single-owner agent dashboard built on the MERN stack (MongoDB, Express, React, Node.js) with TypeScript, Redis + BullMQ, Server-Sent Events, and an adapter boundary for OpenMausBot.

## Monorepo Structure

```text
agent-hub/
  apps/
    web/              # React + TypeScript + Vite + Tailwind (dark-mode-first UI)
    api/              # Express + TypeScript REST API, Auth, Agent Mode, SSE
    worker/           # BullMQ worker with lease & approval enforcement
  packages/
    shared/           # Zod schemas, DTOs, task state machine, log redaction
    mausbot-client/   # MausBotClient interface, FakeMausBotClient, LiveMausBotClient shell
  infra/
    proxy/            # Caddyfile reverse proxy (only ports 80/443 published)
    mongo/            # Least-privilege MongoDB app user init script
    mausbot/          # Private OpenMausBot container definition
  docs/
    architecture.md   # System design, security model, state machine
    runbook.md        # Hostinger Ubuntu 24.04 VPS production runbook
  scripts/
    smoke-test.sh     # Docker stack smoke-test script
  docker-compose.yml
  docker-compose.prod.yml
  .env.example
```

## Quickstart (Local Development)

1. Copy `.env.example` to `.env` and replace `<CHANGE_ME_...>` and `<YOUR_DOMAIN>` placeholders:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run typechecks, build, lint, and unit tests:
   ```bash
   npm run build
   npm run lint
   npm test
   ```
4. Start with Docker Compose (recommended for MongoDB + Redis + MailHog):
   ```bash
   docker compose --profile local-mail up --build -d
   ./scripts/smoke-test.sh http://localhost
   ```

## Environment Variables

All required environment variables are documented in [`.env.example`](.env.example) using placeholders only (`<YOUR_DOMAIN>`, `<CHANGE_ME_...>`). Never commit `.env` or place provider API keys in browser code or `localStorage`.

## Documentation

- [Architecture Overview](docs/architecture.md)
- [Production Runbook (Hostinger Ubuntu 24.04 VPS)](docs/runbook.md)
