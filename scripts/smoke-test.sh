#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://localhost}"

echo "[1/4] Checking Docker Compose service status..."
docker compose ps

echo "[2/4] Checking proxy /health endpoint..."
curl -fsS "${BASE_URL}/health" | grep -q '"ok":true'
echo "  -> /health OK"

echo "[3/4] Checking owner auth status endpoint..."
curl -fsS "${BASE_URL}/api/auth/status" | grep -q 'hasOwner'
echo "  -> /api/auth/status OK"

echo "[4/4] Verifying internal ports (MongoDB, Redis, API, MausBot) are not published..."
for port in 27017 6379 4000 8799; do
  if ss -ltn 2>/dev/null | grep -q ":${port} "; then
    echo "ERROR: Port ${port} appears open on host!" >&2
    exit 1
  fi
done
echo "  -> Internal port isolation OK"
echo "Smoke test passed."
