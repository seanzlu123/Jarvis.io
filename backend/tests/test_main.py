# Give the Gemini SDK a fake key before importing our Fast API app.
# The tests mock Gemini, so this is never a real secret or API request.

import os
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

os.environ["GEMINI_API_KEY"] = "fake-key"

# Allow this test module to import backend/main.py when Pytest runs from tests/.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient

import main


# TestClient lets us call FastAPI routes in Python without starting Uvicorn.
client = TestClient(main.app)

def test_health_returns_ok():
    #Call the health endpooint exactly as a frontend/client would.
    response = client.get("/health")

    #Verify both the HTTP Status code and the JSON response body.
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}

def test_chat_returns_gemini_response(monkeypatch):
    #Create a pretend Gemini result with the same output_text property that our backend expects.
    fake_interaction = SimpleNamespace(output_text="Hello from mocked Gemini!")

    #Replace Gemini's real network method with a mock that returns our pretend result.
    mock_create = Mock(return_value=fake_interaction)
    monkeypatch.setattr(main.gemini_client.interactions, "create", mock_create)

    #Send a normal request to FastAPI; no real Gemini request is made.
    response = client.post(
        "/chat", 
        json={"message": "Hello, Jarvis!"}
        )

    #Verify FastAPI preserved the frontend response shape.
    assert response.status_code == 200
    assert response.json() == {"response": "Hello from mocked Gemini!"}

    #Verify our backend forwarded the correct model and user message to Gemini.
    mock_create.assert_called_once_with(
        model="gemini-3.8-flash",
        input="Hello, Jarvis!"
    )



def test_chat_hides_gemini_errors(monkeypatch):
    # Simulate a low-level upstream failure that the frontend should never see.
    def fail_to_generate(*args, **kwargs):
        raise ConnectionError("Internal Gemini connection details")

    # Replace the real Gemini call with the failing pretend version.
    monkeypatch.setattr(
        main.gemini_client.interactions,
        "create",
        fail_to_generate,
    )

    # Call the route normally, as the frontend would.
    response = client.post(
        "/chat",
        json={"message": "Hello, Jarvis."},
    )

    # Verify the backend translates the internal failure into a safe API error.
    assert response.status_code == 502
    assert response.json() == {
        "detail": "Jarvis could not get a response.",
    }


def test_chat_rejects_an_empty_message():
    # Send invalid JSON input without calling Gemini.
    response = client.post("/chat", json={"message": ""})

    # Pydantic should reject the empty message before the route body runs.
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "message"]


def test_chat_allows_cors_preflight_from_the_web_app():
    # Simulate the browser's OPTIONS request before a cross-origin JSON POST.
    response = client.options(
        "/chat",
        headers={
            "Origin": "http://localhost:8081",
            "Access-Control-Request-Method": "POST",
        },
    )

    # The CORS middleware must allow the browser to send the real POST afterward.
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "*"
    assert "POST" in response.headers["access-control-allow-methods"]
