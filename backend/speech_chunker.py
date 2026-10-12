"""Pure incremental text-to-speech phrase chunking."""

import re

ABBREVIATIONS = {
    "mr.", "mrs.", "ms.", "dr.", "prof.", "sr.", "jr.", "st.",
    "vs.", "etc.", "e.g.", "i.e.", "a.m.", "p.m.",
}


class SpeechPhraseChunker:
    def __init__(
        self,
        *,
        first_target_chars: int = 36,
        later_target_chars: int = 72,
        hard_max_chars: int = 140,
        early_sentence_min_chars: int = 18,
    ) -> None:
        self.buffer = ""
        self.first_target_chars = first_target_chars
        self.later_target_chars = later_target_chars
        self.hard_max_chars = hard_max_chars
        self.early_sentence_min_chars = early_sentence_min_chars
        self.emitted = 0

    def feed(self, delta: str) -> list[str]:
        self.buffer += delta
        chunks: list[str] = []
        while boundary := self._boundary():
            chunk = self.buffer[:boundary].strip()
            self.buffer = self.buffer[boundary:].lstrip()
            if chunk:
                chunks.append(chunk)
                self.emitted += 1
        return chunks

    def finish(self) -> list[str]:
        final = self.buffer.strip()
        self.buffer = ""
        if not final:
            return []
        self.emitted += 1
        return [final]

    def flush_waited(self, seconds: float) -> list[str]:
        """Time-based escape hatch, preserving a useful multi-word boundary."""
        if seconds < .25 or len(self.buffer.strip()) < 24:
            return []
        boundary = self.buffer.rfind(" ")
        if boundary < 18 or len(self.buffer[:boundary].split()) < 4:
            return []
        phrase = self.buffer[:boundary].strip()
        self.buffer = self.buffer[boundary:].lstrip()
        self.emitted += 1
        return [phrase]

    def _boundary(self) -> int | None:
        target = self.first_target_chars if self.emitted == 0 else self.later_target_chars
        for index, character in enumerate(self.buffer):
            end = index + 1
            if character in "!?;:":
                if end >= target or (
                    self.emitted == 0 and end >= self.early_sentence_min_chars
                ):
                    return end
            if character == "." and self._safe_period(index):
                if end >= target or (
                    self.emitted == 0 and end >= self.early_sentence_min_chars
                ):
                    return end
            if character == "," and end >= target + 24:
                return end
        if len(self.buffer) < self.hard_max_chars:
            return None
        whitespace = self.buffer.rfind(" ", target, self.hard_max_chars + 1)
        return whitespace if whitespace > 0 else self.hard_max_chars

    def _safe_period(self, index: int) -> bool:
        if index > 0 and index + 1 < len(self.buffer):
            if self.buffer[index - 1].isdigit() and self.buffer[index + 1].isdigit():
                return False
        prefix = self.buffer[: index + 1]
        token_match = re.search(r"(?:\b[A-Za-z](?:\.[A-Za-z])*)?\b[A-Za-z]+\.$", prefix)
        token = token_match.group(0).lower() if token_match else ""
        if token in ABBREVIATIONS or re.fullmatch(r"(?:[a-z]\.){1,4}", token):
            return False
        return index + 1 == len(self.buffer) or self.buffer[index + 1].isspace()
