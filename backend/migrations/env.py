"""Use the backend-only URL without interpolating or logging its credentials."""
from alembic import context
from personal_store import Base, engine

if context.is_offline_mode():
    raise RuntimeError("Use an online connection for Jarvis migrations")
def run(connection):
    context.configure(connection=connection, target_metadata=Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


supplied = context.config.attributes.get("connection")
if supplied is not None:
    run(supplied)
else:
    with engine(initialize=False).connect() as connection:
        run(connection)
