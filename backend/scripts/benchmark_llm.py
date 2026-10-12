"""Low-cost live LLM benchmark for Jarvis voice policy (not full TTFA)."""

import asyncio
import os
from pathlib import Path
from statistics import median
import sys
from time import perf_counter

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
load_dotenv(BACKEND_DIR / ".env")

from llm import (  # noqa: E402
    LLMConfigurationError,
    LLMProviderError,
    generate_reply,
    model_for_provider,
    stream_openai_reply,
)

PROMPT = "What is two plus two? Answer in one sentence."
HISTORY = [
    {"role": "user", "content": "Keep voice answers concise."},
    {"role": "assistant", "content": "Understood."},
]
MESSAGES = [*HISTORY, {"role": "user", "content": PROMPT}]
RUNS = 5
OPENAI_MODELS = ("gpt-5.6-luna", "gpt-6-luna")


def summary(samples: list[float]) -> dict[str, float]:
    return {
        "min": round(min(samples), 1),
        "median": round(median(samples), 1),
        "max": round(max(samples), 1),
    }


async def benchmark_openai_model(model: str) -> bool:
    ttft_samples: list[float] = []
    full_samples: list[float] = []
    lengths: list[int] = []
    try:
        for _ in range(RUNS):
            started = perf_counter()
            first_delta_at: float | None = None
            chunks: list[str] = []
            async for delta in stream_openai_reply(MESSAGES, "voice", model=model):
                if first_delta_at is None:
                    first_delta_at = perf_counter()
                chunks.append(delta)
            completed = perf_counter()
            if first_delta_at is None:
                raise LLMProviderError("No text delta was returned.")
            ttft_samples.append((first_delta_at - started) * 1_000)
            full_samples.append((completed - started) * 1_000)
            lengths.append(len("".join(chunks)))
    except LLMConfigurationError:
        print(f"openai ({model}): skipped; OPENAI_API_KEY is not configured")
        return False
    except LLMProviderError:
        print(f"openai ({model}): failed; provider request was unsuccessful")
        return False

    print(
        f"openai ({model}): runs={RUNS} "
        f"ttft_ms={summary(ttft_samples)} full_ms={summary(full_samples)} "
        f"response_chars={lengths}"
    )
    return True


def benchmark_gemini_reference() -> bool:
    model = model_for_provider("gemini")
    totals: list[float] = []
    lengths: list[int] = []
    try:
        for _ in range(RUNS):
            started = perf_counter()
            response = generate_reply(MESSAGES, "voice", provider="gemini")
            totals.append((perf_counter() - started) * 1_000)
            lengths.append(len(response))
    except LLMConfigurationError:
        print(f"gemini ({model}): skipped; GEMINI_API_KEY is not configured")
        return False
    except LLMProviderError:
        print(f"gemini ({model}): failed; provider request was unsuccessful")
        return False
    print(
        f"gemini ({model}, non-streaming reference): runs={RUNS} "
        f"full_ms={summary(totals)} response_chars={lengths}"
    )
    return True


async def main() -> None:
    print(
        "Jarvis LLM-only benchmark: identical prompt, history, voice policy, "
        "reasoning effort none for OpenAI; not full voice TTFA"
    )
    results = [await benchmark_openai_model(model) for model in OPENAI_MODELS]
    benchmark_gemini_reference()
    if not all(results):
        print("GPT-5.6/GPT-6 A/B comparison is incomplete until both calls succeed.")


if __name__ == "__main__":
    if os.getenv("JARVIS_BENCHMARK_RUNS"):
        RUNS = max(1, min(10, int(os.environ["JARVIS_BENCHMARK_RUNS"])))
    asyncio.run(main())
