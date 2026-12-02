"""Unit tests for quality-preserving audiobook and ebook optimization."""

import io
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest
from PIL import Image
from pypdf import PdfReader, PdfWriter

from app.importing.media_optimizer import (
    optimize_audio_file,
    optimize_epub_file,
    optimize_pdf_file,
)


def _generate_wav(path: Path, seconds: int = 8) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:duration={seconds}",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-y",
            str(path),
        ],
        check=True,
    )


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_lossless_wav_converts_to_m4b_and_preserves_seeding_hardlink(tmp_path: Path):
    library_dir = tmp_path / "library"
    seeding_dir = tmp_path / "seeding"
    library_dir.mkdir()
    seeding_dir.mkdir()

    seeding_wav = seeding_dir / "Book.wav"
    _generate_wav(seeding_wav, seconds=6)
    library_wav = library_dir / "Book.wav"
    os.link(seeding_wav, library_wav)
    seeding_inode = seeding_wav.stat().st_ino
    seeding_size = seeding_wav.stat().st_size

    res = optimize_audio_file(library_wav, min_lossy_bytes=1)
    assert res.changed is True
    assert res.reason == "optimized"
    assert res.output == library_dir / "Book.m4b"
    assert res.output.is_file()
    assert not library_wav.exists()
    assert res.optimized_bytes < res.original_bytes * 0.5

    # Seeding hardlink is completely untouched.
    assert seeding_wav.is_file()
    assert seeding_wav.stat().st_ino == seeding_inode
    assert seeding_wav.stat().st_size == seeding_size

    # Re-running on the already-efficient M4B skips it (no generational loss).
    second = optimize_audio_file(res.output, min_lossy_bytes=1)
    assert second.changed is False
    assert second.reason == "already-efficient"


def test_bloated_epub_recompresses_and_preserves_spec(tmp_path: Path):
    epub = tmp_path / "Large Book.epub"
    # Build an uncompressed EPUB with a large high-res cover image and repeated XHTML text.
    img = Image.new("RGB", (3000, 4000), color=(42, 90, 140))
    for y in range(0, 4000, 40):
        for x in range(0, 3000, 40):
            img.putpixel((x, y), ((x * 3) % 256, (y * 5) % 256, 180))
    jpg_buf = io.BytesIO()
    img.save(jpg_buf, format="JPEG", quality=98)
    jpg_bytes = jpg_buf.getvalue()
    chapter_html = ("<html><body>" + "<p>Chapter text paragraph.</p>" * 4000 + "</body></html>").encode()

    with zipfile.ZipFile(epub, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("mimetype", b"application/epub+zip")
        zf.writestr("OEBPS/cover.jpg", jpg_bytes)
        zf.writestr("OEBPS/chapter1.xhtml", chapter_html)

    res = optimize_epub_file(epub, min_bytes=1024)
    assert res.changed is True
    assert res.optimized_bytes < res.original_bytes * 0.6

    with zipfile.ZipFile(epub, "r") as zf:
        infos = zf.infolist()
        assert infos[0].filename == "mimetype"
        assert infos[0].compress_type == zipfile.ZIP_STORED
        assert zf.read("mimetype") == b"application/epub+zip"
        assert zf.read("OEBPS/chapter1.xhtml") == chapter_html
        assert zf.testzip() is None


def test_uncompressed_pdf_compresses_losslessly(tmp_path: Path):
    pdf = tmp_path / "Large Book.pdf"
    writer = PdfWriter()
    for _ in range(5):
        page = writer.add_blank_page(width=612, height=792)
        # Add large compressible content stream by appending raw operators.
        from pypdf.generic import DecodedStreamObject, NameObject

        stream = DecodedStreamObject()
        stream.set_data(b"BT /F1 12 Tf 72 720 Td (Hello world) Tj ET\n" * 2000)
        page[NameObject("/Contents")] = writer._add_object(stream)
    with open(pdf, "wb") as fh:
        writer.write(fh)

    res = optimize_pdf_file(pdf, min_bytes=1024)
    assert res.changed is True
    assert res.optimized_bytes < res.original_bytes * 0.3
    assert len(PdfReader(str(pdf)).pages) == 5
