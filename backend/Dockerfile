FROM python:3.12-slim

WORKDIR /app

RUN pip install --no-cache-dir uv

COPY backend/pyproject.toml backend/uv.lock ./

RUN uv sync --frozen --no-dev --no-install-project

COPY backend/ ./
RUN chmod 0755 /app/scripts/render_predeploy.sh
COPY shared/voice-personas.json /shared/voice-personas.json

EXPOSE 8000

CMD ["/bin/sh", "-c", "exec /app/.venv/bin/uvicorn main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1 --no-access-log"]

