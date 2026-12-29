"""Convert verified CBZ pages to a readable copy in a bounded child process."""

import os
import re
import resource
import sys
import zipfile
from pathlib import Path

from PIL import Image

from app.importing.ebook_probe import IMAGE_FORMATS, inspect_cbz


def main():
    resource.setrlimit(resource.RLIMIT_CPU, (50, 50))
    resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
    resource.setrlimit(resource.RLIMIT_FSIZE, (250 * 1024**2, 250 * 1024**2))
    source, destination = map(int, sys.argv[1:])
    if inspect_cbz(source)["pages"] > 600:
        raise ValueError
    with (
        os.fdopen(source, "rb") as stream,
        zipfile.ZipFile(stream) as comic,
        os.fdopen(destination, "w+b") as out,
    ):
        pages = [n for n in comic.namelist() if Path(n).suffix.lower()[1:] in IMAGE_FORMATS]
        pages.sort(
            key=lambda n: [int(t) if t.isdigit() else t.casefold() for t in re.split(r"(\d+)", n)]
        )
        for i, page in enumerate(pages):
            with comic.open(page) as entry, Image.open(entry) as img:
                img.convert("RGB").save(out, format="PDF", append=i > 0, resolution=150, quality=92)


if __name__ == "__main__":
    main()
