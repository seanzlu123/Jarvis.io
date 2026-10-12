import { describe, expect, it, vi } from "vitest";
import { AudioSessionOwner } from "./audioSessionOwner";
function deferred() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((r) => (resolve = r));
  return { promise, resolve };
}
describe("serialized native audio ownership", () => {
  it("late cleanup from a different screen cannot release the newer screen", async () => {
    const activate = vi.fn(async (_active: boolean) => {}),
      owner = new AudioSessionOwner({
        permission: async () => true,
        configure: async () => {},
        activate,
      });
    const old = {},
      fresh = {};
    const resource = { start: async () => "fresh-capture", stop: vi.fn() };
    await owner.acquirePlayback(old);
    await owner.release(undefined, old);
    await owner.acquire(resource, () => {}, fresh);
    await owner.release(undefined, old);
    expect(resource.stop).not.toHaveBeenCalled();
    expect(
      activate.mock.calls.filter(([active]) => active === false),
    ).toHaveLength(1);
    await expect(owner.acquirePlayback(old)).rejects.toThrow(
      "audio_session_owned",
    );
    await owner.release(undefined, fresh);
    expect(resource.stop).toHaveBeenCalledOnce();
  });
  it("rejects native buffers from an old capture after the newer lease starts", async () => {
    const owner = new AudioSessionOwner({
      permission: async () => true,
      configure: async () => {},
      activate: async () => {},
    });
    const old = vi.fn(),
      fresh = vi.fn();
    await owner.acquire(
      { start: async () => "old-native-capture", stop: () => {} },
      old,
    );
    await owner.release();
    await owner.acquire(
      { start: async () => "new-native-capture", stop: () => {} },
      fresh,
    );
    owner.deliver({ captureSessionId: "old-native-capture" });
    owner.deliver({ captureSessionId: "new-native-capture" });
    expect(old).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledExactlyOnceWith({
      captureSessionId: "new-native-capture",
    });
    await owner.release();
  });
  it("cancelled permission cannot start resources, and newer ownership waits for cleanup", async () => {
    const gate = deferred();
    let calls = 0;
    const order: string[] = [];
    const owner = new AudioSessionOwner({
      permission: () => (++calls === 1 ? gate.promise : Promise.resolve(true)),
      configure: async () => {
        order.push("configure");
      },
      activate: async (active) => {
        order.push(`active:${active}`);
      },
    });
    const old = {
      start: vi.fn(async () => {
        order.push("old-start");
      }),
      stop: vi.fn(),
    };
    const fresh = {
      start: vi.fn(async () => {
        order.push("new-start");
      }),
      stop: vi.fn(),
    };
    const first = owner.acquire(old, () => {});
    const rejected = expect(first).rejects.toThrow("audio_cancelled");
    await Promise.resolve();
    await Promise.resolve();
    const stop = owner.release();
    const second = owner.acquire(fresh, () => {});
    gate.resolve(true);
    await rejected;
    await stop;
    await second;
    expect(old.start).not.toHaveBeenCalled();
    expect(order.indexOf("active:false")).toBeLessThan(
      order.indexOf("new-start"),
    );
    await owner.release();
    expect(fresh.stop).toHaveBeenCalledTimes(1);
  });
  it("native startup resolving after Stop is released before the new stream starts", async () => {
    let resolve!: () => void;
    const starting = new Promise<void>((r) => (resolve = r));
    const order: string[] = [];
    const owner = new AudioSessionOwner({
      permission: async () => true,
      configure: async () => {},
      activate: async () => {},
    });
    const first = owner.acquire(
      {
        start: async () => {
          order.push("old-start");
          await starting;
        },
        stop: () => {
          order.push("old-stop");
        },
      },
      () => {},
    );
    const rejected = expect(first).rejects.toThrow();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const release = owner.release();
    const newer = owner.acquire(
      {
        start: async () => {
          order.push("new-start");
        },
        stop: () => {},
      },
      () => {},
    );
    resolve();
    await rejected;
    await release;
    await newer;
    expect(order).toEqual(["old-start", "old-stop", "new-start"]);
    await owner.release();
  });
});
