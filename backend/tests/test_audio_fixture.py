from pathlib import Path
import wave


def test_bundled_chime_is_decodable_pcm_not_mock_id3_bytes():
    source = Path(__file__).resolve().parents[2] / "assets/audio/isolation-chime.wav"
    with wave.open(str(source), "rb") as audio:
        assert audio.getnchannels() == 1
        assert audio.getsampwidth() == 2
        assert audio.getframerate() == 24000
        assert audio.getnframes() == 24000
        data = audio.readframes(audio.getnframes())
        assert len(data) == 48000 and any(data)
