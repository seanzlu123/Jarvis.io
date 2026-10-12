import { API_BASE_URL } from '../apiConfig';
import { arrayBufferToBase64, scribePcmFormat } from './pcm';

type ScribeHandlers = {
  onPartial: (text: string) => void;
  onCommitted: (text: string) => void;
  onSessionStarted?: () => void;
  onError: (message: string) => void;
};

export async function fetchScribeSingleUseToken() {
  const response = await fetch(`${API_BASE_URL}/voice/v2/scribe-token`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error('Jarvis could not prepare realtime speech recognition.');
  }
  const data: unknown = await response.json();
  if (
    typeof data !== 'object' ||
    data === null ||
    !('token' in data) ||
    typeof data.token !== 'string' ||
    !data.token
  ) {
    throw new Error('Jarvis received an invalid realtime speech token.');
  }
  return data.token;
}

export class ScribeRealtimeClient {
  private socket: WebSocket | null = null;
  private ready = false;
  private commitRequested = false;
  private pendingAudio = new Uint8Array(0);

  constructor(
    private readonly token: string,
    private readonly sampleRate: number,
    private readonly handlers: ScribeHandlers,
  ) {}

  connect() {
    if (this.socket) return;
    const params = new URLSearchParams({
      model_id: 'scribe_v2_realtime',
      token: this.token,
      audio_format: scribePcmFormat(this.sampleRate),
      language_code: 'eng',
      commit_strategy: 'manual',
    });
    const socket = new WebSocket(
      `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params.toString()}`,
    );
    this.socket = socket;
    socket.onmessage = (event) => this.handleMessage(event.data);
    socket.onerror = () => {
      this.handlers.onError('Realtime speech recognition connection failed.');
    };
    socket.onclose = (event) => {
      this.ready = false;
      if (event.code !== 1000) {
        this.handlers.onError('Realtime speech recognition disconnected.');
      }
    };
  }

  sendPcm(incoming: Uint8Array) {
    const combined = new Uint8Array(this.pendingAudio.length + incoming.length);
    combined.set(this.pendingAudio);
    combined.set(incoming, this.pendingAudio.length);
    // Bound pre-connect audio to the newest two seconds.
    this.pendingAudio = combined.slice(-this.sampleRate * 2 * 2);
    this.flushAudio();
  }

  commit() {
    const socket = this.socket;
    if (!socket || socket.readyState >= WebSocket.CLOSING) {
      throw new Error('Realtime speech recognition is not connected.');
    }
    if (!this.ready || socket.readyState !== WebSocket.OPEN) {
      this.commitRequested = true;
      return;
    }
    this.flushAudio(true);
  }

  close() {
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    this.commitRequested = false;
    this.pendingAudio = new Uint8Array(0);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000);
  }

  private sendAudioChunk(audioBase64: string, commit: boolean) {
    this.socket?.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: audioBase64,
        ...(commit ? { commit: true } : {}),
      }),
    );
  }

  private flushAudio(commit = false) {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    // ElevenLabs recommends 0.1-1 second PCM chunks; use 160ms.
    const chunkBytes = Math.round(this.sampleRate * 2 * 0.16);
    while (this.pendingAudio.length >= chunkBytes) {
      const chunk = this.pendingAudio.slice(0, chunkBytes);
      this.pendingAudio = this.pendingAudio.slice(chunkBytes);
      this.sendAudioChunk(arrayBufferToBase64(chunk.buffer), false);
    }
    if (commit) {
      this.sendAudioChunk(arrayBufferToBase64(this.pendingAudio.buffer), true);
      this.pendingAudio = new Uint8Array(0);
    }
  }

  private handleMessage(raw: unknown) {
    if (typeof raw !== 'string') return;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      this.handlers.onError('Realtime speech recognition returned invalid data.');
      return;
    }
    if (event.message_type === 'session_started') {
      this.ready = true;
      this.flushAudio();
      if (this.commitRequested) {
        this.commitRequested = false;
        this.flushAudio(true);
      }
      this.handlers.onSessionStarted?.();
      return;
    }
    if (event.message_type === 'partial_transcript' && typeof event.text === 'string') {
      this.handlers.onPartial(event.text);
      return;
    }
    if (event.message_type === 'committed_transcript' && typeof event.text === 'string') {
      this.handlers.onCommitted(event.text);
      return;
    }
    if (
      event.message_type === 'error' ||
      event.message_type === 'auth_error' ||
      event.message_type === 'rate_limited' ||
      event.message_type === 'quota_exceeded'
    ) {
      this.handlers.onError('Realtime speech recognition could not continue.');
    }
  }
}
