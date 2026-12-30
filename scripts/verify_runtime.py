"""Check the packaged application after all runtime copies, before publishing."""

import sys
from importlib.metadata import version
from pathlib import Path


def check(root: Path) -> None:
    forbidden = b"dewarr"
    for path in root.rglob("*"):
        if forbidden in bytes(path.relative_to(root)).lower():
            raise SystemExit(f"Legacy package or file in container: {path}")
        if path.is_symlink() or not path.is_file():
            continue
        with path.open("rb") as stream:
            tail = b""
            while block := stream.read(1024 * 1024):
                data = tail + block.lower()
                if forbidden in data:
                    raise SystemExit(f"Legacy application reference in {path}")
                tail = data[-(len(forbidden) - 1) :]


if __name__ == "__main__":
    root = Path(sys.argv[1])
    if not (root / "apps/web/dist/index.html").is_file():
        raise SystemExit("Missing production web bundle")
    for index in range(20):
        scene = root / f"apps/web/dist/assets/themes/{index}.webp"
        header = scene.read_bytes()[:12]
        if header[:4] != b"RIFF" or header[8:] != b"WEBP":
            raise SystemExit(f"Invalid theme artwork: {scene}")
    check(root)
    print(f"Bookadarr {version('bookadarr')}: runtime identity verified")
