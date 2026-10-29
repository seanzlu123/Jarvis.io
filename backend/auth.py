"""Private testing credentials and process-local resource controls. No bypass mode."""

import asyncio
import os
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from uuid import uuid4
from threading import Lock

import jwt
from fastapi import HTTPException
from starlette.responses import JSONResponse

ISSUER = "jarvis-private"
ACCESS_SECONDS = 1800
DEVICE_SECONDS = 90 * 24 * 60 * 60
DEVICE_AUDIENCE = "jarvis-device"
MAX_BODY = 3 * 1024 * 1024
_used_enrollment: dict[str, float] = {}
_requests: dict[str, deque[float]] = defaultdict(deque)
_active: dict[str, int] = defaultdict(int)
_enrollment_lock = Lock()


def signing_key() -> str:
    key = os.getenv("JARVIS_AUTH_SIGNING_KEY", "")
    if len(key.encode()) < 32:
        raise HTTPException(503, "Private access is not configured.")
    return key


def issue_token(
    principal: str, audience: str = "jarvis", seconds: int = ACCESS_SECONDS
) -> str:
    now = int(time.time())
    return jwt.encode(
        {
            "sub": principal,
            "iss": ISSUER,
            "aud": audience,
            "iat": now,
            "exp": now + seconds,
            "jti": uuid4().hex,
        },
        signing_key(),
        algorithm="HS256",
    )


def verify(token: str, audience: str = "jarvis") -> dict:
    key = signing_key()
    try:
        claims = jwt.decode(
            token,
            key,
            algorithms=["HS256"],
            audience=audience,
            issuer=ISSUER,
            options={"require": ["sub", "exp", "iat", "jti", "aud", "iss"]},
        )
        if (
            not isinstance(claims["sub"], str)
            or not claims["sub"]
            or len(claims["sub"]) > 80
            or not isinstance(claims["jti"], str)
            or not 1 <= len(claims["jti"]) <= 128
            or type(claims["iat"]) is not int
            or type(claims["exp"]) is not int
            or claims["aud"] != audience
            or claims["iat"] < 0
            or claims["exp"] <= claims["iat"]
            or claims["exp"] - claims["iat"] > {
                "jarvis": ACCESS_SECONDS,
                "jarvis-enrollment": 600,
                DEVICE_AUDIENCE: DEVICE_SECONDS,
            }.get(audience, ACCESS_SECONDS)
        ):
            raise ValueError()
        return claims
    except (jwt.PyJWTError, ValueError):
        raise HTTPException(401, "Private access has expired or is invalid.") from None


def bearer(header: str) -> str:
    if not header.startswith("Bearer "):
        raise HTTPException(401, "Sign in to Jarvis private testing.")
    return header[7:]


def enroll(code: str):
    claims = verify(code, "jarvis-enrollment")
    now = time.time()
    # Enrollment endpoints run in worker threads; consume atomically.
    with _enrollment_lock:
        for nonce in list(_used_enrollment):
            if _used_enrollment[nonce] < now:
                del _used_enrollment[nonce]
        if claims["jti"] in _used_enrollment:
            raise HTTPException(401, "That enrollment code has already been used.")
        if len(_used_enrollment) >= 1000:
            raise HTTPException(429, "Enrollment is temporarily unavailable.")
        _used_enrollment[claims["jti"]] = claims["exp"]
    return {
        "access_token": issue_token(claims["sub"]),
        "expires_in_seconds": ACCESS_SECONDS,
        "principal": claims["sub"],
    }


def charge(principal: str, limit: int = 60):
    now = time.monotonic()
    # Bound principal cardinality; expired buckets are removed before admission.
    for key in list(_requests):
        if not _requests[key] or _requests[key][-1] < now - 60:
            del _requests[key]
    if principal not in _requests and len(_requests) >= 1000:
        raise HTTPException(429, "Service capacity is temporarily unavailable.")
    bucket = _requests[principal]
    while bucket and bucket[0] < now - 60:
        bucket.popleft()
    if len(bucket) >= limit:
        raise HTTPException(429, "Please wait before trying again.")
    bucket.append(now)


@asynccontextmanager
async def work_slot(principal: str, limit: int = 2):
    if sum(_active.values()) >= 32 or _active[principal] >= limit:
        raise HTTPException(429, "Another request is already running.")
    _active[principal] += 1
    try:
        yield
    finally:
        _active[principal] -= 1
        if not _active[principal]:
            del _active[principal]


def origins() -> list[str]:
    return [
        s.strip()
        for s in os.getenv(
            "JARVIS_BROWSER_ORIGINS", "http://localhost:8081,http://127.0.0.1:8081"
        ).split(",")
        if s.strip()
    ]


class PrivateAccessMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket":
            # Both protocols authenticate before accepting paid work. Browsers use
            # a credential-bearing first message, never a URL/subprotocol token.
            return await self.app(scope, receive, send)
        if (
            scope["type"] != "http"
            or scope["path"] == "/health"
            or scope["method"] == "OPTIONS"
        ):
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        try:
            origin = headers.get(b"origin", b"").decode()
            if origin and origin not in origins():
                raise HTTPException(403, "Browser origin is not allowed.")
            if scope["path"] == "/auth/capabilities" and scope["method"] == "GET":
                return await self.app(scope, receive, send)
            if scope["path"] == "/auth/developer":
                from developer_auth import developer_access

                access = developer_access(scope)
                signing_key()
                access.charge_attempt()
                limit = 4096
            elif scope["path"] == "/auth/enroll":
                signing_key()
                charge("enrollment:" + str(scope.get("client", ("unknown",))[0]), 10)
                limit = 4096
            elif scope["path"] in {"/auth/private-login", "/auth/refresh"}:
                signing_key()
                # Charge on the ASGI event loop, before parsing or expensive KDF
                # work. Existing cardinality/concurrency bounds still apply.
                login = scope["path"] == "/auth/private-login"
                client = scope.get("client") or ("unknown",)
                charge(("private-login:" if login else "refresh:") + str(client[0]), 5 if login else 60)
                limit = 4096
            else:
                signing_key()
                claims = verify(bearer(headers.get(b"authorization", b"").decode()))
                scope.setdefault("state", {})["principal"] = claims["sub"]
                charge(claims["sub"])
                limit = MAX_BODY
            # Read with a bound before any multipart parsing/provider work, even
            # when content-length is omitted or forged.
            body = bytearray()
            async with asyncio.timeout(15):
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    body.extend(message.get("body", b""))
                    if len(body) > limit:
                        raise HTTPException(413, "Request is too large.")
                    if not message.get("more_body", False):
                        break
            supplied = False

            async def bounded_receive():
                nonlocal supplied
                if not supplied:
                    supplied = True
                    return {
                        "type": "http.request",
                        "body": bytes(body),
                        "more_body": False,
                    }
                return await receive()

            async with work_slot(scope.get("state", {}).get("principal", "enrollment")):
                await self.app(scope, bounded_receive, send)
        except HTTPException as error:
            await JSONResponse({"detail": error.detail}, status_code=error.status_code)(
                scope, receive, send
            )
        except TimeoutError:
            await JSONResponse({"detail": "Request timed out."}, status_code=408)(
                scope, receive, send
            )


async def authenticate_socket(websocket) -> str:
    origin = websocket.headers.get("origin")
    if origin and origin not in origins():
        await websocket.close(code=1008)
        raise HTTPException(403, "Browser origin is not allowed.")
    signing_key()  # Fail closed before accepting, including diagnostic clients.
    await websocket.accept()
    try:
        async with asyncio.timeout(5):
            raw = await websocket.receive_text()
        if len(raw.encode("utf-8")) > 4096:
            raise ValueError()
        import json

        event = json.loads(raw)
        if (
            not isinstance(event, dict)
            or set(event) != {"type", "access_token"}
            or event["type"] != "authenticate"
            or not isinstance(event["access_token"], str)
        ):
            raise ValueError()
        claims = verify(event["access_token"])
        charge(claims["sub"])
        websocket.state.auth_expires = claims["exp"]
        return claims["sub"]
    except (HTTPException, ValueError, TypeError, KeyError, TimeoutError):
        await websocket.close(code=1008)
        raise HTTPException(401, "Private access is required.") from None
