"""Media paths shared by the web service and worker on the private config volume."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from fastapi import HTTPException

DEFAULT_MAGAZINES = Path("/data/magazines/shared")


def config_file():
    return Path(os.environ.get("CONFIG_DIR", "/config")) / "media-folders.json"


def read():
    try:
        data = json.loads(config_file().read_text())
        if not isinstance(data, dict):
            raise ValueError
        for path in data.values():
            if not isinstance(path, str) or not Path(path).is_absolute():
                raise ValueError
        return data
    except FileNotFoundError:
        return {}
    except (ValueError, OSError) as exc:
        raise HTTPException(503, "Cannot read the media folder settings.") from exc


def write(paths):
    target = config_file()
    try:
        with NamedTemporaryFile(mode="w", dir=target.parent, delete=False) as temp:
            json.dump(paths, temp)
            temp.flush()
            os.fsync(temp.fileno())
        os.replace(temp.name, target)
    except OSError as exc:
        raise HTTPException(
            503, "Cannot save media folders. Check the configuration volume."
        ) from exc


def root(medium, default=None):
    value = read().get(medium, default)
    if not value:
        return None
    folder = Path(value)
    if folder.resolve() != folder:
        raise HTTPException(409, "Use a mounted folder rather than a symbolic link.")
    return folder
