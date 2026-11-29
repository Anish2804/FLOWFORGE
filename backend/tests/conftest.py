"""Test fixtures. Tests run against a real PostgreSQL test database (TEST_DATABASE_URL), migrated
with Alembic once per session. Tables are truncated between tests."""

from __future__ import annotations

import os
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _load_test_url() -> str:
    url = os.environ.get("TEST_DATABASE_URL")
    if not url:
        env_file = BACKEND_DIR.parent / ".env"
        if env_file.exists():
            for line in env_file.read_text().splitlines():
                if line.startswith("TEST_DATABASE_URL="):
                    url = line.split("=", 1)[1].strip()
    if not url:
        url = "postgresql+psycopg://flowforge:change-me@localhost:5434/flowforge_test"
    return url


TEST_DB_URL = _load_test_url()
_DATA_ROOT = Path(tempfile.mkdtemp(prefix="flowforge-test-"))
# Must be set before any app module reads settings.
os.environ["DATABASE_URL"] = TEST_DB_URL
for _k, _v in {
    "FAULT_INJECTION_ENABLED": "true",
    "LOG_LEVEL": "WARNING",
    "INPUT_DIR": str(_DATA_ROOT / "input"),
    "OUTPUT_DIR": str(_DATA_ROOT / "output"),
    "ARTIFACTS_DIR": str(_DATA_ROOT / "artifacts"),
    "RETRY_BACKOFF_BASE_SECONDS": "0.05",
    "RETRY_BACKOFF_MAX_SECONDS": "0.2",
    "HEARTBEAT_SECONDS": "0.3",
    "LEASE_SECONDS": "3",
    "DISPATCH_GRACE_SECONDS": "0",
    "MAX_DELAY_SECONDS": "60",
    # isolated Redis database for tests
    "CELERY_BROKER_URL": os.environ.get("TEST_CELERY_BROKER_URL", "redis://localhost:6381/1"),
}.items():
    os.environ[_k] = _v
for _d in ("input", "output", "artifacts"):
    (_DATA_ROOT / _d).mkdir(parents=True, exist_ok=True)

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.database.session import get_engine, get_sessionmaker  # noqa: E402
from app.engine.dispatch import RecordingDispatcher, ThreadDispatcher  # noqa: E402
from app.models import Base  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def _migrated_db() -> None:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    os.environ["ALEMBIC_DATABASE_URL"] = TEST_DB_URL
    command.upgrade(cfg, "head")


@pytest.fixture(autouse=True)
def _clean_tables(_migrated_db: None, tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    yield
    tables = ", ".join(t.name for t in reversed(Base.metadata.sorted_tables))
    with get_engine().begin() as conn:
        conn.execute(text(f"TRUNCATE {tables} CASCADE"))


@pytest.fixture
def db() -> Iterator[Session]:
    session = get_sessionmaker()()
    try:
        yield session
    finally:
        session.rollback()
        session.close()


@pytest.fixture(scope="session")
def client() -> Iterator[TestClient]:
    from app.main import app

    with TestClient(app) as c:
        yield c


@pytest.fixture
def settings():  # type: ignore[no-untyped-def]
    return get_settings()


@pytest.fixture
def thread_dispatcher(client: TestClient) -> Iterator[ThreadDispatcher]:
    """In-process dispatcher with 4 single-slot thread workers, wired into the API."""
    from app.main import app
    from app.workers.celery_app import get_dispatcher

    d = ThreadDispatcher(workers=4)
    app.dependency_overrides[get_dispatcher] = lambda: d
    try:
        yield d
    finally:
        app.dependency_overrides.pop(get_dispatcher, None)
        d.shutdown()


@pytest.fixture
def recording_dispatcher(client: TestClient) -> Iterator[RecordingDispatcher]:
    from app.main import app
    from app.workers.celery_app import get_dispatcher

    d = RecordingDispatcher()
    app.dependency_overrides[get_dispatcher] = lambda: d
    try:
        yield d
    finally:
        app.dependency_overrides.pop(get_dispatcher, None)


@pytest.fixture
def input_dir() -> Path:
    return get_settings().input_dir
