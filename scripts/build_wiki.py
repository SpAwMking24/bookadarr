"""Build the GitHub wiki from docs/, so each guide has one source.

Usage: python scripts/build_wiki.py OUTPUT_DIRECTORY
"""

import re
import shutil
import sys
from pathlib import Path, PurePosixPath
from posixpath import normpath

REPO = "https://github.com/SpAwMking24/bookadarr"
DOCS = Path(__file__).resolve().parent.parent / "docs"

# Sidebar groups. File names become wiki addresses, so keep them stable.
GROUPS = {
    "Start here": {
        "index.md": "Home",
        "guide/install.md": "Install",
        "guide/truenas.md": "TrueNAS",
        "guide/first-setup.md": "First-setup",
        "guide/settings.md": "Settings-checklist",
        "guide/phone.md": "Phone-apps",
    },
    "Using Bookadarr": {
        "guide/reading.md": "Read-and-listen",
        "guide/podcasts.md": "Podcasts",
        "guide/magazines.md": "Magazines",
        "guide/reading-apps.md": "Reading-apps-and-Kindle",
        "guide/reading-accounts.md": "Reading-accounts",
        "guide/appearance.md": "Layouts",
    },
    "Downloads": {
        "guide/folders.md": "Library-folders",
        "DOWNLOAD-CLIENTS.md": "Download-clients",
        "guide/sources.md": "Download-sources",
        "MAM-PROXY.md": "MAM-proxy",
        "DOWNLOAD-RECOVERY.md": "Failed-downloads",
    },
    "Household": {
        "guide/accounts.md": "Family-accounts",
        "REQUEST-QUOTAS.md": "Request-limits",
        "OIDC.md": "OpenID-Connect",
        "PLEX.md": "Plex-sign-in",
        "NOTIFICATIONS.md": "Notifications",
    },
    "Looking after it": {
        "guide/updating.md": "Update-and-back-up",
        "updates.md": "In-app-updates",
        "guide/troubleshooting.md": "Fix-problems",
        "DOCKER.md": "Server-settings",
        "METADATA-SOURCES.md": "Book-details-and-covers",
        "CONNECTION-HEALTH.md": "Connection-health",
        "RECOVERY.md": "Recovery",
    },
}
PAGES = {source: page for group in GROUPS.values() for source, page in group.items()}
# Guides that stay in the repository.
SKIPPED = {"DEVELOPMENT.md"}
LINK = re.compile(r"(!?\[(?:[^\[\]]|\[[^\]]*\])*\])\(([^)\s]+)\)")


def rewrite(source: str, text: str) -> str:
    folder = PurePosixPath("docs", source).parent

    def link(match: re.Match[str]) -> str:
        label, target = match.groups()
        if re.match(r"[a-z]+:|#", target):
            return match[0]
        path, _, anchor = target.partition("#")
        path = normpath(str(folder / path))
        if not (DOCS.parent / path).exists():
            raise SystemExit(f"{source}: broken link to {target}")
        anchor = f"#{anchor}" if anchor else ""
        if path.startswith("docs/images/"):
            return f"{label}({path.removeprefix('docs/')})"
        page = PAGES.get(path.removeprefix("docs/"))
        if page:
            return f"{label}({REPO}/wiki{'' if page == 'Home' else '/' + page}{anchor})"
        return f"{label}({REPO}/blob/main/{path}{anchor})"

    return LINK.sub(link, text)


def build(output: Path) -> None:
    guides = {
        str(path.relative_to(DOCS).as_posix())
        for folder in (DOCS, DOCS / "guide")
        for path in folder.glob("*.md")
    }
    for source in sorted(guides - PAGES.keys() - SKIPPED):
        page = "Guide-" + re.sub(r"[^a-zA-Z0-9-]+", "-", source[:-3])
        if page.lower() in {name.lower() for name in PAGES.values()}:
            raise SystemExit(f"Duplicate wiki page: {source}")
        GROUPS.setdefault("More guides", {})[source] = page
        PAGES[source] = page
    output.mkdir(parents=True, exist_ok=True)
    for old in output.glob("*.md"):
        old.unlink()
    shutil.rmtree(output / "images", ignore_errors=True)
    shutil.copytree(DOCS / "images", output / "images", ignore=shutil.ignore_patterns("README.md"))
    for source, page in PAGES.items():
        text = (DOCS / source).read_text(encoding="utf-8")
        # The wiki shows the page name as its title already.
        text = re.sub(r"\A# .+\n+", "", text)
        (output / f"{page}.md").write_text(rewrite(source, text), encoding="utf-8")
    sidebar = []
    for title, pages in GROUPS.items():
        sidebar.append(f"**{title}**\n")
        sidebar += [
            f"- [{page.replace('-', ' ')}]({REPO}/wiki{'' if page == 'Home' else '/' + page})"
            for page in pages.values()
        ]
        sidebar.append("")
    (output / "_Sidebar.md").write_text("\n".join(sidebar), encoding="utf-8")
    (output / "_Footer.md").write_text(
        f"[Latest release]({REPO}/releases/latest) · [Report a problem]({REPO}/issues) · "
        f"These pages are built from [docs]({REPO}/tree/main/docs), so change them there.\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    build(Path(sys.argv[1]))
