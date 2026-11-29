#!/usr/bin/env bash
# Local process manager for FlowForge (WSL / Linux).
#
#   scripts/stack.sh start [WORKERS]   # API + scheduler + WORKERS independent Celery workers (default 10)
#   scripts/stack.sh workers N         # (re)start only the workers
#   scripts/stack.sh stop              # graceful stop (SIGTERM = Celery warm shutdown)
#   scripts/stack.sh status
#
# Each worker is a separate OS process (prefork pool, concurrency 1) with a unique identity
# FLOWFORGE_WORKER_ID=worker-NN and Celery node name worker-NN@<host>.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN="$ROOT/backend/.run"
FF="$ROOT/scripts/ff.sh"
mkdir -p "$RUN/logs"

# Every process of one running stack must share the same configuration, including processes
# restarted later (e.g. a killed worker). Overrides given when the stack is first started are
# saved to .run/stack.env and re-applied to later restarts until a full `stop`.
OVERRIDES="FAULT_INJECTION_ENABLED LEASE_SECONDS HEARTBEAT_SECONDS SWEEP_INTERVAL_SECONDS QUEUE_STALE_SECONDS \
DEFAULT_CONCURRENCY_LIMIT LOG_LEVEL RETRY_BACKOFF_BASE_SECONDS RETRY_BACKOFF_MAX_SECONDS"
any_running() { for f in "$RUN"/*.pid; do [ -e "$f" ] && kill -0 "$(cat "$f")" 2>/dev/null && return 0; done; return 1; }
if [ "${1:-}" = "start" ] && ! any_running; then
  : >"$RUN/stack.env"
  for v in $OVERRIDES; do [ -n "${!v:-}" ] && echo "$v=${!v}" >>"$RUN/stack.env"; done
fi
if [ -f "$RUN/stack.env" ]; then
  while IFS='=' read -r k val; do [ -n "$k" ] && [ -z "${!k:-}" ] && export "$k=$val"; done <"$RUN/stack.env"
fi

start_proc() {  # name, command...
  local name="$1"; shift
  if [ -f "$RUN/$name.pid" ] && kill -0 "$(cat "$RUN/$name.pid")" 2>/dev/null; then
    echo "$name already running (pid $(cat "$RUN/$name.pid"))"; return
  fi
  setsid nohup "$@" >"$RUN/logs/$name.log" 2>&1 < /dev/null &
  echo $! >"$RUN/$name.pid"
  echo "started $name (pid $!)"
}

stop_proc() {
  local pidfile="$1" name; name="$(basename "$pidfile" .pid)"
  local pid; pid="$(cat "$pidfile")"
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null
    for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$pid" 2>/dev/null && { echo "force killing $name"; kill -KILL "$pid"; }
    echo "stopped $name"
  fi
  rm -f "$pidfile"
}

start_workers() {
  local n="${1:-10}"
  for i in $(seq 1 "$n"); do
    local id; id=$(printf "worker-%02d" "$i")
    start_proc "$id" env FLOWFORGE_WORKER_ID="$id" "$FF" celery -A app.workers.celery_app:celery_app worker \
      --pool=prefork --concurrency=1 --hostname="$id@%h" --loglevel=INFO --without-gossip --without-mingle
  done
}

case "${1:-}" in
  start)
    start_proc api "$FF" uvicorn app.main:app --host 0.0.0.0 --port "${API_PORT:-8000}" --workers 2
    start_proc scheduler "$FF" python -m app.workers.scheduler
    start_workers "${2:-10}"
    ;;
  workers)
    for f in "$RUN"/worker-*.pid; do [ -e "$f" ] && stop_proc "$f"; done
    start_workers "${2:-10}"
    ;;
  stop)
    for f in "$RUN"/*.pid; do [ -e "$f" ] && stop_proc "$f"; done
    rm -f "$RUN/stack.env"
    ;;
  restart-api)
    [ -f "$RUN/api.pid" ] && stop_proc "$RUN/api.pid"
    start_proc api "$FF" uvicorn app.main:app --host 0.0.0.0 --port "${API_PORT:-8000}" --workers 2
    ;;
  status)
    for f in "$RUN"/*.pid; do
      [ -e "$f" ] || continue
      if kill -0 "$(cat "$f")" 2>/dev/null; then echo "$(basename "$f" .pid): running (pid $(cat "$f"))"
      else echo "$(basename "$f" .pid): dead"; fi
    done
    ;;
  *) echo "usage: $0 {start [N]|workers N|restart-api|stop|status}"; exit 1 ;;
esac
