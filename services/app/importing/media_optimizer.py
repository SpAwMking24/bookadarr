"""Quality-preserving conversion and compression for large audiobooks and ebooks.

Runs automatically on newly published library items (without touching seeding
hardlinks, because outputs are written to a temporary file and atomically
replaced) and can also be invoked on existing library folders.
"""

from __future__ import annotations

import io
import json
import logging
import os
import subprocess
import tempfile
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

log = logging.getLogger(__name__)

# Audio thresholds: only re-encode lossless formats or bloated high-bitrate files.
LOSSLESS_AUDIO_EXTS = {".flac", ".wav", ".aiff", ".aif", ".alac"}
LOSSY_AUDIO_EXTS = {".mp3", ".m4a", ".m4b", ".ogg", ".opus", ".aac", ".wma"}
ALL_AUDIO_EXTS = LOSSLESS_AUDIO_EXTS | LOSSY_AUDIO_EXTS

MIN_AUDIO_COMPRESS_BYTES = 20 * 1024 * 1024  # 20 MB for lossy re-encoding
MONO_BITRATE_THRESHOLD_BPS = 96_000
STEREO_BITRATE_THRESHOLD_BPS = 128_000
TARGET_MONO_BITRATE = "64k"
TARGET_STEREO_BITRATE = "96k"

# Ebook thresholds.
MIN_EPUB_COMPRESS_BYTES = 2 * 1024 * 1024  # 2 MB
MIN_PDF_COMPRESS_BYTES = 5 * 1024 * 1024  # 5 MB
MIN_IMAGE_OPTIMIZE_BYTES = 150 * 1024  # 150 KB
MAX_IMAGE_DIMENSION = 1800
JPEG_QUALITY = 85

# Only swap in the optimized file if it saves at least 10%.
MIN_SAVINGS_RATIO = 0.10


@dataclass(frozen=True)
class OptimizationResult:
    source: Path
    output: Path
    original_bytes: int
    optimized_bytes: int
    changed: bool
    reason: str

    @property
    def saved_bytes(self) -> int:
        return max(0, self.original_bytes - self.optimized_bytes)


def _ffprobe_audio(path: Path) -> dict[str, Any] | None:
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0 or not proc.stdout:
        return None
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return None
    audio_stream = next(
        (s for s in data.get("streams") or [] if s.get("codec_type") == "audio"),
        None,
    )
    if not audio_stream:
        return None
    fmt = data.get("format") or {}
    bit_rate = _int_or_zero(audio_stream.get("bit_rate")) or _int_or_zero(fmt.get("bit_rate"))
    duration = _float_or_zero(audio_stream.get("duration")) or _float_or_zero(fmt.get("duration"))
    channels = _int_or_zero(audio_stream.get("channels")) or 1
    has_video = any(s.get("codec_type") == "video" for s in data.get("streams") or [])
    return {
        "codec": str(audio_stream.get("codec_name") or "").lower(),
        "bit_rate": bit_rate,
        "channels": channels,
        "duration": duration,
        "has_video": has_video,
    }


def _int_or_zero(value: Any) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def _float_or_zero(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _is_lossless_audio(path: Path, codec: str) -> bool:
    if path.suffix.lower() in LOSSLESS_AUDIO_EXTS:
        return True
    return codec in {"flac", "alac", "wavpack", "ape"} or codec.startswith("pcm_")


def optimize_audio_file(
    path: Path,
    *,
    min_lossy_bytes: int = MIN_AUDIO_COMPRESS_BYTES,
    timeout: int = 3600,
) -> OptimizationResult:
    """Convert lossless or high-bitrate audiobooks to transparent AAC-LC .m4b."""
    if not path.is_file() or path.suffix.lower() not in ALL_AUDIO_EXTS:
        size = path.stat().st_size if path.is_file() else 0
        return OptimizationResult(path, path, size, size, False, "unsupported")

    original_bytes = path.stat().st_size
    info = _ffprobe_audio(path)
    if not info:
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "probe-failed")

    lossless = _is_lossless_audio(path, info["codec"])
    channels = info["channels"]
    threshold = MONO_BITRATE_THRESHOLD_BPS if channels <= 1 else STEREO_BITRATE_THRESHOLD_BPS
    target_bitrate = TARGET_MONO_BITRATE if channels <= 1 else TARGET_STEREO_BITRATE

    if not lossless:
        if original_bytes < min_lossy_bytes:
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "below-size-threshold")
        if info["bit_rate"] and info["bit_rate"] <= threshold:
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "already-efficient")

    target_path = path.with_suffix(".m4b")
    # Avoid colliding with a different existing .m4b file in the same directory.
    if target_path != path and target_path.exists():
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "target-exists")

    fd, tmp_name = tempfile.mkstemp(prefix=".opt-", suffix=".m4b", dir=str(path.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        cmd = [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-i",
            str(path),
            "-map",
            "0:a:0",
            "-map_metadata",
            "0",
            "-map_chapters",
            "0",
            "-c:a",
            "aac",
            "-profile:a",
            "aac_low",
            "-b:a",
            target_bitrate,
            "-movflags",
            "+faststart",
        ]
        if info["has_video"]:
            cmd.extend(
                [
                    "-map",
                    "0:v:0",
                    "-c:v",
                    "mjpeg",
                    "-q:v",
                    "4",
                    "-vf",
                    "scale='min(1200,iw)':'min(1200,ih)':force_original_aspect_ratio=decrease",
                    "-disposition:v",
                    "attached_pic",
                ]
            )
        cmd.extend(["-f", "mp4", "-y", str(tmp_path)])
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        if proc.returncode != 0 or not tmp_path.is_file():
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "encode-failed")

        new_bytes = tmp_path.stat().st_size
        if new_bytes == 0 or new_bytes > original_bytes * (1 - MIN_SAVINGS_RATIO):
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "insufficient-savings")

        verified = _ffprobe_audio(tmp_path)
        if not verified:
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "verify-failed")
        orig_dur = info["duration"]
        new_dur = verified["duration"]
        if orig_dur > 10 and abs(orig_dur - new_dur) > max(5.0, orig_dur * 0.02):
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "duration-mismatch")

        os.chmod(tmp_path, path.stat().st_mode & 0o777)
        os.replace(tmp_path, target_path)
        if target_path != path:
            try:
                path.unlink()
            except OSError:
                pass
        return OptimizationResult(path, target_path, original_bytes, new_bytes, True, "optimized")
    except (OSError, subprocess.TimeoutExpired):
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "error")
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def _optimize_image_bytes(data: bytes, ext: str) -> bytes:
    if len(data) < MIN_IMAGE_OPTIMIZE_BYTES:
        return data
    try:
        with Image.open(io.BytesIO(data)) as img:
            img.load()
            width, height = img.size
            resized = img
            if max(width, height) > MAX_IMAGE_DIMENSION:
                resized = img.copy()
                resized.thumbnail((MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            if ext in {".jpg", ".jpeg"}:
                if resized.mode not in ("RGB", "L"):
                    resized = resized.convert("RGB")
                resized.save(out, format="JPEG", quality=JPEG_QUALITY, optimize=True, progressive=True)
            elif ext == ".png":
                resized.save(out, format="PNG", optimize=True, compress_level=9)
            else:
                return data
            candidate = out.getvalue()
            return candidate if 0 < len(candidate) < len(data) else data
    except Exception:
        return data


def optimize_epub_file(
    path: Path,
    *,
    min_bytes: int = MIN_EPUB_COMPRESS_BYTES,
) -> OptimizationResult:
    """Recompress EPUB archive entries (level 9) and optimize oversized embedded images."""
    if not path.is_file() or path.suffix.lower() != ".epub":
        size = path.stat().st_size if path.is_file() else 0
        return OptimizationResult(path, path, size, size, False, "unsupported")

    original_bytes = path.stat().st_size
    if original_bytes < min_bytes:
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "below-size-threshold")

    fd, tmp_name = tempfile.mkstemp(prefix=".opt-", suffix=".epub", dir=str(path.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        with zipfile.ZipFile(path, "r") as zin, zipfile.ZipFile(tmp_path, "w") as zout:
            infos = zin.infolist()
            # Per EPUB specification, mimetype must be first and uncompressed.
            mimetype_entry = next((i for i in infos if i.filename == "mimetype"), None)
            if mimetype_entry is not None:
                zout.writestr(
                    zipfile.ZipInfo("mimetype"),
                    zin.read(mimetype_entry.filename),
                    compress_type=zipfile.ZIP_STORED,
                )
            for item in infos:
                if item.filename == "mimetype":
                    continue
                if item.is_dir():
                    continue
                raw = zin.read(item.filename)
                ext = Path(item.filename).suffix.lower()
                if ext in {".jpg", ".jpeg", ".png"}:
                    raw = _optimize_image_bytes(raw, ext)
                zout.writestr(
                    item.filename,
                    raw,
                    compress_type=zipfile.ZIP_DEFLATED,
                    compresslevel=9,
                )

        # Verify output archive integrity.
        with zipfile.ZipFile(tmp_path, "r") as zcheck:
            if zcheck.testzip() is not None:
                return OptimizationResult(path, path, original_bytes, original_bytes, False, "verify-failed")

        new_bytes = tmp_path.stat().st_size
        if new_bytes == 0 or new_bytes > original_bytes * (1 - MIN_SAVINGS_RATIO):
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "insufficient-savings")

        os.chmod(tmp_path, path.stat().st_mode & 0o777)
        os.replace(tmp_path, path)
        return OptimizationResult(path, path, original_bytes, new_bytes, True, "optimized")
    except (OSError, zipfile.BadZipFile):
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "error")
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def optimize_pdf_file(
    path: Path,
    *,
    min_bytes: int = MIN_PDF_COMPRESS_BYTES,
) -> OptimizationResult:
    """Losslessly compress PDF streams and deduplicate objects; optimize oversized images."""
    if not path.is_file() or path.suffix.lower() != ".pdf":
        size = path.stat().st_size if path.is_file() else 0
        return OptimizationResult(path, path, size, size, False, "unsupported")

    original_bytes = path.stat().st_size
    if original_bytes < min_bytes:
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "below-size-threshold")

    fd, tmp_name = tempfile.mkstemp(prefix=".opt-", suffix=".pdf", dir=str(path.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        from pypdf import PdfReader, PdfWriter

        reader = PdfReader(str(path))
        if reader.is_encrypted:
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "encrypted")
        page_count = len(reader.pages)

        writer = PdfWriter(clone_from=reader)
        for page in writer.pages:
            try:
                page.compress_content_streams(level=9)
            except Exception:
                pass
            for image_file in getattr(page, "images", []):
                try:
                    raw = image_file.data
                    if len(raw) < MIN_IMAGE_OPTIMIZE_BYTES:
                        continue
                    with Image.open(io.BytesIO(raw)) as img:
                        img.load()
                        if max(img.size) > MAX_IMAGE_DIMENSION:
                            img.thumbnail(
                                (MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION),
                                Image.Resampling.LANCZOS,
                            )
                        image_file.replace(img, quality=JPEG_QUALITY)
                except Exception:
                    continue
        try:
            writer.compress_identical_objects(remove_duplicates=True, remove_unreferenced=True)
        except Exception:
            pass
        with open(tmp_path, "wb") as out:
            writer.write(out)

        verify_reader = PdfReader(str(tmp_path))
        if len(verify_reader.pages) != page_count:
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "page-mismatch")

        new_bytes = tmp_path.stat().st_size
        if new_bytes == 0 or new_bytes > original_bytes * (1 - MIN_SAVINGS_RATIO):
            return OptimizationResult(path, path, original_bytes, original_bytes, False, "insufficient-savings")

        os.chmod(tmp_path, path.stat().st_mode & 0o777)
        os.replace(tmp_path, path)
        return OptimizationResult(path, path, original_bytes, new_bytes, True, "optimized")
    except Exception:
        return OptimizationResult(path, path, original_bytes, original_bytes, False, "error")
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def optimize_file(path: Path) -> OptimizationResult:
    ext = path.suffix.lower()
    if ext in ALL_AUDIO_EXTS:
        return optimize_audio_file(path)
    if ext == ".epub":
        return optimize_epub_file(path)
    if ext == ".pdf":
        return optimize_pdf_file(path)
    size = path.stat().st_size if path.is_file() else 0
    return OptimizationResult(path, path, size, size, False, "unsupported")


def optimize_directory(directory: Path) -> list[OptimizationResult]:
    """Optimize all supported audio/ebook files inside a directory tree."""
    results: list[OptimizationResult] = []
    if not directory.is_dir():
        return results
    for root, _, filenames in os.walk(directory):
        for name in sorted(filenames):
            if name.startswith("."):
                continue
            file_path = Path(root) / name
            if file_path.suffix.lower() in (ALL_AUDIO_EXTS | {".epub", ".pdf"}):
                result = optimize_file(file_path)
                results.append(result)
                if result.changed:
                    log.info(
                        "Optimized %s -> %s (%.1f MB -> %.1f MB, saved %.1f MB)",
                        result.source.name,
                        result.output.name,
                        result.original_bytes / (1024 * 1024),
                        result.optimized_bytes / (1024 * 1024),
                        result.saved_bytes / (1024 * 1024),
                    )
    return results


def optimization_enabled() -> bool:
    raw = os.environ.get("BOOK_OPTIMIZE_MEDIA", "true").strip().lower()
    return raw not in {"0", "false", "no", "off"}


if __name__ == "__main__":
    import sys

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    targets = [Path(arg) for arg in sys.argv[1:]]
    total_orig = 0
    total_opt = 0
    changed_count = 0
    for target in targets:
        items = optimize_directory(target) if target.is_dir() else [optimize_file(target)]
        for item in items:
            total_orig += item.original_bytes
            total_opt += item.optimized_bytes
            if item.changed:
                changed_count += 1
    saved_mb = (total_orig - total_opt) / (1024 * 1024)
    print(f"Optimized {changed_count} file(s), saved {saved_mb:.1f} MB total.")
