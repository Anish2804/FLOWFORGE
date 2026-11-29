#!/usr/bin/env bash
# Run the complete benchmark suite on the local benchmark stack and regenerate docs/BENCHMARKS.md.
#   scripts/run_all_benchmarks.sh            (equivalent to `make bench`, plus a Locust run)
set -uo pipefail
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FF="$S/ff.sh"
status=0
run() { echo; echo "=== $*"; "$@" || status=1; }

"$S/start_benchmark_stack.sh" 10 | tail -1
run "$FF" python -m benchmarks.benchmark_workflow_size
run "$FF" python -m benchmarks.benchmark_workers --tasks 100 --seconds 1.0
run "$FF" python -m benchmarks.benchmark_sequential_parallel --workload io --tasks 20 --runs 10
run "$FF" python -m benchmarks.benchmark_sequential_parallel --workload cpu --tasks 20 --runs 10
run "$FF" python -m benchmarks.benchmark_reliability --workflows 5 --tasks 100 --kill-workers 2
run "$FF" python -m benchmarks.benchmark_recovery
if [ "${SKIP_LOCUST:-0}" != "1" ]; then
  run "$FF" locust -f benchmarks/locustfile.py --host http://localhost:8000 --headless -u 30 -r 5 -t 90s \
      --csv benchmarks/results/locust --only-summary
fi
run "$FF" python -m benchmarks.generate_benchmark_report
echo; echo "overall exit status: $status"
exit $status
