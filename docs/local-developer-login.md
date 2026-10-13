# Reusable local developer login

Jarvis can exchange a reusable developer passphrase for its ordinary 30-minute
access token. Choose **Developer sign in**, enter your passphrase, and continue
to the existing Jarvis home. Re-enter the same passphrase after expiry or a
browser reload. Enrollment remains available under **Private access**.

## Authentication boundary

Previously, the operator issued a signed, single-use enrollment credential valid
for ten minutes. `/auth/enroll` consumed it and issued a 30-minute HS256 JWT.
Browsers kept that token in memory; native clients used SecureStore. HTTP and
voice authorization, quotas, work slots, and retained-audio ownership all used
the token's principal. Those behaviors remain in place.

The new `/auth/developer` exchange uses the same JWT issuer and verification.
There is no unauthenticated provider route, auth bypass, refresh token, or longer
access-token lifetime. A random, stable developer principal is saved per local
setup; entering the same passphrase on another computer does not share identity
or signing keys. Existing hosted enrollment cannot provide a reusable passphrase
without changing its single-use contract, so a small additional exchange is
necessary.

The normal `uvicorn main:app` and Docker entrypoint never enable developer login,
regardless of environment variables. Only `scripts/local_dev.py serve` attaches
the developer verifier after binding a live socket to **127.0.0.1**. It supports
native macOS and Windows, refuses recognized container/cloud environments, uses
one process, disables proxy-header trust and access logs, and accepts no host,
worker, reload, or proxy options. Every developer request checks the live
listener, the ASGI server address, and the actual peer address. Public peers,
missing/mismatched socket identity, wildcard listeners, proxy headers, unexpected
Host values, and nonlocal browser origins fail closed. Headers never prove that
a connection is local.

`GET /auth/capabilities` returns only an uncached support boolean. The browser
checks it only for an explicit loopback API URL; public/LAN backends and native
clients never offer developer login. Redirects are rejected for discovery and
credential exchanges. Discovery failure leaves private enrollment available.

Passphrases are hashed with a fresh 16-byte cryptographic salt using Python's
standard-library scrypt (`N=131072`, `r=8`, `p=1`, 32-byte result), then compared
with `hmac.compare_digest`. All developer attempts, including malformed and
successful ones, share a thread-safe five-attempt/60-second bucket, preventing
per-address limit evasion. Existing body bounds and concurrency controls remain
active. Validation errors omit submitted input; passphrases, hashes, tokens, and
keys are never logged. Browser tokens remain memory-only and passphrases are not
persisted. [Python's KDF documentation](https://docs.python.org/3/library/hashlib.html#hashlib.scrypt)
describes the primitive; the installed Uvicorn proxy middleware was also checked
to confirm that proxy trust must be disabled to preserve the peer address.

## Private storage and signing keys

Setup prints the destination **before** prompting. It asks twice using hidden
terminal input, so your passphrase does not enter command history. Use a long
passphrase (at least 12 characters, at most 1024 UTF-8 bytes). No passphrase
argument or environment variable is supported.

The only new private configuration is:

| Computer | File |
|---|---|
| macOS | `~/Library/Application Support/Jarvis/developer.private.json` |
| Windows | `%LOCALAPPDATA%\JarvisPrivate\developer.private.json` |

This file holds the version, fixed KDF identifier, salt, hash, random developer
principal, and backend signing key. It holds no plaintext passphrase or provider
keys. Setup refuses paths in the checkout or recognized synchronized directories,
and refuses linked/junction paths. macOS uses owner-only directory `0700` and
file `0600` permissions. Windows setup creates and checks an ACL granting only
the current user's SID, with inheritance disabled on the directory. Existing
files/directories with unsafe permissions are rejected. The Windows ACL uses
native PowerShell/.NET security APIs; it needs no new Python dependencies.
[Microsoft's ACL documentation](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls)
provides the related Windows permission terminology.

Setup reuses an existing `JARVIS_AUTH_SIGNING_KEY` from the backend environment,
or an operator JSON file supplied through `--key-file`. It never modifies the
source key file. If neither exists, your explicit setup command generates a new
**local** signing key. It always refuses to overwrite an existing developer
configuration. Starting with a conflicting backend signing key fails without
changing that key. Do not put signing keys or passphrases in frontend env files,
`EXPO_PUBLIC_*`, Git, OneDrive, or copied terminal output.

To change a forgotten passphrase, stop the server, privately back up the developer
configuration, then remove only `developer.private.json` and rerun setup. Preserve
the signing key by supplying the original operator key file or setting its value
privately in the backend process before setup. Leave the original operator key
untouched. Restoring the backup restores the old passphrase hash and principal.

## macOS: one-time setup

The inspected Mac checkout had no `backend/.env`, backend virtual environment,
or Jarvis private directory. Validation installed the locked backend dependencies
into the ignored `backend/.venv` using Python 3.12 and a temporary uv installation.
No personal passphrase, provider key, or private signing key was created.
The frontend's existing ignored `.env.local` was left unchanged.

If `uv` is not on your PATH, install it once (Homebrew):

```zsh
brew install uv
```

Then install the locked backend dependencies:

```zsh
cd ~/Documents/VSCode/Jarvis.io/backend
uv sync --frozen
```

Check for an existing environment before creating it:

```zsh
test -f .env && echo 'Existing backend environment: keep it' || cp .env.example .env
chmod 600 .env
open -e .env
```

In your private editor, fill in the provider credentials you need. For real GPT
text messages set `JARVIS_LLM_PROVIDER=openai` and your `OPENAI_API_KEY` in this
ignored **backend** file. Leave model settings unchanged. ElevenLabs settings
are needed for speech. Do not copy provider keys into the frontend's environment
or the developer passphrase field.

Choose your reusable passphrase:

```zsh
uv run python scripts/local_dev.py setup
```

If you already have a private operator signing-key JSON, reuse it instead:

```zsh
uv run python scripts/local_dev.py setup --key-file '/absolute/private/path/auth.private.json'
```

Run one setup command, not both. Existing configuration is never overwritten.

## Windows: one-time setup

Keep your existing ignored `backend\.env`, provider credentials, and private
operator signing key. Do not copy the Mac's private configuration or replace
existing Windows files. From PowerShell:

```powershell
Set-Location 'C:\Users\seanl\OneDrive\Documents\VS Code\Jarvis.io\backend'
uv sync --frozen
```

Your existing Windows signing-key file is
`%LOCALAPPDATA%\JarvisPrivate\auth.private.json`. Reuse it:

```powershell
$taskSigningKeyFile = Join-Path $env:LOCALAPPDATA 'JarvisPrivate\auth.private.json'
uv run python scripts/local_dev.py setup --key-file $taskSigningKeyFile
```

The signing-key file is only read; setup writes the new configuration under `%LOCALAPPDATA%\JarvisPrivate`,
outside the OneDrive checkout. The imported key file must have an owner-only
ACL. If the old key is already configured in the backend environment, omit the
`--key-file` option; setup reuses that key. Run setup without an existing key
only if you deliberately want a new local signing key:

```powershell
uv run python scripts/local_dev.py setup
```

Enter and confirm your chosen passphrase at the hidden prompts. You may choose
the same passphrase as on the Mac, but initialize each machine separately.

For GPT text requests, privately edit the existing `backend\.env` to select
`JARVIS_LLM_PROVIDER=openai` and configure `OPENAI_API_KEY` if needed. Leave model
settings as they are. Do not print keys or replace an existing environment file.

## Start today or tomorrow: two terminals

After setup, the same commands work every day. No enrollment generation is needed.

**Mac backend terminal:**

```zsh
cd ~/Documents/VSCode/Jarvis.io/backend
uv run python scripts/local_dev.py serve
```

**Mac frontend terminal:**

```zsh
cd ~/Documents/VSCode/Jarvis.io
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:8000 EXPO_PUBLIC_VOICE_ENGINE=v2 EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT=false npm run web -- --localhost --port 8081 --clear
```

**Windows backend terminal:**

```powershell
Set-Location 'C:\Users\seanl\OneDrive\Documents\VS Code\Jarvis.io\backend'
uv run python scripts/local_dev.py serve
```

**Windows frontend terminal:**

```powershell
Set-Location 'C:\Users\seanl\OneDrive\Documents\VS Code\Jarvis.io'
$env:EXPO_PUBLIC_API_BASE_URL = 'http://127.0.0.1:8000'
$env:EXPO_PUBLIC_VOICE_ENGINE = 'v2'
$env:EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT = 'false'
npm.cmd run web -- --localhost --port 8081 --clear
```

These frontend settings are public, process-only settings. They do not edit
your ignored environment files. Clearing Metro avoids reusing a cached API URL.
The launcher fixes browser origins to `http://localhost:8081` and
`http://127.0.0.1:8081`; keep the browser port at 8081. If backend port 8000 is
busy, use `serve --port 8002` and point the frontend URL at that same port.
If 8081 is busy, stop your own earlier Expo process rather than accepting an
automatic different browser port.

Open `http://localhost:8081`, choose **Developer sign in**, enter your reusable
passphrase, and press **Continue**. Send a short text such as “Reply with a brief
hello.” Seeing generated text confirms the authenticated model path works; a
health response alone does not. With `JARVIS_LLM_PROVIDER=openai`, typed messages
use the repository's existing OpenAI model configuration. No model was changed
by this feature. If speech is unconfigured, text may work while audio reports an
error; provider credentials still need local setup.

Press **Ctrl+C** in both terminals to stop. Tomorrow run the two start commands
again and enter the same passphrase. Neither Mac nor Windows localhost reaches
the other machine. This mode intentionally does not support physical phones,
LAN connections, reverse proxies, or the old AWS service. Use existing private
enrollment for those environments.

## Validation and limitations

From the root, run `npm test`, `npx tsc --noEmit`, and
`node scripts/check-developer-login-web.cjs`. From `backend`, run
`uv run python -m pytest -q`. The browser check makes separate clean local/public
Expo exports under ignored `dist/`, mocks auth only, checks login/errors/enrollment,
and asserts backend-only synthetic secret values never appear in JS bundles.
Backend tests include real Uvicorn socket login, forged/public peers, default
deployment disablement, throttling, expiry, existing authorization, principal
ownership, enrollment replay, configuration errors, permissions, and key reuse.

Rate limits/replay/work counters remain process-local and reset on restart.
Local login's launcher fixes one worker. A copied JWT remains usable until expiry;
logout does not revoke it server-side. Windows ACL commands have automated
contract/error tests but require a native Windows run to verify OS behavior.
No live GPT request was made during implementation because this Mac had no
provider configuration. Verify one after adding your own credentials.

A loopback listener cannot distinguish a direct local program from a deliberately
configured TCP tunnel or a local proxy that strips every identifying header.
Never expose this launcher through tunnels, public proxies, container port
forwarding, or hosting. Known proxy headers/cloud/container environments fail
closed, and normal deployment cannot turn it on through an environment variable.
Other processes running as your OS user can read owner-only files; protect the
account and local machine accordingly. This feature changes no AWS settings,
Docker entrypoint, deployed authentication, provider/model settings, or voice
architecture.
