"""Non-book companions that do not require an import decision."""

from pathlib import PurePosixPath

EXTRA_EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".cue",
    ".nfo",
    ".txt",
    ".sfv",
    ".m3u",
    ".m3u8",
    ".opf",
    ".url",
    ".html",
    ".htm",
    ".md",
    ".md5",
    ".log",
    ".gif",
    ".ini",
    ".db",
    ".json",
    ".xml",
}
# Same book in a format the importer leaves out; never needs its own review.
COPY_EXTENSIONS = {".mobi", ".azw3", ".azw", ".fb2", ".lit"}


def is_extra(path):
    return PurePosixPath(path).suffix.lower() in EXTRA_EXTENSIONS
