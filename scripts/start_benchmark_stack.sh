#!/usr/bin/env bash
# Restart the local stack with the configuration used for all published benchmarks.
#   scripts/start_benchmark_stack.sh [WORKERS]
set -euo pipefail
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$S/stack.sh" stop >/dev/null || true
export FAULT_INJECTION_ENABLED=true   # reliability benchmark injects controlled faults
export LEASE_SECONDS=10               # faster crash detection than the 30 s default
export HEARTBEAT_SECONDS=2
export SWEEP_INTERVAL_SECONDS=1
export QUEUE_STALE_SECONDS=30
"$S/stack.sh" start "${1:-10}"
echo "--- saved stack configuration"; cat "$S/../backend/.run/stack.env"
for _ in $(seq 1 30); do
  n=$(curl -s localhost:8000/api/v1/workers | python3 -c "import json,sys; print(sum(w['status']=='ONLINE' for w in json.load(sys.stdin)))" 2>/dev/null || echo 0)
  [ "$n" -ge "${1:-10}" ] && { echo "online workers: $n"; exit 0; }
  sleep 1
done
echo "workers did not come online"; exit 1
