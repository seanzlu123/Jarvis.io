import asyncio
import base64
import json
import progressive_tts
import pytest
from streaming_tts import StreamingTTSError


def test_one_socket_streams_pcm_before_final_and_bounds_chunks(monkeypatch):
    sent = []
    connections = []
    final_sent = asyncio.Event()

    class Socket:
        async def send(self, raw):
            event = json.loads(raw)
            sent.append(event)
            if event["text"] == "":
                final_sent.set()

        async def recv(self):
            if not hasattr(self, "produced"):
                self.produced = True
                return json.dumps({"audio": base64.b64encode(bytes(3840)).decode()})
            await final_sent.wait()
            return json.dumps({"isFinal": True})

    class Connection:
        async def __aenter__(self):
            return Socket()

        async def __aexit__(self, *args):
            pass

    def connect(uri, **kwargs):
        connections.append(uri)
        return Connection()

    monkeypatch.setenv("ELEVENLABS_API_KEY", "fixture-not-a-real-key")
    monkeypatch.setattr(progressive_tts.websockets, "connect", connect)

    async def run():
        phrases = asyncio.Queue()
        await phrases.put("A complete first phrase.")
        source = progressive_tts.progressive_pcm(phrases, "nova")
        first = await anext(source)
        assert len(first) == 1920 and not final_sent.is_set()
        await phrases.put("A later phrase.")
        await phrases.put(None)
        rest = [chunk async for chunk in source]
        assert len(rest) == 1

    asyncio.run(run())
    assert len(connections) == 1
    assert "output_format=pcm_24000" in connections[0]


def test_provider_failure_is_observed_even_before_model_supplies_a_phrase(monkeypatch):
    class Socket:
        async def send(self, raw):
            pass

        async def recv(self):
            return json.dumps({"error": "fixture failure"})

    class Connection:
        async def __aenter__(self):
            return Socket()

        async def __aexit__(self, *args):
            pass

    monkeypatch.setattr(
        progressive_tts.websockets, "connect", lambda *args, **kwargs: Connection()
    )

    async def exercise():
        source = progressive_tts.progressive_pcm(asyncio.Queue(), "nova")
        with pytest.raises(StreamingTTSError):
            await asyncio.wait_for(anext(source), 0.5)

    asyncio.run(exercise())
