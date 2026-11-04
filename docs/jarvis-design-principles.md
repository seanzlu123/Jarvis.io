# Jarvis design principles

These rules preserve the approved [Jarvis V0.2 direction](https://www.figma.com/design/bt8RbPQduCDLE8Kz6mQlQj). They apply to the React Native product and its Expo Web review loop.

Approved surfaces: Conversation (`2:2`), Chats (`2:37`), Personal Brain (`2:77`), and Voice (`2:126`). Refinement keeps their hierarchy and existing product architecture.

## Product hierarchy

- Conversation is primary. Open Chats, Brain, and Voice deliberately; do not turn the conversation into a dashboard.
- Hide technical complexity. Keep provider names, generation IDs, capture clocks, ACKs, session epochs, and similar implementation language inside Diagnostics.
- Every visible element must justify its presence. When uncertain, remove rather than add.
- Show real capability and real data. Unavailable persistence and memory services must have honest unavailable states, without sample production conversations, invented memories, counts, or learned notices.
- Describe the context actually supplied. Conversation history does not imply that a shared personal-memory service is connected.

## Visual restraint

- Use one expressive visual element per screen. The Jarvis orb owns glow and energy; the composer voice action may retain its approved blue/violet accent.
- Keep the rest of the product calm: near-black surfaces, readable text, restrained accents, and clear spacing.
- Avoid unnecessary cards and nested cards. A selected chat needs emphasis; ordinary rows do not each need a container.
- Avoid generic AI visual clichés: decorative gradients, scattered glows, random glass, hero metrics, repetitive three-card layouts, and decorative animation.
- Do not use emoji as product icons. Reuse the approved local SVG assets and the established icon treatment.
- Solve hierarchy with typography and spacing before adding containers. Preserve the platform system font and the approved heading, message, body, and caption relationships.

## Interaction and accessibility

- Give immediate press feedback. An enabled action must respond as the touch begins.
- Preserve at least 44-by-44-point touch targets. A target may wrap a smaller visual control: equal context pills should remain visually equal even when one is interactive.
- Group related controls and content spatially. The Brain entry follows the chat list instead of being separated by a flexible blank region.
- Respect text scaling, wrapping, readable contrast, accessible labels, and keyboard focus. Let longer content scroll rather than clip.
- Keep motion purposeful, interruptible, and compatible with Reduce Motion. Do not animate the whole screen to add atmosphere.
- Keep unavailable actions honest. Do not open an empty duplicate sheet from a disabled capability or offer a retry for an unsupported platform.
- Keep existing navigation, cancellation, session boundaries, authentication, refresh, Tools, and location behavior intact.

## Surface rules

**Conversation:** readable user and assistant text, quiet context pills, one clear composer, and subtle memory notices only when backed by a real event. Never imply that personal memory is active when only conversation context is available.

**Chats:** compact search and date grouping, readable previews, one clear selected state, and a secondary Brain entry that follows the content. Preserve the session-only explanation until persistent conversations exist.

**Personal Brain:** inspectable intelligence, not an analytics dashboard. Use semantic memory-category sections and simple rows. Keep future edit, delete, and pin affordances within memory details; disable unavailable actions rather than inventing content.

**Voice:** immersive and sparse. Let the orb lead, followed by a friendly state, a short transcript, and a clear exit. Show route information only when it is reliable. Keep implementation details in Diagnostics and distinguish unsupported-platform states from recoverable connection errors.

## Verification

Inspect the actual signed-in application at approximately 393 points wide and check nearby mobile widths. Capture before and after evidence through Playwright. Use isolated, clearly labelled component fixtures for populated states that the production repositories cannot supply; never present those fixtures as production data.

Compare with Figma's editable typography and spacing as well as its screenshots. Its current screenshot renderer omits text layers, so a blank text render is not the intended product.

Expo Web is a fast visual feedback loop. It does not prove native safe areas, Dynamic Type, keyboard behavior, gestures, microphone capture, or headset routes on an iPhone. Record those limits instead of claiming native validation.
