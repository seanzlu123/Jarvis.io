from fastapi import FastAPI
from pydantic import BaseModel, Field

# Create the Jarvis backend application object.
app = FastAPI()

# Return a simple JSON response so we can verify the backend is running.
@app.get("/health")
def health():
    return {"status": "ok"}


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


@app.post("/chat")
def chat(request: ChatRequest):
    return {"response": f"Jarvis received: {request.message}"}
