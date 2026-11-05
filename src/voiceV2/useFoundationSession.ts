import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import {
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  setIsAudioActiveAsync,
  useAudioStream,
} from "expo-audio";
import { FoundationController } from "./foundationController";
import { FoundationBackendClient } from "./foundationBackendClient";
import { FoundationScribeClient } from "./foundationScribeClient";
import { AudioSessionOwner } from "./audioSessionOwner";
import { CompletedFileOutput } from "./foundationOutput";
import { nativeAudio, NativePcmOutput } from "./nativePcmOutput";
import {
  EXPERIMENTAL_PCM_OUTPUT,
  FOUNDATION_REVISION,
  DIAGNOSTICS_ENABLED,
} from "./foundationConfig";
import { persistentDuplexAudioMode } from "./useRealtimeMicrophone";
import {
  runAudioIsolation,
  IsolationFailure,
  type IsolationMode,
} from "./audioIsolation";
import type { CaptureFrame } from "./captureClock";
import type { VoicePersonaId } from "../voicePersonas";
import { FOUNDATION_BUILD_INFO } from "../foundationBuildInfo";
import { privateAccess } from "../privateAccess";
import { CaptureClock } from "./captureClock";
import { diagnosticFailure } from "./diagnosticFailure";
import { getCurrentLocation } from "../tools/location";

const owner = new AudioSessionOwner({
  permission: async () => {
    const p = await requestRecordingPermissionsAsync();
    return p.granted;
  },
  configure: (capture = true) =>
    setAudioModeAsync({
      ...persistentDuplexAudioMode,
      allowsRecording: capture,
    }),
  activate: setIsAudioActiveAsync,
});
export function useFoundationSession(persona: VoicePersonaId) {
  const streamResult = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: "int16",
    onBuffer: (buffer) => owner.deliver(buffer),
  });
  const stream = streamResult.stream as typeof streamResult.stream | null;
  const streamRef = useRef(stream);
  streamRef.current = stream;
  const audioOwnerKey = useRef({}).current;
  const controllerRef = useRef<FoundationController | null>(null);
  const outputRef = useRef<CompletedFileOutput | NativePcmOutput | null>(null);
  const environmentRef = useRef<Record<string, unknown>>({
    observation: "unavailable_native_module_not_installed",
  });
  const pcmEnabled =
    EXPERIMENTAL_PCM_OUTPUT && nativeAudio !== null && Platform.OS === "ios";
  if (!controllerRef.current)
    controllerRef.current = new FoundationController({
      location: getCurrentLocation,
      outputMode: pcmEnabled ? "pcm_24000" : "completed_mp3",
      capture: {
        start: async (onBuffer) => {
          if (Platform.OS === "web" || !streamRef.current)
            throw new Error("native_capture_required");
          await owner.acquire(
            streamRef.current,
            (frame) => onBuffer(frame as CaptureFrame),
            audioOwnerKey,
          );
        },
        stop: (beforeRelease) => owner.release(beforeRelease, audioOwnerKey),
      },
      backend: (handlers) =>
        new FoundationBackendClient(handlers.event, handlers.error),
      recognizer: (handlers) => new FoundationScribeClient(16000, handlers),
      output: (handlers) => {
        const output = pcmEnabled
          ? new NativePcmOutput(handlers)
          : new CompletedFileOutput(handlers);
        outputRef.current = output;
        return output;
      },
    });
  const controller = controllerRef.current;
  const [snapshot, setSnapshot] = useState(() => controller.snapshot());
  const [harness, setHarness] = useState<Record<string, unknown> | null>(null);
  const harnessAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = controller.subscribe(() => {
      if (!pending)
        pending = setTimeout(() => {
          pending = null;
          setSnapshot(controller.snapshot());
        }, 80);
    });
    const refresh = setInterval(() => {
      if (DIAGNOSTICS_ENABLED) setSnapshot(controller.snapshot());
    }, 1000);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        harnessAbort.current?.abort();
        void controller.stop();
      }
    });
    let principal = privateAccess.principal();
    const authSubscription = privateAccess.subscribe(() => {
      const currentPrincipal = privateAccess.principal();
      if (principal && principal !== currentPrincipal) controller.newConversation();
      principal = currentPrincipal;
      if (!privateAccess.ready()) void controller.stop();
    });
    const nativeSubscription = nativeAudio?.addListener(
      "audioEnvironment",
      (event) => {
        environmentRef.current = {
          observation: "environment_changed",
          stage: event.stage,
        };
        // A route/category event during our own startup is not an established-session failure.
        if (
          event.reason !== 3 &&
          [
            "listening",
            "committing",
            "thinking",
            "buffering",
            "speaking",
          ].includes(controller.snapshot().phase)
        ) {
          void controller.stop();
        }
        void nativeAudio
          ?.environment()
          .then((value) => {
            environmentRef.current = value;
          })
          .catch(() => {});
      },
    );
    if (nativeAudio)
      void nativeAudio
        .environment()
        .then((value) => {
          environmentRef.current = value;
        })
        .catch(() => {});
    return () => {
      unsubscribe();
      authSubscription();
      if (pending) clearTimeout(pending);
      clearInterval(refresh);
      appState.remove();
      nativeSubscription?.remove();
      harnessAbort.current?.abort();
      void controller.stop();
      if (outputRef.current instanceof NativePcmOutput)
        outputRef.current.dispose();
    };
  }, [controller]);
  async function isolate(mode: IsolationMode) {
    if (harnessAbort.current) return;
    const abort = new AbortController();
    harnessAbort.current = abort;
    setHarness({ status: "running", mode });
    const clock = new CaptureClock();
    let clockFailure: string | null = null;
    try {
      await controller.stop();
      if (abort.signal.aborted) throw new Error("harness_cancelled");
      const result = await runAudioIsolation(
        mode,
        {
          preparePlayback: () => owner.acquirePlayback(audioOwnerKey),
          capture: {
            start: async (onBuffer) => {
              if (!streamRef.current || Platform.OS === "web")
                throw new Error("native_capture_required");
              await owner.acquire(
                streamRef.current,
                (frame) => {
                  try {
                    clock.observe(frame as CaptureFrame);
                    onBuffer();
                  } catch (e) {
                    clockFailure = diagnosticFailure(e, "clock_comparison_unavailable");
                    onBuffer(new Error(clockFailure));
                  }
                },
                audioOwnerKey,
              );
            },
            stop: () => owner.release(undefined, audioOwnerKey),
          },
          player: (retain) => {
            const player = createAudioPlayer(
              require("../../assets/audio/isolation-chime.wav"),
              { keepAudioSessionActive: retain, updateInterval: 100 },
            );
            return {
              play: () => player.play(),
              onStatus: (callback) => {
                player.addListener("playbackStatusUpdate", callback);
              },
              dispose: () => {
                try {
                  player.removeAllListeners("playbackStatusUpdate");
                } finally {
                  try { player.pause(); }
                  finally { player.remove(); }
                }
              },
            };
          },
        },
        abort.signal,
      );
      setHarness({
        ...result,
        ...(clockFailure ? { status: "failed" } : {}),
        capture_clock: clock.summary,
        clock_failure: clockFailure,
      });
    } catch (e) {
      setHarness({
        ...(e instanceof IsolationFailure ? e.metadata : {}),
        status: "failed",
        mode,
        reason: diagnosticFailure(e),
        capture_clock: clock.summary,
        clock_failure: clockFailure,
        physical_sound_verified: false,
      });
    } finally {
      harnessAbort.current = null;
    }
  }
  return {
    ...snapshot,
    diagnostics: {
      build: FOUNDATION_BUILD_INFO,
      revision: FOUNDATION_REVISION,
      capture_patch: "jarvis-capture-clock-1",
      native_pcm_opt_in: EXPERIMENTAL_PCM_OUTPUT,
      native_pcm_available: Boolean(nativeAudio),
      native_pcm_enabled: pcmEnabled,
      native_compiled_here: false,
      physical_verified: false,
      audio_environment: environmentRef.current,
      identity: snapshot.identity,
      ...snapshot.diagnostics,
      harness,
    },
    start: () =>
      harnessAbort.current ? Promise.resolve() : controller.start(persona),
    stop: async () => {
      await controller.stop();
      setSnapshot(controller.snapshot());
    },
    submit: () => controller.submit(),
    interrupt: () => controller.interrupt(),
    sendText: (text: string) => controller.sendText(text, persona),
    retryText: () => controller.retryText(persona),
    retryDelivery: () => controller.retryDelivery(),
    newConversation: (turns: import("../assistantConversation").DialogueTurn[] = [], conversationId?: string) => {
      controller.newConversation(turns, conversationId);
      // Publish cleared history with product identity rather than waiting for
      // the subscription's streaming throttle.
      setSnapshot(controller.snapshot());
      return controller.snapshot().identity.session_epoch;
    },
    shareLocation: () => controller.shareLocation(),
    locationPlace: (place: string) => controller.locationPlace(place),
    declineLocation: () => controller.declineLocation(),
    isolate,
    cancelHarness: () => harnessAbort.current?.abort(),
  };
}
