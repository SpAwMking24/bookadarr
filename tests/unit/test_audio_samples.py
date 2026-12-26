from app.api.metadata import match_audio_sample

PREVIEW = "https://audio-ssl.itunes.apple.com/sample.m4a"


def entry(title, author="Clive Cussler", url=PREVIEW):
    return {
        "collectionName": title,
        "artistName": author,
        "previewUrl": url,
        "collectionViewUrl": "https://books.apple.com/audiobook/1",
    }


def test_sample_ignores_edition_notes_and_subtitles():
    found = match_audio_sample(
        [entry("Atlantis Found: A Dirk Pitt Novel (Unabridged)")], "Atlantis Found", "Clive Cussler"
    )
    assert found == {"url": PREVIEW, "link": "https://books.apple.com/audiobook/1"}


def test_sample_never_uses_a_near_miss():
    results = [
        entry("Atlantis Found Again"),
        entry("Atlantis Found", author="Someone Else"),
        entry("Atlantis Found", url="https://example.com/sample.m4a"),
    ]
    assert match_audio_sample(results, "Atlantis Found", "Clive Cussler") is None
    assert match_audio_sample([entry("Atlantis Found")], "Atlantis Found", "") is None
