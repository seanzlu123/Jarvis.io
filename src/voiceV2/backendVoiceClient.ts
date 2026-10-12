import { API_BASE_URL } from '../apiConfig';
import type { ConversationMessage } from '../conversationMemory';
import type { VoicePersonaId } from '../voicePersonas';
import type { TurnCompletionClass } from './completionScorer';

export type VoiceServerEvent =
  | {
      type: 'session.ready';
      session_id: string;
      protocol_version: 2;
      playback_strategy: 'completed_phrase_segments';
    }
  | { type: 'assistant.generation_started'; turn_id: number; generation_id: number }
  | { type: 'assistant.text.delta'; turn_id: number; generation_id: number; delta: string }
  | { type: 'assistant.text.done'; turn_id: number; generation_id: number; response_chars: number }
  | {
      type: 'assistant.audio_stream_ready';
      turn_id: number;
      generation_id: number;
      segment_id: number;
      audio_url: string;
      audio_base64?: string;
      audio_byte_length?: number;
      media_type: 'audio/mpeg';
      playback_strategy: 'completed_phrase_segments';
    }
  | {
      type: 'assistant.done';
      turn_id: number;
      generation_id: number;
      segment_count: number;
      metrics: Record<string, number | null>;
    }
  | { type: 'turn.cancelled'; turn_id: number; generation_id: number; reason: string }
  | {
      type: 'error';
      code: string;
      message: string;
      recoverable: boolean;
      failure_stage?: string;
      turn_id?: number;
      generation_id?: number;
    };

export function resolveVoiceWebSocketUrl(apiBaseUrl = API_BASE_URL) {
  const url = new URL(apiBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/, '')}/voice/v2`;
  return url.toString();
}

export function resolveVoiceAudioUrl(audioPath: string, apiBaseUrl = API_BASE_URL) {
  return new URL(audioPath, `${apiBaseUrl.replace(/\/$/, '')}/`).toString();
}

function isVoiceServerEvent(value: unknown): value is VoiceServerEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string'
  );
}

export class BackendVoiceClient {
  private socket: WebSocket | null = null;

  constructor(
    private readonly onEvent: (event: VoiceServerEvent) => void,
    private readonly onConnectionError: (message: string) => void,
  ) {}

  connect(personaId: VoicePersonaId) {
    if (this.socket) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(resolveVoiceWebSocketUrl());
      let ready = false;
      this.socket = socket;
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error('Jarvis Voice V2 connection timed out.'));
      }, 10_000);
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: 'session.start', persona_id: personaId }));
      };
      socket.onmessage = (message) => {
        let event: unknown;
        try {
          event = JSON.parse(String(message.data));
        } catch {
          this.onConnectionError('Jarvis Voice V2 returned invalid data.');
          return;
        }
        if (!isVoiceServerEvent(event)) return;
        if (event.type === 'session.ready') {
          ready = true;
          clearTimeout(timer);
          resolve();
        }
        this.onEvent(event);
      };
      socket.onerror = () => {
        clearTimeout(timer);
        const error = new Error('Jarvis Voice V2 connection failed.');
        reject(error);
        this.onConnectionError(error.message);
      };
      socket.onclose = (event) => {
        clearTimeout(timer);
        if (this.socket === socket) this.socket = null;
        if (!ready) {
          reject(new Error('Jarvis Voice V2 closed before it was ready.'));
          return;
        }
        if (event.code !== 1000) {
          this.onConnectionError('Jarvis Voice V2 disconnected.');
        }
      };
    });
  }

  sendUserTurn(input: {
    turnId: number;
    generationId: number;
    transcript: string;
    history: ConversationMessage[];
    completionClass: TurnCompletionClass;
    adaptiveThresholdMs: number;
    commitReason: 'adaptive_threshold' | 'hard_max' | 'manual';
  }) {
    this.send({
      type: 'user_turn',
      turn_id: input.turnId,
      generation_id: input.generationId,
      transcript: input.transcript,
      history: input.history,
      completion_class: input.completionClass,
      adaptive_threshold_ms: input.adaptiveThresholdMs,
      commit_reason: input.commitReason,
    });
  }

  cancelTurn(
    turnId: number,
    generationId: number,
    reason: 'late_continuation' | 'stop' | 'interruption' | 'superseded',
  ) {
    this.send({ type: 'cancel_turn', turn_id: turnId, generation_id: generationId, reason });
  }

  close() {
    const socket = this.socket;
    this.socket = null;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'session.stop' }));
    } else if (socket && socket.readyState < WebSocket.CLOSING) {
      socket.close(1000);
    }
  }

  private send(event: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error('Jarvis Voice V2 is not connected.');
    }
    this.socket.send(JSON.stringify(event));
  }
}
