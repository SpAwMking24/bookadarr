from app.api.magazine_search import scan_of


def test_a_scan_is_only_used_for_its_own_issue():
    docs = [
        {"identifier": "nov", "title": "Airgun World 2026-11"},
        {"identifier": "../bad", "title": "Airgun World 2026-12"},
        {"identifier": "dec", "title": "Airgun World", "date": "2026-12-01T00:00:00Z"},
        {"identifier": "other", "title": "Air Rifle Monthly", "date": "2027-01-01"},
    ]
    assert scan_of("Airgun World", "2026-11", docs) == "nov"
    assert scan_of("Airgun World", "2026-12", docs) == "dec"
    assert scan_of("Airgun World", "2027-01", docs) is None
