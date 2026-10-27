"""Optional official Google Maps Grounding Lite MCP, with lazy bounded sessions."""
import asyncio
import json
import os
import re
from datetime import timedelta

import httpx
from jsonschema import Draft202012Validator
from referencing import Registry
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

from .models import Source, ToolError
from .privacy import private_transport

MCP_URL = "https://mapstools.googleapis.com/mcp"
ALLOWED_TOOLS = frozenset({"search_places", "compute_routes"})
MAX_MCP_BYTES = 131072


class LimitedStream(httpx.AsyncByteStream):
    def __init__(self, stream):
        self.stream = stream

    async def __aiter__(self):
        count = 0
        async for chunk in self.stream:
            count += len(chunk)
            if count > MAX_MCP_BYTES:
                raise ToolError("result_too_large")
            yield chunk

    async def aclose(self):
        await self.stream.aclose()


class MapsTransport(httpx.AsyncBaseTransport):
    def __init__(self):
        self.transport = httpx.AsyncHTTPTransport(retries=0)

    async def handle_async_request(self, request):
        if str(request.url) != MCP_URL or request.method not in {"POST", "GET", "DELETE"}:
            raise ToolError("provider_not_allowed")
        response = await self.transport.handle_async_request(request)
        response.stream = LimitedStream(response.stream)
        return response

    async def aclose(self):
        await self.transport.aclose()


def configured() -> bool:
    return os.getenv("JARVIS_MAPS_ENABLED") == "true" and bool(os.getenv("GOOGLE_MAPS_API_KEY"))


ALIASES = {
    "text_query": "textQuery", "location_bias": "locationBias", "radius_meters": "radiusMeters",
    "travel_mode": "travelMode", "lat_lng": "latLng", "place_id": "placeId",
}


def normalize_arguments(arguments: dict, schema: dict) -> dict:
    """Google's descriptions use snake_case, while JSON examples use camelCase.

    Use tools/list's actual schema for the documented aliases, then validate.
    Remote schema references never trigger network resolution.
    """
    raw = json.dumps(schema)
    if len(raw) > 32768 or re.search(r'"\$(?:ref|dynamicRef|recursiveRef)"\s*:\s*"(?!#)', raw):
        raise ToolError("maps_schema_invalid")
    Draft202012Validator.check_schema(schema)
    def resolve(node):
        if "$ref" in node:
            target = schema
            for part in node["$ref"].split("/")[1:]:
                target = target[part]
            return target
        return node
    def convert(value, node):
        node = resolve(node)
        if not isinstance(value, dict):
            return value
        properties = node.get("properties", {})
        converted = {}
        for key, item in value.items():
            actual = key if key in properties else ALIASES.get(key, key)
            if actual not in properties:
                raise ToolError("maps_schema_invalid")
            converted[actual] = convert(item, properties[actual])
        return converted
    converted = convert(arguments, schema)
    Draft202012Validator(schema, registry=Registry()).validate(converted)
    return converted


class MapsAdapter:
    @private_transport
    async def call(self, name: str, arguments: dict) -> dict:
        if name not in ALLOWED_TOOLS:
            raise ToolError("tool_not_allowed")
        if not configured():
            raise ToolError("maps_not_configured")
        # No arbitrary endpoint/URL, environment proxy, automatic retry, remote
        # sampling, elicitation, or tool catalogue is delegated to the model.
        try:
            async with asyncio.timeout(10):
                async with httpx.AsyncClient(
                    headers={"X-Goog-Api-Key": os.environ["GOOGLE_MAPS_API_KEY"]},
                    timeout=5, transport=MapsTransport(), follow_redirects=False,
                    trust_env=False, limits=httpx.Limits(max_connections=2),
                ) as client:
                    async with streamable_http_client(MCP_URL, http_client=client) as (read, write, _):
                        async with ClientSession(read, write, read_timeout_seconds=timedelta(seconds=5)) as session:
                            await session.initialize()
                            tools = (await session.list_tools()).tools
                            if len(tools) > 20:
                                raise ToolError("maps_schema_invalid")
                            tool = next((t for t in tools if t.name == name), None)
                            if tool is None:
                                raise ToolError("tool_not_allowed")
                            supplied = normalize_arguments(arguments, tool.inputSchema)
                            result = await session.call_tool(name, supplied)
                            if result.isError:
                                raise ToolError("maps_unavailable")
                            data = result.structuredContent
                            if data is None:
                                text = [block.text for block in result.content if block.type == "text"]
                                if len(text) != 1 or len(text[0].encode()) > MAX_MCP_BYTES:
                                    raise ToolError("maps_response_invalid")
                                data = json.loads(text[0])
                            if not isinstance(data, dict) or len(json.dumps(data).encode()) > MAX_MCP_BYTES:
                                raise ToolError("maps_response_invalid")
                            return data
        except asyncio.CancelledError:
            raise
        except ToolError:
            raise
        except TimeoutError:
            raise ToolError("tool_timeout") from None
        except Exception:
            raise ToolError("maps_unavailable") from None


def field(value: dict, snake: str, camel: str):
    return value.get(camel, value.get(snake))


def place_data(raw: dict, ordinal: int) -> tuple[str, str, Source, Source]:
    place_id = raw.get("id")
    if not isinstance(place_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", place_id):
        raise ToolError("maps_response_invalid")
    links = field(raw, "google_maps_links", "googleMapsLinks")
    attribution = raw.get("attribution")
    if not isinstance(links, dict) or not isinstance(attribution, dict):
        raise ToolError("maps_response_invalid")
    # Keep the provider's place URL and attribution; never construct businesses
    # or routes from a model-invented Place ID.
    source = Source(title=attribution.get("title"), url=field(links, "place_url", "placeUrl"))
    attribution_source = Source(title=attribution.get("title"), url=attribution.get("url"))
    return place_id, source.title, source, attribution_source


def route_data(raw: dict):
    routes = raw.get("routes")
    if not isinstance(routes, list) or not 1 <= len(routes) <= 3:
        raise ToolError("route_not_found")
    route = routes[0]
    duration = route.get("duration")
    if not isinstance(duration, str) or not re.fullmatch(r"\d+(?:\.\d{1,9})?s", duration):
        raise ToolError("maps_response_invalid")
    attribution = route.get("attribution")
    if not isinstance(attribution, dict):
        raise ToolError("maps_response_invalid")
    source = Source(title=attribution.get("title"), url=attribution.get("url"))
    return float(duration[:-1]), field(route, "distance_meters", "distanceMeters"), source
