"""Authenticated, bounded persistence endpoints. Principal comes from middleware."""
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from personal_store import Conversation, DataError, Memory, Store, Task

router = APIRouter()
Kind = Literal["profile", "preference", "goal", "project", "person", "commitment", "other"]
Status = Literal["open", "completed", "cancelled"]
Priority = Literal["low", "normal", "high"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ConversationCreate(Input):
    title: str = Field(default="New conversation", min_length=1, max_length=96)


class ConversationPatch(Input):
    title: str | None = Field(default=None, min_length=1, max_length=96)
    archived: bool | None = None


class MemoryCreate(Input):
    kind: Kind
    text: str = Field(min_length=1, max_length=1000)
    pinned: bool = False


class MemoryPatch(Input):
    kind: Kind | None = None
    text: str | None = Field(default=None, min_length=1, max_length=1000)
    pinned: bool | None = None


class TaskCreate(Input):
    title: str = Field(min_length=1, max_length=240)
    notes: str | None = Field(default=None, max_length=1000)
    due_at: datetime | None = None
    due_text: str | None = Field(default=None, max_length=160)
    priority: Priority = "normal"

    @field_validator("due_at")
    @classmethod
    def timezone_required(cls, value):
        if value is not None and value.tzinfo is None:
            raise ValueError("An explicit timezone is required")
        return value.astimezone(timezone.utc) if value is not None else value


class TaskPatch(TaskCreate):
    title: str | None = Field(default=None, min_length=1, max_length=240)
    priority: Priority | None = None
    status: Status | None = None


def store(request: Request):
    return Store(getattr(request.state, "principal", None))


def invoke(operation):
    try:
        return operation()
    except DataError as error:
        raise HTTPException(error.status, detail=error.code) from None


def changes(value):
    # Nullable due/notes fields may be deliberately cleared; required fields may not.
    return {k: v for k, v in value.model_dump(exclude_unset=True).items()
            if v is not None or k in {"notes", "due_at", "due_text"}}


Limit = Query(default=50, ge=1, le=100)
Offset = Query(default=0, ge=0, le=10000)


@router.get("/conversations")
def conversations(limit: int = Limit, offset: int = Offset, archived: bool = False, db: Store = Depends(store)):
    return invoke(lambda: db.list(Conversation, limit=limit, offset=offset, archived=archived))


@router.post("/conversations", status_code=201)
def create_conversation(body: ConversationCreate, db: Store = Depends(store)):
    values = body.model_dump()
    values["title_custom"] = body.title != "New conversation"
    return invoke(lambda: db.create(Conversation, values))


@router.get("/conversations/{id}")
def conversation(id: UUID, db: Store = Depends(store)):
    return invoke(lambda: db.get(Conversation, str(id)))


@router.patch("/conversations/{id}")
def patch_conversation(id: UUID, body: ConversationPatch, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Conversation, str(id), changes(body)))


@router.delete("/conversations/{id}")
def archive_conversation(id: UUID, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Conversation, str(id), {"archived": True}))


@router.get("/conversations/{id}/messages")
def messages(id: UUID, limit: int = Limit, offset: int = Offset, newest_first: bool = False, db: Store = Depends(store)):
    return invoke(lambda: db.messages(str(id), limit, offset, newest_first))


@router.get("/brain/memories")
def memories(kind: Kind | None = None, limit: int = Limit, offset: int = Offset, db: Store = Depends(store)):
    return invoke(lambda: db.list(Memory, kind=kind, active=True, limit=limit, offset=offset))


@router.post("/brain/memories", status_code=201)
def create_memory(body: MemoryCreate, db: Store = Depends(store)):
    return invoke(lambda: db.create(Memory, body.model_dump()))


@router.patch("/brain/memories/{id}")
def patch_memory(id: UUID, body: MemoryPatch, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Memory, str(id), changes(body)))


@router.delete("/brain/memories/{id}")
def delete_memory(id: UUID, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Memory, str(id), {"active": False}))


@router.get("/tasks")
def tasks(status: Status | None = "open", limit: int = Limit, offset: int = Offset, db: Store = Depends(store)):
    return invoke(lambda: db.list(Task, status=status, limit=limit, offset=offset))


@router.post("/tasks", status_code=201)
def create_task(body: TaskCreate, db: Store = Depends(store)):
    return invoke(lambda: db.create(Task, body.model_dump()))


@router.get("/tasks/{id}")
def task(id: UUID, db: Store = Depends(store)):
    return invoke(lambda: db.get(Task, str(id)))


@router.patch("/tasks/{id}")
def patch_task(id: UUID, body: TaskPatch, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Task, str(id), changes(body)))


@router.post("/tasks/{id}/complete")
def complete_task(id: UUID, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Task, str(id), {"status": "completed"}))


@router.delete("/tasks/{id}")
def cancel_task(id: UUID, db: Store = Depends(store)):
    return invoke(lambda: db.patch(Task, str(id), {"status": "cancelled"}))
