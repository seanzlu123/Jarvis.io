# Render backend deployment

Use the canonical GitHub `main` for the first backend deployment. Creating the
service and deploying it are separate operator actions; this document does not
create resources.

## Initial Web Service settings

| Setting | Value |
| --- | --- |
| Service name | `jarvis-backend` |
| Runtime / language | Docker |
| Branch | `main` |
| Region | Virginia |
| Root directory | Blank (repository root) |
| Dockerfile path | `backend/Dockerfile` |
| Docker context | Repository root (`.`) |
| Health check path | `/health` |
| Instances | 1 |
| Uvicorn workers | 1 |
| Auto-Deploy | Off initially |
| Docker Command override | Blank; use the image's `CMD` |

The root context is required by the Dockerfile's `backend/` and `shared/` copies.
Keep one instance and one worker initially because session state, enrollment
replay protection, and quotas are process-local.

The image starts `main:app` on `0.0.0.0`, using `${PORT:-8000}`. Render supplies
`PORT`; **do not set it manually**. Local containers without it use `8000`.
The shell uses `exec` so Uvicorn receives shutdown signals directly.

## Initial environment

Set secrets privately in Render's environment settings. Do not commit populated
environment files or use secret build arguments in the Dockerfile.

| Variable | Initial configuration |
| --- | --- |
| `OPENAI_API_KEY` | Server-side provider secret |
| `ELEVENLABS_API_KEY` | Server-side provider secret |
| `JARVIS_AUTH_SIGNING_KEY` | New high-entropy server signing secret, at least 32 bytes |
| `JARVIS_PRIVATE_LOGIN_HASH` | Backend-only encoded verifier from the [private login helper](permanent-private-login.md); never the plaintext passphrase |
| `JARVIS_LLM_PROVIDER` | `openai` |
| `JARVIS_V2_OPENAI_MODEL` | `gpt-6-luna` |
| `ELEVENLABS_V2_TTS_MODEL` | `eleven_flash_v2_5` |
| `JARVIS_TOOLS_ENABLED` | `true` |
| `JARVIS_MAPS_ENABLED` | `false` |

Provider secrets stay server-side. Never place provider or signing secrets in
`EXPO_PUBLIC_*`; those values are embedded in the client. Only the public HTTPS
backend URL belongs in `EXPO_PUBLIC_API_BASE_URL`.

Use [permanent private login](permanent-private-login.md) for normal iPhone
authentication; retain the [private enrollment procedure](foundation-technical-notes.md#private-access-setup)
for operator recovery. Reusable local developer login is loopback-only
development tooling, not production authentication; the normal Docker entrypoint
does not activate it, including through developer-login environment variables.
For browser clients, also configure `JARVIS_BROWSER_ORIGINS` with the exact trusted
frontend origin(s), following the operator notes.

Maps remains disabled until `GOOGLE_MAPS_API_KEY` is intentionally configured and
Maps is deliberately enabled. Weather can be enabled independently. `/health`
proves process liveness, not provider credentials, model access, quota, or readiness
to serve a paid request.

## Validate before deploying

Run from the repository root with a working local Linux Docker engine:

```text
docker build --platform linux/amd64 --file backend/Dockerfile --tag jarvis-render-smoke .
```

Then, using the existing backend virtual environment:

```powershell
.\backend\.venv\Scripts\python.exe scripts/check-foundation-docker.py --image jarvis-render-smoke
```

On macOS/Linux, use `backend/.venv/bin/python` instead. The checker verifies the
real root build context, image file exclusions, `PORT=10000`, fallback `8000`,
anonymous health, protected HTTP routes, unauthenticated Voice V3, disabled
developer login, PID 1 startup, and graceful shutdown. It uses an ephemeral
signing key, supplies no provider credentials, makes no paid provider calls,
removes its test containers/probe image, and prints results without changing
tracked reports.

When Docker is unavailable, use `--host-only` for static configuration and host
ASGI authentication checks, or `--static-only` for configuration checks alone.
These modes do not validate a Linux image, port binding, or container shutdown.
Actual Linux Docker validation will occur during Render's own Docker build if
it has not already been completed locally. Do not install Docker just for this
preparation step.

After a later authorized deployment, verify `/health` and the authentication
boundaries at the service's HTTPS URL before enrolling a client. Provider or
physical voice acceptance is a separate check.

References: [Render Web Services](https://render.com/docs/web-services),
[Docker on Render](https://render.com/docs/docker), and
[deployment and shutdown behavior](https://render.com/docs/deploys).
