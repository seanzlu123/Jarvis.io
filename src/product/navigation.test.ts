import { describe, expect, it, vi } from "vitest";
import { ProductNavigation, type ConversationSessionPort } from "./navigation";
import type { ConversationSummary } from "./types";

const conversation = (id: string): ConversationSummary => ({ id, title: id, updatedAt: 1 });
function setup(overrides: Partial<ConversationSessionPort> = {}) {
  const port = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), activate: vi.fn(async () => {}), ...overrides };
  return { port, navigation: new ProductNavigation("a", port) };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
describe("product navigation and conversation boundary", () => {
  it("stops voice and masks old history before creating/fetching a chat", async () => {
    const order: string[] = [];
    const { navigation } = setup({ stop: async () => { order.push("stop"); } });
    const ticket = navigation.snapshot().identity;
    await navigation.resolve(async signal => {
      expect(signal.aborted).toBe(false); expect(navigation.snapshot().switching).toBe(true);
      expect(navigation.isCurrent(ticket)).toBe(false); order.push("fetch"); return conversation("b");
    });
    expect(order).toEqual(["stop", "fetch"]);
    expect(navigation.snapshot().identity.conversationId).toBe("b");
  });
  it("defaults to Conversation", () => { expect(setup().navigation.snapshot().surface).toBe("conversation"); });
  it("opens Chats and returns without resetting the session", async () => {
    const { navigation, port } = setup();
    await navigation.open("chats"); expect(navigation.snapshot().surface).toBe("chats");
    await navigation.open("conversation"); expect(navigation.snapshot().surface).toBe("conversation");
    expect(port.activate).not.toHaveBeenCalled(); expect(port.stop).not.toHaveBeenCalled();
  });
  it("opens the shared Brain without changing conversation identity", async () => {
    const { navigation } = setup(); const ticket = navigation.snapshot().identity;
    await navigation.open("brain"); expect(navigation.snapshot().surface).toBe("brain");
    expect(navigation.isCurrent(ticket)).toBe(true);
  });
  it("enters Voice once using the existing session port", async () => {
    const { navigation, port } = setup(); await navigation.enterVoice(); await navigation.enterVoice();
    expect(navigation.snapshot().surface).toBe("voice"); expect(port.start).toHaveBeenCalledTimes(1);
  });
  it("waits for safe release before leaving Voice", async () => {
    const release = deferred(); const { navigation } = setup({ stop: () => release.promise });
    await navigation.enterVoice(); const leaving = navigation.open("conversation");
    expect(navigation.snapshot().surface).toBe("voice"); release.resolve(); await leaving;
    expect(navigation.snapshot().surface).toBe("conversation");
  });
  it("stops startup still in flight when leaving Voice", async () => {
    const start = deferred(); const { navigation, port } = setup({ start: () => start.promise });
    const entering = navigation.enterVoice(); await navigation.open("brain"); start.resolve(); await entering;
    expect(navigation.snapshot().surface).toBe("brain"); expect(port.stop).toHaveBeenCalledTimes(1);
  });
  it("invalidates old tickets and masks history before stopping", async () => {
    const release = deferred(); const { navigation, port } = setup({ stop: () => release.promise });
    const ticket = navigation.snapshot().identity; const switching = navigation.activate(conversation("b"));
    expect(navigation.snapshot().switching).toBe(true); expect(navigation.isCurrent(ticket)).toBe(false);
    expect(port.activate).not.toHaveBeenCalled(); release.resolve(); await switching;
    expect(navigation.snapshot().identity.conversationId).toBe("b"); expect(navigation.isCurrent(ticket)).toBe(false);
    expect(navigation.isCurrent(navigation.snapshot().identity)).toBe(true);
  });
  it("activates history only after stopping, then returns to Conversation", async () => {
    const order: string[] = [];
    const { navigation } = setup({ stop: async () => { order.push("stop"); }, activate: async selected => { order.push(`load:${selected.id}`); } });
    await navigation.open("chats"); await navigation.activate(conversation("b"));
    expect(order).toEqual(["stop", "load:b"]); expect(navigation.snapshot().surface).toBe("conversation");
  });
  it("does not publish a superseded repository/history load", async () => {
    const loading = deferred(); const signals: AbortSignal[] = [];
    const { navigation } = setup({ activate: async (selected, signal) => { signals.push(signal); if (selected.id === "b") await loading.promise; } });
    const first = navigation.activate(conversation("b")); await Promise.resolve();
    await navigation.activate(conversation("c")); loading.resolve(); await first;
    expect(signals[0].aborted).toBe(true); expect(navigation.snapshot().identity.conversationId).toBe("c");
  });
  it("ignores surface/voice entry during a conversation transition", async () => {
    const loading = deferred(); const { navigation, port } = setup({ activate: () => loading.promise });
    const switching = navigation.activate(conversation("b")); await navigation.open("brain"); await navigation.enterVoice();
    expect(port.start).not.toHaveBeenCalled(); loading.resolve(); await switching;
    expect(navigation.snapshot().surface).toBe("conversation");
  });
  it("discards errors from a superseded history load", async () => {
    let reject!: (reason: Error) => void;
    const loading = new Promise<void>((_resolve, fail) => { reject = fail; });
    const { navigation } = setup({ activate: async selected => { if (selected.id === "b") await loading; } });
    const first = navigation.activate(conversation("b")); await Promise.resolve();
    await navigation.activate(conversation("c")); reject(new Error("Late B failure"));
    await expect(first).resolves.toBeUndefined();
    expect(navigation.snapshot().identity.conversationId).toBe("c");
    expect(navigation.snapshot().switching).toBe(false);
  });
  it("unmasks the previous identity if activation fails, keeping old tickets invalid", async () => {
    const { navigation } = setup({ activate: async () => { throw new Error("unavailable"); } });
    const ticket = navigation.snapshot().identity;
    await expect(navigation.activate(conversation("b"))).rejects.toThrow("unavailable");
    expect(navigation.snapshot().switching).toBe(false); expect(navigation.snapshot().identity.conversationId).toBe("a");
    expect(navigation.isCurrent(ticket)).toBe(false);
  });
  it("notifies subscribers and releases subscriptions", async () => {
    const { navigation } = setup(); const listener = vi.fn(); const unsubscribe = navigation.subscribe(listener);
    await navigation.open("chats"); expect(listener).toHaveBeenCalledTimes(1); unsubscribe();
    await navigation.open("brain"); expect(listener).toHaveBeenCalledTimes(1);
  });
});
