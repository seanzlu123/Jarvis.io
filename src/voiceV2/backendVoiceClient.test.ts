import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../apiConfig', () => ({ API_BASE_URL: 'http://127.0.0.1:8000' }));

import {
  BackendVoiceClient,
  resolveVoiceWebSocketUrl,
} from './backendVoiceClient';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  send = vi.fn();
  close = vi.fn((code = 1000) => {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  });
}

const originalWebSocket = globalThis.WebSocket;

afterEach(() => {
  globalThis.WebSocket = originalWebSocket;
});

describe('BackendVoiceClient startup', () => {
  it('converts the production HTTPS API base to the secure V2 WebSocket endpoint', () => {
    expect(
      resolveVoiceWebSocketUrl(
        'https://ja-dff288fe08874c83bdcb2697e3694404.ecs.us-east-1.on.aws',
      ),
    ).toBe(
      'wss://ja-dff288fe08874c83bdcb2697e3694404.ecs.us-east-1.on.aws/voice/v2',
    );
  });

  it('preserves an API base path while converting local HTTP to WS', () => {
    expect(resolveVoiceWebSocketUrl('http://backend.example.test/api')).toBe(
      'ws://backend.example.test/api/voice/v2',
    );
  });

  it('rejects a connection that Stop closes before session.ready', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    const client = new BackendVoiceClient(vi.fn(), vi.fn());
    const connecting = client.connect('nova');
    client.close();
    await expect(connecting).rejects.toThrow('closed before it was ready');
  });
});
