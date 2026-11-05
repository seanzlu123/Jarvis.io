"""Read-only external tools and scoped personal actions owned by a verified turn."""
import asyncio
import json
import os
import re
import secrets
import time
from dataclasses import dataclass
from typing import Awaitable, Callable
from weakref import WeakKeyDictionary

from pydantic import BaseModel
from auth import charge

from . import maps
from .models import (
    Coordinates, EmptyArguments, LocationReply, LocationResult,
    Place, PlacesArguments, PlacesResult, RouteArguments, RouteResult, ToolError,
    WeatherArguments, WeatherResult, safe_text,
)
from .weather import WeatherAdapter

MAX_RESULT_BYTES = 16384
LOCATION_SECONDS = 30
TOOL_SECONDS = 45
_gates = WeakKeyDictionary()


def process_gate():
    loop = asyncio.get_running_loop()
    if loop not in _gates:
        _gates[loop] = asyncio.Semaphore(8)
    return _gates[loop]


@dataclass(frozen=True)
class ToolDefinition:
    name: str
    description: str
    inputs: type[BaseModel]
    outputs: type[BaseModel]
    permissions: tuple[str, ...]
    timeout: float
    adapter: str
    classification: str = "read"

    def advertised(self):
        return {"type": "function", "name": self.name, "description": self.description,
                "parameters": self.inputs.model_json_schema(), "strict": True}


DEFINITIONS = {
    "get_current_location": ToolDefinition(
        "get_current_location", "Request foreground device location ONLY when the user needs their current location. The client asks for approval or an explicit city. It does not establish a street address.",
        EmptyArguments, LocationResult, ("foreground_location",), 32, "device_context"),
    "get_weather": ToolDefinition(
        "get_weather", "Get current weather model estimates, today's forecast, and six forecast hours for an explicit city/country or user-approved device location. Never invent coordinates. Use metric or imperial units as requested.",
        WeatherArguments, WeatherResult, ("named_place_or_foreground_location",), TOOL_SECONDS, "open_meteo"),
    "search_places": ToolDefinition(
        "search_places", "Find real places using Google Maps. Supply an explicit search area or request approved device location for near-me searches. Returns structured place references for later route questions.",
        PlacesArguments, PlacesResult, ("named_place_or_foreground_location",), TOOL_SECONDS, "google_maps_mcp"),
    "compute_routes": ToolDefinition(
        "compute_routes", "Estimate walking or driving time from an explicit origin or approved device location to a previously returned destination_ref. Resolve first/second/etc. from the ordered structured references. Never invent a place ID or ref. No live traffic or navigation.",
        RouteArguments, RouteResult, ("named_place_or_foreground_location",), TOOL_SECONDS, "google_maps_mcp"),
}
from personal_tools import definitions as personal_definitions
DEFINITIONS.update(personal_definitions(ToolDefinition))


class ToolMemory:
    def __init__(self):
        self.places: list[dict] = []
        self.updated = 0.0
        self.weather = WeatherAdapter()

    def references(self):
        if time.monotonic() - self.updated > 600:
            self.places = []
        return [{"ordinal": i + 1, "ref": p["ref"], "label": p["label"]} for i, p in enumerate(self.places)]


class ToolContext:
    def __init__(self, principal: str, memory: ToolMemory,
                 emit: Callable[..., Awaitable[None]], request_location: Callable[[], Awaitable[LocationReply]], personal=None):
        self.principal = principal
        self.personal = personal
        self.memory = memory
        memory.references()  # Expire old references before making a turn copy.
        self.places = list(memory.places)
        self.emit = emit
        self.request_location = request_location
        self.location_task: asyncio.Task | None = None
        self.maps = maps.MapsAdapter()
        self.local_gate = asyncio.Semaphore(2)
        self.calls = 0
        self.closed = False
        self.metrics: list[dict] = []
        self.timings: list[dict] = []
        self.published_places: dict[tuple, list[dict]] = {}

    def relevance(self, text: str):
        # Cheap relevance hints only control advertised families; the model
        # chooses whether/when/how to call. No extra classification model/RPC.
        weather = bool(re.search(r"\b(?:weather|forecasts?|rain(?:y|ing)?|snow(?:y|ing)?|umbrellas?|temperatures?|temp|hot|cold|wind(?:y)?|sunny|sunshine|sunscreen|outdoors?|outside|humid(?:ity)?|precipitation|storms?|run)\b", text, re.I))
        places = bool(re.search(r"\b(?:nearby|near me|coffee|smoothies?|restaurants?|cafes?|café|shops?|places?|parks?|pharmacy)\b", text, re.I))
        route = bool(re.search(r"\b(?:walk(?:ing)?|driv(?:e|ing)|routes?|how (?:long|far)|travel)\b", text, re.I)) or (bool(self.places) and bool(re.search(r"\b(?:first|second|third|fourth|fifth|that|there|one)\b", text, re.I)))
        location = bool(re.search(r"\b(?:where am i|my (?:current )?location|current (?:location|position))\b", text, re.I))
        return weather, places, route, location

    def unavailable_notice(self, text: str) -> str:
        context = self.personal.context if self.personal else ""
        if os.getenv("JARVIS_TOOLS_ENABLED") != "true" or maps.configured():
            return context
        _, places, route, _ = self.relevance(text)
        if places or route:
            return context + "\nGoogle Maps place search and route estimates are not configured in this session. Explain that limitation for Maps requests; never invent businesses/routes or request GPS solely for an unavailable Maps capability. Weather and explicit current-location tools remain independent.\n"
        return context

    def available(self, text: str) -> list[str]:
        names = self.personal.available() if self.personal else []
        if os.getenv("JARVIS_TOOLS_ENABLED") != "true":
            return names
        weather, places, route, location = self.relevance(text)
        maps_enabled = maps.configured()
        if weather:
            names.append("get_weather")
        if maps_enabled and places:
            names.append("search_places")
        if maps_enabled and route:
            names.append("compute_routes")
        if weather or location or (maps_enabled and (places or route)):
            names.append("get_current_location")
        return names

    async def location(self, name: str | None, use_device: bool) -> str | Coordinates:
        if not use_device:
            if not name:
                raise ToolError("location_required")
            return safe_text(name, 200)
        if self.location_task is None:
            self.location_task = asyncio.create_task(self.request_location())
        reply = await self.location_task
        if reply.status == "named_location":
            return safe_text(reply.location, 200)
        if reply.status != "granted":
            raise ToolError("location_" + reply.status)
        # Recheck freshness at use, including a delayed composition call.
        reply.fix.fresh()
        return Coordinates(latitude=reply.fix.latitude, longitude=reply.fix.longitude)

    async def execute(self, name: str, raw: str, allowed: list[str]) -> dict:
        if self.closed or not self.principal:
            raise ToolError("unauthorized_tool_context")
        if name not in allowed or name not in DEFINITIONS:
            self.metrics.append({"name": "unknown_tool", "duration_ms": 0, "outcome": "tool_not_allowed"})
            return {"ok": False, "error": "tool_not_allowed"}
        tool = DEFINITIONS[name]
        if tool.adapter == "personal_store":
            if not self.personal:
                return {"ok": False, "error": "personal_action_not_allowed"}
            self.calls += 1
            started = time.monotonic()
            result = {"ok": False, "error": "personal_action_unavailable"}
            try:
                async with asyncio.timeout(tool.timeout):
                    result = await self.personal.execute(name, raw, self.emit, lambda: self.closed)
                return result
            except TimeoutError:
                result = {"ok": False, "error": "personal_action_timeout", "guidance": "The write outcome may be unknown. Read current records before retrying; cancelling delivery never undoes a committed write."}
                return result
            except asyncio.CancelledError:
                raise
            except Exception:
                return result
            finally:
                self.metrics.append({"name": name, "duration_ms": round((time.monotonic() - started) * 1000, 1), "outcome": "completed" if result.get("ok") else result["error"]})
        if tool.classification != "read":
            return {"ok": False, "error": "tool_not_allowed"}
        if len(raw.encode()) > 4096:
            return {"ok": False, "error": "arguments_too_large"}
        try:
            arguments = tool.inputs.model_validate(json.loads(raw))
        except (ValueError, TypeError):
            self.metrics.append({"name": name, "duration_ms": 0, "outcome": "invalid_arguments"})
            return {"ok": False, "error": "invalid_arguments"}
        started = time.monotonic()
        await self.emit("tool.status", name=name, phase="started", duration_ms=0)
        error = None
        result = None
        try:
            charge(self.principal)
            async with asyncio.timeout(tool.timeout):
                result = await self._run(name, arguments)
            result = tool.outputs.model_validate(result.model_dump())
            data = result.model_dump()
            if len(json.dumps(data, allow_nan=False).encode()) > MAX_RESULT_BYTES:
                raise ToolError("result_too_large")
            if not self.closed:
                if name == "search_places":
                    self.published_places[tuple(p["ref"] for p in self.places)] = list(self.places)
                await self.emit("tool.result", name=name, result=data)
            return {"ok": True, "data": data}
        except asyncio.CancelledError:
            error = "cancelled"
            raise
        except TimeoutError:
            error = "tool_timeout"
        except ToolError as failure:
            error = failure.code
        except Exception:
            error = "tool_unavailable"
        finally:
            duration = round((time.monotonic() - started) * 1000, 1)
            self.metrics.append({"name": name, "duration_ms": duration, "outcome": error or "completed"})
            if not self.closed and error != "cancelled":
                await self.emit("tool.status", name=name, phase="failed" if error else "completed", duration_ms=duration)
        return {"ok": False, "error": error, "guidance": "Do not invent unavailable results. Ask for an explicit city/origin if location was denied, unavailable, ambiguous or timed out."}

    async def _run(self, name: str, args):
        if name == "get_current_location":
            location = await self.location(None, True)
            return LocationResult(status="named_location" if isinstance(location, str) else "granted", location=location if isinstance(location, str) else None)
        if name == "get_weather":
            location = await self.location(args.location, args.use_device_location)
            return await self.provider(lambda: self.memory.weather.get(location, args.units))
        if name == "search_places":
            location = await self.location(args.location, args.use_device_location)
            query = safe_text(args.query, 300)
            parameters = {"text_query": query + (" in " + location if isinstance(location, str) else "")}
            if not isinstance(location, str):
                parameters["location_bias"] = {"circle": {"center": location.model_dump(), "radius_meters": 5000}}
            raw = await self.provider(lambda: self.maps.call(name, parameters))
            places = raw.get("places")
            if not isinstance(places, list) or len(places) > 20:
                raise ToolError("maps_response_invalid")
            retained = []
            for i, place in enumerate(places[:4]):
                provider_id, label, source, attribution_source = maps.place_data(place, i + 1)
                retained.append({"ref": "place_" + secrets.token_hex(8), "provider_id": provider_id, "label": label, "source": source, "attribution_source": attribution_source})
            try:
                summary = safe_text(raw.get("summary", ""), 2500)
            except ToolError:
                # A malicious summary cannot erase otherwise valid source links.
                summary = "Source links are available; the provider summary was omitted."
            sources = []
            for p in retained:
                for source in (p["source"], p["attribution_source"]):
                    if source not in sources: sources.append(source)
            result = PlacesResult(summary=summary, places=[Place(ref=p["ref"], label=p["label"], source=p["source"]) for p in retained], sources=sources)
            self.places = retained
            return result
        if name == "compute_routes":
            destination = next((p for p in self.places if p["ref"] == args.destination_ref), None)
            if destination is None:
                raise ToolError("unknown_place_reference")
            origin = await self.location(args.origin, args.use_device_location)
            waypoint = {"address": origin} if isinstance(origin, str) else {"lat_lng": origin.model_dump()}
            raw = await self.provider(lambda: self.maps.call(name, {"origin": waypoint, "destination": {"place_id": destination["provider_id"]}, "travel_mode": args.travel_mode}))
            duration, distance, source = maps.route_data(raw)
            sources = [source]
            for attributed in (destination["source"], destination["attribution_source"]):
                if attributed not in sources: sources.append(attributed)
            return RouteResult(destination_ref=args.destination_ref, travel_mode=args.travel_mode,
                duration_seconds=duration, distance_meters=distance,
                walking_warning="Walking routes are in beta and may omit clear sidewalks or pedestrian paths." if args.travel_mode == "WALK" else None,
                sources=sources)
        raise ToolError("tool_not_allowed")

    async def provider(self, operation):
        # Permission prompts do not occupy HTTP/MCP capacity. Provider work is
        # capped at two per turn and eight per process/event loop.
        async with self.local_gate:
            gate = process_gate()
            try:
                await asyncio.wait_for(gate.acquire(), 1)
            except TimeoutError:
                raise ToolError("tool_capacity") from None
            try:
                await self.emit("progress", stage="tool_execution_started", server_elapsed_ms=None)
                return await operation()
            finally:
                gate.release()

    def acknowledge_places(self, refs: list[str]):
        # Only controller-accepted display data advances follow-up references;
        # model/audio completion and cancellation do not imply UI acceptance.
        places = self.published_places.get(tuple(refs))
        if places is not None:
            self.memory.places = list(places)
            self.memory.updated = time.monotonic()

    async def timing(self, stage: str, round_index: int, duration_ms: float):
        self.timings.append({"stage": stage, "round": round_index + 1, "duration_ms": duration_ms})
        await self.emit("progress", stage=stage, tool_round=round_index + 1, server_elapsed_ms=None, provider_duration_ms=duration_ms)

    async def close(self):
        self.closed = True
        if self.location_task is not None:
            self.location_task.cancel()
            await asyncio.gather(self.location_task, return_exceptions=True)
            self.location_task = None
