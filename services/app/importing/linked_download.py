"""Use the saved book association for one complete, unambiguous download."""

import re
from dataclasses import dataclass
from pathlib import PurePosixPath
from types import SimpleNamespace
from uuid import UUID

from sqlalchemy import select

from app.db.models import AcquisitionSelection, DownloadAttempt, Version
from app.domain.book_sources import identity
from app.domain.catalog_titles import display_title
from app.domain.identity import normalized
from app.domain.release_profiles import indexer_title_authors, release_names_book
from app.domain.series_identity import (
    position_key,
    series_name,
    title_is_series_name,
    title_outside_series_note,
    title_outside_series_prefix,
)
from app.domain.title_matching import compatible_title, exact_title_key
from app.domain.work_graph import canonical_work
from app.importing.file_editions import attach_file_edition
from app.importing.match_evidence import group_evidence, language_key

MULTIPLE_IDENTIFIERS = "Multiple edition identifiers require review"
UNSUPPORTED_IDENTIFIERS = "Catalog identifiers do not support all embedded assertions"


def request_file_conflicts(
    work,
    release,
    facts,
    *,
    series=(),
    reviewed_collection=False,
    verified_titles=(),
    edition_language=None,
):
    """Absent tags are neutral; contradictory tags need a different download or correction."""
    catalog = {"title": work.title, "authors": work.authors, "series": list(series)}
    title_agrees = bool(facts.titles) and all(
        compatible_title(value, work.title, allow_extra_subtitle=reviewed_collection)
        or (title_outside_series_note(value, catalog) is not None)
        or (title_outside_series_prefix(value, catalog) is not None)
        or title_is_series_name(value, series)
        or value in verified_titles
        for value in facts.titles
    )
    authors = sorted(normalized(name) for name in work.authors)
    conflicts = list(facts.issues)
    # Several ISBNs can describe formats of the same book. Independent title
    # and author tags can confirm a book request without selecting an edition.
    if (
        title_agrees
        and authors
        and facts.authors
        and all(set(names) & set(authors) for names in facts.authors)
    ):
        conflicts = [issue for issue in conflicts if issue != MULTIPLE_IDENTIFIERS]
    if facts.titles and not title_agrees:
        conflicts.append("The files name a different book")
    if any(
        # Audio tags can include the narrator alongside a known author.
        not set(names).intersection(authors)
        or (
            release.get("medium") != "audio"
            and release.get("source") != "audiobookbay"
            and not set(names).issubset(authors)
        )
        for names in facts.authors
    ):
        conflicts.append("The files name a different author")
    expected = edition_language or language_key(work.language)
    if expected and any(value != expected for value in facts.languages):
        conflicts.append("The files use a different language")
    return conflicts


def _contains_phrase(haystack: str, needle: str) -> bool:
    return bool(needle) and bool(re.search(rf"(?<!\w){re.escape(needle)}(?!\w)", haystack))


def _filename_agrees(file_paths, work) -> bool:
    title = normalized(display_title(work.title))
    authors = [normalized(name) for name in work.authors if normalized(name)]
    if not file_paths or not title or not authors:
        return False
    for path in file_paths:
        stem = normalized(PurePosixPath(path).stem)
        if _contains_phrase(stem, title) and any(
            _contains_phrase(stem, author) for author in authors
        ):
            return True
    return False


def named_ebook(work, release, facts, file_paths):
    """Use a complete title and credit even when the file has no catalog edition."""
    if release.get("medium") != "ebook" or len(file_paths) != 1 or facts.issues:
        return False
    title = exact_title_key(work.title)
    if (
        not title
        or not work.authors
        or not file_paths[0].lower().endswith((".epub", ".pdf", ".cbz"))
    ):
        return False
    names = {exact_title_key(name) for name in work.authors if name}
    credited = {f"{title} {name}" for name in names} | {f"{name} {title}" for name in names}
    listed = exact_title_key(release.get("title") or "")
    while listed.split() and listed.split()[-1] in {"epub", "pdf", "cbz", "ebook"}:
        listed = listed.rpartition(" ")[0]
    stem = exact_title_key(PurePosixPath(file_paths[0]).stem)
    # Do not use substring matches: "Study guide", sequels and packs are not the book.
    if listed not in credited | {title}:
        return False
    if facts.titles and any(exact_title_key(value) != title for value in facts.titles):
        return False
    authors = {normalized(name) for name in work.authors}
    if facts.authors and any(not set(credit) <= authors for credit in facts.authors):
        return False
    return (listed in credited and (stem == title or bool(facts.titles))) or stem in credited


def agrees_with_request(
    work, release, facts, *, series=(), verified_titles=(), file_paths=(), edition_language=None
):
    # Missing tags are common in M4B files. Conflicting tags still require review.
    if request_file_conflicts(
        work,
        release,
        facts,
        series=series,
        verified_titles=verified_titles,
        edition_language=edition_language,
    ) or work.metadata_fields.get("identity_rejected"):
        return False
    title = display_title(work.title)
    authors = sorted(normalized(name) for name in work.authors)
    if not title or not authors:
        return False
    catalog = {"title": work.title, "authors": work.authors, "series": list(series)}
    credited_source = release.get("source") in {"audiobookbay", "prowlarr"}
    file_titles_agree = bool(facts.titles) and all(
        compatible_title(value, work.title)
        or (title_outside_series_note(value, catalog) is not None)
        or (title_outside_series_prefix(value, catalog) is not None)
        or title_is_series_name(value, series)
        or value in verified_titles
        for value in facts.titles
    )
    file_authors_cover = bool(facts.authors) and all(
        set(authors) & set(value) for value in facts.authors
    )
    file_authors_subset = bool(facts.authors) and all(
        value and set(value) & set(authors) for value in facts.authors
    )
    file_corroborated = file_titles_agree and file_authors_cover
    filename_corroborated = _filename_agrees(file_paths, work)
    shown = display_title(release.get("title", ""))
    shown_contains_title = not shown or _contains_phrase(normalized(shown), normalized(title))
    file_identity_confirmed = shown_contains_title and (
        (file_titles_agree and file_authors_subset) or filename_corroborated
    )
    # Proxied releases with an exact catalog author/title pair can identify an
    # otherwise untagged download. The caller has verified the complete manifest.
    # ABB series/credit forms still need independent file corroboration.
    credited_release = named_ebook(work, release, facts, file_paths) or (
        credited_source
        and (file_corroborated or release.get("source") == "prowlarr")
        and bool(
            indexer_title_authors(
                SimpleNamespace(
                    source=release["source"],
                    title=release.get("title", ""),
                    raw_title=release.get("raw_title") or release.get("title", ""),
                    authors=[],
                ),
                catalog if file_corroborated else {**catalog, "series": []},
            )
        )
    )
    # The same full title-and-author name that allowed the automatic download also
    # identifies untagged files. Contradictory tags are still rejected below.
    credited_release = credited_release or (
        credited_source and release_names_book(release.get("title"), catalog)
    )
    if (
        not compatible_title(shown, work.title)
        and not credited_release
        and not file_identity_confirmed
    ):
        return False
    if facts.titles and not file_titles_agree:
        return False
    if any(
        not (value and set(value) & set(authors)) and not (credited_source and file_corroborated)
        for value in facts.authors
    ):
        return False
    release_authors = sorted(normalized(name) for name in release.get("authors", []))
    if release_authors and not (set(release_authors) & set(authors)):
        return False
    if (
        not release_authors
        and not facts.authors
        and not credited_release
        and not filename_corroborated
    ):
        return False
    return True


@dataclass(frozen=True)
class RequestFileMatch:
    work_id: UUID
    titles: tuple[str, ...]
    conflicts: list[str]
    agrees: bool
    edition_language: str | None = None
    numbered_prefix: bool = False
    verified_credits: tuple[tuple[str, ...], ...] = ()


def reviewed_language_matches(match, facts, language):
    """Only a single explicitly acknowledged language may differ in a manual review."""
    return bool(
        language
        and match.conflicts == ["The files use a different language"]
        and facts.languages == [language]
        and not facts.issues
    )


def merged_ebook_language(work, frozen, group, facts):
    """A merged work's default language need not describe this particular edition."""
    from app.domain.acquisition import language_accepts

    rule = frozen.get("requirements") or {}
    if (
        not frozen.get("origin_work_id")
        or str(work.id) == str(frozen["origin_work_id"])
        or rule.get("medium") != "ebook"
        or group.medium != "ebook"
        or rule.get("version_id")
        or frozen.get("collection_review")
        or facts.issues
        or len(facts.languages) != 1
        or not facts.titles
        or not work.authors
        or not facts.authors
        or work.metadata_fields.get("identity_rejected")
    ):
        return None
    observed = language_key(facts.languages[0])
    if not re.fullmatch(r"[a-z]{2,3}(?:-[a-z]{4})?", observed) or observed in {
        "und",
        "mul",
        "zxx",
        "mis",
    }:
        return None
    if not language_accepts(rule.get("language"), observed):
        return None
    listed = language_key(frozen["release"].get("language"))
    if listed and listed not in {"und", observed}:
        return None
    authors = {normalized(name) for name in work.authors}
    title = exact_title_key(work.title)
    if not title or not all(exact_title_key(value) == title for value in facts.titles):
        return None
    if not all(set(names) == authors for names in facts.authors):
        return None
    return observed


def transfer_series_titles(work, frozen, group, facts, series):
    """Corroborate a numbered album suffix against the saved single-book folder."""
    rule = frozen.get("requirements") or {}
    if (
        group.medium != "audio"
        or rule.get("medium") != "audio"
        or rule.get("version_id")
        or frozen.get("collection_review")
        or frozen.get("selected_paths")
        or len(facts.titles) != 1
        or facts.issues
        or not work.authors
        or work.metadata_fields.get("identity_rejected")
    ):
        return ()
    folder = (frozen.get("descriptor") or {}).get("name") or ""
    parts = re.split(r"\s+[-–—]\s+", folder.strip(), maxsplit=2)
    if len(parts) != 3:
        return ()
    author, label, title = parts
    if exact_title_key(author) not in {exact_title_key(name) for name in work.authors}:
        return ()
    title = re.sub(r"\s+\(\d{4}\)$", "", title)
    if not work.title or exact_title_key(title) != exact_title_key(work.title):
        return ()
    numbered = re.fullmatch(r"(.+?)\s+#?(\d{1,4})", label)
    if not numbered:
        return ()
    name, number = series_name(numbered[1]), position_key(numbered[2])
    if not name or not number:
        return ()
    # Missing metadata is not a contradiction. Never replace a known series or number.
    if series:
        known = [s for s in series if series_name(s.get("name", "")) == name]
        if not known or any(
            s.get("position") and position_key(s["position"]) != number for s in known
        ):
            return ()
    base, _, note = facts.titles[0].rpartition(":")
    suffix = re.fullmatch(r"\s*(.+?),\s*(?:book|volume|vol\.?)\s+#?(\d{1,4})", note, re.I)
    if (
        not suffix
        or exact_title_key(base) != exact_title_key(work.title)
        or series_name(suffix[1]) != name
        or position_key(suffix[2]) != number
    ):
        return ()
    return tuple(facts.titles)


def catalog_credits(names, authors):
    """Resolve complete credits only. Never discard an unrecognised coauthor."""
    known = {normalized(name) for name in authors if name}

    def resolve(value):
        if value in known:
            return value
        last, comma, first = value.partition(",")
        if comma and first and last:
            direct = normalized(f"{first} {last}")
            if direct in known:
                return direct
        return None

    credits = set()
    for name in names:
        value = normalized(name)
        if direct := resolve(value):
            credits.add(direct)
            continue
        parts = re.split(r"\s+(?:and|&|with)\s+|;\s*", value)
        if len(parts) == 1:
            parts = value.split(", ")
        resolved = [resolve(part.strip()) for part in parts]
        if not all(resolved):
            return list(names)
        credits.update(resolved)
    return sorted(credits)


def numbered_book_prefix(work, frozen, group, facts, series):
    """A numbered prefix may be absent from the catalogue. Never infer a series
    membership from it: verify the complete book name against the saved release.
    """
    rule, release = frozen["requirements"], frozen["release"]
    title = exact_title_key(work.title or "")
    if (
        len(facts.titles) != 1
        or set(facts.issues) - {MULTIPLE_IDENTIFIERS}
        or (facts.issues and not facts.authors)
        or not title
        or rule.get("version_id")
        or frozen.get("collection_review")
        or group.medium not in {"ebook", "audio"}
        or rule.get("medium") != group.medium
        or release.get("medium") not in {None, group.medium}
        or exact_title_key(release.get("title") or "") != title
    ):
        return False
    prefix = re.fullmatch(
        r"([^\W\d_][^\d:|–—\[\]]{1,85}?)\s+(?:(?:book|bk|vol(?:ume)?)\.?\s*)?"
        r"#?(\d{1,3})\s*(?:[-–—:|•·])\s*(.+)",
        normalized(facts.titles[0]),
    )
    if not prefix or exact_title_key(prefix[3]) != title:
        return False
    name, number = series_name(prefix[1]), position_key(prefix[2])
    if (
        not name
        or not number
        or re.search(
            r"\b(?:guide|summary|workbook|companion|sample|preview|excerpt|collection|"
            r"omnibus|bundle|chapters?|parts?|volumes?|books?|box set|abridged|adaptation)\b",
            name,
        )
    ):
        return False
    if not series:
        return True
    known = [
        entry
        for entry in series
        if series_name(entry.get("name", "")) in {name, name + " adventure", name + " adventures"}
    ]
    return bool(known) and all(
        not entry.get("position") or position_key(entry["position"]) == number for entry in known
    )


async def file_match(db, work, selection, inspection, group):
    """One request-scoped decision for automatic import, candidates and review."""
    facts = group_evidence(inspection.snapshot, group)
    catalog = {
        "title": work.title,
        "series": (await identity(db, work, selection.owner_id))["series"],
    }
    titles = tuple(
        value
        for value in facts.titles
        if compatible_title(value, work.title)
        or title_outside_series_note(value, catalog) is not None
        or title_outside_series_prefix(value, catalog) is not None
    )
    numbered = numbered_book_prefix(work, selection.frozen, group, facts, catalog["series"])
    release = selection.frozen["release"]
    if numbered:
        titles = tuple(facts.titles)
        facts = facts.model_copy(
            update={"authors": [catalog_credits(names, work.authors) for names in facts.authors]}
        )
        release = {
            **release,
            "authors": catalog_credits(release.get("authors") or [], work.authors),
        }
    elif len(titles) != len(facts.titles):
        from app.importing.series_identity import corroborated_titles

        titles = transfer_series_titles(
            work, selection.frozen, group, facts, catalog["series"]
        ) or await corroborated_titles(
            db, work, selection, inspection, group, facts, catalog["series"]
        )
    edition_language = merged_ebook_language(work, selection.frozen, group, facts)
    options = {
        "series": catalog["series"],
        "verified_titles": titles,
        "edition_language": edition_language,
    }
    file_paths = [file.path for file in getattr(group, "files", ())]
    if (selection.frozen.get("automatic_selection") or {}).get("chosen_by_user"):
        # The reader picked this exact release for this book; take the files on trust.
        return RequestFileMatch(work.id, titles or tuple(facts.titles), [], True)
    return RequestFileMatch(
        work.id,
        titles,
        request_file_conflicts(work, release, facts, **options),
        agrees_with_request(work, release, facts, file_paths=file_paths, **options),
        edition_language,
        numbered,
        tuple(tuple(names) for names in facts.authors) if numbered else (),
    )


async def inspection_match(db, inspection, group):
    row = (
        await db.execute(
            select(AcquisitionSelection, DownloadAttempt)
            .join(DownloadAttempt, DownloadAttempt.selection_id == AcquisitionSelection.id)
            .where(DownloadAttempt.inspection_id == inspection.id)
        )
    ).one_or_none()
    if not row:
        return None
    selection, attempt = row
    if selection.frozen.get("collection_review"):
        return None
    from app.domain import download_memberships

    if len(await download_memberships.for_attempt(db, attempt.id)) != 1:
        return None
    work = await canonical_work(db, UUID(selection.frozen["origin_work_id"]))
    return await file_match(db, work, selection, inspection, group)


def exact_download_title(work, frozen, group, facts, candidates, *, numbered=False):
    """An inspected title can identify a single requested format without author tags."""
    rule, release = frozen["requirements"], frozen["release"]
    title = exact_title_key(work.title or "")
    if (
        not title
        or group.medium not in {"ebook", "audio"}
        or rule.get("medium") != group.medium
        or rule.get("version_id")
        or frozen.get("collection_review")
        or work.metadata_fields.get("identity_rejected")
        or facts.issues
        or request_file_conflicts(
            work, release, facts, verified_titles=facts.titles if numbered else ()
        )
        or any(candidate.work_id != work.id for candidate in candidates)
    ):
        return False
    authors = {normalized(name) for name in work.authors}
    credits = {normalized(name) for name in release.get("authors") or [] if name}
    if credits and not credits.intersection(authors):
        return False
    # Never use the requested title or the listing alone as proof. Album tags
    # identify a whole recording; individual chapter titles do not.
    if facts.titles:
        return numbered or all(exact_title_key(value) == title for value in facts.titles)
    paths = [f.path for f in group.files if getattr(f, "role", "media") == "media"]
    return len(paths) == 1 and exact_title_key(PurePosixPath(paths[0]).stem) == title


async def linked_version(db, approver, selection, inspection, group, grouping_revision, *, match):
    # Specific-edition requests must retain their stronger edition evidence.
    rule = selection.frozen["requirements"]
    if rule.get("version_id") or rule["medium"] != group.medium:
        return None
    work = await canonical_work(db, UUID(selection.frozen["origin_work_id"]))
    facts = group_evidence(inspection.snapshot, group)
    decision = await file_match(db, work, selection, inspection, group)
    if not decision.agrees and not exact_download_title(
        work, selection.frozen, group, facts, match.candidates, numbered=decision.numbered_prefix
    ):
        return None
    identified = [candidate for candidate in match.candidates if candidate.identifier_match]
    if identified:
        if MULTIPLE_IDENTIFIERS in facts.issues:
            # Preserve the assertions in the file-edition evidence, but do not
            # arbitrarily pick one ISBN's edition. Known identity or recording
            # conflicts still block the saved-book fallback.
            if any(
                candidate.work_id != work.id or set(candidate.conflicts) - {UNSUPPORTED_IDENTIFIERS}
                for candidate in identified
            ):
                return None
            version, _ = await attach_file_edition(
                db, approver, inspection.id, work.id, group.key, grouping_revision
            )
            return version
        # Missing tags do not undo the saved book selection. Keep the edition
        # when its identifier uniquely belongs to that book, but never erase
        # contradictory tags, another work, or an ambiguous identifier.
        missing = set()
        if not facts.titles:
            missing.add("Embedded title is missing or differs")
        if not facts.authors:
            missing.add("Embedded authors are missing or differ")
        if (
            len(identified) != 1
            or identified[0].work_id != work.id
            or set(identified[0].conflicts) - missing
        ):
            return None
        return await db.get(Version, identified[0].version_id)
    version, _ = await attach_file_edition(
        db, approver, inspection.id, work.id, group.key, grouping_revision
    )
    return version


async def linked_collection_version(
    db, approver, members, inspection, group, grouping_revision, match
):
    """Per-book file evidence must corroborate a reviewed collection mapping."""
    from pathlib import PurePosixPath

    group_paths = {f.path for f in group.files}
    eligible = []
    for member in members:
        review = member.frozen.get("collection_review")
        if not review:
            continue
        root = member.frozen["descriptor"]["name"]
        paths = {
            str(PurePosixPath(p).relative_to(root)) if p.startswith(root + "/") else p
            for p in review["paths"]
        }
        if paths == group_paths:
            eligible.append(member)
    if len(eligible) != 1:
        return None
    member = eligible[0]
    if (
        member.frozen["requirements"].get("version_id")
        or member.frozen["requirements"]["medium"] != group.medium
    ):
        return None
    work = await canonical_work(db, UUID(member.frozen["origin_work_id"]))
    facts = group_evidence(inspection.snapshot, group)
    # A filename or uploader claim cannot supply missing embedded identity here.
    if (
        not facts.titles
        or not facts.authors
        or work.metadata_fields.get("identity_rejected")
        or request_file_conflicts(work, member.frozen["release"], facts, reviewed_collection=True)
    ):
        return None
    identified = [c for c in match.candidates if c.identifier_match]
    if identified:
        if len(identified) != 1 or identified[0].work_id != work.id or identified[0].conflicts:
            return None
        return await db.get(Version, identified[0].version_id)
    version, _ = await attach_file_edition(
        db, approver, inspection.id, work.id, group.key, grouping_revision
    )
    return version
