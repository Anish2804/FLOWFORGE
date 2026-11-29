"""Developer commands.

python -m app.cli generate-sample-data [--rows 2000]   # synthetic customers.csv in INPUT_DIR
python -m app.cli seed-demo                            # import the Customer Data Preparation Pipeline
python -m app.cli import-benchmarks                    # load recorded benchmarks/results/*.json
"""

from __future__ import annotations

import argparse
import csv
import json
import random
from datetime import date, timedelta
from pathlib import Path

from sqlalchemy import select

from app.core.config import get_settings
from app.database.session import session_scope
from app.models import Workflow
from app.schemas.workflow import WorkflowDefinition
from app.services.metrics import import_benchmark_results
from app.services.workflows import import_definition

SAMPLES = Path(__file__).resolve().parents[1] / "samples"
FIRST = [
    "ava",
    "liam",
    "noah",
    "emma",
    "olivia",
    "mason",
    "sophia",
    "lucas",
    "mia",
    "ethan",
    "isla",
    "arjun",
    "priya",
    "kenji",
    "yuki",
    "lena",
    "felix",
    "chloe",
    "omar",
    "zara",
    "mateo",
    "nora",
    "theo",
    "maya",
]
LAST = [
    "smith",
    "patel",
    "garcia",
    "nguyen",
    "kim",
    "muller",
    "dubois",
    "rossi",
    "tanaka",
    "brown",
    "silva",
    "kowalski",
    "jensen",
    "okafor",
    "haddad",
    "novak",
    "berg",
    "costa",
    "ivanova",
    "sato",
]
COUNTRIES = ["US", "CA", "UK", "DE", "FR", "IN", "AU", "JP"]


def generate_sample_data(rows: int, seed: int = 2026) -> Path:
    """Synthetic records only (no real personal data): ~5% duplicates differing by email case,
    ~4% missing ages, ~2% malformed emails, a few out-of-range ages and unknown countries."""
    rng = random.Random(seed)
    out = get_settings().input_dir / "customers.csv"
    out.parent.mkdir(parents=True, exist_ok=True)
    records = []
    for i in range(1, rows + 1):
        first, last = rng.choice(FIRST), rng.choice(LAST)
        email = f"{first}.{last}{i}@example.com"
        if rng.random() < 0.02:
            email = email.replace("@", "_at_")
        age: str = str(rng.randint(18, 90))
        r = rng.random()
        if r < 0.04:
            age = ""
        elif r < 0.05:
            age = str(rng.choice([7, 150]))
        country = rng.choice(COUNTRIES) if rng.random() > 0.01 else "ZZ"
        signup = date(2023, 1, 1) + timedelta(days=rng.randint(0, 1000))
        first_cased = first.upper() if rng.random() < 0.1 else first
        records.append(
            [i, first_cased, last, email, age, country.lower() if rng.random() < 0.1 else country, signup.isoformat()]
        )
    for rec in rng.sample(records, k=rows // 20):  # duplicates: same person, email in different case
        dup = list(rec)
        dup[0] = len(records) + 1
        dup[3] = str(dup[3]).upper()
        records.append(dup)
    with out.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["customer_id", "first_name", "last_name", "email", "age", "country", "signup_date"])
        w.writerows(records)
    return out


def seed_demo() -> str:
    definition = WorkflowDefinition.model_validate(json.loads((SAMPLES / "customer_data_preparation.json").read_text()))
    with session_scope() as s:
        existing = s.scalars(select(Workflow).where(Workflow.name == definition.name)).first()
        if existing:
            return f"exists: {existing.id}"
        wf = import_definition(s, definition)
        return f"created: {wf.id}"


def main() -> None:
    p = argparse.ArgumentParser(prog="python -m app.cli")
    sub = p.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("generate-sample-data")
    g.add_argument("--rows", type=int, default=2000)
    sub.add_parser("seed-demo")
    sub.add_parser("import-benchmarks")
    args = p.parse_args()
    if args.cmd == "generate-sample-data":
        print(generate_sample_data(args.rows))
    elif args.cmd == "import-benchmarks":
        with session_scope() as s:
            added, skipped = import_benchmark_results(s)
        print(f"imported {added} benchmark result file(s), skipped {skipped} already recorded")
    else:
        print(seed_demo())


if __name__ == "__main__":
    main()
