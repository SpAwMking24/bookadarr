from app.api.magazine_search import merge_issues


def row(title, date="", cover="", sample=None, url=None):
    return dict(
        title=title,
        date=date,
        cover=cover,
        sample=sample,
        publisher="",
        description="",
        url=url or title,
    )


def test_merges_sources_and_builds_consistent_titles():
    google = [row("Linux Format", "2008-07", sample="abc")]
    archive = [
        row("Linux Format 107July 2008", cover="c.jpg"),
        row("Linux Format 2007 02(89)"),
        row("Linux Format - Russian - 2008", "2008-01-01"),
        row("Linux Answers Issue 1 (Linux Format Issue 0)"),
    ]
    issues = merge_issues("Linux Format", google, archive)
    assert [i["title"] for i in issues] == ["Jul 2008", "Feb 2007 · Issue 89"]
    assert (issues[0]["cover"], issues[0]["sample"]) == ("c.jpg", "abc")


def test_title_date_beats_upload_date_and_books_are_left_out():
    issues = merge_issues(
        "The Beano",
        [
            row("The Beano book of amazing animals", "1999-01-01"),
            row("Beano Issue 54 ( November 1998)", "2026-10-16"),
            row("The Beano", "1987-01-01"),
        ],
    )
    assert [(i["title"], i["year"]) for i in issues] == [
        ("Nov 1998 · Issue 54", 1998),
        ("1987", 1987),
    ]
