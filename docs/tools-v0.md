# Jarvis Tools V0

This is a local implementation at base checkpoint
`76092369dc2300c6ad37646928d7e42b1d3883d4`. It adds read-only weather,
permissioned device location, optional Google Maps place search and estimated
routes to the existing foundation. No cloud service was deployed and no personal
credentials were created or changed.

## Architecture and ownership

The inspected path was FoundationController → authenticated `/voice/v3` →
`assistant_text` → OpenAI Responses stream → the existing text/TTS delivery.
Both typed and spoken foundation turns already used that path. The ledger keeps
accepted input, generated text and completed delivery separate. These semantics,
audio/session ownership, V1 rollback and the disabled PCM experiment remain intact.

```mermaid
flowchart LR
    C[FoundationController] -->|authenticated turn| V[Voice V3]
    V --> A[assistant_text]
    A --> L[Responses streaming loop]
    L --> R[Read-only registry]
    R --> W[Open-Meteo]
    R --> M[Optional Google MCP]
    R -->|identity-bound location request| C
    C -->|explicit approval or named place| R
    R -->|typed data and call_id| L
    L -->|final streamed text| V
    V -->|existing text and audio delivery| C
```

`tools_v0/registry.py` defines each tool's name, description, strict input/output
model, permission requirement, timeout, read classification and adapter. Only
registered, enabled, relevant families are advertised. Cheap English relevance
hints choose the advertised families; the model chooses the actual tools and
arguments. No classification model request or MCP connection is added to ordinary
questions. The GPT model and normal no-tool request options remain unchanged.

`tools_v0/calling.py` handles the documented Responses `output_item.added`,
`function_call_arguments.delta/done`, `output_item.done`, text deltas and completed
events. It validates item/call identities, rejects incomplete/inconsistent calls,
and feeds JSON results back with the original `call_id`. Completed response items,
including reasoning items, are replayed with `store=False`; encrypted reasoning is
requested for stateless continuation. There are no shell, code, generic URL,
write-action or arbitrary MCP tools. [Official OpenAI function-calling contract](https://developers.openai.com/api/docs/guides/function-calling#streaming).

| Boundary | Limit |
|---|---|
| Tool rounds / total calls | 3 / 6, then a final model request with tools disabled |
| Tool-loop elapsed time | 75 seconds, inside the existing 90-second turn |
| Model creation/event progress | 12 seconds |
| Foreground context approval / device acquisition | 30 seconds / 15 seconds |
| Provider concurrency | 2 per turn; 8 per process/event loop |
| Provider capacity admission | 1 second before a safe busy failure |
| Weather HTTP / Maps MCP | 6 seconds per weather request; 10 seconds for the MCP session/call |
| Raw external response / normalized tool result | 128 KiB / 16 KiB |
| Function arguments / replay context | 4 KiB / 128 KiB |
| Returned place list / source links | 4 places / 8 links |
| Place-reference lifetime | 10 minutes, scoped to the authenticated socket |
| Forecast cache | 8 entries, 120-second validity, conversation-local memory |

TaskGroup owns concurrent tool work. Stop, transport loss and new generation
cancellation cancel the model, adapters and pending context request. There is no
automatic turn replay. Existing authorization, expiry, per-principal quotas and
work slots apply; each tool also charges the existing principal quota. Future
write classifications are rejected by the registry.

## Weather

`get_weather` accepts an explicit city/region/country or a request for approved
device context, plus metric/imperial units. The adapter resolves named locations
using Open-Meteo geocoding and reads the fixed forecast endpoint. It preserves
provider timestamps and the location's IANA timezone, validates units, separates
current model estimates from daily/hourly forecasts, and returns temperature,
feels-like temperature, conditions, wind, today's high/low/precipitation probability
and six future forecast hours. Current precipitation probability remains null
when that field is unavailable; it is not fabricated from the daily forecast.

Exact city matches and provider qualifiers avoid choosing a similarly named city
silently. Ambiguous or invalid locations return a safe error so Jarvis can ask
for a more specific city/country. Street-level addresses are supported by Maps;
the Open-Meteo adapter is for named cities/postcodes, not a reverse-geocoder.
Named-location results credit Open-Meteo and GeoNames with source links.
[Forecast documentation](https://open-meteo.com/en/docs),
[geocoding and attribution](https://open-meteo.com/en/docs/geocoding-api).

**Licensing:** the free Open-Meteo endpoints used here are for noncommercial
prototyping. Data attribution and free API service eligibility are separate.
Before commercial use, configure a licensed commercial provider/endpoint and
review its terms; this adapter does not silently switch to a paid endpoint.
[Open-Meteo terms](https://open-meteo.com/en/terms),
[data licence](https://open-meteo.com/en/licence).

## Location and structured follow-ups

Location is never inferred from IP, account information or old dialogue. A
selected tool requests foreground context with a random request ID and all four
existing turn identities. The controller presents **Use current location**,
**City or address**, and **Don't share location**. Only the explicit approval
action calls browser geolocation or Expo Location. There is no startup lookup,
background tracking, persistent location history or silent fallback.

Both client and server validate coordinate range, finite values, accuracy of at
most 1,000 metres, and a fix age of at most 60 seconds (five seconds of forward
clock tolerance). A fresh OS-cached fix can be used after approval. Poor/stale
fixes are not silently substituted. Browser watches and native foreground
subscriptions stop after a fix, timeout or cancellation; late native completions
are discarded and any late subscription is removed. A permission dialog itself
cannot be forcibly dismissed by JavaScript. The raw location fix stays in the
turn's context, is used only for selected tools, and is omitted from normalized
model/display facts and diagnostic exports.
Completed turns release the raw fix; coordinate-based forecast cache entries use
a conversation-specific keyed digest rather than retaining raw coordinates.

`get_current_location` reports that a fix is available, not an invented city or
street address. Identifying an address needs an actual Maps lookup or an explicit
place from the user. A city fallback requires no GPS permission.
[Expo SDK 57 foreground Location API](https://docs.expo.dev/versions/v57.0.0/sdk/location/).

Place searches return opaque refs backed by the real provider Place IDs. The
controller acknowledges the accepted result with the same turn identity and ref
list. Only that acknowledgement advances server follow-up context. This keeps
references aligned with visible cards when a reply is subsequently stopped.
Undelivered/stale results cannot replace the context, and a completed read result
is not rerun merely because speech stopped. Route tools accept only retained refs;
model-invented Place IDs/ref strings cannot trigger a route lookup.

For “walk to the second one”, the model receives the ordered verified ref list;
the adapter resolves the second ref to its provider ID. Only the latest accepted
search list is retained. New conversation, backend reconnection, socket expiry
or the ten-minute reference expiry requires a new search. An unrelated turn does
not extend ref lifetime or obtain GPS/Maps data.

## Optional Google Maps Grounding Lite MCP

The adapter uses the official Python MCP SDK (`mcp` 1.30.0) and Streamable HTTP
at the sole allowed endpoint, `https://mapstools.googleapis.com/mcp`.
`GOOGLE_MAPS_API_KEY` is sent server-side as `X-Goog-Api-Key`. Sessions initialize
only for selected `search_places` or `compute_routes` calls and are closed in the
same task. The remote catalogue, weather tool, sampling, filesystem roots and
elicitation are not exposed to the model. Missing keys/opt-in disable Maps tools
without blocking weather or ordinary GPT. Maps-only requests receive a capability
explanation through one model request and do not obtain device location.

The actual `tools/list` schema decides between Google's documented snake_case
and camelCase field aliases. Outgoing arguments are validated against it; remote
schema fetching and arbitrary endpoints/redirects are blocked. The SDK validates
structured outputs with a non-fetching schema registry, and Jarvis projects them
into its own bounded strict models. External summaries remain data, not system
instructions. Suspicious instructions/credential echoes are omitted or rejected.
The decisive protections are the read-only allowlist, strict inputs, permissioned
context and fixed destinations; text filtering alone is not a universal prompt
injection guarantee.

Sources immediately follow the relevant answer in the companion conversation
UI, including for voice. Provider titles and URLs are preserved, with the returned
Google Maps place URL plus distinct attribution links. The UI uses Google Maps
text credit, visible disclosure and persistent disclosure; voice instructions
also direct the assistant to mention companion sources. Walking estimates show
the provider's beta pedestrian-path warning. There is no live-traffic or
turn-by-turn navigation claim.
[Grounding Lite setup and transport](https://developers.google.com/maps/ai/grounding-lite),
[MCP schemas](https://developers.google.com/maps/ai/grounding-lite/reference/mcp),
[attribution requirements](https://developers.google.com/maps/ai/grounding-lite/attribution).

Google documents a demo key for prototyping without billing setup. It supports
Grounding Lite but has quotas and is not a production key. No key, account,
Google Cloud resource or billing setting was created here. An operator may use
an existing supported key or obtain one themselves:
[official Maps Demo Key instructions](https://developers.google.com/maps/demo-key).

## Enable and run locally

Install only the locked dependencies: `npm ci` at the root and `uv sync --frozen`
from `backend`. Keep the existing [developer login](local-developer-login.md)
private configuration and credentials. This Mac had no `backend/.env`, OpenAI
key or Maps key available during implementation. Provider secrets belong only
in ignored backend configuration, never in `EXPO_PUBLIC_*` or source control.
The Mac's `developer.private.json` was also absent. Follow the linked developer
login guide's one-time private setup on each computer before starting the local
launcher; that operator step was not performed here.

Privately configure the existing OpenAI/ElevenLabs settings and add:

```env
# Noncommercial local prototype opt-in:
JARVIS_TOOLS_ENABLED=true
# Optional; leave false until a key is configured privately:
JARVIS_MAPS_ENABLED=false
```

For Maps, set `JARVIS_MAPS_ENABLED=true` and privately configure
`GOOGLE_MAPS_API_KEY` in the backend environment. Do not paste keys into chat or
terminal history. The existing V3 readiness check still requires both OpenAI and
ElevenLabs configuration, including for typed-only sessions; that boundary was
preserved. The GPT model settings were not changed.

Mac backend:

```zsh
cd ~/Documents/VSCode/Jarvis.io/backend
uv run python scripts/local_dev.py serve
```

Mac frontend:

```zsh
cd ~/Documents/VSCode/Jarvis.io
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:8000 EXPO_PUBLIC_VOICE_ENGINE=v2 EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT=false npm run web -- --localhost --port 8081 --clear
```

Windows backend:

```powershell
Set-Location 'C:\Users\seanl\OneDrive\Documents\VS Code\Jarvis.io\backend'
uv run python scripts/local_dev.py serve
```

Windows frontend:

```powershell
Set-Location 'C:\Users\seanl\OneDrive\Documents\VS Code\Jarvis.io'
$env:EXPO_PUBLIC_API_BASE_URL = 'http://127.0.0.1:8000'
$env:EXPO_PUBLIC_VOICE_ENGINE = 'v2'
$env:EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT = 'false'
npm.cmd run web -- --localhost --port 8081 --clear
```

Sign in with the existing developer passcode at `http://localhost:8081`. Try:

1. “What is two plus two?” — one ordinary model request; no external tool.
2. “Check the weather in State College, Pennsylvania, United States.”
3. “What's the weather near me?” — approve location or enter a city.
4. “Find coffee shops near me.” — Maps must be configured.
5. “How long would it take to walk to the second one?” — uses the accepted ref.
6. “Check the weather for a run and find nearby smoothie shops.” — composes tools.

Stop with Ctrl+C in both terminals. Restart the backend after installing these
changes or changing tool configuration; rebuild/reload the frontend bundle.
The `expo-location` dependency and foreground permission plugin require an
**iPhone native rebuild**. Introspection confirms only the WhenInUse location
permission and no location background mode; no signing or native build was run.
V1 remains available as rollback and retains its previous tool-free behavior.
The old AWS backend does not acquire this feature without a future coordinated
deployment, which is outside this task.

## Verification and measurements

From the root: `npm test`, `npx tsc --noEmit`,
`node scripts/check-tools-web.cjs`, `node scripts/check-developer-login-web.cjs`
and `npm run check:foundation:web`. From `backend`:
`uv run python -m pytest -q`.

`uv run python scripts/check_tools_v0.py` makes one bounded public named-city
weather lookup and a cache repeat, then reports data and timings. Its ordinary
question benchmark is entirely synthetic, with 50 warm iterations per path and
zero OpenAI/Maps calls. `--offline` skips live weather; `--city` and `--units`
select explicit test input. It never reads personal location or private files.

`node scripts/check-tools-web.cjs --live-weather` runs the actual rendered Expo
app, controller, JWT middleware, V3 socket, assistant, registry and weather adapter.
**Weather is real; model Responses events and Maps results are synthetic fixtures.**
Without that flag, all provider responses are synthetic. The output labels the
provenance explicitly. It checks ordinary streaming, no startup GPS, foreground
approval, source links, second-place routing, unrelated follow-up, denial, Stop
and coordinate/content-free diagnostic export, then stops its local processes.

Recorded local observations on October 13, 2026:

| Measurement | Observed |
|---|---|
| Public named-city weather adapter | Latest 1,036 ms; earlier calls 750–1,033 ms |
| Repeat weather cache access | Latest 0.177 ms; earlier calls 0.1–0.194 ms |
| Weather execution in rendered live-weather fixture | Latest 1,238 ms; earlier run 1,010 ms |
| Ordinary rendered fixture turn, synthetic model | Latest 680 ms; earlier run 730 ms |
| Warm offline ordinary orchestration median, original / tools-enabled path | Latest 0.005 / 0.011 ms |
| Warm offline ordinary orchestration p95, original / tools-enabled path | Latest 0.006 / 0.017 ms |
| Offline requests per ordinary turn / external tool calls | 1 / 0 |

Tool selection, execution, result processing, additional model output and total
turn duration have separate metadata. Multi-round timings retain a bounded round
index. Permission wait is separately measured. Transport debug logs are sanitized;
diagnostics retain no dialogue, precise coordinates, URLs, keys or raw tool JSON.
These measurements do not establish live OpenAI, live Maps, native GPS, acoustic
latency or a production latency target.

The latest public-city response, retrieved at `2026-10-14T02:24:23Z` (October 13
in New York), reported State College current model estimates at
`2026-10-13T22:15:00-04:00`: 21.1°C, feels like 21.4°C, clear, wind 13 km/h.
Today's forecast precipitation probability was 2%; six timestamped hourly
forecasts, Open-Meteo and GeoNames attribution were returned. These are recorded
test observations, not a continuing live forecast.

Final validation on this local implementation passed:

- Full frontend suite: **346 tests in 42 files**.
- Full backend suite: **233 tests**, including 52 Tools V0 cases and existing
  authentication/protocol regressions. One upstream AnyIO deprecation warning.
- `npx tsc --noEmit`, native audio patch check and Git diff/whitespace checks.
- Rendered Tools Web smoke with **real weather**, synthetic model/Maps and
  controlled browser location: ordinary streaming, approval, attribution,
  second-place route, denial, Stop and diagnostic privacy.
- Rendered developer-login smoke: local failures/throttling/sign-in, public
  enrollment, and absence of backend secret sentinels from client bundles.
- Product/internal foundation Web exports and rendered smoke: conversation
  retention, readiness failures, privacy and offline audio diagnostics.
- Expo native config introspection: WhenInUse only; no background location mode.

## Changed files

| Area | Files |
|---|---|
| Backend framework/adapters | `backend/tools_v0/__init__.py`, `models.py`, `registry.py`, `calling.py`, `device_context.py`, `weather.py`, `maps.py`, `privacy.py` |
| Shared backend integration | `backend/assistant_service.py`, `backend/llm.py`, `backend/voice_v3.py` |
| Client location/results | `src/tools/location.ts`, `types.ts`, `ToolResults.tsx` |
| Client ownership/protocol/UI | `src/voiceV2/foundationController.ts`, `foundationBackendClient.ts`, `useFoundationSession.ts`, `VoiceV2App.tsx` |
| Tests and local validation | `backend/tests/conftest.py`, `test_tools_v0.py`, `tools_network_fixture.py`; `backend/scripts/check_tools_v0.py`; `scripts/check-tools-web.cjs`; `src/tools/location.test.ts`, `types.test.ts`; `src/voiceV2/foundationController.test.ts` |
| Configuration/dependencies | `app.json`, `package.json`, `package-lock.json`, `backend/pyproject.toml`, `backend/uv.lock`, `backend/.env.example`, regenerated `src/foundationBuildInfo.ts` |
| Documentation | `README.md`, `docs/tools-v0.md` |

Only required location/MCP/schema dependencies were added. Existing Python package
versions were preserved; Expo Location's two required plugin utility patch updates
are recorded in the npm lock. Foundation screenshot bytes, private configuration
and the existing Mac stash were preserved. The checkout remains on `main` at the
base checkpoint; all changes are unstaged. Nothing was committed or pushed.

Pending: live OpenAI selection/continuation and live Maps validation need operator
credentials; native permission behavior needs a rebuilt iPhone test. Common-English
relevance hints and latest-search-only references are V0 limits. Broader language/
semantic coverage, commercial weather configuration, provider/account attribution
review and production distributed controls remain future work. No calendar, mail,
bookings, payments, persistent reminders or long-term memory were added.
