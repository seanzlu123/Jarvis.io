import { describe, expect, it } from "vitest";
import { AssistantConversation } from "./assistantConversation";
describe("bounded delivery-aware conversation", () => {
  it("bounds retained data after assistant growth while preserving the newest accepted input", () => {
    const memory = new AssistantConversation();
    for (let id = 1; id <= 6; id++)
      memory.accept(id, "a".repeat(2000), "voice");
    memory.update(6, "b".repeat(10000), "failed");
    const turns = memory.snapshot();
    expect(
      turns.reduce((sum, t) => sum + t.user.length + t.assistant.length, 0),
    ).toBeLessThanOrEqual(12000);
    expect(turns.at(-1)).toMatchObject({ id: 6, delivery: "failed" });
    expect(memory.history(7)).toEqual([
      { role: "user", content: "a".repeat(2000) },
    ]);
  });
});
