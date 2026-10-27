"""Open-Meteo free endpoint: opt-in noncommercial prototyping only."""
import asyncio
import copy
import hashlib
import json
import secrets
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import httpx

from .models import Coordinates, Source, ToolError, WeatherDay, WeatherPoint, WeatherResult, safe_text
from .privacy import private_transport

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
CONDITIONS = {
    0: "Clear", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Depositing rime fog", 51: "Light drizzle", 53: "Drizzle", 55: "Dense drizzle",
    56: "Light freezing drizzle", 57: "Freezing drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain",
    66: "Light freezing rain", 67: "Freezing rain", 71: "Light snow", 73: "Snow", 75: "Heavy snow",
    77: "Snow grains", 80: "Light rain showers", 81: "Rain showers", 82: "Heavy rain showers",
    85: "Light snow showers", 86: "Snow showers", 95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with heavy hail",
}


async def bounded_json(client: httpx.AsyncClient, url: str, params: dict) -> dict:
    if url not in {FORECAST_URL, GEOCODE_URL}:
        raise ToolError("provider_not_allowed")
    try:
        async with asyncio.timeout(6):
            async with client.stream("GET", url, params=params) as response:
                response.raise_for_status()
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > 131072:
                        raise ToolError("result_too_large")
        data = json.loads(body)
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except (httpx.HTTPError, ValueError, TimeoutError):
        raise ToolError("weather_unavailable") from None


class WeatherAdapter:
    def __init__(self):
        # Cache only in this authenticated conversation; no global GPS history.
        self.cache: dict[tuple, tuple[float, WeatherResult]] = {}
        self.cache_salt = secrets.token_bytes(16)

    @private_transport
    async def get(self, location: str | Coordinates, units: str) -> WeatherResult:
        # Never retain raw device coordinates as conversation cache keys.
        area = location if isinstance(location, str) else hashlib.blake2b(
            repr((location.latitude, location.longitude)).encode(), key=self.cache_salt,
            digest_size=16,
        ).hexdigest()
        key = (area, units)
        now = time.monotonic()
        self.cache = {k: v for k, v in self.cache.items() if now - v[0] < 120}
        if key in self.cache:
            return copy.deepcopy(self.cache[key][1])
        async with httpx.AsyncClient(timeout=6, follow_redirects=False, trust_env=False) as client:
            name = "Your current area"
            geocoded = isinstance(location, str)
            if isinstance(location, str):
                parts = [p.strip().casefold() for p in location.split(",") if p.strip()]
                if not parts:
                    raise ToolError("location_not_found")
                # Let the verified provider apply its country/admin1 qualifier
                # before limiting results (including supported state aliases).
                geo = await bounded_json(client, GEOCODE_URL, {"name": ", ".join(parts[:2]), "count": 10, "language": "en", "format": "json"})
                results = geo.get("results", [])
                if not isinstance(results, list) or len(results) > 10 or not all(isinstance(p, dict) for p in results):
                    raise ToolError("weather_unavailable")
                exact = [p for p in results if str(p.get("name", "")).casefold().removesuffix(" city") == parts[0].removesuffix(" city")]
                if exact:
                    results = exact
                aliases = {"us": "united states", "usa": "united states", "uk": "united kingdom", "ny": "new york"}
                for part in parts[2:]:
                    wanted = aliases.get(part, part)
                    results = [p for p in results if wanted in {str(p.get(k, "")).casefold() for k in ("country", "country_code", "admin1", "admin2", "admin3", "admin4")}]
                if not results:
                    raise ToolError("location_not_found")
                if len(results) > 1:
                    # Do not silently select a similarly named city elsewhere.
                    raise ToolError("location_ambiguous")
                place = results[0]
                try:
                    location = Coordinates.model_validate({"latitude": place["latitude"], "longitude": place["longitude"]})
                    name = safe_text(", ".join(str(place[k]) for k in ("name", "admin1", "country") if place.get(k)), 200)
                except (ValueError, KeyError, TypeError):
                    raise ToolError("weather_unavailable") from None
            current_fields = "temperature_2m,apparent_temperature,weather_code,wind_speed_10m"
            data = await bounded_json(client, FORECAST_URL, {
                "latitude": location.latitude, "longitude": location.longitude,
                "current": current_fields, "hourly": current_fields + ",precipitation_probability",
                "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
                "forecast_days": 2, "timezone": "auto",
                "temperature_unit": "fahrenheit" if units == "imperial" else "celsius",
                "wind_speed_unit": "mph" if units == "imperial" else "kmh",
            })
        try:
            zone = ZoneInfo(data["timezone"])
            if data["current_units"]["temperature_2m"] != ("°F" if units == "imperial" else "°C") or data["current_units"]["wind_speed_10m"] != ("mp/h" if units == "imperial" else "km/h"):
                raise ValueError()
            def timestamp(value):
                return datetime.fromisoformat(value).replace(tzinfo=zone).isoformat()
            def conditions(code):
                if type(code) is not int or code not in CONDITIONS:
                    raise ValueError()
                return CONDITIONS[code]
            current = data["current"]
            current_time = timestamp(current["time"])
            current_point = WeatherPoint(
                time=current_time, temperature=current["temperature_2m"], feels_like=current["apparent_temperature"],
                conditions=conditions(current["weather_code"]), precipitation_probability=None, wind_speed=current["wind_speed_10m"],
            )
            hourly = data["hourly"]
            indexes = [i for i, t in enumerate(hourly["time"]) if datetime.fromisoformat(timestamp(t)) >= datetime.fromisoformat(current_time)][:6]
            points = [WeatherPoint(
                time=timestamp(hourly["time"][i]), temperature=hourly["temperature_2m"][i],
                feels_like=hourly["apparent_temperature"][i], conditions=conditions(hourly["weather_code"][i]),
                precipitation_probability=hourly["precipitation_probability"][i], wind_speed=hourly["wind_speed_10m"][i],
            ) for i in indexes]
            daily = data["daily"]
            date = current["time"][:10]
            index = daily["time"].index(date)
            result = WeatherResult(
                location=name, timezone=data["timezone"], retrieved_at=datetime.now(timezone.utc).isoformat(),
                temperature_unit="°F" if units == "imperial" else "°C", wind_unit="mph" if units == "imperial" else "km/h",
                current=current_point, today=WeatherDay(
                    date=date, high=daily["temperature_2m_max"][index], low=daily["temperature_2m_min"][index],
                    precipitation_probability=daily["precipitation_probability_max"][index], conditions=conditions(daily["weather_code"][index]),
                ), hourly=points, sources=[Source(title="Open-Meteo", url="https://open-meteo.com/")] + ([Source(title="GeoNames location data", url="https://www.geonames.org/")] if geocoded else []),
            )
            if not points:
                raise ValueError()
        except (ValueError, KeyError, TypeError, IndexError):
            raise ToolError("weather_unavailable") from None
        if len(self.cache) >= 8:
            self.cache.pop(next(iter(self.cache)))
        self.cache[key] = (time.monotonic(), result)
        return copy.deepcopy(result)
