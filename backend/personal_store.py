"""Principal-scoped personal data. No provider/audio/auth material belongs here."""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, String, Text, UniqueConstraint, create_engine, event, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, Session


def now():
    return datetime.now(timezone.utc)


class DataError(Exception):
    def __init__(self, code="persistence_unavailable", status=503):
        self.code, self.status = code, status
        super().__init__(code)


class Base(DeclarativeBase):
    pass


class Owned:
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    principal: Mapped[str] = mapped_column(String(200), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Conversation(Owned, Base):
    __tablename__ = "conversations"
    title: Mapped[str] = mapped_column(String(96), default="New conversation")
    title_custom: Mapped[bool] = mapped_column(Boolean, default=False)
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    __table_args__ = (Index("ix_conversations_principal_updated", "principal", "updated_at"),)


class Message(Owned, Base):
    __tablename__ = "messages"
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id"), index=True)
    role: Mapped[str] = mapped_column(String(12))
    content: Mapped[str] = mapped_column(Text)
    mode: Mapped[str] = mapped_column(String(5))
    turn_key: Mapped[str] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(16), default="completed")
    __table_args__ = (UniqueConstraint("principal", "conversation_id", "turn_key", "role", name="uq_message_turn_role"),
        CheckConstraint("role IN ('user','assistant')", name="ck_message_role"),
        CheckConstraint("mode IN ('text','voice')", name="ck_message_mode"))


class Source:
    source_conversation_id: Mapped[str | None] = mapped_column(ForeignKey("conversations.id"), nullable=True)
    source_message_id: Mapped[str | None] = mapped_column(ForeignKey("messages.id"), nullable=True)


class Memory(Owned, Source, Base):
    __tablename__ = "memories"
    kind: Mapped[str] = mapped_column(String(16))
    text: Mapped[str] = mapped_column(Text)
    pinned: Mapped[bool] = mapped_column(Boolean, default=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    origin: Mapped[str] = mapped_column(String(8), default="explicit")
    __table_args__ = (CheckConstraint("kind IN ('profile','preference','goal','project','person','commitment','other')", name="ck_memory_kind"),
        CheckConstraint("origin = 'explicit'", name="ck_memory_explicit"),)


class Task(Owned, Source, Base):
    __tablename__ = "tasks"
    title: Mapped[str] = mapped_column(String(240))
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="open")
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    due_text: Mapped[str | None] = mapped_column(String(160), nullable=True)
    priority: Mapped[str] = mapped_column(String(8), default="normal")
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    __table_args__ = (CheckConstraint("status IN ('open','completed','cancelled')", name="ck_task_status"),
        CheckConstraint("priority IN ('low','normal','high')", name="ck_task_priority"),
        Index("ix_tasks_principal_status_due", "principal", "status", "due_at"))


class Action(Base):
    """Transactional write receipt makes repeated model calls/retries idempotent."""
    __tablename__ = "personal_actions"
    principal: Mapped[str] = mapped_column(String(200), primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    result: Mapped[str] = mapped_column(Text)


_engines = {}
_lock = threading.Lock()


def engine(*, initialize=True):
    raw = os.getenv("JARVIS_DATABASE_URL", "")
    if not raw:
        raise DataError()
    from developer_auth import DEPLOYED_ENVIRONMENT_VARIABLES
    if raw.startswith("sqlite") and any(os.getenv(k) for k in DEPLOYED_ENVIRONMENT_VARIABLES):
        raise DataError()
    with _lock:
        if raw in _engines:
            return _engines[raw]
        candidate = None
        try:
            url = make_url(raw)
            if url.drivername in {"postgres", "postgresql"}:
                url = url.set(drivername="postgresql+psycopg")
            sqlite = url.get_backend_name() == "sqlite"
            if sqlite:
                from developer_auth import DEPLOYED_ENVIRONMENT_VARIABLES
                if any(os.getenv(k) for k in DEPLOYED_ENVIRONMENT_VARIABLES):
                    raise DataError()
                if url.database != ":memory:":
                    target = Path(url.database or "").resolve()
                    if not Path(url.database or "").is_absolute() or target.is_relative_to(Path(__file__).resolve().parents[1]):
                        raise DataError()
                options = {"connect_args": {"check_same_thread": False, "timeout": 2}}
                if url.database == ":memory:":
                    from sqlalchemy.pool import StaticPool
                    options["poolclass"] = StaticPool
            elif url.get_backend_name() == "postgresql":
                options = {"connect_args": {"connect_timeout": 3, "options": "-c statement_timeout=3000 -c lock_timeout=2000"}, "pool_timeout": 3, "pool_size": 4, "max_overflow": 2, "pool_pre_ping": True}
            else:
                raise DataError()
            candidate = create_engine(url, echo=False, hide_parameters=True, **options)
            if sqlite:
                @event.listens_for(candidate, "connect")
                def sqlite_settings(connection, _):
                    connection.execute("PRAGMA foreign_keys=ON")
                    connection.execute("PRAGMA busy_timeout=2000")
                if initialize:
                    from alembic import command
                    from alembic.config import Config
                    config = Config(str(Path(__file__).with_name("alembic.ini")))
                    with candidate.begin() as connection:
                        config.attributes["connection"] = connection
                        command.upgrade(config, "head")
            # PostgreSQL schema is managed by Alembic, never by web startup.
            _engines[raw] = candidate
            return candidate
        except DataError:
            if candidate is not None:
                candidate.dispose()
            raise
        except Exception:
            if candidate is not None:
                candidate.dispose()
            raise DataError() from None


def reset_engines():
    with _lock:
        for item in _engines.values():
            item.dispose()
        _engines.clear()


# Conservative by design: credentials have no legitimate durable Brain use.
SECRET = re.compile(
    r"(?:\b(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|bearer|jwt|password|passphrase|passcode|private[ _-]?(?:login|key|code)|login[ _-]?code|enroll(?:ment)?[ _-]?(?:code|credentials?|token)|signing[ _-]?key|credit[ _-]?card|card[ _-]?number|cvv|cvc|security[ _-]?code)\b|"
    r"\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b|"
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^@\s/]+@|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:\d[ -]?){13,19}\b)", re.I)


def sensitive(value: str):
    from developer_auth import LOCAL_DEVELOPMENT_PASSCODE
    if LOCAL_DEVELOPMENT_PASSCODE in value or SECRET.search(value):
        return True
    # Never persist known configured server credentials even without a label.
    return any(len(v := os.getenv(k, "")) >= 8 and v in value for k in (
        "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "JARVIS_AUTH_SIGNING_KEY", "JARVIS_ENROLLMENT_CODE",
        "JARVIS_PRIVATE_LOGIN_HASH", "JARVIS_DATABASE_URL", "GOOGLE_API_KEY", "GOOGLE_MAPS_API_KEY", "GEMINI_API_KEY"))


def safe_record(values):
    if any(sensitive(v) for v in values.values() if isinstance(v, str)):
        raise DataError("secret_storage_refused", 400)


def public(row):
    return {column.name: (value.replace(tzinfo=value.tzinfo or timezone.utc).isoformat().replace("+00:00", "Z") if isinstance(value := getattr(row, column.name), datetime) else value)
            for column in row.__table__.columns if column.name not in {"principal", "title_custom"}}


class Store:
    def __init__(self, principal):
        if not principal or len(principal) > 200:
            raise DataError("unauthorized", 401)
        self.principal = principal

    @contextmanager
    def session(self):
        try:
            with Session(engine(), expire_on_commit=False) as session, session.begin():
                yield session
        except DataError:
            raise
        except SQLAlchemyError:
            raise DataError() from None

    def owned(self, session, model, id):
        row = session.scalar(select(model).where(model.id == str(id), model.principal == self.principal))
        if row is None:
            raise DataError("not_found", 404)
        return row

    def sources(self, session, values):
        cid, mid = values.get("source_conversation_id"), values.get("source_message_id")
        if cid:
            self.owned(session, Conversation, cid)
        if mid:
            message = self.owned(session, Message, mid)
            if cid and message.conversation_id != cid:
                raise DataError("not_found", 404)

    def list(self, model, *, limit=50, offset=0, **filters):
        if not 1 <= limit <= 100 or not 0 <= offset <= 10000:
            raise DataError("invalid_pagination", 400)
        with self.session() as session:
            query = select(model).where(model.principal == self.principal)
            for key, value in filters.items():
                if value is not None:
                    query = query.where(getattr(model, key) == value)
            return [public(r) for r in session.scalars(query.order_by(model.updated_at.desc(), model.id).offset(offset).limit(limit))]

    def get(self, model, id):
        with self.session() as session:
            return public(self.owned(session, model, id))

    def create(self, model, values):
        safe_record(values)
        with self.session() as session:
            self.sources(session, values)
            row = model(principal=self.principal, **values)
            session.add(row)
            session.flush()
            return public(row)

    def patch(self, model, id, values):
        safe_record(values)
        with self.session() as session:
            row = self.owned(session, model, id)
            self._patch(row, values)
            session.flush()
            return public(row)

    @staticmethod
    def _patch(row, values):
        for key, value in values.items():
            setattr(row, key, value)
        if isinstance(row, Conversation) and "title" in values:
            row.title_custom = True
        if isinstance(row, Task) and "status" in values:
            row.completed_at = (row.completed_at or now()) if values["status"] == "completed" else None
        row.updated_at = now()

    def messages(self, cid, limit=100, offset=0, newest_first=False):
        if not 1 <= limit <= 100 or not 0 <= offset <= 10000:
            raise DataError("invalid_pagination", 400)
        with self.session() as session:
            self.owned(session, Conversation, cid)
            order = (Message.created_at.desc(), Message.id.desc()) if newest_first else (Message.created_at, Message.id)
            rows = session.scalars(select(Message).where(Message.principal == self.principal, Message.conversation_id == cid)
                .order_by(*order).offset(offset).limit(limit))
            return [public(row) for row in rows]

    def history(self, cid, exclude_turn=None):
        with self.session() as session:
            self.owned(session, Conversation, cid)
            query = select(Message).where(Message.principal == self.principal, Message.conversation_id == cid)
            if exclude_turn:
                query = query.where(Message.turn_key != exclude_turn)
            rows = list(session.scalars(query.order_by(Message.created_at.desc(), Message.id.desc()).limit(12)))[::-1]
            result = [{"role": r.role, "content": r.content[:2000]} for r in rows]
            while sum(len(r["content"]) for r in result) > 12000:
                result.pop(0)
            return result

    def accept(self, cid, key, text, mode):
        # No raw credential is written even to the conversation transcript.
        content = "[Sensitive information omitted]" if sensitive(text) else text
        with self.session() as session:
            conv = self.owned(session, Conversation, cid)
            if conv.archived:
                raise DataError("not_found", 404)
            rows = list(session.scalars(select(Message).where(Message.principal == self.principal,
                Message.conversation_id == cid, Message.turn_key == key)))
            user = next((r for r in rows if r.role == "user"), None)
            if user and (user.content != content or user.mode != mode):
                raise DataError("turn_key_conflict", 409)
            if not user:
                first = session.scalar(select(Message.id).where(Message.principal == self.principal, Message.conversation_id == cid).limit(1)) is None
                user = Message(principal=self.principal, conversation_id=cid, role="user", content=content, mode=mode, turn_key=key)
                session.add(user)
                if first and not conv.title_custom:
                    conv.title = " ".join(content.split())[:96]
                conv.updated_at = now()
                session.flush()
            assistant = next((r.content for r in rows if r.role == "assistant"), None)
            return public(user), assistant

    def complete(self, cid, key, text, mode):
        content = "[Sensitive information omitted]" if sensitive(text) else text
        with self.session() as session:
            conv = self.owned(session, Conversation, cid)
            if conv.archived:
                return
            exists = session.scalar(select(Message.id).where(Message.principal == self.principal, Message.conversation_id == cid, Message.turn_key == key, Message.role == "assistant"))
            if not exists:
                session.add(Message(principal=self.principal, conversation_id=cid, role="assistant", content=content[:10000], mode=mode, turn_key=key))
                conv.updated_at = now()

    def action(self, cid, turn_key, name, values, source_message_id):
        safe_record(values)
        key = hashlib.sha256(json.dumps([cid, turn_key, name, values], sort_keys=True, default=str).encode()).hexdigest()
        try:
            with self.session() as session:
                self.owned(session, Conversation, cid)
                prior = session.get(Action, (self.principal, key))
                if prior:
                    return json.loads(prior.result)
                if name in {"remember_memory", "create_task"}:
                    model = Memory if name == "remember_memory" else Task
                    row = model(principal=self.principal, source_conversation_id=cid, source_message_id=source_message_id, **values)
                    self.sources(session, {"source_conversation_id": cid, "source_message_id": source_message_id})
                    session.add(row)
                else:
                    model = Memory if name in {"update_memory", "remove_memory"} else Task
                    changes = dict(values)
                    row = self.owned(session, model, changes.pop("id"))
                    if name == "remove_memory":
                        changes = {"active": False}
                    if name == "complete_task":
                        changes = {"status": "completed"}
                    self._patch(row, changes)
                session.flush()
                result = public(row)
                session.add(Action(principal=self.principal, key=key, result=json.dumps(result)))
                return result
        except DataError as error:
            if error.status != 503:
                raise
            # Concurrent duplicate writes resolve to the committed receipt.
            with self.session() as session:
                prior = session.get(Action, (self.principal, key))
                if prior:
                    return json.loads(prior.result)
            raise
