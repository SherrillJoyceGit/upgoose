#!/usr/bin/env bash
set -Eeuo pipefail

REMOTE="${REMOTE:-HW}"
APP_DIR="${APP_DIR:-btc-usdt-backtest-design}"
REMOTE_DIR="${REMOTE_DIR:-/opt/btc-usdt-backtest-design}"
SERVICE_NAME="${SERVICE_NAME:-btc-usdt-backtest.service}"
PORT="${PORT:-80}"
NODE_BIN="${NODE_BIN:-/usr/local/bin/node}"

cd "$(dirname "$0")"

log() {
  printf '[deploy] %s\n' "$*"
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'Missing required command: %s\n' "$1" >&2
    exit 1
  fi
}

require_command ssh
require_command rsync
require_command npm
require_command node

if [ ! -d "$APP_DIR" ]; then
  printf 'App directory not found: %s\n' "$APP_DIR" >&2
  exit 1
fi

log "checking local service entry"
(
  cd "$APP_DIR"
  npm run check
  if [ -d server/upgoose ]; then
    find server/upgoose -name '*.mjs' | sort | while IFS= read -r file; do
      node --check "$file"
    done
  fi
)

log "checking remote host: $REMOTE"
ssh "$REMOTE" "set -e
command -v systemctl >/dev/null
command -v rsync >/dev/null
command -v psql >/dev/null
mkdir -p '$REMOTE_DIR'
"

log "syncing $APP_DIR to $REMOTE:$REMOTE_DIR"
rsync -az --delete \
  --exclude '.env' \
  --exclude 'node_modules' \
  --exclude '.DS_Store' \
  "$APP_DIR"/ "$REMOTE:$REMOTE_DIR"/

log "normalizing remote permissions and port"
ssh "$REMOTE" "set -e
chown -R root:root '$REMOTE_DIR'
chmod -R u=rwX,go=rX '$REMOTE_DIR'
if [ -f '$REMOTE_DIR/.env' ]; then
  if grep -q '^PORT=' '$REMOTE_DIR/.env'; then
    sed -i 's/^PORT=.*/PORT=$PORT/' '$REMOTE_DIR/.env'
  else
    printf '\nPORT=$PORT\n' >> '$REMOTE_DIR/.env'
  fi
  chmod 600 '$REMOTE_DIR/.env'
else
  printf 'PORT=$PORT\n' > '$REMOTE_DIR/.env'
  chmod 600 '$REMOTE_DIR/.env'
fi
test -f '$REMOTE_DIR/server/upgoose/index.mjs'
UPGOOSE_COUNT=\$(find '$REMOTE_DIR/server/upgoose' -name '*.mjs' | wc -l | tr -d ' ')
if [ "\$UPGOOSE_COUNT" -lt 1 ]; then
  echo 'server/upgoose modules were not deployed' >&2
  exit 1
fi
if [ -f /etc/systemd/system/$SERVICE_NAME ]; then
  sed -i 's/^Environment=PORT=.*/Environment=PORT=$PORT/' /etc/systemd/system/$SERVICE_NAME
else
  cat > /etc/systemd/system/$SERVICE_NAME <<'SERVICE_EOF'
[Unit]
Description=BTC/USDT Backtest Terminal
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/btc-usdt-backtest-design
Environment=NODE_ENV=production
Environment=PORT=80
Environment=PGHOST=pgm-6weo23jpff7mz866qo.pgsql.japan.rds.aliyuncs.com
Environment=PGPORT=5432
Environment=PGUSER=samplerole
Environment=PGDATABASE=postgres
EnvironmentFile=-/opt/btc-usdt-backtest-design/.env
ExecStart=/usr/local/bin/node /opt/btc-usdt-backtest-design/server/index.mjs
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
SERVICE_EOF
fi
systemctl daemon-reload
systemctl enable '$SERVICE_NAME' >/dev/null
"

log "restarting $SERVICE_NAME"
ssh "$REMOTE" PORT="$PORT" SERVICE_NAME="$SERVICE_NAME" bash -s <<'REMOTE_RESTART'
set -e
systemctl restart "$SERVICE_NAME"
sleep 3
systemctl is-active "$SERVICE_NAME" >/dev/null
ss -ltnp "sport = :$PORT" | tail -n +2 | grep -q .
curl -fsS --max-time 10 'http://127.0.0.1/api/health' >/dev/null
MANIFEST_JSON=$(curl -fsS --max-time 10 'http://127.0.0.1/api/upgoose/manifest')
printf '%s' "$MANIFEST_JSON" | grep -q '"ok":true'
printf '%s' "$MANIFEST_JSON" | grep -q '"manifest":'
printf '%s' "$MANIFEST_JSON" | grep -q '"mcp":'
REMOTE_RESTART

log "deployment complete: $REMOTE:$PORT"
