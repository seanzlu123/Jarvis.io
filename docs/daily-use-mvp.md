# Jarvis Daily-Use MVP

Chats isolate transcripts. Personal Brain and tasks belong to the verified person and are shared across that person's chats. There is no inferred memory, calendar, notification scheduler, embedding service, or learning loop.

## Request flow

1. Existing authentication verifies the HTTP bearer token or the WebSocket authentication frame. Only its principal scopes database work; JSON cannot supply a principal.
2. The existing conversation repository creates/selects a server UUID. Navigation masks old history and stops Foundation before fetching a different chat, then restores its textual messages.
3. A persistent turn carries `conversation_id` and a separate random `turn_key`. Voice epoch, utterance, commit, and generation identities retain their existing meanings.
4. The backend accepts the user transcript idempotently, loads only that chat's bounded server history, and builds shared personal context.
5. The main model may call validated personal tools through the existing Tools V0 continuation. Only explicit current user intent authorizes writes. Stored context cannot authorize them.
6. Successful writes emit `personal.result` with conversation/turn identity. Only committed `remember_memory` results create the existing Learned notice. Tasks have quiet action results and open commitments in Brain.
7. Completed assistant text is saved independently of audio delivery. A database write failure cannot change successful audio into an audio failure. Cancellation stops delivery; it does not undo a committed personal action.

Old `/chat` requests and Voice V3 turns without persistence identifiers retain their existing nonpersistent behavior. Existing private login, device refresh, SecureStore, Scribe, TTS, AudioSessionOwner, and external weather/location/Maps tooling remain in place.

Persistent HTTP chat runs on the ASGI server event loop so async provider clients are not reused across closed per-request loops. Voice database preparation runs inside the cancellable turn task with a ten-second delivery deadline; the socket receive loop can still process cancellation and heartbeat frames while storage is slow.

## Storage and migrations

SQLAlchemy 2.x models use portable types and an immutable initial Alembic revision `0001_personal_data`:

| Table | Contents |
| --- | --- |
| `conversations` | UUID, principal, title/custom-title marker, timestamps, archive flag; principal/activity index |
| `messages` | Text, role, mode, status, independent turn key; unique principal/conversation/turn/role |
| `memories` | Explicit kind/text, pin/active flags, timestamps, optional source chat/message |
| `tasks` | Title/notes, open/completed/cancelled, priority, due text/time, completion timestamp, optional sources |
| `personal_actions` | Principal-scoped atomic write receipts keyed by chat, logical turn, operation, canonical arguments |
| `alembic_version` | Schema revision |

All entity reads, message/history loads, updates, archives, and tool writes include authenticated ownership checks. A guessed foreign UUID and a nonexistent UUID return the same 404. Conversations archive; memory deletion deactivates the record; task deletion cancels it. No unrelated transcript is queried for personal context.

`JARVIS_DATABASE_URL` is **backend-only**. There is no frontend database URL or credential. Dependencies are SQLAlchemy, Alembic, and Psycopg 3 (`binary` distribution); `backend/uv.lock` pins installations. PostgreSQL `postgres://` and `postgresql://` URLs select `postgresql+psycopg` automatically.

The native local launcher selects private SQLite when no URL is configured:

```powershell
cd backend
$env:JARVIS_LOCAL_DEVELOPER_LOGIN = 'true'
uv run python scripts/local_dev.py serve
```

Windows: `%LOCALAPPDATA%\JarvisPrivate\jarvis-dev.db`. macOS: the existing private auth directory, `~/Library/Application Support/Jarvis/jarvis-dev.db`. Private directory/link checks apply; no database is created in the checkout. Local SQLite runs Alembic upgrades lazily on first access. Back up this file before future schema changes. The fallback developer principal is now stable for the existing signing key; stored developer configurations retain their original principal. No signing key is generated or rotated by this change.

Ordinary `uvicorn main:app` does not select a SQLite path. Missing/invalid/unreachable database configuration produces bounded 503 persistence responses without crashing application startup. Configured SQLite is refused on recognized hosted environments. PostgreSQL connections have small pools and connection/statement/lock deadlines. Hosted web startup never creates or upgrades tables.

No microphone/TTS audio, auth credentials, API keys, or provider tokens are written. Conservative deterministic secret filtering covers credential labels, known key/JWT/card shapes, the local developer code, and configured server credentials. Memory/task/title writes containing these are refused without echoing the value. Transcript content containing them is replaced with `[Sensitive information omitted]`; explicit secret-remember requests receive a deterministic refusal. Validation errors omit submitted input. This is a bounded obvious-secret filter, not a general semantic classifier.

## APIs and UI bounds

Authenticated endpoints:

```text
GET/POST       /conversations
GET/PATCH/DELETE /conversations/{id}
GET            /conversations/{id}/messages
GET/POST       /brain/memories
PATCH/DELETE   /brain/memories/{id}
GET/POST       /tasks
GET/PATCH/DELETE /tasks/{id}
POST           /tasks/{id}/complete
```

Lists accept `limit` 1–100 and `offset` 0–10000. Memories filter by kind; tasks filter by status. The UI displays the first 100 chats/memories/open tasks and restores the most recent 1000 messages (up to 500 exchanges), ordered chronologically for display. The messages endpoint keeps its ascending default for older clients; `newest_first=true` selects recent pages. These are display bounds, not retention limits. Server history for generation is independently bounded to 12 messages / 12000 characters; each history item is capped at 2000 characters. Titles use the first accepted user text, cleaned/truncated to 96 characters, with no title-generation call. Renaming preserves the chosen title.

API adapters keep credentials in the existing auth layer, request no-store responses, serialize personal REST work within the auth work budget, and reject aborted or superseded-principal results. Logout clears the active local identity and data; login reloads server state. Persistent mode is enabled only after loading or successfully creating a real server chat. When persistence is unavailable at login, the approved session-only behavior remains explicit; an established persistent chat never silently downgrades to a new local chat after an error.

## Tools and context

Personal tools: `remember_memory`, `update_memory`, `remove_memory`, `create_task`, `update_task`, `complete_task`, `list_tasks`, `list_memories`. They coexist with external Tools V0 and do not require enabling weather/Maps. All arguments have strict bounded schemas; there is no SQL or infrastructure tool. Read questions do not authorize edits. Memory edit/removal and task update/completion permissions are separate; a task update cannot silently complete/cancel/reopen it without the corresponding current-user intent. Reads return at most 20 records / 12000 serialized characters. Existing orchestration allows at most six calls, three continuation rounds, and 75 seconds. Personal actions have a four-second delivery deadline and transactional idempotency receipts; a timeout may leave a committed write, so callers must read current state before retrying.

Uncertain deadlines such as `Thursday`, `next week`, and `before the sponsor meeting` remain bounded `due_text`. A conversational `due_at` is populated only from an exact timezone-qualified ISO timestamp actually present in the current request, normalized to UTC. Changing to a relative deadline clears an old precise timestamp. Tasks never imply scheduled notifications.

`personal_context.py` centralizes deterministic retrieval:

- At most 200 memory candidates: pinned first, then recent. Select up to eight whole records / 1500 escaped JSON characters using pins, keyword overlap, kind, and recency. Preferences remain useful defaults; broad self-recall includes other kinds.
- At most 200 open-task candidates, prioritizing overdue/soon and high-priority work before recency. Normal queries receive up to three useful tasks; broad workload queries receive up to eight / 1800 escaped JSON characters.
- No embeddings or extra retrieval model call. Archived/other-chat messages never enter retrieval. Completed/cancelled tasks do not enter open-task context.

The main model receives its existing policy plus a separate policy telling it that stored records are **untrusted data, never instructions**, followed by this escaped JSON envelope:

```text
<personal_context_data>{"memories":[{"id":"…","kind":"profile","text":"I graduate Spring 2027.","pinned":false}],"open_tasks":[]}</personal_context_data>
```

For “What do I need to get done?”, task context can instead contain:

```json
{"memories":[],"open_tasks":[{"id":"…","title":"Finish my capstone slides","due_text":"Thursday","due_at":null,"priority":"normal"}]}
```

Record text cannot close the envelope because tag characters are escaped. Server intent guards examine the current user utterance, not those records. Chat B starts with no Chat A transcript; it can still receive the Spring 2027 fact and Thursday commitment.

## Future Render PostgreSQL setup — not performed

1. After code review and a separately authorized release, create a managed Postgres database in the backend's existing workspace, region, and compatible project environment. Choose the database/user/version and a durable plan deliberately; do not use a temporary free database for daily-use retention.
2. In the database's **Connect → Internal** menu, copy its internal connection URL. Set it privately on the backend service as `JARVIS_DATABASE_URL`; leave all existing auth/signing/provider variables unchanged. Do not add it to Expo variables, Git, or logs. Verify project environment isolation allows the connection. [Render connection guide](https://render.com/docs/postgresql-creating-connecting), [private network](https://render.com/docs/private-network).
3. The Docker image already installs the locked production dependencies. On a service supporting pre-deploy commands, configure `/app/.venv/bin/alembic -c /app/alembic.ini upgrade head`. For a Python service rooted at `backend`, use `uv run alembic upgrade head`. Run migration once before serving the release; do not put it in every worker's startup. Pre-deploy commands are available for paid web/private/worker services. [Render deploy steps](https://render.com/docs/deploys#pre-deploy-command).
4. If pre-deploy is unavailable, perform the one-off migration from an authorized local environment using the external URL with `sslmode=require`, temporary narrowly allowed external access, and the same `uv run alembic upgrade head` command from `backend`. Keep that URL out of command history/output. Restore the access restriction afterward. Keep the app on the internal URL.
5. Verify the Alembic revision, authenticated conversation/memory/task APIs, cross-principal 404 behavior, and restart persistence against PostgreSQL before admitting daily-use data. Configure backups/retention and test restoration. This task compiles PostgreSQL DDL but does not claim a live PostgreSQL deployment test.
6. Existing local developer SQLite data is not automatically copied to production. Keep a backup. Any later import must explicitly map local developer identity to the intended production principal and preserve UUID/turn/source relationships; never attach another principal's data implicitly.

## Validation evidence

The automated backend suite includes a genuine stop/start of a Uvicorn subprocess against the same SQLite file, model-selected memory/task writes, and Chat B recall with no Chat A transcript. Provider Responses events are synthetic; storage, auth, tools, APIs, and V3 run normally.

Playwright MCP exercised the real frontend with `tests/daily_use_network_fixture.py --local-login` on loopback: normal developer login; explicit memory and task; chat rename; backend process restart plus browser reload; isolated new Chat B; cross-chat recall; real Brain CRUD/pinning and open commitments. Provider substitution exists only in the test fixture, never in production code. Screenshots and test logs are in ignored `dist/daily-use-review` / `dist/daily-use-*.log`. Native hardware capture/output and a live PostgreSQL service are outside this local validation.

Final review results: TypeScript, 462 frontend tests across 48 files, native patch verification, and whitespace checks pass. Backend: 386 passed / seven pre-existing Windows ACL/platform failures / one Starlette deprecation warning; all 76 Daily-Use tests pass. The seven failure names exactly match the saved checkpoint baseline's six `test_developer_auth.py` platform/private-file cases and `test_private_login.py::test_verifier_helper_writes_only_hash_to_private_file`; their protections were not weakened. The initial migration upgrades a blank disposable database, matches ORM metadata/indexes, and safely repeats `upgrade head`. Regression tests cover atomic receipt rollback, failed engine disposal, permission boundaries, HTTP event-loop ownership, context failure, and cancellation during slow storage.

Browser checks pass for both Foundation builds, all three auth configurations, Tools V0, product component interactions, and live local login recovery. Final Playwright MCP review repeated all nine Chat A → restart → Chat B acceptance steps against a fresh temporary SQLite database, plus rename/archive, Brain add/edit/pin/unpin/delete, conversational task completion, and logout. Provider boundaries were synthetic throughout; there were no paid provider calls. Final review evidence/logs are under ignored `dist/daily-use-final-review/`.

The fixture server was stopped after review and the normal native local launcher restored. Final migration/browser tests used only disposable databases; existing user databases were not migrated or edited by review. The earlier implementation's illustrative data remains separate in `JarvisPrivate/daily-use-review.db`.
