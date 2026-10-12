import { describe, expect, it } from "vitest";
import { FoundationTrace } from "./foundationTrace";
const id = {
  session_epoch: 1,
  utterance_id: 1,
  commit_sequence: 1,
  generation_id: 1,
};
describe("clock-separated terminal trace", () => {
  it("flags impossible order instead of returning successful zero", () => {
    const t = new FoundationTrace(id);
    t.mark("backend_request_sent", "client_monotonic", 2000);
    t.mark("player_status_playing", "client_monotonic", 1500);
    expect(t.snapshot().request_to_player_status).toEqual({
      value_ms: null,
      reason: "invalid_event_order",
    });
  });
  it("never subtracts independent clocks or emits multiple terminals", () => {
    const t = new FoundationTrace(id);
    t.mark("stt_commit_sent", "client_monotonic", 10);
    t.mark("stt_final_received", "server_elapsed", 20);
    expect(t.snapshot().stt_finalize.reason).toBe("different_clock_domains");
    expect(t.finish("failed")).not.toBeNull();
    expect(t.finish("delivered")).toBeNull();
  });
});
