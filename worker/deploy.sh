#!/usr/bin/env bash
# Deploy Rayaflow to Cloudflare Workers.
# Usage: ./deploy.sh /path/to/file-holding-the-api-token
set -euo pipefail

TOKEN_FILE="${1:?path to the file that holds the API token}"
cd "$(dirname "$0")/.."

export CLOUDFLARE_API_TOKEN="$(cat "$TOKEN_FILE")"
export WRANGLER_SEND_METRICS=false
WR="npx --yes wrangler@3"

echo "== account"
$WR whoami

# wrangler needs the account id when the token is scoped to one account
if ! grep -q '^account_id' ../wrangler.toml; then
  ACCOUNT="$($WR whoami --json 2>/dev/null | python3 -c "
import sys, json
try:
    data = json.load(sys.stdin)
except Exception:
    data = {}
accounts = data.get('accounts') or []
print(accounts[0]['id'] if len(accounts) >= 1 else '')
" || true)"
  if [ -n "${ACCOUNT:-}" ]; then
    echo "account_id = \"$ACCOUNT\"" >> ../wrangler.toml
    echo "account: $ACCOUNT"
  fi
fi

echo "== kv namespace"
NS="$($WR kv namespace list --json 2>/dev/null | python3 -c "
import sys, json
try:
    data = json.load(sys.stdin)
except Exception:
    data = []
print(next((item.get('id', '') for item in data if item.get('title') == 'FLAGS'), ''))
" || true)"

if [ -z "${NS:-}" ]; then
  OUT="$($WR kv namespace create FLAGS 2>&1 || true)"
  echo "$OUT"
  NS="$(echo "$OUT" | grep -oE '[0-9a-f]{32}' | head -1 || true)"
fi
if [ -z "${NS:-}" ]; then
  echo "could not create or find the FLAGS namespace" >&2
  exit 1
fi
echo "namespace: $NS"
sed -i "s/PASTE_KV_NAMESPACE_ID/$NS/" wrangler.toml

echo "== first deploy (creates the worker)"
$WR deploy 2>&1 | tee /tmp/rayaflow-deploy.log

echo "== admin token"
# Only set the secret when a token file is supplied. Never rotate it by accident:
# rotating it silently locks out whoever holds the current one.
ADMIN_FILE="${2:-}"
if [ -n "$ADMIN_FILE" ] && [ -s "$ADMIN_FILE" ]; then
  chmod 600 "$ADMIN_FILE"
  $WR secret put ADMIN_TOKEN < "$ADMIN_FILE"
  echo "ADMIN_TOKEN set from $ADMIN_FILE"
else
  echo "ADMIN_TOKEN left as it is (no token file given)"
fi

echo "== deploy again so the secret is live"
$WR deploy 2>&1 | tee /tmp/rayaflow-deploy.log

echo "== url"
grep -oE 'https://[a-z0-9.-]+\.workers\.dev' /tmp/rayaflow-deploy.log | head -1 || true
echo "admin token saved at $ADMIN_FILE (keep it off any channel)"
