from contextlib import contextmanager
from fastapi.testclient import TestClient
from auth import issue_token


class AuthenticatedTestClient(TestClient):
    def request(self, *args, **kwargs):
        kwargs["headers"] = {
            "Authorization": "Bearer " + issue_token("test-principal"),
            **(kwargs.get("headers") or {}),
        }
        return super().request(*args, **kwargs)

    @contextmanager
    def websocket_connect(self, *args, **kwargs):
        with super().websocket_connect(*args, **kwargs) as socket:
            socket.send_json(
                {"type": "authenticate", "access_token": issue_token("test-principal")}
            )
            yield socket
