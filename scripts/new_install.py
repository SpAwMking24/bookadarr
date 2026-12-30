"""Prepare a separate, new Docker Compose installation. Never start or upgrade services."""

import argparse
import os
import re
import secrets
from pathlib import Path
from urllib.parse import urlparse


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="New directory, must not already exist")
    parser.add_argument("--url", default="http://localhost:8000")
    parser.add_argument("--image", default="latest", help="latest, main or build-N")
    parser.add_argument("--uid", type=int, default=os.getuid())
    parser.add_argument("--gid", type=int, default=os.getgid())
    args = parser.parse_args()
    if not re.fullmatch(r"https?://[a-zA-Z0-9.-]+(:[0-9]{1,5})?", args.url):
        parser.error("Enter a public HTTP(S) origin without a path, credentials or query.")
    try:
        port = urlparse(args.url).port
    except ValueError:
        parser.error("Invalid public port")
    if port == 0 or not re.fullmatch(r"latest|main|build-[1-9][0-9]*", args.image):
        parser.error("Invalid public port or image channel")
    if min(args.uid, args.gid) < 1:
        parser.error("Run as the non-root account that will own the folders.")
    if (args.uid, args.gid) != (os.getuid(), os.getgid()):
        parser.error("Run as the folder owner instead of changing ownership.")
    folder = args.directory
    if folder.exists() or folder.is_symlink():
        parser.error("Choose a new directory. Existing installations are never modified.")
    template = (Path(__file__).resolve().parents[1] / "compose.yaml").read_text()
    content = template[template.index("services:") :]
    if content.count("change-me") != 2:
        parser.error("Unexpected Compose template. No files created.")
    content = (
        content.replace("change-me", secrets.token_hex(32))
        .replace("http://localhost:8000", args.url)
        .replace("PUID: 1000", f"PUID: {args.uid}")
        .replace("PGID: 1000", f"PGID: {args.gid}")
        .replace("bookadarr:latest", f"bookadarr:{args.image}")
    )
    folder.mkdir(mode=0o700)
    for name in ("config", "data", "data/ebooks", "data/audiobooks", "data/downloads"):
        (folder / name).mkdir(mode=0o750)
    with (folder / "compose.yaml").open("x") as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(content)
    (folder / ".gitignore").write_text("*\n")
    print("Prepared a new installation. Keep compose.yaml private. No services started.")
    print("In the new directory run: docker compose config --quiet && docker compose up -d")


if __name__ == "__main__":
    main()
