"""Store only a bundled illustration name or a small metadata-free portrait."""

import base64
from io import BytesIO
from typing import Annotated

from PIL import Image, ImageOps
from pydantic import AfterValidator, Field

ICONS = frozenset(
    "butterfly dragon cat-face black-cat dog-face fox owl rabbit-face panda tiger-face "
    "unicorn wolf penguin frog octopus spouting-whale bear lion robot rocket ringed-planet "
    "sunflower books headphone".split()
)
PREFIX = "data:image/jpeg;base64,"


def portrait(value: str) -> str:
    if value in ICONS:
        return value
    if not value.startswith(PREFIX):
        raise ValueError("Choose a profile icon or upload a photo")
    try:
        raw = base64.b64decode(value[len(PREFIX) :], validate=True)
        with Image.open(BytesIO(raw), formats=["JPEG"]) as photo:
            if max(photo.size) > 512:
                raise ValueError("Photo too large")
            thumb = ImageOps.fit(photo.convert("RGB"), (192, 192))
            thumb.info.clear()
            output = BytesIO()
            thumb.save(output, "JPEG", quality=86)
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("Invalid profile photo") from exc
    return PREFIX + base64.b64encode(output.getvalue()).decode("ascii")


Avatar = Annotated[str, Field(max_length=120_000), AfterValidator(portrait)]
