import { describe, expect, it } from "vitest";
import { SessionConversationRepository, UnavailableBrainRepository, groupConversations, memorySections } from "./repositories";
describe("transitional repositories", () => {
  it("lists only the real active session", async () => {
    const repository = new SessionConversationRepository(() => 123);
    expect(await repository.list()).toEqual({ status: "ready", data: [repository.current()] });
    expect(repository.current().title).toBe("New conversation");
  });
  it("derives metadata from Foundation turns without retaining another history", () => {
    const repository = new SessionConversationRepository();
    expect(repository.update(repository.current().id, [{ id: 1, user: "My question", assistant: "My answer", input: "text", delivery: "delivered" }]))
      .toMatchObject({ title: "My question", preview: "My answer" });
  });
  it("creates a fresh identity and does not pretend an archive exists", async () => {
    const repository = new SessionConversationRepository(); const previous = repository.current();
    const next = await repository.create(); expect(next.id).not.toBe(previous.id);
    await expect(repository.get(previous.id)).rejects.toThrow("conversation_unavailable");
    expect(await repository.list()).toEqual({ status: "ready", data: [next] });
  });
  it("rejects metadata updates from an old identity", async () => {
    const repository = new SessionConversationRepository(); const previous = repository.current(); await repository.create();
    repository.update(previous.id, [{ id: 1, user: "Old private text", assistant: "Late response", input: "voice", delivery: "delivered" }]);
    expect(repository.current().title).toBe("New conversation");
  });
  it("returns copies so a UI cannot mutate repository identity", async () => {
    const repository = new SessionConversationRepository(); const copy = await repository.get(repository.current().id); copy.title = "changed";
    expect(repository.current().title).toBe("New conversation");
  });
  it("groups by local calendar days and filters titles/previews", () => {
    const now = +new Date(2026, 9, 30, 15);
    const items = [
      { id: "old", title: "Earlier", updatedAt: +new Date(2026, 9, 28) },
      { id: "today", title: "Jarvis", preview: "one shared Brain", updatedAt: now },
      { id: "yesterday", title: "Capstone", updatedAt: +new Date(2026, 9, 29, 23) },
    ];
    expect(groupConversations(items, "", now).map(group => group.title)).toEqual(["TODAY", "YESTERDAY", "EARLIER"]);
    expect(groupConversations(items, " BRAIN ", now)[0].conversations[0].id).toBe("today");
    expect(groupConversations(items, "unmatched", now)).toEqual([]);
  });
  it("reports Brain unavailable and refuses unsupported mutations", async () => {
    const brain = new UnavailableBrainRepository(); expect(await brain.list()).toEqual({ status: "unavailable" });
    const draft = { kind: "profile" as const, text: "A memory", origin: "explicit" as const };
    await expect(brain.add(draft)).rejects.toThrow("brain_unavailable");
    await expect(brain.edit("x", draft)).rejects.toThrow("brain_unavailable");
    await expect(brain.remove("x")).rejects.toThrow("brain_unavailable");
    await expect(brain.pin("x", true)).rejects.toThrow("brain_unavailable");
  });
  it("supports all seven future memory categories", () => { expect(memorySections.map(section => section[0])).toEqual(["profile", "goal", "project", "preference", "commitment", "person", "episodic"]); });
});
