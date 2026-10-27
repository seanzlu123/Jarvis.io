"""Bounded public weather smoke plus offline orchestration measurements.

The model benchmark uses synthetic Responses events, never OpenAI/Maps calls.
No personal credentials or location are read. The city is an explicit test input.
"""
import argparse
import asyncio
import json
import os
import statistics
import sys
import time
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import assistant_service
import llm
from tools_v0.models import ToolError
from tools_v0.registry import ToolContext, ToolMemory
from tools_v0.weather import WeatherAdapter


class SyntheticStream:
    def __init__(self):
        self.events = iter([NS(type="response.output_text.delta", delta="Four."), NS(type="response.completed")])
    def __aiter__(self): return self
    async def __anext__(self):
        try: return next(self.events)
        except StopIteration: raise StopAsyncIteration
    async def close(self): pass


async def benchmark():
    previous_client = llm._async_openai_client
    previous_flag = os.environ.get("JARVIS_TOOLS_ENABLED")
    previous_key = os.environ.get("OPENAI_API_KEY")
    requests = []
    async def create(**options):
        requests.append(options)
        return SyntheticStream()
    async def forbidden(*args, **kwargs):
        raise AssertionError("No location, weather, or MCP work is allowed for this ordinary question.")
    values = {"original_path": [], "tools_enabled": []}
    memory = ToolMemory()
    try:
        os.environ["JARVIS_TOOLS_ENABLED"] = "true"
        os.environ["OPENAI_API_KEY"] = "synthetic-offline-only"
        llm._async_openai_client = NS(responses=NS(create=create))
        for _ in range(50):
            for name in values:
                started = time.perf_counter()
                context = ToolContext("synthetic-benchmark", memory, forbidden, forbidden) if name == "tools_enabled" else None
                if context is not None:
                    context.maps.call = forbidden
                    context.memory.weather.get = forbidden
                result = "".join([part async for part in assistant_service.assistant_text(
                    [{"role": "user", "content": "What is two plus two?"}], "text", tool_context=context)])
                assert result == "Four."
                if context is not None: await context.close()
                values[name].append((time.perf_counter() - started) * 1000)
        assert len(requests) == 100 and all("tools" not in options for options in requests)
        return {"synthetic_model_only": True, "iterations_per_path": 50, "requests_per_turn": 1,
            "external_tool_requests": 0, "warm_median_ms": {k: round(statistics.median(v), 3) for k, v in values.items()},
            "warm_p95_ms": {k: round(sorted(v)[47], 3) for k, v in values.items()}}
    finally:
        llm._async_openai_client = previous_client
        if previous_flag is None: os.environ.pop("JARVIS_TOOLS_ENABLED", None)
        else: os.environ["JARVIS_TOOLS_ENABLED"] = previous_flag
        if previous_key is None: os.environ.pop("OPENAI_API_KEY", None)
        else: os.environ["OPENAI_API_KEY"] = previous_key


async def run(args):
    report = {"ordinary_question_offline": await benchmark()}
    if not args.offline:
        adapter = WeatherAdapter()
        started = time.perf_counter()
        result = await adapter.get(args.city, args.units)
        elapsed = (time.perf_counter() - started) * 1000
        cached = time.perf_counter()
        await adapter.get(args.city, args.units)
        report["live_weather"] = {"elapsed_ms": round(elapsed, 1), "cache_ms": round((time.perf_counter() - cached) * 1000, 3), "result": result.model_dump()}
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--city", default="State College, Pennsylvania, United States")
    parser.add_argument("--units", choices=["metric", "imperial"], default="metric")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    try: asyncio.run(run(args))
    except ToolError as error:
        print(json.dumps({"live_weather": False, "error": error.code}))
        raise SystemExit(1)
