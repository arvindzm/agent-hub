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
   - Worker task timeout tuning: `MAUSBOT_TASK_TIMEOUT_MS` (default `300000` ms) and `WORKER_MAX_POLLS` (default `30`). Effective maximum task lifetime is approximately `WORKER_MAX_POLLS × MAUSBOT_TASK_TIMEOUT_MS` (plus small polling overhead), after which the worker interrupts the OpenMausBot thread cleanly.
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

### Optional: Enabling Live OpenMausBot & Provider Sign-In (Option 1)

By default, Agent Hub runs with `MAUSBOT_MODE=fake` and `MAUSBOT_LIVE_ENABLED=false`. The `mausbot` service runs the pinned official OpenMausBot image (`ghcr.io/milind-soni/openmausbot:v0.1.209@sha256:4374bcc2084d11084c99707cdc7703a7ff02d1b2dd0c2c489ee538ecdef21c06`) on `agent_hub_internal` with `mausbot_data:/data` and `mausbot_edge:/run/openmausbot` (`OMB_TUNNEL_SOCKET=/run/openmausbot/http.sock`).

To pair Agent Hub with the private `mausbot` container and sign in to providers:
```bash
# 1. Inspect OpenMausBot data health inside the container
docker compose exec mausbot openmausbot doctor --data

# 2. Mint a one-time pairing code inside the private mausbot container
docker compose exec mausbot openmausbot pair

# 3. Exchange the pairing code for a read-only token file outside Git (mounted via Docker Compose secrets)
sudo install -d -m 0700 /etc/agent-hub
docker compose exec -T api openmausbot connect http://mausbot-proxy:8799 --code <PAIR_CODE> --out /tmp/openmausbot_token
docker compose cp api:/tmp/openmausbot_token /etc/agent-hub/openmausbot_token
docker compose exec -T api rm -f /tmp/openmausbot_token
sudo chmod 0400 /etc/agent-hub/openmausbot_token

# 4. Sign in to provider engines inside the private mausbot container
# (credentials persist in mausbot_data:/data)
docker compose exec mausbot openmausbot engine set claude --key-env ANTHROPIC_API_KEY
```

### Updating the Pinned OpenMausBot Version

1. Check the latest stable release tag at `milind-soni/OpenMausBot` and verify its GHCR SHA-256 digest (`docker buildx imagetools inspect ghcr.io/milind-soni/openmausbot:<TAG>`).
2. Update `OMB_IMAGE` in `docker-compose.yml` / `.env` and `OPENMAUSBOT_CLI_URL` in `apps/api/Dockerfile` and `apps/worker/Dockerfile` to the matching version so the server and CLI stay aligned.
3. Rebuild and restart (`docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`).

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
