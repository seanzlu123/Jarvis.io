from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest

from test_main import client, main, stt, tts
import llm
import latency

TRACE_ID = "jv-" + "a" * 32
HEADERS = {"X-Jarvis-Trace-Id": TRACE_ID, "Origin": "http://localhost:8081"}


def mock_clock(monkeypatch):
    ticks = iter([10.0, 10.125])
    monkeypatch.setattr(latency, "perf_counter", lambda: next(ticks))


@pytest.mark.parametrize("stage", ["stt", "llm", "tts"])
def test_provider_timing_echoes_trace_without_changing_body_or_provider_arguments(monkeypatch, stage):
    mock_clock(monkeypatch)
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-key")
    if stage == "llm":
        provider = Mock(return_value="private response")
        monkeypatch.setattr(main, "generate_reply", provider)
        response = client.post("/chat", headers=HEADERS, json={"message": "private prompt", "mode": "voice"})
        assert response.json() == {"response": "private response"}
    else:
        provider = Mock(return_value=Mock(content=b"ID3audio", json=lambda: {"text": "private transcript"}))
        monkeypatch.setattr(stt.httpx, "post", provider)
        if stage == "stt":
            response = client.post("/stt", headers=HEADERS, files={"file": ("private-name.m4a", b"private-audio", "audio/mp4")})
            assert response.json() == {"transcript": "private transcript"}
        else:
            response = client.post("/tts", headers=HEADERS, json={"text": "private response", "persona_id": "nova"})
            assert response.content == b"ID3audio"
    assert response.status_code == 200
    assert response.headers["X-Jarvis-Trace-Id"] == TRACE_ID
    assert response.headers["Server-Timing"] == f"{stage}_provider;dur=125.000"
    assert "server-timing" in response.headers["Access-Control-Expose-Headers"].lower()
    assert "private" not in str(response.headers)
    assert TRACE_ID not in str(provider.call_args)  # Never forwarded to vendors.


@pytest.mark.parametrize("trace_id", [None, "bad", "email@example.com", "jv-" + "a" * 33, "jv-" + "A" * 32])
def test_missing_or_uncontrolled_trace_id_is_not_echoed_and_does_not_fail_requests(monkeypatch, trace_id):
    monkeypatch.setattr(main, "generate_reply", Mock(return_value="ok"))
    response = client.post("/chat", json={"message": "hello"}, headers={} if trace_id is None else {"X-Jarvis-Trace-Id": trace_id})
    assert response.status_code == 200
    assert "X-Jarvis-Trace-Id" not in response.headers
    assert "Server-Timing" not in response.headers


@pytest.mark.parametrize("stage", ["stt", "llm", "tts"])
def test_failed_provider_has_duration_but_never_exposes_error_content(monkeypatch, stage, capsys):
    mock_clock(monkeypatch)
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-key")
    if stage == "llm":
        monkeypatch.setattr(main, "generate_reply", Mock(side_effect=llm.LLMProviderError("private prompt and secret")))
        response = client.post("/chat", headers=HEADERS, json={"message": "hello"})
    else:
        monkeypatch.setattr(tts.httpx, "post", Mock(side_effect=httpx.ConnectError("private token")))
        response = client.post("/stt", headers=HEADERS, files={"file": ("voice.m4a", b"audio")}) if stage == "stt" else client.post("/tts", headers=HEADERS, json={"text": "hello", "persona_id": "nova"})
    assert response.status_code == 502
    assert response.headers["X-Jarvis-Trace-Id"] == TRACE_ID
    assert response.headers["Server-Timing"] == f"{stage}_provider;dur=125.000"
    assert "private" not in response.text + str(response.headers) + str(capsys.readouterr())


def test_pre_provider_failure_does_not_fabricate_provider_duration(monkeypatch):
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    response = client.post("/tts", headers=HEADERS, json={"text": "hello", "persona_id": "nova"})
    assert response.status_code == 503
    assert response.headers["X-Jarvis-Trace-Id"] == TRACE_ID
    assert "Server-Timing" not in response.headers


def test_trace_header_is_allowed_in_browser_preflight():
    response = client.options("/stt", headers={"Origin": "http://localhost:8081",
        "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "X-Jarvis-Trace-Id"})
    assert response.status_code == 200
    assert "x-jarvis-trace-id" in response.headers["Access-Control-Allow-Headers"].lower()


def test_concurrent_requests_have_isolated_collectors(monkeypatch):
    from threading import Barrier
    rendezvous = Barrier(2)
    def provider(*_):
        rendezvous.wait(timeout=5)
        return "ok"
    monkeypatch.setattr(main, "generate_reply", provider)
    ids = ["jv-" + digit * 32 for digit in ("b", "c")]
    def request(trace_id):
        return client.post("/chat", headers={"X-Jarvis-Trace-Id": trace_id}, json={"message": "hello"})
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(request, ids))
    for trace_id, response in zip(ids, responses):
        assert response.headers["X-Jarvis-Trace-Id"] == trace_id
        assert response.headers["Server-Timing"].startswith("llm_provider;dur=")
    assert latency._timings.get() is None


def test_broken_instrument_clock_never_changes_provider_behavior(monkeypatch):
    monkeypatch.setattr(latency, "perf_counter", Mock(side_effect=RuntimeError("timer failed")))
    monkeypatch.setattr(main, "generate_reply", Mock(return_value="ok"))
    response = client.post("/chat", headers=HEADERS, json={"message": "hello"})
    assert response.status_code == 200
    assert response.json() == {"response": "ok"}
    assert "Server-Timing" not in response.headers


@pytest.mark.parametrize("provider_name", ["gemini", "openai"])
def test_llm_provider_timing_wraps_either_selected_adapter(monkeypatch, provider_name):
    mock_clock(monkeypatch)
    monkeypatch.setenv("JARVIS_LLM_PROVIDER", provider_name)
    monkeypatch.setenv("GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setenv("OPENAI_API_KEY", "fake-openai")
    if provider_name == "gemini":
        provider = Mock(return_value=SimpleNamespace(text="safe reply"))
        monkeypatch.setattr(
            llm,
            "_gemini_client",
            SimpleNamespace(models=SimpleNamespace(generate_content=provider)),
        )
    else:
        provider = Mock(return_value=SimpleNamespace(output_text="safe reply"))
        monkeypatch.setattr(
            llm,
            "_openai_client",
            SimpleNamespace(responses=SimpleNamespace(create=provider)),
        )

    response = client.post(
        "/chat",
        headers=HEADERS,
        json={"message": "private prompt", "mode": "voice"},
    )
    assert response.status_code == 200
    assert response.headers["Server-Timing"] == "llm_provider;dur=125.000"
    assert "private prompt" not in str(response.headers)
    assert TRACE_ID not in str(provider.call_args)
