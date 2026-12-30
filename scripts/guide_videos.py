"""Build the silent product tours from the current documentation screenshots."""

import subprocess
import tempfile
from pathlib import Path

DOCS = Path(__file__).resolve().parents[1] / "docs"
ART = DOCS / "images/guide"
TOURS = {
    "setup": [
        (1, "Create the first administrator account."),
        (2, "Check the suggested ebook and audiobook folders."),
        (3, "Save the folders. Check the paths before importing."),
        (4, "Add a download client using its address on your network."),
        (5, "Check the connection and shared download folder."),
        (6, "Add a source. Enter your own address and key."),
        (7, "Verify the connection. One working source is enough."),
        (10, "Review the essentials. Other connections are optional."),
        (18, "Open Downloads to follow requests through import."),
        (25, "Check the build in Settings, then Updates."),
    ],
    "discover": [
        (19, "Open Discover to browse your shelves."),
        (20, "Open the grid menu to choose formats and layout."),
        (21, "Choose shelves, change their order and save."),
        (15, "Choose an illustrated theme in Settings, then General."),
        ("issues", "Filter Downloads by title, format, date or status."),
        (11, "Open Library for books, magazines and podcasts."),
        (12, "Select a title to see its available formats."),
        (13, "Read in Bookadarr and pick up where you left off."),
        (14, "For audio, choose a chapter or change playback speed."),
    ],
    "podcasts": [
        (19, "Start in Discover and choose Browse."),
        (17, "Filter by Podcasts and find a show."),
        (20, "Use the grid menu to change your Discover sections."),
        (21, "Show the podcast shelf and save your layout."),
        (11, "Open Library and select Podcasts."),
        (16, "View followed shows and recent episodes."),
        (22, "Use the cloud button to save an episode while online."),
        (23, "Check that it appears under On this device."),
        (24, "Play saved episodes offline on this device."),
    ],
}


def render(name, frames):
    seconds = 6 if name == "setup" else 5
    with tempfile.TemporaryDirectory() as folder:
        for n, (key, caption) in enumerate(frames):
            shot = next(ART.glob(f"{key:02}-*.png")) if isinstance(key, int) else ART / f"{key}.png"
            subprocess.run(
                [
                    "convert",
                    str(shot),
                    "-resize",
                    "1440x810",
                    "-gravity",
                    "center",
                    "-background",
                    "#101114",
                    "-extent",
                    "1440x810",
                    "-gravity",
                    "south",
                    "-splice",
                    "0x110",
                    "-gravity",
                    "northwest",
                    "-fill",
                    "#edcca2",
                    "-font",
                    "DejaVu-Sans-Bold",
                    "-pointsize",
                    "20",
                    "-annotate",
                    "+36+823",
                    f"BOOKADARR    /    BUILD 115     •     {name.upper()}     "
                    f"{n + 1:02} / {len(frames):02}",
                    "-fill",
                    "white",
                    "-font",
                    "DejaVu-Sans",
                    "-pointsize",
                    "32",
                    "-annotate",
                    "+34+853",
                    caption,
                    f"{folder}/{n:02}.png",
                ],
                check=True,
            )
        subprocess.run(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-y",
                "-framerate",
                f"1/{seconds}",
                "-i",
                f"{folder}/%02d.png",
                "-vf",
                "fps=15,drawbox=x=0:y=ih-4:w=iw:h=4:color=0xD9B68D:t=fill",
                "-pix_fmt",
                "yuv420p",
                "-c:v",
                "libx264",
                "-threads",
                "3",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-movflags",
                "+faststart",
                str(DOCS / "videos" / f"{name}.mp4"),
            ],
            check=True,
        )


if __name__ == "__main__":
    for title, slides in TOURS.items():
        render(title, slides)
