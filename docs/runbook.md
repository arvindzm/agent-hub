# Agent Hub — Production Runbook (Hostinger Ubuntu 24.04 VPS)

## 1. Hostinger Ubuntu 24.04 VPS Prerequisites

- Ubuntu 24.04 LTS VPS (minimum 2 vCPU, 4 GB RAM recommended).
- SSH access with a non-root sudo user and key-based authentication.
- Firewall (`ufw`) allowing only SSH (`22/tcp`), HTTP (`80/tcp`), and HTTPS (`443/tcp`):
  ```bash
  sudo ufw allow OpenSSH
  sudo ufw allow 80/tcp
  sudo ufw allow 443/tcp
  sudo ufw enable
  ```

## 2. Docker Installation

Install Docker Engine and the Docker Compose plugin from the official Docker repository:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"
```

Log out and back in, then verify `docker compose version`.

## 3. DNS A Record for `agent.<YOUR_DOMAIN>`

In your DNS provider (Hostinger DNS Zone or Cloudflare DNS-only):
- Create an `A` record:
  - **Host / Name**: `agent`
  - **Points to**: `<YOUR_VPS_PUBLIC_IPV4>`
  - **TTL**: `300` (or Auto)
- Verify propagation before starting TLS:
  ```bash
  dig +short A agent.<YOUR_DOMAIN>
  ```

## 4. Safe `.env` Creation Without Committing Secrets

1. Clone the repository on the VPS and copy `.env.example`:
   ```bash
   cp .env.example .env
   chmod 600 .env
   ```
2. Generate strong random secrets locally on the VPS:
   ```bash
   openssl rand -hex 32   # Use for SESSION_SECRET
   openssl rand -hex 32   # Use for CSRF_SECRET
   openssl rand -base64 24 # Use for MONGO_ROOT_PASSWORD, MONGO_APP_PASSWORD, REDIS_PASSWORD
   ```
3. Set `NODE_ENV=production`, `APP_DOMAIN=agent.<YOUR_DOMAIN>`, `APP_ORIGIN=https://agent.<YOUR_DOMAIN>`, `COOKIE_SECURE=true`, `COOKIE_SAME_SITE=strict`, and your production SMTP credentials.
4. Confirm `.env` is ignored by Git (`git status` must never show `.env`).

## 5. HTTPS Certificate Flow

Caddy (`infra/proxy/Caddyfile`) automatically provisions and renews Let's Encrypt TLS certificates for `https://${APP_DOMAIN}` using `ACME_EMAIL`.
- Ensure ports `80` and `443` are open and DNS resolves to the VPS before starting.
- Certificates are persisted in the `caddy_data` named volume.

## 6. First Startup

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
./scripts/smoke-test.sh https://agent.<YOUR_DOMAIN>
```

Open `https://agent.<YOUR_DOMAIN>` in your browser and register the single owner account.

### Optional: Enabling Live OpenMausBot & Provider Sign-In

By default, Agent Hub runs with `MAUSBOT_MODE=fake` and `MAUSBOT_LIVE_ENABLED=false`. The `mausbot` service runs the official `ghcr.io/milind-soni/openmausbot` image (Node 24+ runtime) on the private `agent_hub_internal` network with `mausbot_data:/data` (`HOME=/data`) and `OMB_PORT=8799` bound to loopback inside the container.

To configure OpenMausBot and provider sign-in (Codex / Claude) manually inside the private `mausbot` container:
```bash
# 1. Inspect OpenMausBot data health inside the container
docker compose exec mausbot openmausbot doctor --data

# 2. Pair / check account status via official OpenMausBot CLI
docker compose exec mausbot openmausbot account status
docker compose exec mausbot openmausbot pair

# 3. Sign in to provider CLIs (credentials persist in mausbot_data:/data)
docker compose exec mausbot codex login
docker compose exec mausbot claude auth login
```
Note: Cross-container live task dispatch requires an active documented `openmausbot mcp` stdio control-plane bridge; until attached, `LiveMausBotClient` safely reports the exact readiness state (`engine_unavailable`, `server_not_connected`, `provider_login_missing`, `codex_connected`, `claude_connected`, or `ready`) and keeps `needs_setup` for unbridged dispatch.

## 7. MongoDB Backup and Restore

### Backup (from private Docker network)
```bash
mkdir -p ~/backups/agent-hub
docker compose exec -T mongo mongodump \
  --username "$MONGO_ROOT_USERNAME" \
  --password "$MONGO_ROOT_PASSWORD" \
  --authenticationDatabase admin \
  --db agent_hub \
  --archive --gzip > ~/backups/agent-hub/agent_hub_$(date +%F_%H%M).archive.gz
```

### Restore
```bash
docker compose exec -T mongo mongorestore \
  --username "$MONGO_ROOT_USERNAME" \
  --password "$MONGO_ROOT_PASSWORD" \
  --authenticationDatabase admin \
  --nsInclude="agent_hub.*" \
  --drop \
  --archive --gzip < ~/backups/agent-hub/<BACKUP_FILE>.archive.gz
```

## 8. Log Viewing, Upgrade, Rollback, and Disaster Recovery

- **View logs**:
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f --tail=100 api worker proxy
  ```
- **Upgrade**:
  ```bash
  git fetch origin && git checkout <RELEASE_TAG>
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
  ./scripts/smoke-test.sh https://agent.<YOUR_DOMAIN>
  ```
- **Rollback**:
  ```bash
  git checkout <PREVIOUS_TAG>
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d
  ```
- **Disaster Recovery**: Provision a fresh Ubuntu 24.04 VPS, install Docker, restore `.env` from your password manager, start `mongo` first, restore the latest `.archive.gz` dump, and bring up the full stack with `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d`.
