"""Authenticated V3 integration fixture. Models/Maps are synthetic, always.

--live-weather uses a bounded real Open-Meteo call; otherwise weather is synthetic.
No personal secrets, .env loads, microphone access or billable provider calls.
"""
import asyncio
import json
import os
import secrets
import socket
import sys
from pathlib import Path
from types import SimpleNamespace as NS
import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
origin = sys.argv[1]
live = "--live-weather" in sys.argv[2:]
os.environ.update({"PYTHON_DOTENV_DISABLED": "1", "JARVIS_AUTH_SIGNING_KEY": secrets.token_urlsafe(48),
    "OPENAI_API_KEY": "synthetic-openai", "ELEVENLABS_API_KEY": "synthetic-elevenlabs",
    "JARVIS_TOOLS_ENABLED": "true", "JARVIS_MAPS_ENABLED": "true", "GOOGLE_MAPS_API_KEY": "synthetic-maps",
    "JARVIS_BROWSER_ORIGINS": origin})
import uvicorn
import auth
import llm
import main
from tools_v0 import maps, weather
from test_tools_v0 import forecast, places_payload, final_round, tool_round

state = {"model_requests": 0, "weather_requests": 0, "maps_requests": [], "live_weather": live}
original_weather = weather.WeatherAdapter.get


async def weather_get(self, location, units):
    state["weather_requests"] += 1
    return await original_weather(self, location, units)


async def maps_call(self, name, arguments):
    state["maps_requests"].append(name)
    if name == "search_places":
        return places_payload("Fixture Coffee 1 [0] and Fixture Coffee 2 [1] are synthetic test places.")
    if name == "compute_routes":
        if arguments["destination"]["place_id"] != "ChIJ_fixture_2":
            raise AssertionError("Route must resolve the verified second place")
        return {"routes": [{"distanceMeters": 900, "duration": "720s", "attribution": {"title": "Synthetic route", "url": "https://www.google.com/maps/dir/fixture"}}]}
    raise AssertionError("Unknown tool")


async def create(**options):
    state["model_requests"] += 1
    messages = options["input"]
    prompt = [m["content"] for m in messages if m.get("role") == "user"][-1]
    outputs = [json.loads(m["output"]) for m in messages if m.get("type") == "function_call_output"]
    if outputs:
        if any(not o["ok"] for o in outputs):
            return final_round("Location wasn't shared or the tool was unavailable. Please enter a city or address.")
        data = [o["data"] for o in outputs]
        if any(d["kind"] == "weather" for d in data):
            current = next(d for d in data if d["kind"] == "weather")
            return final_round(f"Weather retrieved: {current['current']['temperature']}{current['temperature_unit']} and {current['current']['conditions'].lower()}, from Open-Meteo.")
        if any(d["kind"] == "route" for d in data):
            return final_round("The verified second place is about 12 minutes away on foot. Google Maps walking estimates may omit pedestrian paths.")
        return final_round("Here are two synthetic coffee fixtures, with Google Maps source links.")
    if "weather" in prompt.lower():
        city = "State College, Pennsylvania, United States" if "State College" in prompt else None
        return tool_round([("get_weather", {"location": city, "use_device_location": city is None, "units": "metric"}, "weather_" + secrets.token_hex(4))])
    if "walk" in prompt.lower():
        refs = next(json.loads(m["content"].split(": ", 1)[1]) for m in messages if m.get("role") == "user" and m["content"].startswith("Previously verified place references"))
        return tool_round([("compute_routes", {"origin": None, "use_device_location": True, "destination_ref": refs[1]["ref"], "travel_mode": "WALK"}, "route_" + secrets.token_hex(4))])
    if "coffee" in prompt.lower():
        return tool_round([("search_places", {"query": "coffee shops", "location": None, "use_device_location": True}, "places_" + secrets.token_hex(4))])
    return final_round("Four.")


weather.WeatherAdapter.get = weather_get
if not live:
    # Exercise the real adapter, parsing and HTTP bounds with synthetic HTTP.
    original_client = httpx.AsyncClient
    def weather_http(request):
        if request.url.host == "geocoding-api.open-meteo.com":
            return httpx.Response(200, json={"results": [{"name": "State College", "admin1": "Pennsylvania", "country": "United States", "latitude": 40.79, "longitude": -77.86}]})
        return httpx.Response(200, json=forecast())
    httpx.AsyncClient = lambda **kwargs: original_client(transport=httpx.MockTransport(weather_http), **kwargs)
maps.MapsAdapter.call = maps_call
llm._async_openai_client = NS(responses=NS(create=create))


@main.app.get("/fixture/state")
def fixture_state():
    return state


if __name__ == "__main__":
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        # Credential-bearing output goes only to the test parent's private pipe.
        print(json.dumps({"base": f"http://127.0.0.1:{listener.getsockname()[1]}", "proof": auth.issue_token("tools-fixture", "jarvis-enrollment", 600)}), flush=True)
        uvicorn.Server(uvicorn.Config(main.app, log_level="error", access_log=False)).run(sockets=[listener])
