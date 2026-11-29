FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY alembic.ini pyproject.toml ./
COPY migrations ./migrations
COPY app ./app
COPY samples ./samples
# Recorded evidence shown read-only in the Benchmark Center (never regenerated in the image).
COPY coverage.json ./coverage.json
COPY benchmarks/results ./benchmarks/results

RUN useradd --create-home --uid 10001 flowforge \
    && mkdir -p /app/data/input /app/data/output /app/data/artifacts \
    && chown -R flowforge:flowforge /app/data
USER flowforge

ENV INPUT_DIR=/app/data/input OUTPUT_DIR=/app/data/output ARTIFACTS_DIR=/app/data/artifacts
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2"]
