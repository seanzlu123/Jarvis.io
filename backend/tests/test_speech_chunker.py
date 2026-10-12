from speech_chunker import SpeechPhraseChunker


def test_streams_useful_phrases_instead_of_individual_tokens():
    chunker = SpeechPhraseChunker(first_target_chars=12, later_target_chars=20)
    assert chunker.feed("Here is the answer. More is") == ["Here is the answer."]
    assert chunker.feed(" coming soon!") == ["More is coming soon!"]
    assert chunker.finish() == []


def test_avoids_decimal_abbreviation_initial_and_name_splits():
    chunker = SpeechPhraseChunker(first_target_chars=5, later_target_chars=5)
    assert chunker.feed("Dr. Robert Downey Jr. has $4.2 million. Next point.") == [
        "Dr. Robert Downey Jr. has $4.2 million.",
        "Next point.",
    ]


def test_flush_emits_short_tail_once():
    chunker = SpeechPhraseChunker()
    for token in ("Robert ", "Downey ", "Jr."):
        assert chunker.feed(token) == []
    assert chunker.finish() == ["Robert Downey Jr."]
    assert chunker.finish() == []


def test_short_complete_first_sentence_emits_before_finish():
    chunker = SpeechPhraseChunker()
    assert chunker.feed("I hear you loud and clear.") == [
        "I hear you loud and clear."
    ]
    assert chunker.finish() == []


def test_tiny_sentence_waits_for_finish_to_preserve_prosody():
    chunker = SpeechPhraseChunker()
    assert chunker.feed("Yes.") == []
    assert chunker.finish() == ["Yes."]
