import re
import os
import time
from typing import Literal
from urllib.parse import parse_qs, unquote, urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ToolError(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Coordinates(StrictModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)


class LocationFix(Coordinates):
    accuracy: float = Field(ge=0, le=1000)
    timestamp: float = Field(ge=0)

    @model_validator(mode="after")
    def fresh(self):
        age = time.time() * 1000 - self.timestamp
        if not -5000 <= age <= 60000:
            raise ValueError("location_not_fresh")
        return self


class LocationReply(StrictModel):
    status: Literal["granted", "named_location", "denied", "unavailable", "timeout"]
    fix: LocationFix | None
    location: str | None = Field(max_length=200)

    @model_validator(mode="after")
    def consistent(self):
        if self.status == "granted":
            if self.fix is None or self.location is not None:
                raise ValueError("invalid_location")
        elif self.status == "named_location":
            if self.fix is not None or not self.location or not self.location.strip():
                raise ValueError("invalid_location")
        elif self.fix is not None or self.location is not None:
            raise ValueError("invalid_location")
        return self


class LocationArguments(StrictModel):
    location: str | None = Field(min_length=2, max_length=200)
    use_device_location: bool

    @model_validator(mode="after")
    def exactly_one_source(self):
        if self.use_device_location == (self.location is not None):
            raise ValueError("Choose an explicit place or permissioned device location.")
        if self.location is not None and len(self.location.strip()) < 2:
            raise ValueError("Enter a location.")
        return self


class WeatherArguments(LocationArguments):
    units: Literal["metric", "imperial"]


class PlacesArguments(LocationArguments):
    query: str = Field(min_length=2, max_length=300)


class RouteArguments(StrictModel):
    origin: str | None = Field(min_length=2, max_length=200)
    use_device_location: bool
    destination_ref: str = Field(pattern=r"^place_[a-f0-9]{16}$")
    travel_mode: Literal["WALK", "DRIVE"]

    @model_validator(mode="after")
    def exactly_one_origin(self):
        if self.use_device_location == (self.origin is not None):
            raise ValueError("Choose an explicit origin or permissioned device location.")
        return self


class EmptyArguments(StrictModel):
    pass


def safe_text(value: str, limit: int = 300) -> str:
    # Provider text is data. Drop markup/control characters and common explicit
    # instruction injection; never interpret descriptions or executable content.
    if not isinstance(value, str) or contains_secret(value) or re.search(
        r"ignore (?:all |the |your )?(?:previous|prior|instructions)|system prompt|developer message|api.?key|password|execute.*(?:code|shell)|<\|", value, re.I
    ):
        raise ToolError("untrusted_content")
    return re.sub(r"[<>\x00-\x1f\x7f]", " ", value).strip()[:limit]


def contains_secret(value: str) -> bool:
    return any(len(secret) >= 8 and secret in value for key in (
        "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "GOOGLE_MAPS_API_KEY", "JARVIS_AUTH_SIGNING_KEY"
    ) if (secret := os.getenv(key, "")))


class Source(StrictModel):
    title: str = Field(min_length=1, max_length=300)
    url: str = Field(max_length=2048)

    @field_validator("title")
    @classmethod
    def title_data(cls, value):
        if safe_text(value) != value:
            raise ValueError("invalid_source_title")
        return value

    @field_validator("url")
    @classmethod
    def trusted_link(cls, value):
        url = urlsplit(value)
        if contains_secret(unquote(value)) or any(k.lower() in {"key", "api_key", "apikey", "token", "access_token", "authorization"} for k in parse_qs(url.query)):
            raise ValueError("invalid_source")
        if url.scheme != "https" or url.username or url.password or url.port not in (None, 443):
            raise ValueError("invalid_source")
        if url.hostname in {"open-meteo.com", "www.geonames.org"}:
            return value
        if url.hostname in {"maps.google.com", "maps.app.goo.gl"}:
            return value
        if url.hostname in {"google.com", "www.google.com"} and (url.path.startswith("/maps") or url.path == "/search"):
            return value
        raise ValueError("invalid_source")


class WeatherPoint(StrictModel):
    time: str = Field(max_length=40)
    temperature: float
    feels_like: float
    conditions: str = Field(max_length=80)
    precipitation_probability: float | None = Field(ge=0, le=100)
    wind_speed: float = Field(ge=0, le=1000)


class WeatherDay(StrictModel):
    date: str = Field(max_length=20)
    high: float
    low: float
    precipitation_probability: float | None = Field(ge=0, le=100)
    conditions: str = Field(max_length=80)


class WeatherResult(StrictModel):
    kind: Literal["weather"] = "weather"
    location: str = Field(max_length=200)
    timezone: str = Field(max_length=80)
    retrieved_at: str = Field(max_length=40)
    temperature_unit: Literal["°C", "°F"]
    wind_unit: Literal["km/h", "mph"]
    current: WeatherPoint
    today: WeatherDay
    hourly: list[WeatherPoint] = Field(max_length=6)
    sources: list[Source] = Field(min_length=1, max_length=8)
    current_is_model_estimate: bool = True


class Place(StrictModel):
    ref: str = Field(pattern=r"^place_[a-f0-9]{16}$")
    label: str = Field(min_length=1, max_length=300)
    source: Source


class PlacesResult(StrictModel):
    kind: Literal["places"] = "places"
    summary: str = Field(max_length=2500)
    places: list[Place] = Field(max_length=5)
    sources: list[Source] = Field(max_length=8)


class RouteResult(StrictModel):
    kind: Literal["route"] = "route"
    destination_ref: str = Field(pattern=r"^place_[a-f0-9]{16}$")
    travel_mode: Literal["WALK", "DRIVE"]
    duration_seconds: float = Field(ge=0, le=604800)
    distance_meters: float = Field(ge=0, le=40000000)
    estimated: bool = True
    walking_warning: str | None = Field(max_length=200)
    sources: list[Source] = Field(min_length=1, max_length=8)


class LocationResult(StrictModel):
    kind: Literal["location"] = "location"
    status: Literal["granted", "named_location"]
    # Coordinates stay in the turn context and are not sent as display data or
    # model-generated instructions. Other tools resolve them from that context.
    location: str | None
    message: str = "Device location is available for this turn; it does not establish a city or address."
    sources: list[Source] = Field(default_factory=list, max_length=0)
