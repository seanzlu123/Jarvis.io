# Permanent private login

Normal private-device sign-in now accepts one permanent passphrase at
`POST /auth/private-login` (`{"code":"..."}`). The backend stores only
`JARVIS_PRIVATE_LOGIN_HASH`, a salted PBKDF2-HMAC-SHA256 verifier. Do not put the
passphrase, verifier, signing key, or tokens into `EXPO_PUBLIC_*`, source, build
arguments, diagnostics, or a chat. HTTPS is required for hosted use.

The shared private MVP identity is `private-user`. This is a shared-passphrase
private deployment, not an account-management or multi-user isolation system.

## Credentials and storage

- Access JWTs remain valid for 1,800 seconds, with the existing `jarvis` audience.
  Keeping that audience preserves enrollment, local developer login, HTTP, and
  both voice protocols. Only access JWTs authorize paid routes.
- A successful permanent login also returns a device JWT valid for 7,776,000
  seconds (90 days), with audience `jarvis-device`. It cannot authorize `/chat`,
  `/tts`, `/stt`, Scribe token issuance, or either voice socket.
- `POST /auth/refresh` accepts only `{"device_token":"..."}` and returns a new
  30-minute access JWT plus principal. Refresh never renews the device JWT or
  extends its original expiration. Ordinary access/enrollment JWTs cannot refresh.
- All JWTs use the existing `JARVIS_AUTH_SIGNING_KEY`, HS256, pinned issuer,
  purpose-specific audience, typed/bounded `iat`, `exp`, `jti`, and principal.
  Verifying a token rejects audience arrays and excessive lifetimes.
- On iOS/Android, one encrypted SecureStore record contains both credentials,
  absolute expirations, principal, and API base. Device proofs are restored only
  for that same API base. No credential uses AsyncStorage. Browser credentials
  remain in memory and disappear on page reload.
- On launch, a valid stored access JWT is restored. Missing/expired access with a
  valid device JWT triggers refresh automatically. Foreground maintenance refreshes
  access in its last minute; every protected HTTP request also checks freshness.
  Simultaneous refreshes share one request. Transient network/503 failures preserve
  the device proof and background retries wait 30 seconds; invalid refresh clears
  credentials and returns to sign-in.
- Voice V3 obtains at least 21 minutes of access lifetime before
  opening its socket. Its protocol and 20-minute session bound are unchanged.
  A refreshed HTTP 401 is not replayed automatically, and voice is not reconnected
  or replayed. The next explicit user operation uses renewed access.
- **Sign out** clears memory, principal/conversation, and the SecureStore record.
  Revision checks and serialized storage operations prevent late refresh/login
  responses or writes from resurrecting a signed-out session.
  If SecureStore deletion fails or times out, the app reports an incomplete
  sign-out and offers a retry; memory is still cleared immediately.

There is no server-side device revocation list in this MVP. A copied device JWT
remains usable until its fixed expiration unless `JARVIS_AUTH_SIGNING_KEY` is
rotated. Changing the passphrase/verifier does not revoke existing device JWTs.
Rotating the signing key invalidates all existing access, device, and enrollment
proofs. Never rotate it just to enable this login.

## Verifier and request defenses

The verifier format is:

```text
pbkdf2_sha256$600000$<base64-16-byte-salt>$<base64-32-byte-derived-key>
```

The helper uses a random salt and 600,000 iterations. This follows the
[OWASP PBKDF2-HMAC-SHA256 work-factor guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2).
Configuration parsing is bounded (600,000–2,000,000 iterations, exact field and
byte lengths). Verification uses `hmac.compare_digest`. No provider is called.

Login permits five attempts per client IP per minute, including successes, before
password derivation. Refresh permits 60 per IP per minute. Existing process-local
rate-bucket cardinality, request-body bounds (4 KiB for these endpoints), global
work limits, origin checks, and authentication on paid routes remain in force.
Run one Render instance and one worker. These limits are not distributed.

Wrong credentials and invalid credential bodies return a generic 401. Missing or
malformed server hash/signing configuration fails closed with a non-sensitive
503. Successful credential responses carry `Cache-Control: no-store`. Submitted
credentials are parsed explicitly so validation errors do not echo input. Tokens,
passphrases, and verifiers are excluded from console/diagnostic exports.

## Enable on Render and the current iPhone build

1. Choose a private passphrase of at least 12 characters (at most 1,024 UTF-8
   bytes). Do this privately; never enter it into Codex/ChatGPT. Leading/trailing
   spaces are significant.
2. From the Mac repository root, run this in your own interactive Terminal:

   ```bash
   backend/.venv/bin/python backend/scripts/private_login_hash.py \
     --out "$HOME/Library/Application Support/JarvisPrivate/private-login-hash.private.txt"
   ```

   It asks twice with hidden input, rejects noninteractive/echoed input, and writes
   only the verifier to the explicitly named file (0600 in a 0700 directory).
   It refuses overwrites, checkout paths, symlinks, and synchronized destinations.
   Neither the passphrase nor verifier is printed. If that filename already
   exists, choose a new private filename; do not overwrite an unrelated file.
   Existing operator enrollment remains in `backend/scripts/private_access.py`.
3. Copy the verifier without printing it:

   ```bash
   pbcopy < "$HOME/Library/Application Support/JarvisPrivate/private-login-hash.private.txt"
   ```

   In Render, open the backend service's **Environment** page. Add
   **`JARVIS_PRIVATE_LOGIN_HASH`** and paste the verifier as its exact value,
   including the dollar signs, without surrounding quotes. Keep the existing
   signing key and all OpenAI/ElevenLabs/provider settings unchanged. No Shell,
   SSH, or paid plan upgrade is needed for this configuration.
4. Ensure canonical `main` contains the reviewed backend implementation of
   `/auth/private-login` and `/auth/refresh`. Then deploy that updated
   commit in Render (**Manual Deploy → Deploy latest commit** when auto-deploy is
   disabled). Setting the environment variable on the old backend alone does not
   add the new endpoints. Configuring the verifier and deploying are separate
   operator actions.
5. After the updated backend is running, reload Jarvis's development JavaScript
   bundle on the iPhone. The current installed binary already includes SecureStore;
   this change adds no native dependencies, so no prebuild/Pods/native rebuild is
   needed. Keep the four existing public settings:

   ```text
   EXPO_PUBLIC_API_BASE_URL=https://jarvis-backend-cmyi.onrender.com
   EXPO_PUBLIC_VOICE_ENGINE=v2
   EXPO_PUBLIC_DIAGNOSTICS=true
   EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT=false
   ```

   With Metro running, use **Reload** in the app's development menu. If Metro was
   stopped, start it from the repository root with `npx expo start --dev-client`.
6. Enter your permanent passphrase in **Private access code** and tap **Continue**
   once. The passphrase is discarded after the exchange. A SecureStore failure
   returns to sign-in rather than silently claiming persistent login.
7. Force-quit and reopen Jarvis. It should enter without requesting your passphrase.
   Reopen after more than 30 minutes to verify automatic renewal too; no voice or
   paid-provider requests are needed. **Sign out** must return to the private-code
   screen and require the permanent passphrase again.

**Use an enrollment recovery code** retains the original `/auth/enroll` workflow.
Recovery grants the original short access session without a 90-day device proof.
Local browser-only developer sign-in remains restricted to its explicit loopback
launcher and never becomes a hosted authentication bypass.

## Verification

```bash
npx tsc --noEmit
npm test -- --reporter=dot
npm run check:native:patch
node scripts/check-developer-login-web.cjs
cd backend
uv run --frozen python -m pytest -q
```

All authentication/provider-boundary tests use synthetic credentials and mocked
providers. The browser check covers permanent login, generic errors, throttling,
recovery enrollment, local developer login, logout, memory-only browser storage,
secret-free bundles, and real diagnostic-export redaction.
