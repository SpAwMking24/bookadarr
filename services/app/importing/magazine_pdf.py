"""Turn any readable magazine file into the PDF the built-in reader shows."""

import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

# Best first: page scans keep their layout, reflowed ebook text does not.
READABLE = (".pdf", ".cbz", ".cbr", ".epub", ".azw3", ".mobi", ".azw", ".fb2")
COMIC = {".cbz", ".cbr"}


def preference(path):
    return READABLE.index(Path(path).suffix.lower())


def readable(path):
    return Path(path).suffix.lower() in READABLE


def _run(args, *, folder=None, fds=(), timeout=200):
    """A bounded child that never sees this app's settings or secrets."""
    environment = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
    if folder:
        environment |= {
            "HOME": str(folder),
            "TMPDIR": str(folder),
            "CALIBRE_CONFIG_DIRECTORY": str(Path(folder, "config")),
            "QT_QPA_PLATFORM": "offscreen",
            "QTWEBENGINE_DISABLE_SANDBOX": "1",
        }
    process = subprocess.Popen(
        args,
        pass_fds=fds,
        cwd=folder,
        env=None if args[0] == sys.executable else environment,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        if process.wait(timeout):
            raise ValueError("The file could not be converted")
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Converting the file took too long") from exc
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()


def _copy(fd, output):
    os.lseek(fd, 0, os.SEEK_SET)
    while chunk := os.read(fd, 65536):
        output.write(chunk)
    output.flush()


def write_pdf(fd, suffix, output):
    """Copy a PDF, or convert a comic or ebook, from an open file into output."""
    suffix = suffix.lower()
    head = os.pread(fd, 8, 0)
    if suffix == ".pdf":
        if not head.startswith(b"%PDF-"):
            raise ValueError("Not a PDF")
        _copy(fd, output)
    elif suffix not in READABLE:
        raise ValueError("Unsupported file")
    else:
        with tempfile.TemporaryDirectory() as folder:
            if suffix in COMIC:
                # Comic archives are often mislabelled, so go by their first bytes.
                source = fd
                packed = None
                if head.startswith(b"Rar!"):
                    original = Path(folder, "comic.cbr")
                    with original.open("wb") as copy:
                        _copy(fd, copy)
                    _run(
                        ["bsdtar", "-cf", "comic.cbz", "--format", "zip", "@comic.cbr"],
                        folder=folder,
                        timeout=60,
                    )
                    packed = os.open(Path(folder, "comic.cbz"), os.O_RDONLY)
                    source = packed
                try:
                    os.lseek(source, 0, os.SEEK_SET)
                    _run(
                        [
                            sys.executable,
                            "-m",
                            "app.importing.comic_pdf",
                            str(source),
                            str(output.fileno()),
                        ],
                        fds=(source, output.fileno()),
                        timeout=90,
                    )
                finally:
                    if packed is not None:
                        os.close(packed)
            else:
                with Path(folder, "book" + suffix).open("wb") as copy:
                    _copy(fd, copy)
                _run(["ebook-convert", "book" + suffix, "book.pdf"], folder=folder)
                with Path(folder, "book.pdf").open("rb") as made:
                    _copy(made.fileno(), output)
    size = output.seek(0, os.SEEK_END)
    output.seek(0)
    if output.read(5) != b"%PDF-":
        raise ValueError("Incomplete PDF")
    output.seek(max(0, size - 4096))
    if b"%%EOF" not in output.read():
        raise ValueError("Incomplete PDF")
    output.seek(0, os.SEEK_END)
