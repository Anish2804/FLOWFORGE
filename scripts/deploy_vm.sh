#!/usr/bin/env bash
# One-command FlowForge server setup for a fresh Ubuntu 22.04/24.04 VM (amd64 or arm64).
#
#   curl -fsSL https://raw.githubusercontent.com/Anish2804/FLOWFORGE/main/scripts/deploy_vm.sh | bash
#
# Installs Docker, opens ports 80/443 in the VM firewall, clones the repo, writes .env.prod with random
# secrets (kept on the server only), starts the published images, seeds demo executions and prints the
# public URL. Safe to re-run: it updates the code and images and keeps existing secrets and data.
#   DOMAIN=flowforge.example.com bash deploy_vm.sh     # use your own domain instead of <ip>.sslip.io
set -euo pipefail

REPO="${REPO:-https://github.com/Anish2804/FLOWFORGE.git}"
DIR="${DIR:-$HOME/FLOWFORGE}"
say() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }

say "Docker"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sudo sh
fi
sudo systemctl enable --now docker   # containers restart automatically after a reboot

say "Firewall (VM side) — the cloud provider's security list must also allow TCP 80 and 443"
if command -v iptables >/dev/null 2>&1 && ! sudo iptables -C INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT 2>/dev/null; then
  sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT
  if command -v netfilter-persistent >/dev/null 2>&1; then sudo netfilter-persistent save; fi
fi
if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -q "Status: active"; then
  sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
fi

say "Code"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone --depth 1 "$REPO" "$DIR"; fi
cd "$DIR"

say "Configuration (.env.prod, secrets stay on this server)"
if [ ! -f .env.prod ]; then
  IP="$(curl -fsS https://api.ipify.org)"
  SITE="${DOMAIN:-${IP//./-}.sslip.io}"
  rnd() { openssl rand -hex 24; }
  cat > .env.prod <<EOF
SITE_ADDRESS=$SITE
PUBLIC_URL=https://$SITE
DEMO_READ_ONLY=true
DEMO_ADMIN_TOKEN=$(rnd)
BASIC_AUTH_USER=
BASIC_AUTH_PASSWORD=
POSTGRES_USER=flowforge
POSTGRES_PASSWORD=$(rnd)
POSTGRES_DB=flowforge
FLOWFORGE_REGISTRY=ghcr.io/anish2804
FLOWFORGE_VERSION=latest
WORKER_REPLICAS=10
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=$(rnd)
EOF
  chmod 600 .env.prod
fi
SITE="$(grep '^SITE_ADDRESS=' .env.prod | cut -d= -f2)"

DC="sudo docker compose -f docker-compose.prod.yml --env-file .env.prod"
say "Images"
if ! $DC pull; then
  echo "Could not pull the images. Make the GitHub packages public (repo page -> Packages ->"
  echo "flowforge-backend / flowforge-frontend -> Package settings -> Change visibility -> Public),"
  echo "or run: echo <token-with-read:packages> | sudo docker login ghcr.io -u <github-user> --password-stdin"
  exit 1
fi

say "Start (waits until every service is healthy)"
$DC up -d --wait --wait-timeout 600 --remove-orphans

say "Demo executions"
$DC exec -T api python - < scripts/seed_demo_runs.py || echo "seeding skipped (see message above)"

say "Done"
echo "FlowForge is live at: https://$SITE"
echo "Health check URL for an uptime monitor: https://$SITE/healthz"
echo "Owner token (send as X-Demo-Admin-Token to change things): see DEMO_ADMIN_TOKEN in $DIR/.env.prod"
