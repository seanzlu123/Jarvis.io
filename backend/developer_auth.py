"""Local passcode exchange. Only the verified loopback launcher enables it."""

import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import stat
import subprocess
import sys
import time
from collections import deque
from pathlib import Path
from threading import Lock

from fastapi import HTTPException

from auth import ACCESS_SECONDS, issue_token

REPOSITORY = Path(__file__).resolve().parents[1]
CONFIG_NAME = "developer.private.json"
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2**17, 8, 1
MAX_PASSCODE_BYTES = 1024
ATTEMPTS, WINDOW_SECONDS = 5, 60
LOCAL_ORIGINS = ("http://localhost:8081", "http://127.0.0.1:8081")
# This convenience credential belongs only to the explicitly enabled local
# launcher. Never import it into frontend code or permanent authentication.
LOCAL_DEVELOPMENT_PASSCODE = "Debate123812"
DEPLOYED_ENVIRONMENT_VARIABLES = (
    "RENDER", "RENDER_SERVICE_ID", "RENDER_INSTANCE_ID", "RENDER_EXTERNAL_HOSTNAME",
    "AWS_EXECUTION_ENV", "ECS_CONTAINER_METADATA_URI", "ECS_CONTAINER_METADATA_URI_V4",
    "KUBERNETES_SERVICE_HOST",
)


def local_developer_login_enabled() -> bool:
    return os.getenv("JARVIS_LOCAL_DEVELOPER_LOGIN") == "true" and not any(
        os.getenv(name) for name in DEPLOYED_ENVIRONMENT_VARIABLES
    )


class PrivateConfigurationError(ValueError):
    """Messages intentionally contain no supplied configuration values."""


def private_directory() -> Path:
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Jarvis"
    if sys.platform == "win32" and os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"]) / "JarvisPrivate"
    raise PrivateConfigurationError("Developer setup requires macOS or Windows local storage.")


def safe_path(path: Path) -> Path:
    path = path.absolute()
    # No symlinks/junctions into a checkout or synchronized private storage.
    if path.resolve() != path or path.is_relative_to(REPOSITORY):
        raise PrivateConfigurationError("Private storage must be outside the checkout without links.")
    if any("onedrive" in part.lower() or part.lower() in {"dropbox", "cloudstorage", "mobile documents"} for part in path.parts):
        raise PrivateConfigurationError("Private storage must not be in a synchronized directory.")
    return path


def windows_acl(path: Path, *, create: bool = False):
    # Use the user's SID (not localized account names). No path is interpolated
    # into PowerShell source and no credential contents are sent to subprocesses.
    setup = """
        $acl = New-Object System.Security.AccessControl.DirectorySecurity
        $acl.SetOwner($sid)
        $acl.SetAccessRuleProtection($true, $false)
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $env:JARVIS_PRIVATE_ACL_PATH -AclObject $acl
    """ if create else ""
    script = """
        $ErrorActionPreference = 'Stop'
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    """ + setup + """
        $acl = Get-Acl -LiteralPath $env:JARVIS_PRIVATE_ACL_PATH
        if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { exit 1 }
        $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
        $ownAllow = $false
        foreach ($rule in $rules) {
            if ($rule.AccessControlType -eq 'Allow') {
                if ($rule.IdentityReference.Value -ne $sid.Value) { exit 1 }
                $ownAllow = $true
            }
        }
        if (-not $ownAllow) { exit 1 }
        if ((Test-Path -LiteralPath $env:JARVIS_PRIVATE_ACL_PATH -PathType Container) -and -not $acl.AreAccessRulesProtected) { exit 1 }
    """
    try:
        subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
            env={**os.environ, "JARVIS_PRIVATE_ACL_PATH": str(path)},
            check=True, capture_output=True, timeout=15,
        )
    except (OSError, subprocess.SubprocessError):
        raise PrivateConfigurationError("Private Windows storage requires an owner-only ACL.") from None


def check_private(path: Path, *, directory: bool = False):
    safe_path(path)
    info = path.stat()
    if (directory and not stat.S_ISDIR(info.st_mode)) or (not directory and not stat.S_ISREG(info.st_mode)):
        raise PrivateConfigurationError("Private configuration must be a regular file in a private directory.")
    if sys.platform == "win32":
        windows_acl(path)
    elif info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PrivateConfigurationError("Private storage must be owned by you with directory 0700 / file 0600 permissions.")


def derive(passcode: str, salt: bytes) -> bytes:
    try:
        return hashlib.scrypt(
            passcode.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P,
            maxmem=256 * 1024 * 1024, dklen=32,
        )
    except ValueError:
        raise PrivateConfigurationError("Secure passphrase verification is unavailable in this Python environment.") from None


def validate_passcode(passcode: str):
    if not 12 <= len(passcode) or len(passcode.encode("utf-8")) > MAX_PASSCODE_BYTES:
        raise PrivateConfigurationError("Use a passphrase of at least 12 characters and at most 1024 UTF-8 bytes.")


def parse_config(raw: str) -> dict:
    try:
        value = json.loads(raw)
        if not isinstance(value, dict) or set(value) != {"version", "kdf", "salt", "digest", "principal", "signing_key"}:
            raise ValueError()
        if type(value["version"]) is not int or value["version"] != 1 or value["kdf"] != "scrypt-131072-8-1":
            raise ValueError()
        if not all(isinstance(value[k], str) for k in ("salt", "digest", "principal", "signing_key")):
            raise ValueError()
        if len(value["salt"]) != 32 or len(value["digest"]) != 64:
            raise ValueError()
        if len(bytes.fromhex(value["salt"])) != 16 or len(bytes.fromhex(value["digest"])) != 32:
            raise ValueError()
        if not value["principal"].startswith("local-developer-") or len(value["principal"]) != 48:
            raise ValueError()
        if not 32 <= len(value["signing_key"].encode()) <= 1024:
            raise ValueError()
        return value
    except (ValueError, TypeError, KeyError):
        raise PrivateConfigurationError("Invalid private developer configuration; repair it using setup.") from None


def read_private(path: Path) -> str:
    check_private(path)
    if path.stat().st_size > 8192:
        raise PrivateConfigurationError("Private configuration is too large.")
    return path.read_text(encoding="utf-8")


def initialize(passcode: str, key_file: Path | None = None) -> Path:
    validate_passcode(passcode)
    directory = safe_path(private_directory())
    destination = directory / CONFIG_NAME
    if destination.exists():
        raise PrivateConfigurationError("Developer setup already exists; refusing to overwrite it or its signing key.")
    # Reuse an operator's existing key, without modifying the source file.
    key = os.environ.get("JARVIS_AUTH_SIGNING_KEY", "")
    if key_file is not None:
        try:
            existing = json.loads(read_private(safe_path(key_file)))
            imported = existing["JARVIS_AUTH_SIGNING_KEY"]
            if not isinstance(imported, str) or (key and not hmac.compare_digest(key.encode(), imported.encode())):
                raise ValueError()
            key = imported
        except (ValueError, TypeError, KeyError):
            raise PrivateConfigurationError("Existing signing key file is invalid or conflicts with the process key.") from None
    if key and not 32 <= len(key.encode()) <= 1024:
        raise PrivateConfigurationError("Existing process signing key is invalid; it was not changed.")
    salt = secrets.token_bytes(16)
    digest = derive(passcode, salt)
    configuration = {
        "version": 1, "kdf": "scrypt-131072-8-1", "salt": salt.hex(),
        "digest": digest.hex(), "principal": "local-developer-" + secrets.token_hex(16),
        "signing_key": key or secrets.token_urlsafe(48),
    }
    if not directory.exists():
        directory.mkdir(mode=0o700, parents=True)
        if sys.platform == "win32":
            windows_acl(directory, create=True)
    check_private(directory, directory=True)
    descriptor = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as file:
        json.dump(configuration, file)
    check_private(destination)
    return destination


def load_config() -> dict:
    directory = safe_path(private_directory())
    check_private(directory, directory=True)
    return parse_config(read_private(directory / CONFIG_NAME))


def fixed_code_configuration(existing_signing_key: str) -> dict:
    """In-memory verifier only; never generate, rotate or persist a signing key."""
    if not local_developer_login_enabled():
        raise PrivateConfigurationError("Enable JARVIS_LOCAL_DEVELOPER_LOGIN=true for local sign in.")
    if not 32 <= len(existing_signing_key.encode()) <= 1024:
        raise PrivateConfigurationError("An existing local signing key or private developer setup is required.")
    salt = secrets.token_bytes(16)
    return {
        "version": 1, "kdf": "scrypt-131072-8-1", "salt": salt.hex(),
        "digest": derive(LOCAL_DEVELOPMENT_PASSCODE, salt).hex(),
        "principal": "local-developer-" + hmac.new(existing_signing_key.encode(), b"jarvis-local-developer-principal-v1", "sha256").hexdigest()[:32],
        "signing_key": existing_signing_key,
    }


def loopback(address: str) -> bool:
    try:
        return ipaddress.ip_address(address).is_loopback
    except ValueError:
        return False


class DeveloperAccess:
    def __init__(self, configuration: dict, listener):
        self.configuration = configuration
        self.listener = listener
        self.attempts: deque[float] = deque()
        self.lock = Lock()

    def require_local(self, scope):
        if not local_developer_login_enabled():
            raise HTTPException(404, "Developer sign in is unavailable.")
        # The live socket is the evidence of binding, not a Host/Origin header
        # or the ASGI server tuple (which alone is not a listener attestation).
        try:
            bound = self.listener.getsockname()
        except OSError:
            raise HTTPException(404, "Developer sign in is unavailable.") from None
        client, server = scope.get("client"), scope.get("server")
        if not loopback(bound[0]) or not client or not loopback(client[0]) or not server or tuple(server) != tuple(bound[:2]):
            raise HTTPException(403, "Developer sign in requires a direct local connection.")
        headers = dict(scope["headers"])
        if any(name == b"forwarded" or name == b"via" or name.startswith(b"x-forwarded-") or name == b"x-real-ip" for name in headers):
            raise HTTPException(403, "Developer sign in does not support proxies.")
        # Additional DNS-rebinding/browser defenses. These never prove locality.
        host = headers.get(b"host", b"").decode("latin-1")
        if host not in {f"127.0.0.1:{bound[1]}", f"localhost:{bound[1]}", f"[::1]:{bound[1]}"}:
            raise HTTPException(403, "Developer sign in requires the local backend address.")
        origin = headers.get(b"origin", b"").decode("latin-1")
        if origin and origin not in LOCAL_ORIGINS:
            raise HTTPException(403, "Developer sign in requires a local browser.")

    def charge_attempt(self):
        with self.lock:
            now = time.monotonic()
            while self.attempts and self.attempts[0] <= now - WINDOW_SECONDS:
                self.attempts.popleft()
            if len(self.attempts) >= ATTEMPTS:
                raise HTTPException(429, "Please wait a minute before trying again.")
            self.attempts.append(now)

    def login(self, passcode: str) -> dict:
        if not local_developer_login_enabled():
            raise HTTPException(404, "Developer sign in is unavailable.")
        encoded = passcode.encode("utf-8")
        if len(encoded) > MAX_PASSCODE_BYTES:
            raise HTTPException(401, "Developer passcode could not be used.")
        if not hmac.compare_digest(encoded, LOCAL_DEVELOPMENT_PASSCODE.encode("utf-8")):
            # Preserve the existing private setup's chosen passphrase as well.
            try:
                candidate = derive(passcode, bytes.fromhex(self.configuration["salt"]))
            except PrivateConfigurationError:
                raise HTTPException(503, "Developer sign in is temporarily unavailable.") from None
            if not hmac.compare_digest(candidate, bytes.fromhex(self.configuration["digest"])):
                raise HTTPException(401, "Developer passcode could not be used.")
        principal = self.configuration["principal"]
        return {"access_token": issue_token(principal), "expires_in_seconds": ACCESS_SECONDS, "principal": principal}


def developer_access(scope) -> DeveloperAccess:
    access = getattr(scope["app"].state, "developer_access", None)
    if access is None:
        raise HTTPException(404, "Developer sign in is unavailable.")
    access.require_local(scope)
    return access
