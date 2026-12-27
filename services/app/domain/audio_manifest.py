"""Conservative track-name evidence before downloaded metadata is available."""

import re

from app.domain.catalog_titles import parse_title_labels
from app.domain.title_matching import compatible_title, exact_title_key

TRACK = re.compile(
    r"(?:(?:disc|cd|part)\s*(\d{1,4})(?:\s+|(?=track|chapter)))?"
    r"(?:(?:track|chapter)\s*)?(\d{1,4})"
)

ROMAN = r"(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})"
SECTION = re.compile(
    rf"(?:\d{{1,3}} )?part ?(\d{{1,3}}|{ROMAN})\b.*? ?\bchapter ?(\d{{1,4}})(?: .*)?"
)
PROLOGUE = re.compile(r"(?:\d{1,3} )?prologue(?: (\d{1,2}))?(?: .*)?")
EPILOGUE = re.compile(r"(?:\d{1,3} )?epilogue(?: (\d{1,2}))?(?: .*)?")


def part_number(value):
    """Read a part number written in digits or Roman numerals."""
    value = value.casefold()
    if value.isdigit():
        return int(value)
    digits = [{"i": 1, "v": 5, "x": 10}[char] for char in value]
    return sum(
        -digit if digit < following else digit
        for digit, following in zip(digits, [*digits[1:], 0], strict=True)
    )


def _natural(name):
    return [int(text) if text.isdigit() else text for text in re.split(r"(\d+)", name)]


def sectioned_tracks(stems, title=""):
    """Order one book divided into named parts whose chapter numbers run on.

    Require parts 1..K and chapters 1..N with no gap or repeat, so two books or a
    missing middle part never qualify. Filename order must agree, because some
    libraries play files in that order.
    """
    key = exact_title_key(title)
    names = [exact_title_key(stem).removeprefix(key + " ") for stem in stems]
    order, parts, chapters = [], {}, []
    extras = {0: [], 2: []}
    for name in names:
        if match := SECTION.fullmatch(name):
            part, chapter = part_number(match[1]), int(match[2])
            parts.setdefault(part, []).append(chapter)
            chapters.append(chapter)
            order.append((1, chapter))
            continue
        for place, pattern in ((0, PROLOGUE), (2, EPILOGUE)):
            if match := pattern.fullmatch(name):
                extras[place].append(int(match[1] or 1))
                order.append((place, extras[place][-1]))
                break
        else:
            return []
    if len(parts) < 2 or sorted(parts) != list(range(1, len(parts) + 1)):
        return []
    if any(
        sorted(found) != list(range(1, len(found) + 1)) for found in (chapters, *extras.values())
    ):
        return []
    if any(max(parts[number]) >= min(parts[number + 1]) for number in range(1, len(parts))):
        return []
    ranked = sorted(range(len(names)), key=order.__getitem__)
    if ranked != sorted(range(len(names)), key=lambda index: _natural(names[index])):
        return []
    ranks = {index: rank for rank, index in enumerate(ranked, 1)}
    return [ranks[index] for index in range(len(names))]


def numbered_positions(stems, title=""):
    """Return unique disc/track positions established by numbered names.

    Accept equivalent title spellings, not other book titles or arbitrary suffixes.
    Completeness still requires inspection of the downloaded recording.
    """
    stems = list(stems)
    if sections := sectioned_tracks(stems, title):
        return [(1, track) for track in sections]
    key = exact_title_key(title)
    positions, seen = [], set()
    for stem in stems:
        name = exact_title_key(stem).removeprefix(key + " ")
        # "01 Shock Wave" numbers a track as clearly as "Shock Wave 01".
        match = TRACK.fullmatch(name) or TRACK.fullmatch(name.removesuffix(" " + key))
        if not match:
            return []
        position = (int(match[1] or 1), int(match[2]))
        if min(position) < 1 or position in seen:
            return []
        seen.add(position)
        positions.append(position)
    return positions


def distinct_numbered_tracks(stems, title):
    return bool(numbered_positions(stems, title))


def single_part_name(stem, title):
    """Explicit chapter/part evidence, excluding a book whose actual title matches."""
    return not compatible_title(stem, title) and bool(
        parse_title_labels(stem).part
        or re.fullmatch(
            r"(?:chapter|track|part|disc|cd)\s*\d{1,4}",
            exact_title_key(stem).removeprefix(exact_title_key(title) + " "),
        )
    )
