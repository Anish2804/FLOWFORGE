# Run from WSL/Linux at the repository root. See README.md for details.
FF := scripts/ff.sh

.PHONY: infra infra-down install migrate seed dev stop status test cov lint fmt frontend-install frontend-dev \
        frontend-test bench report compose-up compose-down

infra:            ## start dev PostgreSQL (5434) + Redis (6381)
	docker compose --env-file .env -f infrastructure/docker-compose.dev.yml up -d --wait
infra-down:
	docker compose -f infrastructure/docker-compose.dev.yml down

install:          ## create ~/.venvs/flowforge and install backend deps
	python3 -m venv $${FLOWFORGE_VENV:-$$HOME/.venvs/flowforge}
	$(FF) pip install -r requirements-dev.txt
migrate:          ## apply migrations to main and test databases
	scripts/migrate.sh
seed:             ## synthetic sample data + demo workflow
	$(FF) python -m app.cli generate-sample-data --rows 2000
	$(FF) python -m app.cli seed-demo

dev:              ## API + scheduler + 10 workers (background processes)
	scripts/stack.sh start 10
stop:
	scripts/stack.sh stop
status:
	scripts/stack.sh status

test:
	$(FF) python -m pytest -q
cov:
	$(FF) python -m pytest -q --cov=app --cov-report=term --cov-report=json:coverage.json --cov-fail-under=80
lint:
	$(FF) ruff check app tests benchmarks
	$(FF) ruff format --check app tests benchmarks
fmt:
	$(FF) ruff format app tests benchmarks

frontend-install:
	cd frontend && npm ci
frontend-dev:
	cd frontend && npm run dev
frontend-test:
	cd frontend && npx tsc -b && npm test && npm run build

bench:            ## all benchmarks on the benchmark stack configuration
	scripts/start_benchmark_stack.sh 10
	$(FF) python -m benchmarks.benchmark_workflow_size
	$(FF) python -m benchmarks.benchmark_workers --tasks 100 --seconds 1.0
	$(FF) python -m benchmarks.benchmark_sequential_parallel --workload io --tasks 20 --runs 10
	$(FF) python -m benchmarks.benchmark_sequential_parallel --workload cpu --tasks 20 --runs 10
	$(FF) python -m benchmarks.benchmark_reliability --workflows 5 --tasks 100 --kill-workers 2
	$(FF) python -m benchmarks.benchmark_recovery
	$(FF) python -m benchmarks.generate_benchmark_report
report:
	$(FF) python -m benchmarks.generate_benchmark_report

compose-up:       ## full stack in containers
	docker compose up -d --build --wait
compose-down:
	docker compose down
