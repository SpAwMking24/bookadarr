from app.domain.title_matching import compatible_title


def test_listing_with_series_position_matches_base_title():
    assert compatible_title("The Iron Trial Book One of the Magisterium (Unabridged)", "The Iron Trial")


def test_other_titles_still_differ():
    assert not compatible_title("Dune Messiah", "Dune")
    assert not compatible_title("Dune Book Two", "Dune")
