import { bounded, deadlines } from "./foundationConfig";
export type CaptureResource = {
  start: () => Promise<unknown>;
  stop: () => void;
};
export type AudioSessionEffects = {
  permission: () => Promise<boolean>;
  configure: (capture?: boolean) => Promise<void>;
  activate: (active: boolean) => Promise<void>;
};
// All native session side effects share this serial executor. Invalidating a lease
// is immediate; cleanup stays ordered before a newer lease may acquire resources.
export class AudioSessionOwner {
  private tail: Promise<unknown> = Promise.resolve();
  private lease = 0;
  private resource: CaptureResource | null = null;
  private captureCallback: ((frame: unknown) => void) | null = null;
  private nativeCaptureId: string | null = null;
  private ownerKey: object | null = null;
  constructor(private readonly effects: AudioSessionEffects) {}
  private run<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.tail.catch(() => {}).then(work);
    this.tail = operation.catch(() => {});
    return operation;
  }
  acquire(
    resource: CaptureResource,
    onBuffer: (frame: unknown) => void,
    ownerKey: object = this,
  ) {
    if (this.ownerKey !== null && this.ownerKey !== ownerKey)
      return Promise.reject(new Error("audio_session_owned"));
    this.ownerKey = ownerKey;
    const lease = ++this.lease;
    this.captureCallback = null;
    const operation = this.run(async () => {
      if (lease !== this.lease) throw new Error("audio_cancelled");
      if (
        !(await bounded(
          this.effects.permission(),
          deadlines.captureStartup,
          "permission_timeout",
        ))
      ) {
        throw new Error("permission_denied");
      }
      if (lease !== this.lease) throw new Error("audio_cancelled");
      await this.effects.configure(true);
      if (lease !== this.lease) throw new Error("audio_cancelled");
      this.resource = resource;
      const nativeCaptureId = await resource.start();
      this.nativeCaptureId =
        typeof nativeCaptureId === "string" ? nativeCaptureId : null;
      // Never let an obsolete startup stop resources belonging to a newer lease.
      if (lease !== this.lease) {
        resource.stop();
        this.resource = null;
        throw new Error("audio_cancelled");
      }
      await this.effects.configure(true);
      await this.effects.activate(true);
      if (lease !== this.lease) throw new Error("audio_cancelled");
      this.captureCallback = onBuffer;
    });
    return bounded(
      operation,
      deadlines.captureStartup,
      "capture_start_timeout",
    );
  }
  deliver(frame: unknown) {
    const captureId = (frame as { captureSessionId?: unknown })
      ?.captureSessionId;
    if (this.nativeCaptureId && captureId !== this.nativeCaptureId) return;
    this.captureCallback?.(frame);
  }
  acquirePlayback(ownerKey: object = this) {
    if (this.ownerKey !== null && this.ownerKey !== ownerKey)
      return Promise.reject(new Error("audio_session_owned"));
    this.ownerKey = ownerKey;
    const lease = ++this.lease;
    this.captureCallback = null;
    return this.run(async () => {
      if (lease !== this.lease) throw new Error("audio_cancelled");
      await this.effects.configure(false);
      if (lease !== this.lease) throw new Error("audio_cancelled");
      await this.effects.activate(true);
    });
  }
  release(
    beforeRelease?: Promise<unknown>,
    ownerKey: object = this,
  ): Promise<void> {
    if (this.ownerKey !== ownerKey) return Promise.resolve();
    this.ownerKey = null;
    ++this.lease;
    this.captureCallback = null;
    this.nativeCaptureId = null;
    return this.run(async () => {
      // Quarantine a pending output-native operation before another lease may
      // acquire the shared session. A deadline cannot cancel native side effects.
      if (beforeRelease) await beforeRelease.catch(() => {});
      const resource = this.resource;
      this.resource = null;
      try {
        resource?.stop();
      } finally {
        await this.effects.activate(false);
      }
    });
  }
}
