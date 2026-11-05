import pytest


@pytest.fixture(autouse=True)
def private_test_configuration(monkeypatch):
    monkeypatch.delenv("JARVIS_DATABASE_URL", raising=False)
    monkeypatch.setenv("JARVIS_AUTH_SIGNING_KEY", "test-only-signing-key-" + "a" * 48)
    monkeypatch.delenv("JARVIS_PRIVATE_LOGIN_HASH", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "test-only-not-a-real-key")
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-only-not-a-real-key")
    monkeypatch.setenv("JARVIS_TOOLS_ENABLED", "false")
    monkeypatch.setenv("JARVIS_MAPS_ENABLED", "false")
    import auth

    auth._requests.clear()
    auth._active.clear()
    auth._used_enrollment.clear()
    yield
    auth._requests.clear()
    auth._active.clear()
    auth._used_enrollment.clear()
