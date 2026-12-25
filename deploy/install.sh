#!/usr/bin/env bash
# Installs Runsheet on this machine, or upgrades it. Run as root: sudo ./deploy/install.sh
set -euo pipefail

APP=/opt/runsheet
HOME_DIR=/var/lib/runsheet
SOURCE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run this as root, for example with sudo"

say "Installing system packages"
if command -v apt-get >/dev/null; then
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3 python3-venv git openssh-client sshpass >/dev/null
elif command -v dnf >/dev/null; then
  dnf install -y -q python3 git openssh-clients
  dnf install -y -q sshpass || echo "sshpass was not found. It is only needed for SSH password logins."
else
  echo "Unknown package manager. Make sure Python 3.10+, git, ssh and sshpass are installed."
fi

PYTHON=${PYTHON:-python3}
"$PYTHON" -c 'import sys; sys.exit(sys.version_info < (3, 10))' ||
  die "Python 3.10 or newer is needed. Set PYTHON=/path/to/python3.12 to use another one"

if [ ! -f "$SOURCE/backend/runsheet/static/index.html" ]; then
  command -v npm >/dev/null || die "the web UI isn't built and npm isn't installed. See README.md"
  say "Building the web UI"
  (cd "$SOURCE/frontend" && npm ci --silent && npm run --silent build)
fi

say "Installing Runsheet and Ansible into $APP (this takes a minute or two)"
id runsheet >/dev/null 2>&1 || useradd --system --user-group --home-dir "$HOME_DIR" --shell /usr/sbin/nologin runsheet
install -d -m 755 "$APP"
install -d -m 700 -o runsheet -g runsheet "$HOME_DIR" "$HOME_DIR/.ssh"
[ -x "$APP/venv/bin/python" ] || "$PYTHON" -m venv "$APP/venv"
"$APP/venv/bin/pip" install --quiet --disable-pip-version-check --upgrade pip
# Built from a copy, so that no root-owned build files are left in the source folder.
BUILD=$(mktemp -d)
trap 'rm -rf "$BUILD"' EXIT
mkdir "$BUILD/backend"
cp -r "$SOURCE/backend/pyproject.toml" "$SOURCE/backend/runsheet" "$BUILD/backend/"
"$APP/venv/bin/pip" install --quiet --disable-pip-version-check "$BUILD/backend"
"$APP/venv/bin/pip" install --quiet --disable-pip-version-check --no-deps --force-reinstall "$BUILD/backend"
rm -rf "$APP/demo"
cp -r "$SOURCE/examples/demo" "$APP/demo"
chmod -R u=rwX,go=rX "$APP/demo"

if [ ! -f "$HOME_DIR/.ssh/config" ]; then
  # Trust a host the first time it is seen, and refuse if its key changes later.
  printf 'Host *\n  StrictHostKeyChecking accept-new\n' >"$HOME_DIR/.ssh/config"
  chown runsheet:runsheet "$HOME_DIR/.ssh/config"
fi
if [ ! -f /etc/runsheet.env ]; then
  cat >/etc/runsheet.env <<'ENV'
# Runsheet settings. After a change: systemctl restart runsheet
RUNSHEET_HOST=0.0.0.0
RUNSHEET_PORT=8080
# How many playbooks may run at the same time
RUNSHEET_MAX_JOBS=4
# How long a login lasts
RUNSHEET_SESSION_DAYS=7
ENV
  chmod 640 /etc/runsheet.env
fi

as_runsheet() {
  (cd "$HOME_DIR" && runuser -u runsheet -- env HOME="$HOME_DIR" RUNSHEET_DATA="$HOME_DIR/data" "$APP/venv/bin/runsheet" "$@")
}
PASSWORD=
if [ ! -f "$HOME_DIR/data/runsheet.db" ]; then
  say "Creating the admin account"
  PASSWORD=$("$PYTHON" -c 'import secrets; print(secrets.token_urlsafe(12))')
  as_runsheet set-password --username admin --stdin <<<"$PASSWORD"
  as_runsheet add-demo "$APP/demo"
fi

say "Starting the service"
install -m 644 "$SOURCE/deploy/runsheet.service" /etc/systemd/system/runsheet.service
systemctl daemon-reload
systemctl enable --quiet runsheet
systemctl restart runsheet

PORT=$(sed -n 's/^RUNSHEET_PORT=//p' /etc/runsheet.env)
PORT=${PORT:-8080}
for _ in $(seq 30); do
  if "$PYTHON" -c "import socket; socket.create_connection(('127.0.0.1', $PORT), 1)" 2>/dev/null; then
    say "Runsheet is running at http://$(hostname -I 2>/dev/null | awk '{print $1}'):$PORT"
    if [ -n "$PASSWORD" ]; then
      printf '    Username: admin\n    Password: %s\n\nChange the password in Settings. It is not stored anywhere else.\n' "$PASSWORD"
    fi
    exit 0
  fi
  sleep 1
done
die "the service did not start. See: journalctl -u runsheet"
