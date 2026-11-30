#!/usr/bin/env bash
# Keyhold sync server for a Debian home server (written for a Dell Wyse 3040,
# works on any 64-bit Debian 12 or 13 PC that is already on Tailscale).
#
# What it sets up:
#   - Node.js 22 in /opt/keyhold/node (Debian's own Node is too old)
#   - The Keyhold server, built from this checkout, as the "keyhold" service
#   - The vault database in /var/lib/keyhold (only you and the service can read it)
#   - Daily backups to /var/backups/keyhold, and to the media drive
#     (/srv/media/Backups/Keyhold) when it's plugged in
#   - Tailscale "serve", so the server is reachable ONLY from your own
#     Tailscale devices:
#       https://<wyse>.<tailnet>.ts.net        (use this in the apps)
#       http://<machine>:8743                  (PC fallback; still encrypted by Tailscale)
#     It is not reachable from the home network without Tailscale, and
#     nothing is opened to the internet.
#
# Run on the server, from this checkout:
#   sudo bash deploy/wyse/setup_wyse.sh                  # install or update
#   sudo bash deploy/wyse/setup_wyse.sh --close-signups  # after creating your account
#   sudo bash deploy/wyse/setup_wyse.sh --open-signups   # to add another account
#
# Safe to run again: it rebuilds the server from the checkout (git pull first
# to update) and keeps your vault, settings and backups.
set -euo pipefail

INTERNAL_PORT=8742            # the server itself, on 127.0.0.1 only
TAILNET_HTTP_PORT=8743        # plain-HTTP address on the Tailscale IP
APP_DIR=/opt/keyhold
NODE_DIR=$APP_DIR/node
DATA_DIR=/var/lib/keyhold
ENV_FILE=/etc/keyhold/keyhold.env
LOCAL_BACKUPS=/var/backups/keyhold
MEDIA_MOUNT=/srv/media
MEDIA_BACKUPS=$MEDIA_MOUNT/Backups/Keyhold
SIGNUPS_CHOICE=""

for arg in "$@"; do
  case "$arg" in
    --close-signups) SIGNUPS_CHOICE=closed ;;
    --open-signups)  SIGNUPS_CHOICE=open ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)"; exit 1 ;;
  esac
done

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- checks
[[ $EUID -eq 0 ]] || die "Run it with sudo:  sudo bash $0"
ADMIN_USER="${SUDO_USER:-}"
[[ -n "$ADMIN_USER" && "$ADMIN_USER" != root ]] \
  || die "Run it with sudo from your normal account, not as root."
[[ "$(dpkg --print-architecture)" == amd64 ]] \
  || die "This script expects a 64-bit (amd64) Debian install."
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
[[ -f "$REPO/pnpm-lock.yaml" && -d "$REPO/apps/server" ]] \
  || die "Run this from a full Password-Manager checkout (couldn't find apps/server)."
command -v tailscale >/dev/null && tailscale ip -4 >/dev/null 2>&1 \
  || die "Tailscale isn't installed or isn't signed in on this machine.
Set it up first (the Spinyl setup_wyse.sh does), then run this again."

# Just switching sign-ups: no rebuild needed.
if [[ -n "$SIGNUPS_CHOICE" && -f "$ENV_FILE" ]] && systemctl is-active --quiet keyhold; then
  step "Turning sign-ups $SIGNUPS_CHOICE"
  sed -i "s/^SIGNUPS=.*/SIGNUPS=$SIGNUPS_CHOICE/" "$ENV_FILE"
  systemctl restart keyhold
  sleep 2
  curl -fsS "http://127.0.0.1:$INTERNAL_PORT/api/config" && echo
  if [[ "$SIGNUPS_CHOICE" == closed ]]; then
    echo "Done. Nobody can create new accounts now; your devices keep working."
  else
    echo "Done. Anyone on your Tailscale network can create an account until you"
    echo "run:  sudo bash $0 --close-signups"
  fi
  exit 0
fi

# ---------------------------------------------------------------- packages
step "Installing the tools the build needs"
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get -y install curl ca-certificates xz-utils jq

FREE_MB="$(df -Pm /var/tmp | awk 'NR==2{print $4}')"
(( FREE_MB > 700 )) || die "Only ${FREE_MB} MB free on the system disk; the build needs about 700 MB
while it runs (most of it is deleted afterwards). Free some space and try again."

# ---------------------------------------------------------------- Node.js 22
step "Checking Node.js 22"
NODE_BASE=https://nodejs.org/dist/latest-v22.x
SUMS="$(curl -fsSL "$NODE_BASE/SHASUMS256.txt")" || die "Couldn't reach nodejs.org. Check the internet connection."
NODE_TAR="$(awk '{print $2}' <<<"$SUMS" | grep -E '^node-v22\.[0-9.]+-linux-x64\.tar\.xz$' | head -n1)"
[[ -n "$NODE_TAR" ]] || die "Couldn't find the Node.js 22 download."
NODE_VER="${NODE_TAR#node-}"; NODE_VER="${NODE_VER%-linux-x64.tar.xz}"
HAVE_VER="$("$NODE_DIR/bin/node" --version 2>/dev/null || true)"
if [[ "$HAVE_VER" == "$NODE_VER" ]]; then
  echo "Node.js $NODE_VER is already installed."
else
  echo "Downloading Node.js $NODE_VER (was: ${HAVE_VER:-not installed})"
  TMP_NODE="$(mktemp -d)"
  curl -fsSL -o "$TMP_NODE/$NODE_TAR" "$NODE_BASE/$NODE_TAR"
  (cd "$TMP_NODE" && grep " $NODE_TAR\$" <<<"$SUMS" | sha256sum -c --quiet) \
    || die "The Node.js download didn't match its checksum; not installing it."
  mkdir -p "$APP_DIR"
  rm -rf "$NODE_DIR.new"
  mkdir "$NODE_DIR.new"
  tar -xJf "$TMP_NODE/$NODE_TAR" -C "$NODE_DIR.new" --strip-components=1 --no-same-owner
  rm -rf "$NODE_DIR.old"
  [[ -d "$NODE_DIR" ]] && mv "$NODE_DIR" "$NODE_DIR.old"
  mv "$NODE_DIR.new" "$NODE_DIR"
  rm -rf "$NODE_DIR.old" "$TMP_NODE"
  echo "Installed Node.js $("$NODE_DIR/bin/node" --version)"
fi

# ---------------------------------------------------------------- build
step "Building the Keyhold server (a few minutes on a Wyse)"
BUILD="$(mktemp -d /var/tmp/keyhold-build.XXXXXX)"
trap 'rm -rf "$BUILD"' EXIT
# Only what the server needs, like the Dockerfile does.
cp "$REPO"/{pnpm-lock.yaml,pnpm-workspace.yaml,package.json,tsconfig.base.json} "$BUILD/"
mkdir -p "$BUILD/packages" "$BUILD/apps"
cp -r "$REPO/packages/core" "$BUILD/packages/"
cp -r "$REPO/apps/server" "$BUILD/apps/"
rm -rf "$BUILD"/packages/core/node_modules "$BUILD"/apps/server/{node_modules,dist}
chown -R "$ADMIN_USER": "$BUILD"
# Build as you, not root. pnpm and its cache live in the build folder and are
# deleted afterwards, so nothing piles up on the eMMC.
runuser -u "$ADMIN_USER" -- env -i HOME="$BUILD" PATH="$NODE_DIR/bin:/usr/bin:/bin" \
  COREPACK_HOME="$BUILD/.corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true \
  bash -c "cd '$BUILD' \
    && corepack pnpm install --frozen-lockfile --filter @pm/server... --store-dir '$BUILD/.store' \
    && corepack pnpm --filter @pm/server build" \
  || die "The build failed (see the messages above)."
[[ -s "$BUILD/apps/server/dist/server.js" ]] || die "The build didn't produce server.js."
install -m 0644 -o root -g root "$BUILD/apps/server/dist/server.js" "$APP_DIR/server.js"
echo "Server installed to $APP_DIR/server.js ($(git -c safe.directory='*' -C "$REPO" log -1 --format='%h %s' 2>/dev/null || echo 'unknown version'))"

# ---------------------------------------------------------------- service
step "Setting up the keyhold service"
id keyhold >/dev/null 2>&1 \
  || useradd --system --home-dir "$DATA_DIR" --no-create-home --shell /usr/sbin/nologin keyhold
mkdir -p /etc/keyhold
if [[ ! -f "$ENV_FILE" ]]; then
  cat > "$ENV_FILE" <<EOF
# Keyhold server settings. After changing, run:  sudo systemctl restart keyhold
# Listens on this machine only; Tailscale serve makes it reachable on your tailnet.
HOST=127.0.0.1
PORT=$INTERNAL_PORT
DATA_DIR=$DATA_DIR
# "open" lets anyone who can reach the server create an account.
SIGNUPS=open
# Tailscale serve passes on each device's address, so login rate limits are per device.
TRUST_PROXY=true
NODE_ENV=production
EOF
fi
[[ -n "$SIGNUPS_CHOICE" ]] && sed -i "s/^SIGNUPS=.*/SIGNUPS=$SIGNUPS_CHOICE/" "$ENV_FILE"
chmod 0644 "$ENV_FILE"

cat > /etc/systemd/system/keyhold.service <<EOF
[Unit]
Description=Keyhold password manager sync server
After=network-online.target
Wants=network-online.target

[Service]
User=keyhold
Group=keyhold
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_DIR/bin/node --disable-warning=ExperimentalWarning $APP_DIR/server.js
Restart=on-failure
RestartSec=5
# The vault lives here; only the keyhold user can read it.
StateDirectory=keyhold
StateDirectoryMode=0700
UMask=0077
# Lock the service down: it can only write its own data folder.
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
CapabilityBoundingSet=
SystemCallArchitectures=native
MemoryMax=400M

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable keyhold >/dev/null 2>&1
systemctl restart keyhold
echo -n "Waiting for the server to start"
for _ in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:$INTERNAL_PORT/health" >/dev/null 2>&1 && break
  echo -n .; sleep 1
done
echo
curl -fsS "http://127.0.0.1:$INTERNAL_PORT/health" >/dev/null 2>&1 \
  || die "The server didn't start. See what went wrong with:  journalctl -u keyhold -n 50"
echo "The keyhold service is running and starts automatically after a reboot."

# ---------------------------------------------------------------- backups
step "Setting up daily backups"
cat > /usr/local/sbin/keyhold-backup <<EOF
#!/usr/bin/env bash
# Copies the Keyhold vault database (encrypted data only) to the backup folders.
set -euo pipefail
DB=$DATA_DIR/vault.db
[[ -f "\$DB" ]] || { echo "No vault yet; nothing to back up."; exit 0; }
STAMP="\$(date +%Y%m%d-%H%M%S)"
SNAP=$DATA_DIR/backup-in-progress.db
rm -f "\$SNAP"
# A consistent copy even while the server is running. Done as the keyhold
# user so any database files SQLite touches stay owned by the service.
runuser -u keyhold -- $NODE_DIR/bin/node --disable-warning=ExperimentalWarning -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1]);
  db.exec("VACUUM INTO \x27" + process.argv[2] + "\x27");
  db.close();
' "\$DB" "\$SNAP"
keep() { # keep the newest N backups in a folder
  ls -1t "\$1"/keyhold-*.db 2>/dev/null | tail -n +\$((\$2 + 1)) | xargs -r rm -f
}
mkdir -p $LOCAL_BACKUPS && chmod 0700 $LOCAL_BACKUPS
install -m 0600 "\$SNAP" "$LOCAL_BACKUPS/keyhold-\$STAMP.db"
keep $LOCAL_BACKUPS 7
echo "Backed up to $LOCAL_BACKUPS/keyhold-\$STAMP.db"
if mountpoint -q $MEDIA_MOUNT; then
  mkdir -p "$MEDIA_BACKUPS"
  cp "\$SNAP" "$MEDIA_BACKUPS/keyhold-\$STAMP.db"
  keep "$MEDIA_BACKUPS" 90
  # New folders on the NTFS drive belong to root until a remount; hand them
  # to $ADMIN_USER so they show up in the Media share.
  chown -R $ADMIN_USER:music "$MEDIA_MOUNT/Backups" 2>/dev/null || true
  echo "Backed up to $MEDIA_BACKUPS/keyhold-\$STAMP.db"
else
  echo "The media drive isn't mounted; only the local backup was made."
fi
rm -f "\$SNAP"
EOF
chmod 0700 /usr/local/sbin/keyhold-backup

cat > /etc/systemd/system/keyhold-backup.service <<'EOF'
[Unit]
Description=Back up the Keyhold vault database

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/keyhold-backup
EOF
cat > /etc/systemd/system/keyhold-backup.timer <<'EOF'
[Unit]
Description=Daily Keyhold backup

[Timer]
OnCalendar=*-*-* 03:30
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now keyhold-backup.timer >/dev/null 2>&1
systemctl start keyhold-backup.service || warn "The first backup failed; see: journalctl -u keyhold-backup"
echo "Backups run every night at about 03:30 (7 kept on the eMMC, 90 on the media drive)."

# ---------------------------------------------------------------- Tailscale serve
step "Making the server reachable over Tailscale only"
TS_NAME="$(tailscale status --json | jq -r '.CertDomains[0] // empty')"
serve() { # tailscale serve waits forever if the feature is off, so time it out
  local out
  if out="$(timeout 20 tailscale serve --bg "$@" 2>&1)"; then return 0; fi
  echo "$out" | grep -v '^$' | sed 's/^/    /'
  return 1
}
HTTP_OK=no; HTTPS_OK=no; HTTPS_URL=""
if serve --http="$TAILNET_HTTP_PORT" "http://127.0.0.1:$INTERNAL_PORT"; then HTTP_OK=yes; fi
if [[ -n "$TS_NAME" ]]; then
  # Use the normal HTTPS port unless something else already serves there.
  HTTPS_PORT=443
  if tailscale serve status --json 2>/dev/null | jq -e --arg n "$TS_NAME:443" \
       --arg me "127.0.0.1:$INTERNAL_PORT" \
       '(.Web[$n].Handlers // {}) | to_entries | any(.value.Proxy != null and (.value.Proxy | contains($me) | not))' \
       >/dev/null 2>&1; then
    HTTPS_PORT=8443
  fi
  if serve --https="$HTTPS_PORT" "http://127.0.0.1:$INTERNAL_PORT"; then
    HTTPS_OK=yes
    HTTPS_URL="https://$TS_NAME"; [[ "$HTTPS_PORT" != 443 ]] && HTTPS_URL="$HTTPS_URL:$HTTPS_PORT"
    # Fetch the certificate now so the first app connection isn't slow.
    curl -fsS --max-time 60 "$HTTPS_URL/health" >/dev/null 2>&1 || true
  fi
fi
[[ "$HTTP_OK" == yes || "$HTTPS_OK" == yes ]] || warn "Tailscale serve isn't switched on for your tailnet yet (see below)."

# ---------------------------------------------------------------- summary
SIGNUPS_NOW="$(grep '^SIGNUPS=' "$ENV_FILE" | cut -d= -f2)"
step "All done"
echo
if [[ "$HTTPS_OK" == yes ]]; then
  echo "  Server address (PC and phone)  $HTTPS_URL   <- type this into the Keyhold app"
fi
if [[ "$HTTP_OK" == yes ]]; then
  echo "  PC fallback                    http://${TS_NAME:-$(hostname)}:$TAILNET_HTTP_PORT   (by name; the IP gives 404)"
fi
cat <<EOF
  Only reachable from your Tailscale devices; keep Tailscale switched on.
  Vault database                 $DATA_DIR/vault.db
  Backups                        $LOCAL_BACKUPS and $MEDIA_BACKUPS
  Sign-ups                       $SIGNUPS_NOW
EOF
if [[ "$HTTPS_OK" != yes ]]; then
  cat <<EOF

  The HTTPS address isn't set up yet. Phones need it (Android refuses plain
  HTTP). To switch it on:
    1. On your PC open https://login.tailscale.com/admin/dns
    2. Make sure MagicDNS is on, then under "HTTPS Certificates" click Enable.
    3. If the messages above showed a login.tailscale.com link, open it and
       allow Serve for this machine.
    4. Run this script again.
EOF
fi
if [[ "$SIGNUPS_NOW" == open ]]; then
  cat <<EOF

  Next:
  1. In the Keyhold app, choose "Create account", enter the server address
     above, your email and a strong master password. Nobody can reset it.
  2. Then close sign-ups so nobody else can register:
       sudo bash $0 --close-signups
EOF
fi
echo
