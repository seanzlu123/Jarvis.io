"""Loopback test server: real auth/store/tools/V3; fake Responses boundary only.

Never deployed/imported by the app. No external provider or microphone calls.
"""
import json
import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace as NS
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ["PYTHON_DOTENV_DISABLED"] = "1"
os.environ["OPENAI_API_KEY"] = "non-secret-local-provider-fixture"
os.environ["ELEVENLABS_API_KEY"] = "non-secret-local-provider-fixture"
import llm


class Stream:
    def __init__(self, events): self.events = iter(events)
    def __aiter__(self): return self
    async def __anext__(self):
        try: return next(self.events)
        except StopIteration: raise StopAsyncIteration
    async def close(self): pass


def text(value):
    return Stream([NS(type="response.output_text.delta", delta=value), NS(type="response.completed")])


def call(name, arguments):
    cid = uuid4().hex
    item = dict(type="function_call", id="fc_" + cid, call_id=cid, name=name, arguments=json.dumps(arguments), status="completed")
    added = {**item, "arguments": "", "status": "in_progress"}
    return Stream([NS(type="response.output_item.added", output_index=0, item=NS(**added)),
        NS(type="response.function_call_arguments.done", output_index=0, item_id=item["id"], arguments=item["arguments"]),
        NS(type="response.output_item.done", output_index=0, item=NS(**item)), NS(type="response.completed")])


async def create(**options):
    inputs = options["input"]
    outputs = [i for i in inputs if i.get("type") == "function_call_output"]
    if outputs:
        result = json.loads(outputs[-1]["output"])
        if not result.get("ok"):
            return text("I couldn’t save that personal information.")
        row = result["data"]
        return text(("Saved: " + (row.get("text") or row.get("title", ""))) if isinstance(row, dict) else "Your tasks are available.")
    prompt = next(i["content"] for i in reversed(inputs) if i.get("role") == "user")
    tools = {t["name"] for t in options.get("tools", [])}
    if "remember_memory" in tools:
        value = re.sub(r"^(?:please )?(?:remember that|don't forget that)\s+", "", prompt, flags=re.I).strip()
        return call("remember_memory", {"kind": "profile", "text": value})
    if "create_task" in tools:
        value = re.sub(r"^I need to\s+", "", prompt, flags=re.I).rstrip(".")
        parts = re.split(r"\s+by\s+", value, maxsplit=1, flags=re.I)
        return call("create_task", {"title": parts[0][0].upper() + parts[0][1:], "notes": None, "due_text": parts[1] if len(parts) > 1 else None, "priority": "normal"})
    match = re.search(r"<personal_context_data>(.*?)</personal_context_data>", options.get("instructions", ""), re.S)
    context = json.loads(match[1]) if match else {"memories": [], "open_tasks": []}
    if "complete_task" in tools and context["open_tasks"]:
        return call("complete_task", {"id": context["open_tasks"][0]["id"]})
    if re.search(r"graduat|know about me", prompt, re.I):
        return text("What I know: " + "; ".join(m["text"] for m in context["memories"]) if context["memories"] else "I don’t have a graduation memory yet.")
    if re.search(r"do|tasks|plate|work|left", prompt, re.I):
        return text("Open commitments: " + "; ".join(t["title"] + (" — " + t["due_text"] if t["due_text"] else "") for t in context["open_tasks"]) if context["open_tasks"] else "No open commitments.")
    return text("A local provider fixture reply.")


llm._async_openai_client = NS(responses=NS(create=create))

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--local-login", action="store_true")
    args = parser.parse_args()
    if args.local_login:
        os.environ["JARVIS_LOCAL_DEVELOPER_LOGIN"] = "true"
        from scripts.local_dev import serve
        serve(args.port)
    else:
        import uvicorn
        import main
        uvicorn.run(main.app, host="127.0.0.1", port=args.port, access_log=False, proxy_headers=False)
