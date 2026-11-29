#!/usr/bin/env bash
# Apply migrations to the main and test databases.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$DIR/ff.sh" alembic upgrade head
if [ -n "${TEST_DATABASE_URL:-}" ] || grep -q '^TEST_DATABASE_URL=' "$DIR/../.env" 2>/dev/null; then
  TEST_URL="${TEST_DATABASE_URL:-$(grep '^TEST_DATABASE_URL=' "$DIR/../.env" | cut -d= -f2-)}"
  ALEMBIC_DATABASE_URL="$TEST_URL" "$DIR/ff.sh" alembic upgrade head
fi
