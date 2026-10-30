# Jarvis V0.2 product shell review

Implemented October 30, 2026 in `C:\Users\seanl\OneDrive\Documents\VS Code\Jarvis.io`.

The checkout was clean on `main` at `3d220ab2542703904ad16bd80b9122199c897974`. After the requested safety checks and fetch, it was fast-forwarded to the canonical authentication commit `aec3bc19dfce144d8beec8a6965d69ba538260e6`, matching `origin/main`. The unrelated PSU workspace was not edited. The implementation was initially left uncommitted. Its follow-up focused review prepares one commit on canonical main: `Implement Jarvis V0.2 product shell`. No branch, worktree, stash, force push, or deployment is part of this checkpoint.

## A. Figma fidelity

Source: [Jarvis V0.2 — Chats + Personal Brain](https://www.figma.com/design/bt8RbPQduCDLE8Kz6mQlQj). All four editable frames were inspected through Figma metadata, design context, and screenshots.

| Approved surface | Implementation |
| --- | --- |
| Conversation, `2:2` | Restrained 58-point header; 22-point content inset; context chips; 20-point user text; 17-point assistant text with the small blue dot and JARVIS label; optional quiet learned-memory notice; one 58-point composer with add, input, and the 42-point blue/violet microphone treatment. A send action replaces the microphone while text is entered; pending typed work has a stop action. |
| Chats, `2:37` | Close/new header, 44-point search field, 72-point minimum rows, selected background, date groups and previews, secondary Brain entry. The production adapter lists only the real active session, with an explicit note that creating another clears it. |
| Personal Brain, `2:77` | 25-point heading, quiet metadata, 48-point summary entry, semantic sections and small memory bullets. All seven future categories are supported. Memory detail/add sheets provide editing, origin, pin/unpin, delete and saving/error states. Production shows the unavailable state and disables Add. |
| Voice, `2:126` | Dedicated immersive surface, restrained close header, centered 220-point existing VoicePlanet, friendly state label, short live/accepted speech, quiet waveform and End voice. Full history stays in Conversation. |

Recovered tokens include background `#050608`, surface `#0b0d11`, selected surface `#111318`, text `#f0f2f7`, muted text `#7a879c`, and blue/violet `#7aadff` / `#8063fa`. The 16 Figma icon/dot SVGs are downloaded locally, retain their original dimensions, and have no temporary Figma URLs in runtime code. Browser verification checks that every visible asset renders at its intended geometry.

Differences and limits:

- Figma's screenshot renderer omitted the text layers; their editable design context contained the actual copy, font sizes, weights, line-height, colors and spacing. Those values informed the implementation rather than treating the blank text rendering as intended UI.
- Native safe areas replace the design's illustrated 46-point status bar. Browser screenshots therefore begin at the header and use the Windows system font; iOS uses its system font. No proprietary font was bundled.
- Touch targets are at least 44 points. Memory-row spacing preserves the design's rhythm while providing larger targets; tappable chips and notices similarly accommodate accessibility.
- The existing animated VoicePlanet is reused as requested instead of the design's static gradient orb. Reduced-motion behavior is retained.
- Brain's seven-item populated fixture reports seven memories, with five explicit and two inferred, rather than inventing 24 stored memories. Production contains no sample chats, memories or automatic learned notices.
- Reliable route names are not exposed by the current adapter, so the AirPods/iPhone line is omitted.
- Content can grow and scroll for longer messages, narrower screens and larger text.

## B. Product architecture

`ProductSurface = "conversation" | "chats" | "brain" | "voice"` is separate from FoundationPhase. Conversation is the default. Chats and Brain are opened deliberately; Voice is entered from the composer. There is no permanent tab bar or new routing dependency.

`ProductNavigation` coordinates the existing public session methods. Leaving Voice awaits Stop before publishing the destination. Conversation activation invalidates old identity tickets, masks old history, stops current work, invokes the activation adapter, and then publishes the new identity. Superseded loads and their errors are discarded.

The hook publishes cleared history immediately and returns the observed session epoch after the existing public newConversation call. A minimum-epoch check prevents an older throttled React snapshot from appearing under the new conversation ID. FoundationController itself is unchanged.

The controller's turns and tool results remain the only production history source. Repository metadata is derived from that state. A principal change clears product metadata/drafts through the same session boundary. The Brain repository instance is independent of surface/conversation navigation.

The composer add action opens secondary actions for Brain, voice choice, development Diagnostics, and Sign out.

## C. Existing functionality preserved

| Capability | Status / evidence |
| --- | --- |
| Typed chat | Uses the same authenticated Foundation sendText path and controller state. Browser checks cover input, streaming, retry, context retention and cancellation. |
| Voice V3 | Preserves `EXPO_PUBLIC_VOICE_ENGINE=v2 → frontend Foundation → authenticated /voice/v3`. Capture, AudioSessionOwner, Scribe, TTS, provider/model selection and identity semantics are unchanged. Unit/controller tests cover startup, stopping and stale callbacks. |
| Auth and refresh | PrivateAccessGate and privateAccess implementation are unchanged. Existing passphrase, device credential, automatic refresh and logout tests pass. Both local and public auth browser checks pass. |
| SecureStore | Remains credential-only. No Brain or conversation persistence was added. |
| Tools V0 | Execution is unchanged. Tool cards receive the quieter conversation surface styling. The real Expo/controller/ASGI fixture verifies streaming, weather, Maps sources and route results. |
| Location | Explicit approval, city input, denial, GPS cancellation and privacy behavior remain functional in the integration fixture. |
| Diagnostics | Same development/diagnostics flag; existing reports, privacy filtering and offline isolation tests remain accessible through secondary actions. |

No paid OpenAI or ElevenLabs calls were made. Physical iPhone audio and headset-route behavior were not exercised on this Windows machine.

## D. Transitional abstractions

The complete domain contracts are in `src/product/types.ts`:

```ts
type ConversationSummary = {
  id: string;
  title: string;
  preview?: string;
  updatedAt: number;
  selected?: boolean;
};

interface ConversationRepository {
  list(signal?: AbortSignal): Promise<Resource<ConversationSummary[]>>;
  create(signal?: AbortSignal): Promise<ConversationSummary>;
  get(id: string, signal?: AbortSignal): Promise<ConversationSummary>;
}

type MemoryKind =
  | "profile" | "preference" | "goal" | "commitment"
  | "project" | "person" | "episodic";

type PersonalMemory = {
  id: string;
  kind: MemoryKind;
  text: string;
  origin: "explicit" | "inferred";
  pinned: boolean;
  updatedAt: number;
};

interface BrainRepository {
  list(signal?: AbortSignal): Promise<Resource<PersonalMemory[]>>;
  add(memory: MemoryDraft): Promise<PersonalMemory>;
  edit(id: string, changes: MemoryDraft): Promise<PersonalMemory>;
  remove(id: string): Promise<void>;
  pin(id: string, pinned: boolean): Promise<PersonalMemory>;
}
```

`Resource<T>` explicitly represents ready, loading, empty and unavailable states. The screens accept domain data and typed callbacks, with no knowledge of HTTP or storage.

The current adapters are `SessionConversationRepository` (one real session, no archive) and `UnavailableBrainRepository` (honest unavailable state, no storage). Future GET/POST conversation endpoints and Brain endpoints can be implemented behind these interfaces and composed in VoiceV2App without rewriting the screens.

`ConversationSessionPort.activate(summary, signal)` is the future history-loading boundary. The next phase must provide public history hydration/activation through this adapter and honor cancellation; it must not mutate controller internals. This phase intentionally does not implement persisted history switching.

`MemoryLearnedEvent` carries conversationId, turnId and text. VoiceV2App accepts optional events; ConversationScreen renders them only for the matching identity/turn. Its default is empty. MemoryLearnedNotice itself accepts text and optional onPress.

## E. Tests

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | PASS, exit 0. On this Windows shell, invoked via `npx.cmd`. |
| `npm test -- --reporter=dot` | PASS: **437 tests in 47 files**, exit 0; 405 existing tests plus 32 added tests. Invoked via `npm.cmd`. |
| `npm run check:native:patch` | PASS, exit 0: expo-audio 57.0.5 clock conversion and capture identity patch verified. |
| `npm run check:foundation:web` | PASS, exit 0: distribution and internal browser flows. Includes actual product navigation, honest Brain unavailable state, typed retry, diagnostic privacy, voice readiness failure, history retention and in-flight A→B reset isolation. |
| `node scripts/check-developer-login-web.cjs` | PASS, exit 0: local developer and public private-login flows, failures/throttling, recovery, logout, bundle/report/storage privacy. |
| `node scripts/check-tools-web.cjs` | PASS, exit 0: actual Expo/controller/ASGI integration; synthetic Responses, Maps and weather. Includes GPS approval, denial, route selection, Stop and diagnostic privacy. |
| `node scripts/check-product-shell.cjs` | PASS, exit 0: four populated component surfaces, conditional notice, typed send, grouping/search/selection/new, Chats/Brain resource states, memory CRUD/pin callbacks and origin details, summary, Voice exit, 44-point targets, exact SVG geometry and 320-point layouts. |
| `git diff --check` | PASS, exit 0. |

The focused unit tests cover navigation, transition ordering, identity invalidation, superseded successes/errors, repository metadata/privacy, date filtering, memory categories and friendly phase/error copy. Two added real-controller tests verify that old backend/tool/error and recognizer events cannot cross the product boundaries.

No backend files changed, so a backend pytest run was not required. The Tools browser check nevertheless exercised the existing ASGI fixture.

## F. Native impact

No dependency, bundle identifier, permission, native module, iOS project, backend or Render configuration changed. No native project generation or native rebuild is required **by this UI diff**. The existing installed app must already include the capture-clock patch; the patch-check command's standing “native rebuild required” reminder concerns installing that pre-existing native patch, not these TypeScript/SVG changes.

The screens use the existing safe-area system, native system typography, accessible labels, dynamic text defaults, friendly live announcements and reduced-motion support. Device smoke testing is still appropriate before distributing a mobile build.

## G. Changed files

44 intended commit files: 9 existing files modified and 35 new source/test/asset/documentation files. Four generated fixture screenshots remain local under ignored `artifacts/product-v02/`; validation exports/logs under ignored dist directories are also excluded. Existing release-audit guidance excluded `artifacts/`, so this checkpoint adds a narrowly scoped ignore rule rather than committing generated PNGs.

Existing files modified:

- `.gitignore`
- `scripts/check-developer-login-web.cjs`
- `scripts/check-foundation-web.cjs`
- `scripts/check-tools-web.cjs`
- `src/foundationBuildInfo.ts`
- `src/tools/ToolResults.tsx`
- `src/voiceV2/VoiceV2App.tsx`
- `src/voiceV2/foundationController.test.ts`
- `src/voiceV2/useFoundationSession.ts`

New files:

- `assets/product/1-imgAdd.svg`
- `assets/product/1-imgEllipse.svg`
- `assets/product/1-imgEllipse1.svg`
- `assets/product/1-imgMic.svg`
- `assets/product/1-imgNewChat.svg`
- `assets/product/1-imgOpenChats.svg`
- `assets/product/2-imgBrain.svg`
- `assets/product/2-imgClose.svg`
- `assets/product/2-imgNewConversation.svg`
- `assets/product/2-imgSearchIcon.svg`
- `assets/product/3-imgAddMemory.svg`
- `assets/product/3-imgBrainIcon.svg`
- `assets/product/3-imgClose.svg`
- `assets/product/3-imgEllipse.svg`
- `assets/product/3-imgEllipse1.svg`
- `assets/product/4-imgEndVoice.svg`
- `docs/product-shell-v02.md`
- `scripts/check-product-shell.cjs`
- `scripts/product-preview/index.html`
- `scripts/product-web-helpers.cjs`
- `src/product/BrainScreen.tsx`
- `src/product/ChatsScreen.tsx`
- `src/product/ConversationScreen.tsx`
- `src/product/ProductDiagnostics.tsx`
- `src/product/ProductUI.tsx`
- `src/product/VoiceScreen.tsx`
- `src/product/navigation.test.ts`
- `src/product/navigation.ts`
- `src/product/presentation.test.ts`
- `src/product/presentation.ts`
- `src/product/repositories.test.ts`
- `src/product/repositories.ts`
- `src/product/testing/ProductPreview.tsx`
- `src/product/theme.ts`
- `src/product/types.ts`

## H. Screenshots

The four 393 × 852 screenshots were rendered with Expo from the explicit `src/product/testing/ProductPreview.tsx` component-test entry and visually reviewed. That entry is never imported by App/index and performs no authentication, microphone, socket or provider work. They illustrate populated design fixtures, not claimed production user data. These local files are intentionally excluded from the commit; regenerate them after checkout with `node scripts/check-product-shell.cjs`.

- [Conversation fixture](../artifacts/product-v02/01-conversation-fixture.png)
- [Chats fixture](../artifacts/product-v02/02-chats-fixture.png)
- [Personal Brain fixture](../artifacts/product-v02/03-personal-brain-fixture.png)
- [Voice fixture](../artifacts/product-v02/04-voice-fixture.png)

The actual production-shell empty/current-session behavior and Brain unavailable state were separately verified in the Foundation browser checks. Their generated screenshots/log are under ignored `dist/product-checks/`.

## I. Recommendation

**Ready for the next task: Persistent Multi-Conversation + Personal Brain backend.** The approved surfaces, state boundaries, frontend contracts and focused tests are in place. The next phase should implement persistence and public history activation plus Brain endpoints behind these boundaries. Native device QA remains a distribution check; no production data or paid provider activity was fabricated to complete this task.

The focused pre-commit review reconfirmed separate product/voice state, explicit stop/invalidation boundaries, identity-scoped notices/history, test-only demo data, honest production repositories, and unchanged authentication/tool execution. The four approved Figma surfaces were inspected again; the documented native-safe-area/system-font/animated-orb adaptations remain intentional. No new product features or persistence were added. Review cleanup is limited to excluding generated screenshots and updating this report for the commit checkpoint.
