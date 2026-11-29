#!/usr/bin/env bash
# Run a command inside the backend virtualenv from the backend directory.
#   scripts/ff.sh pytest -q
#   scripts/ff.sh alembic upgrade head
set -euo pipefail
VENV="${FLOWFORGE_VENV:-$HOME/.venvs/flowforge}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
source "$VENV/bin/activate"
cd "$ROOT/backend"
exec "$@"
