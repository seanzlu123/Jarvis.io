#!/bin/sh
set -eu

exec /app/.venv/bin/alembic -c /app/alembic.ini upgrade head
