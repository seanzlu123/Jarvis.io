"""Hosted private passphrase verification. Never persists or logs credentials."""

import base64
import binascii
import hashlib
import hmac
import os
import secrets

from fastapi import HTTPException

from auth import ACCESS_SECONDS, DEVICE_AUDIENCE, DEVICE_SECONDS, issue_token, verify

ITERATIONS = 600_000
MAX_ITERATIONS = 2_000_000
MAX_PASSPHRASE_BYTES = 1024
PRIVATE_PRINCIPAL = "private-user"


def create_verifier(passphrase: str) -> str:
    encoded = passphrase.encode("utf-8")
    if len(passphrase) < 12 or not passphrase.strip() or len(encoded) > MAX_PASSPHRASE_BYTES:
        raise ValueError("Use at least 12 characters and at most 1024 UTF-8 bytes.")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", encoded, salt, ITERATIONS, dklen=32)
    return "$".join(("pbkdf2_sha256", str(ITERATIONS),
                     base64.b64encode(salt).decode("ascii"),
                     base64.b64encode(digest).decode("ascii")))


def parse_verifier(raw: str) -> tuple[int, bytes, bytes]:
    try:
        if len(raw) > 256:
            raise ValueError()
        scheme, count, salt64, digest64 = raw.split("$")
        iterations = int(count)
        salt = base64.b64decode(salt64, validate=True)
        digest = base64.b64decode(digest64, validate=True)
        if (scheme != "pbkdf2_sha256" or str(iterations) != count
                or not ITERATIONS <= iterations <= MAX_ITERATIONS
                or len(salt) != 16 or len(digest) != 32
                or base64.b64encode(salt).decode("ascii") != salt64
                or base64.b64encode(digest).decode("ascii") != digest64):
            raise ValueError()
        return iterations, salt, digest
    except (ValueError, TypeError, binascii.Error):
        raise ValueError("Invalid private login configuration.") from None


def access_reply(principal: str) -> dict:
    return {"access_token": issue_token(principal),
            "expires_in_seconds": ACCESS_SECONDS, "principal": principal}


def private_login(passphrase: str) -> dict:
    try:
        iterations, salt, expected = parse_verifier(os.getenv("JARVIS_PRIVATE_LOGIN_HASH", ""))
        candidate = hashlib.pbkdf2_hmac("sha256", passphrase.encode("utf-8"), salt,
                                        iterations, dklen=32)
    except (ValueError, UnicodeError):
        raise HTTPException(503, "Private sign in is unavailable.") from None
    if not hmac.compare_digest(candidate, expected):
        raise HTTPException(401, "Private access could not be verified.")
    return {**access_reply(PRIVATE_PRINCIPAL),
            "device_token": issue_token(PRIVATE_PRINCIPAL, DEVICE_AUDIENCE, DEVICE_SECONDS),
            "device_expires_in_seconds": DEVICE_SECONDS}


def refresh_access(device_token: str) -> dict:
    claims = verify(device_token, DEVICE_AUDIENCE)
    # The original device expiry is fixed. Refreshing access never extends it.
    return access_reply(claims["sub"])
