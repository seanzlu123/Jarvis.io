import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPcmSendGateState, routePcmFrame } from './pcmSendGate';
import { ScribeRealtimeClient } from './scribeRealtimeClient';

vi.mock('../apiConfig', () => ({ API_BASE_URL: 'http://127.0.0.1:8000' }));

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor(public readonly url: string) {}
  send(value: string) { this.sent.push(value); }
  close(code = 1000) { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code }); }
}

const originalWebSocket = globalThis.WebSocket;

afterEach(() => {
  globalThis.WebSocket = originalWebSocket;
});

describe('ScribeRealtimeClient', () => {
  it('uses a single-use token, English, actual PCM rate, and manual commit', () => {
    let socket: FakeWebSocket | undefined;
    globalThis.WebSocket = class extends FakeWebSocket {
      constructor(url: string) { super(url); socket = this; }
    } as unknown as typeof WebSocket;
    const partial = vi.fn();
    const committed = vi.fn();
    const client = new ScribeRealtimeClient('single-use', 48_000, {
      onPartial: partial,
      onCommitted: committed,
      onError: vi.fn(),
    });
    client.connect();
    expect(socket?.url).toContain('model_id=scribe_v2_realtime');
    expect(socket?.url).toContain('token=single-use');
    expect(socket?.url).toContain('audio_format=pcm_48000');
    expect(socket?.url).toContain('language_code=eng');
    expect(socket?.url).toContain('commit_strategy=manual');

    socket!.readyState = FakeWebSocket.OPEN;
    socket!.onmessage?.({ data: JSON.stringify({ message_type: 'session_started' }) });
    client.sendPcm(new Uint8Array(new Int16Array(7_680).buffer));
    client.commit();
    const messages = socket!.sent.map((value) => JSON.parse(value));
    expect(messages[0].message_type).toBe('input_audio_chunk');
    expect(messages[0].commit).toBeUndefined();
    expect(messages.at(-1)).toMatchObject({ message_type: 'input_audio_chunk', commit: true });

    socket!.onmessage?.({ data: JSON.stringify({ message_type: 'partial_transcript', text: 'hello' }) });
    socket!.onmessage?.({ data: JSON.stringify({ message_type: 'committed_transcript', text: 'hello world' }) });
    expect(partial).toHaveBeenCalledWith('hello');
    expect(committed).toHaveBeenCalledWith('hello world');
  });

  it('queues a manual commit until the Scribe session is ready', () => {
    let socket: FakeWebSocket | undefined;
    globalThis.WebSocket = class extends FakeWebSocket {
      constructor(url: string) { super(url); socket = this; }
    } as unknown as typeof WebSocket;
    const client = new ScribeRealtimeClient('single-use', 16_000, {
      onPartial: vi.fn(),
      onCommitted: vi.fn(),
      onError: vi.fn(),
    });
    client.connect();
    client.sendPcm(new Uint8Array(new Int16Array(3_200).buffer));
    client.commit();
    expect(socket?.sent).toEqual([]);

    socket!.readyState = FakeWebSocket.OPEN;
    socket!.onmessage?.({ data: JSON.stringify({ message_type: 'session_started' }) });
    const messages = socket!.sent.map((value) => JSON.parse(value));
    expect(messages.at(-1)).toMatchObject({ commit: true });
  });

  it('manual commit flushes meaningful pending PCM without gated silence', () => {
    let socket: FakeWebSocket | undefined;
    globalThis.WebSocket = class extends FakeWebSocket {
      constructor(url: string) { super(url); socket = this; }
    } as unknown as typeof WebSocket;
    const client = new ScribeRealtimeClient('single-use', 16_000, {
      onPartial: vi.fn(),
      onCommitted: vi.fn(),
      onError: vi.fn(),
    });
    client.connect();
    socket!.readyState = FakeWebSocket.OPEN;
    socket!.onmessage?.({ data: JSON.stringify({ message_type: 'session_started' }) });

    let gate = createPcmSendGateState();
    const speech = routePcmFrame(gate, {
      activity: 'SPEECH_STARTED',
      timestampMs: 0,
      sampleRate: 16_000,
      pcm: new Uint8Array(3_200).fill(7),
    });
    gate = speech.state;
    for (const chunk of speech.chunksToSend) client.sendPcm(chunk);
    gate = routePcmFrame(gate, {
      activity: 'SILENCE_STARTED',
      timestampMs: 200,
      sampleRate: 16_000,
      pcm: new Uint8Array(0),
    }).state;
    const gated = routePcmFrame(gate, {
      activity: 'SILENCE_CONTINUES',
      timestampMs: 500,
      sampleRate: 16_000,
      pcm: new Uint8Array(3_200).fill(1),
    });
    expect(gated.chunksToSend).toEqual([]);

    client.commit();
    const messages = socket!.sent.map((value) => JSON.parse(value));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ commit: true });
    expect(messages[0].audio_base_64).toHaveLength(Math.ceil(3_200 / 3) * 4);
  });
});
