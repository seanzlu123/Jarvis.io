"""Small model-selected personal actions. Authorization uses the current turn only."""
import asyncio
import json
import re
from datetime import datetime, timezone
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from personal_api import Kind, Priority, Status
from personal_context import build_context
from personal_store import DataError, Memory, Store, Task, sensitive


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Remember(Arguments):
    kind: Kind
    text: str = Field(min_length=1, max_length=1000)


class CreateTask(Arguments):
    title: str = Field(min_length=1, max_length=240)
    notes: str | None = Field(max_length=1000)
    due_text: str | None = Field(max_length=160)
    priority: Priority


class UpdateTask(Arguments):
    id: UUID
    title: str | None = Field(max_length=240, min_length=1)
    notes: str | None = Field(max_length=1000)
    due_text: str | None = Field(max_length=160)
    priority: Priority | None
    status: Status | None


class Identify(Arguments):
    id: UUID


class UpdateMemory(Arguments):
    id: UUID
    kind: Kind | None
    text: str | None = Field(max_length=1000, min_length=1)
    pinned: bool | None


class ListTasks(Arguments):
    status: Status


class Empty(Arguments):
    pass


class Result(Arguments):
    ok: bool


SPECS = {
    "remember_memory": (Remember, "Save an explicit user-requested personal memory. Never infer memories; refuse credentials/secrets."),
    "update_memory": (UpdateMemory, "Edit an existing memory only on a clear current user request. Use its real id."),
    "remove_memory": (Identify, "Remove an existing memory only on a clear current user request. Use its real id."),
    "create_task": (CreateTask, "Save a user commitment/task when requested (including 'I need to...'). Preserve uncertain due_text verbatim; no invented timestamps or notifications."),
    "update_task": (UpdateTask, "Update an identified existing task on user request. Null fields leave values unchanged. Use list_tasks to resolve ambiguous matches; ask instead of guessing."),
    "complete_task": (Identify, "Mark an identified task completed when the user says it is done. Use a real id; ask if ambiguous."),
    "list_tasks": (ListTasks, "Read a bounded list of the authenticated user's tasks. Use ids to resolve requested changes."),
    "list_memories": (Empty, "Read a bounded list of explicit memories for requested recall or editing."),
}


def definitions(factory):
    return {name: factory(name, description, args, Result, ("authenticated_personal_data",), 4, "personal_store", "read" if name.startswith("list_") else "write")
            for name, (args, description) in SPECS.items()}


def explicit_remember(text):
    # Requests to recall/query past facts do not authorize a new write.
    return bool(re.search(r"(?:^|[.!?]\s+)(?:(?:please|can you|could you|jarvis)[, ]+)*(?:remember\s+(?:that\b|my\b|i\b|this\b)|don['’]?t forget\s+(?:that\b|i\b|my\b)|save\s+(?:this|that)\s+(?:as\s+)?(?:a\s+)?memory)", text, re.I))


def requested(text, action):
    prefix = r"(?:^|[.!?]\s+)(?:(?:please|can you|could you|jarvis)[, ]+)*"
    return bool(re.search(prefix + "(?:" + action + ")", text, re.I))


def completion_requested(text):
    return requested(text, r"i (?:have )?(?:finished|completed)\b|mark\b[^.!?\n]*\b(?:done|completed)\b|(?:update|change)\b[^.!?\n]*\btask\b[^.!?\n]*\b(?:done|completed)\b")


class PersonalTurn:
    def __init__(self, principal, cid, key, text, mode):
        self.store, self.cid, self.key = Store(principal), cid, key
        self.text, self.mode = text, mode
        self.message, self.prior_reply = self.store.accept(cid, key, text, mode)
        self.history = self.store.history(cid, key)
        self.context = build_context(self.store, text)
        self.calls = 0

    def available(self):
        names = ["list_tasks", "list_memories"]
        if explicit_remember(self.text):
            names.append("remember_memory")
        if requested(self.text, r"(?:update|change|edit|pin|unpin|correct)\b[^.!?\n]*\b(?:memor(?:y|ies)|remember|about me)\b"):
            names.append("update_memory")
        if requested(self.text, r"(?:(?:forget|remove|delete)\b[^.!?\n]*\b(?:memor(?:y|ies)|remember|about me)\b|forget\s+(?:that|my)\b)"):
            names.append("remove_memory")
        if re.search(r"(?:^|[.!?]\s+)(?:please\s+)?(?:i (?:need|have|want) to\b|(?:add|create)\b.*\b(?:tasks?|to[ -]?dos?|commitments?)\b|remind me\b)", self.text, re.I):
            names.append("create_task")
        if requested(self.text, r"(?:update|change|move|cancel|edit|reschedule|reopen)\b[^.!?\n]*\b(?:tasks?|commitments?)\b|mark\b[^.!?\n]*\b(?:cancelled|open)\b"):
            names.append("update_task")
        if completion_requested(self.text):
            names.append("complete_task")
        return names

    async def execute(self, name, raw, emit, closed):
        if name not in self.available() or len(raw.encode()) > 4096 or self.calls >= 6:
            return {"ok": False, "error": "personal_action_not_allowed"}
        self.calls += 1
        try:
            args = SPECS[name][0].model_validate_json(raw)
            if name.startswith("list_"):
                model = Task if name == "list_tasks" else Memory
                records = await asyncio.to_thread(self.store.list, model, limit=20, **({"status": args.status} if model is Task else {"active": True}))
                # Bound output independently of the provider continuation limit.
                while len(json.dumps(records)) > 12000:
                    records.pop()
                return {"ok": True, "data": records}
            if sensitive(self.text):
                raise DataError("secret_storage_refused", 400)
            values = {k: v for k, v in args.model_dump(mode="json").items() if v is not None}
            status = values.get("status")
            if name == "update_task" and status is not None:
                permitted = {"completed": completion_requested(self.text),
                    "cancelled": requested(self.text, r"cancel\b|mark\b[^.!?\n]*\bcancelled\b"),
                    "open": requested(self.text, r"reopen\b|(?:mark|update|change)\b[^.!?\n]*\bopen\b")}
                if not permitted[status]:
                    raise DataError("personal_action_not_allowed", 400)
            if name in {"create_task", "update_task"}:
                # Model cannot invent precise deadlines. Only preserve text that
                # is actually present in the current request, otherwise ask.
                due = values.get("due_text")
                if due and due.lower() not in self.text.lower():
                    raise DataError("due_text_not_explicit", 400)
                if due and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})", due):
                    values["due_at"] = datetime.fromisoformat(due.replace("Z", "+00:00")).astimezone(timezone.utc)
                elif due:
                    values["due_at"] = None
            # Database commit is short/bounded and atomic. Cancellation can end
            # delivery but never claims an already committed action was undone.
            result = await asyncio.to_thread(self.store.action, self.cid, self.key, name, values, self.message["id"])
            if not closed():
                await emit("personal.result", conversation_id=self.cid, turn_key=self.key,
                    action=name, record_id=result["id"], text=(result.get("text") or result.get("title") or "")[:240])
            return {"ok": True, "data": result}
        except (ValueError, TypeError):
            return {"ok": False, "error": "invalid_arguments"}
        except DataError as error:
            return {"ok": False, "error": error.code}

    async def complete(self, text):
        try:
            await asyncio.wait_for(asyncio.to_thread(self.store.complete, self.cid, self.key, text, self.mode), timeout=4)
            return True
        except (DataError, TimeoutError):
            return False
