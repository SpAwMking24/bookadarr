import subprocess
import zipfile
from io import BytesIO

import pytest
from fastapi import HTTPException
from PIL import Image

from app.adapters.audiobookshelf import Audiobookshelf
from app.adapters.local_library import (
    LOCAL_URL,
    _folder_guess,
    encode_token,
    is_local,
    published_item,
    read_cover,
)
from app.domain.library_covers import fetch_cover
from app.importing.backend import verify_backend

CONTAINER = (
    '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
    '<rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'
)
PACKAGE = (
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0">'
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Shock Wave</dc:title>'
    "<dc:creator>Clive Cussler</dc:creator></metadata><manifest>"
    '<item id="c" href="cover.jpg" properties="cover-image"/></manifest></package>'
)
OPF = (
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata '
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">'
    '<dc:title>Sahara</dc:title><dc:creator opf:role="aut">Clive Cussler</dc:creator>'
    '<dc:creator opf:role="nrt">Scott Brick</dc:creator>'
    '<meta name="calibre:series" content="Dirk Pitt"/>'
    '<meta name="calibre:series_index" content="11"/></metadata></package>'
)


@pytest.mark.asyncio
async def test_folder_library_answers_the_library_api_from_disk(tmp_path):
    ebooks, audio = tmp_path / "eb", tmp_path / "au"
    book = ebooks / "Clive Cussler" / "Shock Wave"
    book.mkdir(parents=True)
    with zipfile.ZipFile(book / "Shock Wave.epub", "w") as archive:
        archive.writestr("META-INF/container.xml", CONTAINER)
        archive.writestr("OEBPS/content.opf", PACKAGE)
        archive.writestr("OEBPS/cover.jpg", b"\xff\xd8cover\xff\xd9")
    recording = audio / "Clive Cussler" / "Sahara"
    (recording / "CD1").mkdir(parents=True)
    (recording / "CD1" / "01.mp3").write_bytes(b"x" * 100)
    (recording / "metadata.opf").write_text(OPF)
    (recording / "cover.jpg").write_bytes(b"\xff\xd8x\xff\xd9")
    token = encode_token(
        [
            {"id": "eb", "name": "Ebooks", "path": str(ebooks)},
            {"id": "au", "name": "Audiobooks", "path": str(audio)},
        ]
    )
    assert is_local(LOCAL_URL)
    async with Audiobookshelf(LOCAL_URL, token) as client:
        capabilities, _ = await client.authorize()
        assert "scan" in capabilities.operations
        assert [lib["id"] for lib in await client.libraries()] == ["eb", "au"]
        rows, total = await client.page("eb", 0)
        assert total == 1
        [epub] = [item async for item in client.inventory_items("eb", rows)]
        assert (epub.title, epub.authors, epub.full_ebook) == (
            "Shock Wave",
            ["Clive Cussler"],
            True,
        )
        assert (await fetch_cover(LOCAL_URL, token, epub.id))[1] == "image/jpeg"
        rows, total = await client.page("au", 0)
        [book_audio] = [item async for item in client.inventory_items("au", rows)]
        assert book_audio.title == "Sahara" and book_audio.full_audio
        assert book_audio.narrators == ["Scott Brick"]
        assert book_audio.series == [{"name": "Dirk Pitt", "sequence": "11"}]
        assert book_audio.path == str(recording)
        await client.update_series(book_audio.id, "Dirk Pitt", "12")
        assert (await client.item(book_audio.id)).series[0]["sequence"] == "12"
        receipt = await verify_backend(client, "eb", str(ebooks), str(ebooks), "ebook")
        assert receipt["configuration_validated"]
        assert published_item("eb", ebooks, "Clive Cussler/Shock Wave")["id"] == epub.id
        assert published_item("au", audio, "Clive Cussler/Sahara")["id"] == book_audio.id
        assert published_item("au", audio, "Clive Cussler/Sahara/CD1") is None
        assert published_item("au", audio, "../eb/Clive Cussler/Shock Wave") is None


def write_audiobooks(tmp_path):
    art = tmp_path / "art.png"
    image = Image.new("RGB", (240, 240), "navy")
    image.paste("white", (40, 40, 200, 90))
    image.save(art)
    source = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono"]
    for name, extra in {"Atlantis Found": ["-i", str(art), "-c:v", "mjpeg"], "Plain": []}.items():
        folder = tmp_path / "au" / "Clive Cussler" / name
        folder.mkdir(parents=True)
        output = ["-map", "0:a", "-map", "1:v", "-disposition:v", "attached_pic"] if extra else []
        subprocess.run([*source, *extra, "-t", "1", *output, str(folder / "01.mp3")], check=True)


@pytest.mark.asyncio
async def test_audiobook_artwork_inside_the_file_is_the_cover(tmp_path):
    write_audiobooks(tmp_path)
    token = encode_token([{"id": "au", "name": "Audiobooks", "path": str(tmp_path / "au")}])
    async with Audiobookshelf(LOCAL_URL, token) as client:
        rows, _ = await client.page("au", 0)
        items = {i.title: i async for i in client.inventory_items("au", rows)}
        content, kind = await fetch_cover(LOCAL_URL, token, items["Atlantis Found"].id)
        assert kind == "image/jpeg" and Image.open(BytesIO(content)).size == (240, 240)
        with pytest.raises(HTTPException):
            await fetch_cover(LOCAL_URL, token, items["Plain"].id)


def test_blank_images_are_not_covers(tmp_path):
    Image.new("RGB", (200, 300), "black").save(tmp_path / "cover.jpg")
    assert read_cover(str(tmp_path / "cover.jpg")) is None


@pytest.mark.parametrize(
    "folder",
    [
        "Shock Wave [EPUB 1a2b3c4d]",
        f"Shock Wave [replacement {'a' * 32}]",
        "Shock Wave (Unabridged)",
    ],
)
def test_folder_labels_are_left_out_of_titles(folder):
    assert _folder_guess(f"Clive Cussler/{folder}", False)["title"] == "Shock Wave"


def test_folder_titles_keep_their_year():
    assert _folder_guess("Clive Cussler/Black Wind (2004)", False)["title"] == "Black Wind (2004)"
